"""
LocalScribe Live Dictation WebSocket Endpoint

This module implements real-time speech-to-text for live dictation.

ARCHITECTURE:
- Engine: selected by backend config (Vosk or Sherpa)
- Protocol: WebSocket with binary audio frames (Float32 PCM at 16kHz)
- Use Case: Real-time dictation into editor sections
- Performance: Low latency (~100-200ms), optimized for continuous streaming

The WebSocket accepts Float32 PCM audio at 16kHz mono, converts it to PCM16,
and streams partial/final transcriptions back to the frontend as JSON messages.

For post-processing of audio attachments and session recordings, see main.py
which uses Whisper.cpp Distil-medium for higher quality transcription.
"""

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
import json
import logging
import numpy as np
import os
import re
import shlex
import subprocess
import tempfile
import time
import wave
from importlib import import_module
import sys
from collections import deque
from typing import Any, Optional
from security import (
    load_sidecar_security_config,
    matching_allowed_origin,
    token_is_valid,
)

logger = logging.getLogger(__name__)


def _windows_hidden_process_kwargs() -> dict:
    if not sys.platform.startswith("win"):
        return {}
    kwargs: dict = {}
    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    if creation_flags:
        kwargs["creationflags"] = creation_flags
    startupinfo_cls = getattr(subprocess, "STARTUPINFO", None)
    use_show_window = getattr(subprocess, "STARTF_USESHOWWINDOW", 0)
    if startupinfo_cls is not None:
        startupinfo = startupinfo_cls()
        if use_show_window:
            startupinfo.dwFlags |= use_show_window
        kwargs["startupinfo"] = startupinfo
    return kwargs
SECURITY_CONFIG = load_sidecar_security_config()
SERVER_MAIN_MODULE: Optional[Any] = None
_FALLBACK_WARMED_MODELS: dict[str, Any] = {
    "whispercpp": None,
    "whispercpp_live": None,
}
_FALLBACK_SESSION_MODEL_FILENAME = "ggml-medium-32-2.en.bin"
_FALLBACK_LIVE_MODEL_FILENAME = "ggml-distil-small.en.bin"

# Logging policy:
# - Do not create a dedicated on-disk debug log here (it can persist PHI if any upstream message contains it).
# - Rely on the server-wide logging configuration in `main.py` (console-only by default; opt-in file log).

def _ws_origin_allowed(ws: WebSocket) -> bool:
    # Native/Tauri websocket clients may omit Origin; allow those.
    origin = ws.headers.get("origin")
    if not origin:
        return True
    return matching_allowed_origin(origin, SECURITY_CONFIG) is not None


def _ws_token_allowed(ws: WebSocket) -> bool:
    incoming_token = ws.headers.get("x-localscribe-sidecar-token")
    if not incoming_token:
        incoming_token = ws.query_params.get("sidecarToken")
    return token_is_valid(incoming_token, SECURITY_CONFIG)


router = APIRouter()


def float32_to_pcm16(float32_array: np.ndarray) -> bytes:
    """Convert mono float32 (-1..1) to PCM16 bytes for Vosk processing."""
    if float32_array.dtype != np.float32:
        float32_array = float32_array.astype(np.float32, copy=False)
    clipped = np.clip(float32_array, -1.0, 1.0)
    int16 = (clipped * 32767.0).astype(np.int16)
    return int16.tobytes()


def _get_configured_live_engine() -> str:
    """Best-effort read of configured live STT engine from main.py (Whisper chunked)."""
    try:
        module_names = [
            'main',
            'localscribe.packages.attachments.server.main',
            'LocalScribe.localscribe.packages.attachments.server.main',
        ]
        for name in module_names:
            mod = sys.modules.get(name)
            if mod is not None:
                value = str(getattr(mod, 'STT_LIVE_ENGINE', 'whispercpp')).strip().lower()
                if value != 'whispercpp':
                    logger.warning("WS stt_live: forcing Whisper live engine (configured=%s)", value)
                return 'whispercpp'
        for name in module_names:
            try:
                mod = import_module(name)
                value = str(getattr(mod, 'STT_LIVE_ENGINE', 'whispercpp')).strip().lower()
                if value != 'whispercpp':
                    logger.warning("WS stt_live: forcing Whisper live engine (configured=%s)", value)
                return 'whispercpp'
            except Exception:
                continue
    except Exception:
        pass
    return 'whispercpp'


def _get_server_main_module() -> Optional[Any]:
    if SERVER_MAIN_MODULE is not None:
        return SERVER_MAIN_MODULE

    module_names = [
        '__main__',
        '__mp_main__',
        'main',
        'localscribe.packages.attachments.server.main',
        'LocalScribe.localscribe.packages.attachments.server.main',
    ]
    required_attrs = (
        "check_whispercpp_availability",
        "_resolve_session_stt_runtime",
        "STT_MODELS",
    )
    def _looks_like_server_main(mod: Any) -> bool:
        try:
            return all(hasattr(mod, attr) for attr in required_attrs)
        except Exception:
            return False

    for name in module_names:
        mod = sys.modules.get(name)
        if mod is not None and _looks_like_server_main(mod):
            return mod
    # Fallback: find already-loaded module ending in ".main" that exposes server symbols.
    for mod in list(sys.modules.values()):
        if mod is not None and _looks_like_server_main(mod):
            mod_name = str(getattr(mod, "__name__", "") or "")
            if mod_name.endswith(".main") or mod_name in {"main", "__main__", "__mp_main__"}:
                return mod
    for name in module_names:
        try:
            mod = import_module(name)
            if _looks_like_server_main(mod):
                return mod
        except Exception:
            continue
    return None


def _resolve_live_num_threads() -> int:
    override = os.getenv("LOCALSCRIBE_STT_LIVE_NUM_THREADS", "").strip()
    if override:
        try:
            n = int(override)
            if n > 0:
                return n
        except Exception:
            pass
    cores = os.cpu_count() or 2
    if cores <= 2:
        return 1
    if cores <= 4:
        return 2
    return min(4, max(2, cores - 1))


def _env_float(name: str, default: float, minimum: Optional[float] = None) -> float:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except Exception:
        return default
    if minimum is not None and value < minimum:
        return minimum
    return value


def _env_int(name: str, default: int, minimum: Optional[int] = None) -> int:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except Exception:
        return default
    if minimum is not None and value < minimum:
        return minimum
    return value


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name, "").strip().lower()
    if not raw:
        return default
    if raw in {"1", "true", "yes", "on"}:
        return True
    if raw in {"0", "false", "no", "off"}:
        return False
    return default


def _fallback_candidate_roots() -> list[str]:
    current_file_dir = os.path.dirname(os.path.abspath(__file__))
    enable_cwd_fallbacks = os.getenv("LOCALSCRIBE_ENABLE_CWD_FALLBACKS", "").strip().lower()
    managed_runtime_paths_present = any(
        os.getenv(key, "").strip()
        for key in (
            "LOCALSCRIBE_APP_DATA_DIR",
            "LOCALSCRIBE_MODELS_DIR",
            "LOCALSCRIBE_STT_SESSION_MODEL_PATH",
            "LOCALSCRIBE_STT_LIVE_MODEL_PATH",
            "LOCALSCRIBE_WHISPER_CLI_PATH",
        )
    )
    roots = [current_file_dir]
    if enable_cwd_fallbacks in {"1", "true", "yes", "on"} or not managed_runtime_paths_present:
        roots.insert(0, os.getcwd())
    walk = current_file_dir
    for _ in range(8):
        parent = os.path.dirname(walk)
        if not parent or parent == walk:
            break
        roots.append(parent)
        walk = parent
    # De-duplicate while preserving order.
    out: list[str] = []
    seen: set[str] = set()
    for r in roots:
        n = os.path.normpath(r)
        if n in seen:
            continue
        seen.add(n)
        out.append(n)
    return out


def _fallback_resolve_model_file(env_key: str, filename: str) -> Optional[str]:
    override = os.getenv(env_key, "").strip()
    if override:
        expanded = os.path.normpath(os.path.expandvars(os.path.expanduser(override)))
        if os.path.isfile(expanded):
            return expanded
        if os.path.isdir(expanded):
            candidate = os.path.join(expanded, filename)
            if os.path.isfile(candidate):
                return candidate

    candidates: list[str] = []
    for root in _fallback_candidate_roots():
        candidates.extend([
            os.path.join(root, "app", "models", filename),
            os.path.join(root, "models", filename),
            os.path.join(root, "app_data", "models", "whispercpp", filename),
            os.path.join(root, filename),
        ])
    for c in candidates:
        if os.path.isfile(c):
            return c
    return None


def _fallback_ensure_whispercpp_live_model(download_if_missing: bool = False) -> Optional[str]:
    _ = download_if_missing
    return _fallback_resolve_model_file("LOCALSCRIBE_STT_LIVE_MODEL_PATH", _FALLBACK_LIVE_MODEL_FILENAME)


def _fallback_ensure_whispercpp_session_model(download_if_missing: bool = False) -> Optional[str]:
    _ = download_if_missing
    return _fallback_resolve_model_file("LOCALSCRIBE_STT_SESSION_MODEL_PATH", _FALLBACK_SESSION_MODEL_FILENAME)


def _fallback_resolve_whisper_cli_binary_path() -> Optional[str]:
    env_path = os.getenv("LOCALSCRIBE_WHISPER_CLI_PATH", "").strip()
    if env_path and os.path.isfile(env_path):
        return env_path

    exe = "whisper-cli.exe" if sys.platform.startswith("win") else "whisper-cli"
    alt_exe = "main.exe" if sys.platform.startswith("win") else "main"
    platform_dirs: list[str] = []
    if sys.platform.startswith("win"):
        platform_dirs = ["win-x64"]
    elif sys.platform == "darwin":
        platform_dirs = ["mac-universal", "mac-arm64", "mac-x64"]
    else:
        platform_dirs = ["linux-x64", "linux-arm64"]

    for root in _fallback_candidate_roots():
        for plat in platform_dirs:
            c1 = os.path.join(root, "app", "bin", "whispercpp", plat, exe)
            c2 = os.path.join(root, "app", "bin", "whispercpp", plat, alt_exe)
            if os.path.isfile(c1):
                return c1
            if os.path.isfile(c2):
                return c2
    return None


def _fallback_normalize_stt_runtime(raw: str) -> str:
    value = (raw or "").strip().lower()
    if value in {"native", "whisper_cli", "whispercpp_cli"}:
        return "whisper_cli"
    if value in {"py", "pywhispercpp", "python"}:
        return "pywhispercpp"
    return "auto"


def _fallback_probe_pywhispercpp_import_error() -> Optional[str]:
    if sys.version_info < (3, 10):
        return f"python_runtime_unsupported:{sys.version.split()[0]}"
    try:
        from pywhispercpp.model import Model  # noqa: F401
        return None
    except Exception as e:
        return str(e)


def _fallback_resolve_session_stt_runtime() -> tuple[Optional[str], Optional[str], Optional[str]]:
    preferred = _fallback_normalize_stt_runtime(os.getenv("LOCALSCRIBE_STT_RUNTIME", "auto"))
    cli_path = _fallback_resolve_whisper_cli_binary_path()
    py_err = _fallback_probe_pywhispercpp_import_error()

    if preferred == "whisper_cli":
        if cli_path:
            return "whisper_cli", None, cli_path
        return None, "stt_whisper_cli_missing", None
    if preferred == "pywhispercpp":
        if py_err is None:
            return "pywhispercpp", None, None
        return None, f"whispercpp_import_failed:{py_err}", None

    if cli_path:
        return "whisper_cli", None, cli_path
    if py_err is None:
        return "pywhispercpp", None, None
    return None, f"whispercpp_import_failed:{py_err}", None


def _fallback_apply_whispercpp_backend_env(target: str) -> None:
    normalized = (target or "auto").strip().lower()
    if normalized not in {"auto", "gpu", "cpu"}:
        normalized = "auto"
    os.environ["LOCALSCRIBE_STT_BACKEND_TARGET"] = normalized
    if normalized == "cpu":
        os.environ["GGML_VK_DISABLE"] = "1"
    elif normalized == "gpu":
        os.environ["GGML_VK_DISABLE"] = "0"


def _fallback_check_whispercpp_availability() -> None:
    # Keep fallback lightweight; detailed status lives in server main when available.
    pass


def _fallback_parse_cli_args(raw: str) -> list[str]:
    if not raw:
        return []
    try:
        return [arg for arg in shlex.split(raw) if arg]
    except Exception:
        return []


def _fallback_whisper_cli_backend_arg_sets(target: str) -> list[list[str]]:
    normalized = (target or "auto").strip().lower()
    gpu_args = _fallback_parse_cli_args(os.getenv("LOCALSCRIBE_WHISPER_CLI_GPU_ARGS", ""))
    cpu_args = _fallback_parse_cli_args(os.getenv("LOCALSCRIBE_WHISPER_CLI_CPU_ARGS", "-ng"))
    if normalized == "gpu":
        return [gpu_args]
    if normalized == "cpu":
        return [cpu_args]
    return [gpu_args, cpu_args]


def _fallback_clean_whisper_cli_stdout(stdout: str) -> str:
    lines: list[str] = []
    for raw in (stdout or "").splitlines():
        line = raw.strip()
        if not line:
            continue
        line = re.sub(r"^\[[^\]]+\]\s*", "", line)
        lower = line.lower()
        if lower.startswith(("whisper", "system_info", "main:", "ggml", "loading model", "run command")):
            continue
        lines.append(line)
    return " ".join(lines).strip()


def _fallback_run_whisper_cli_transcribe_wav(wav_path: str, model_file: str, backend_target: str) -> tuple[str, str]:
    cli_path = _fallback_resolve_whisper_cli_binary_path()
    if not cli_path:
        raise RuntimeError("stt_whisper_cli_missing")

    language = (os.getenv("LOCALSCRIBE_WHISPER_CLI_LANGUAGE", "en").strip() or "en")
    timeout_s = int(os.getenv("LOCALSCRIBE_WHISPER_CLI_TIMEOUT_SECONDS", "600"))
    extra_args = _fallback_parse_cli_args(os.getenv("LOCALSCRIBE_WHISPER_CLI_EXTRA_ARGS", "-nfa").strip())
    backend_arg_sets = _fallback_whisper_cli_backend_arg_sets(backend_target)
    errors: list[str] = []

    for backend_args in backend_arg_sets:
        mode = "gpu" if "-ng" not in backend_args else "cpu"
        out_base = tempfile.NamedTemporaryFile(prefix="localscribe_live_cli_", delete=True).name
        txt_out = f"{out_base}.txt"
        cmd_variants = [
            [cli_path, "-m", model_file, "-f", wav_path, "-l", language, *extra_args, *backend_args, "-of", out_base, "-otxt"],
            [cli_path, "--model", model_file, "--file", wav_path, "--language", language, *extra_args, *backend_args, "--output-file", out_base, "--output-txt"],
            [cli_path, "-m", model_file, "-f", wav_path, "-l", language, *extra_args, *backend_args],
        ]
        for cmd in cmd_variants:
            try:
                proc = subprocess.run(
                    cmd,
                    capture_output=True,
                    text=True,
                    timeout=max(30, timeout_s),
                    check=False,
                    **_windows_hidden_process_kwargs(),
                )
                if os.path.isfile(txt_out):
                    try:
                        with open(txt_out, "r", encoding="utf-8", errors="ignore") as f:
                            text = (f.read() or "").strip()
                        if text:
                            return text, mode
                    finally:
                        try:
                            os.remove(txt_out)
                        except Exception:
                            pass
                parsed = _fallback_clean_whisper_cli_stdout(proc.stdout)
                if parsed:
                    return parsed, mode
                if proc.returncode == 0 and not parsed:
                    continue
                stderr_short = (proc.stderr or "").strip().replace("\n", " ")[:220]
                errors.append(f"mode={mode} rc={proc.returncode} stderr={stderr_short}")
            except Exception as e:
                errors.append(f"mode={mode} exec_error={e}")
    raise RuntimeError("stt_whisper_cli_failed: " + " | ".join(errors[:4]))


def _fallback_transcribe_float32_pcm_with_whisper_cli(pcm_float32: np.ndarray, model_file: str, backend_target: str) -> tuple[str, str]:
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as temp_file:
        wav_path = temp_file.name
    try:
        arr = np.asarray(pcm_float32, dtype=np.float32)
        pcm16 = np.clip(arr, -1.0, 1.0)
        pcm16 = (pcm16 * 32767.0).astype(np.int16)
        with wave.open(wav_path, "wb") as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(16000)
            wav_file.writeframes(pcm16.tobytes())
        return _fallback_run_whisper_cli_transcribe_wav(wav_path, model_file, backend_target)
    finally:
        try:
            os.remove(wav_path)
        except Exception:
            pass


def _resolve_default_hotwords_file() -> str:
    # Backend lives in packages/attachments/server/routes; phrasebooks live in app/src/data/phrasebooks.
    base = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", ".."))
    candidates = [
        os.path.join(base, "app", "src", "data", "phrasebooks", "clinical_mental_health_phrasebook_v1.txt"),
        os.path.join(base, "app", "src", "data", "phrasebooks", "clinical_mental_health_phrasebook.txt"),
    ]
    for path in candidates:
        if os.path.isfile(path):
            return path
    return ""


def _prepare_hotwords_file(path: str, profile: str = "core") -> tuple[str, int]:
    if not path or not os.path.isfile(path):
        return "", 0
    try:
        with open(path, "r", encoding="utf-8") as f:
            lines = [line.strip() for line in f]

        profile_norm = (profile or "core").strip().lower()
        if profile_norm not in {"core", "report"}:
            profile_norm = "core"

        priority_score = _env_float("LOCALSCRIBE_SHERPA_HOTWORDS_PRIORITY_SCORE", 7.0, minimum=0.0)
        acronym_score = _env_float("LOCALSCRIBE_SHERPA_HOTWORDS_ACRONYM_SCORE", 6.0, minimum=0.0)
        anchor_score = _env_float("LOCALSCRIBE_SHERPA_HOTWORDS_ANCHOR_SCORE", 5.5, minimum=0.0)
        max_terms = _env_int("LOCALSCRIBE_SHERPA_HOTWORDS_MAX_TERMS", 500, minimum=100)

        priority_terms = {
            # High-value clinical acronyms
            "CBT", "DBT", "ACT", "MI", "ERP", "TF-CBT", "MSE",
            "SI", "HI", "NSSI", "AVH", "MDD", "GAD", "PTSD", "ADHD", "OCD", "ASD", "SUD",
            # Common psych/neuropsych tests
            "WAIS", "WAIS-IV", "WAIS-V", "WAIS-5", "WISC", "WISC-V", "WPPSI", "D-KEFS", "NEPSY", "NEPSY-II",
            "WMS", "WMS-IV", "RBANS", "RAVLT", "CVLT", "TOMM", "MMPI", "MMPI-2", "MMPI-2-RF", "PAI",
            "MCMI", "BASC", "BASC-3", "BRIEF", "BRIEF-2", "ADOS", "ADOS-2", "ADI-R", "SRS", "SRS-2", "CARS", "CARS-2",
            "PHQ-9", "GAD-7", "PCL-5", "Y-BOCS", "MDQ", "ASRS",
            # School psych operational acronyms
            "IEP", "MTSS", "RTI", "FBA", "BIP",
        }
        ambiguous_short_acronyms = {
            "ED", "ER", "TX", "DX", "HX", "RX", "SX", "PT", "CLT",
            "PCP", "HPI", "ADLS", "FU",
        }
        banned_hotword_phrases = {
            "ed tx",
        }

        anchor_single_tokens = {
            "therapy", "treatment", "intervention", "cognitive", "behavioral", "behavioural",
            "behavior", "behaviour", "dialectical", "acceptance", "commitment",
            "exposure", "response", "prevention",
            # High-frequency single-word chart language
            "session", "progress", "assessment", "plan", "goals", "objective", "followup",
            "follow-up", "patient", "client", "caregiver", "family", "school", "work",
            "reviewed", "discussed", "assessed", "reports", "reported", "endorses", "denies", "noted",
            "observed", "presents", "appears", "stable", "improved", "worsening",
            "symptoms", "history", "diagnosis", "diagnoses", "medication", "medications",
            "adherence", "dosage", "side", "effects", "sleep", "appetite", "energy",
            "concentration", "attention", "memory", "insight", "judgment", "orientation", "oriented", "x3",
            "mood", "affect", "speech", "thought", "content", "process", "perception",
            "anxiety", "depression", "trauma", "psychosis", "bipolar", "insomnia",
            "suicidal", "homicidal", "ideation", "intent", "means", "attempt", "safety",
            "crisis", "risk", "protective", "factors", "grounding", "mindfulness", "coping",
            "reframing", "validation", "psychoeducation", "regulation", "prevention",
            # Additional clinical descriptors and process verbs
            "stress", "burnout", "resilience", "boundaries", "selfcare", "self-care", "codependency",
            "dysmorphia", "dependence", "despondent", "euphoric", "apathetic", "dysthymic",
            "perseverative", "disorganized", "withdrawn", "cooperative", "guarded",
            "agitated", "lethargic", "hyperactive", "pressured", "coherent", "slurred",
            "monotone", "articulate", "circumlocutory", "alert", "confused", "distractible",
            "limited", "intact", "impaired", "poor", "fair", "good",
            "addressed", "identified", "explored", "processed", "challenged",
            "collaborated", "reflected", "validated", "monitored", "redirected",
            "increased", "decreased",
        }

        phonetic_map: dict[str, str] = {
            "A": "ay",
            "B": "bee",
            "C": "see",
            "D": "dee",
            "E": "ee",
            "F": "ef",
            "G": "gee",
            "H": "aitch",
            "I": "eye",
            "J": "jay",
            "K": "kay",
            "L": "el",
            "M": "em",
            "N": "en",
            "O": "oh",
            "P": "pee",
            "Q": "cue",
            "R": "ar",
            "S": "ess",
            "T": "tee",
            "U": "you",
            "V": "vee",
            "W": "double you",
            "X": "ex",
            "Y": "why",
            "Z": "zee",
        }

        def _acronym_letters(term_raw: str) -> str:
            term = (term_raw or "").strip().upper()
            if not term:
                return ""
            if not re.fullmatch(r"[A-Z0-9/_-]{2,18}", term):
                return ""
            letters = re.sub(r"[^A-Z]", "", term)
            if len(letters) < 2 or len(letters) > 8:
                return ""
            # Ignore terms dominated by separators/digits.
            if (len(letters) / max(1, len(term))) < 0.5:
                return ""
            return letters

        def _is_acronym_like(term: str) -> bool:
            t = (term or "").strip().upper()
            letters_only = re.sub(r"[^A-Z]", "", t)
            return bool(re.fullmatch(r"[A-Z0-9/_-]{2,18}", t) and 2 <= len(letters_only) <= 8)

        def _is_report_only_section(section: str) -> bool:
            s = (section or "").lower()
            return (
                "school psych" in s
                or "neuropsych" in s
                or "common test names" in s
            )

        def _bucket_for(section: str, term: str) -> str:
            s = (section or "").lower()
            if "medication" in s:
                return "medications"
            if "diagnose" in s or "interventions" in s:
                return "interventions_diagnoses"
            if "risk and safety" in s:
                return "acronym_safety_test"
            if _is_report_only_section(s):
                return "acronym_safety_test"
            if _is_acronym_like(term):
                return "acronym_safety_test"
            return "general"

        def _score_for(term: str, section: str, variant: str) -> int:
            t = (term or "").strip()
            if not t:
                return -9999
            t_upper = t.upper()
            t_lower = t.lower()
            token_count = len(re.findall(r"[A-Za-z0-9]+", t))
            score = 0
            if t_upper in priority_terms:
                score += 100
            if (section or "").lower().startswith("core terms"):
                score += 60
            if (section or "").lower().startswith("high-frequency single-word anchors"):
                score += 55
            if _is_acronym_like(t):
                score += 40
            if t_upper in ambiguous_short_acronyms:
                score -= 120
            if t_lower in anchor_single_tokens:
                score += 20
            if token_count == 2:
                score += 10
            if token_count > 3:
                score -= 15
            if "risk and safety" in (section or "").lower():
                score += 20
            if variant in {"spaced_letters", "phonetic_spaced", "phonetic_fused"}:
                score -= 8
            return score

        records: list[dict[str, Any]] = []
        section = ""
        order_idx = 0
        for line in lines:
            if not line:
                continue
            if line.startswith("##"):
                section = line[2:].strip().lower()
                continue
            if line.startswith("#"):
                continue
            if profile_norm != "report" and _is_report_only_section(section):
                continue

            records.append({
                "term": line,
                "section": section,
                "variant": "base",
                "order": order_idx,
            })
            order_idx += 1

            acronym_letters = _acronym_letters(line)
            if acronym_letters:
                if acronym_letters in ambiguous_short_acronyms:
                    # Keep base term, but avoid aggressive acronym/phonetic expansions.
                    continue
                # Expand acronym-like terms into variants commonly seen in ASR hypotheses.
                term_upper = line.strip().upper()
                records.append({"term": term_upper, "section": section, "variant": "upper", "order": order_idx})
                order_idx += 1
                if acronym_letters != term_upper:
                    records.append({"term": acronym_letters, "section": section, "variant": "letters_only", "order": order_idx})
                    order_idx += 1
                records.append({
                    "term": " ".join(list(acronym_letters.lower())),
                    "section": section,
                    "variant": "spaced_letters",
                    "order": order_idx,
                })
                order_idx += 1
                phonetic = " ".join(phonetic_map.get(ch, ch.lower()) for ch in acronym_letters)
                if phonetic:
                    records.append({
                        "term": phonetic,
                        "section": section,
                        "variant": "phonetic_spaced",
                        "order": order_idx,
                    })
                    order_idx += 1
                    records.append({
                        "term": phonetic.replace(" ", ""),
                        "section": section,
                        "variant": "phonetic_fused",
                        "order": order_idx,
                    })
                    order_idx += 1

        if not records:
            return "", 0

        # Deduplicate case-insensitively while preserving the highest score variant.
        best_by_key: dict[str, dict[str, Any]] = {}
        for rec in records:
            term = str(rec["term"]).strip()
            key = term.lower()
            if not term or key in {"##"}:
                continue
            if key in banned_hotword_phrases:
                continue
            score = _score_for(term, str(rec.get("section", "")), str(rec.get("variant", "")))
            bucket = _bucket_for(str(rec.get("section", "")), term)
            enriched = {
                "term": term,
                "score": score,
                "bucket": bucket,
                "order": int(rec.get("order", 0)),
            }
            existing = best_by_key.get(key)
            if existing is None:
                best_by_key[key] = enriched
                continue
            if enriched["score"] > existing["score"] or (
                enriched["score"] == existing["score"] and enriched["order"] < existing["order"]
            ):
                best_by_key[key] = enriched

        candidates = list(best_by_key.values())
        if not candidates:
            return "", 0

        # Quota-based selection for stable global behavior.
        quota_order = ["acronym_safety_test", "interventions_diagnoses", "medications", "general"]
        quota_pct = {
            "acronym_safety_test": 0.40,
            "interventions_diagnoses": 0.30,
            "medications": 0.20,
            "general": 0.10,
        }
        quotas = {k: int(max_terms * quota_pct[k]) for k in quota_order}
        remainder = max_terms - sum(quotas.values())
        for key in quota_order:
            if remainder <= 0:
                break
            quotas[key] += 1
            remainder -= 1

        grouped: dict[str, list[dict[str, Any]]] = {k: [] for k in quota_order}
        for item in candidates:
            grouped.setdefault(item["bucket"], []).append(item)

        for key in grouped:
            grouped[key].sort(key=lambda x: (-int(x["score"]), int(x["order"]), len(str(x["term"]))))

        selected: list[dict[str, Any]] = []
        selected_keys: set[str] = set()
        for bucket in quota_order:
            for item in grouped.get(bucket, [])[:quotas.get(bucket, 0)]:
                key = str(item["term"]).lower()
                if key in selected_keys:
                    continue
                selected.append(item)
                selected_keys.add(key)

        if len(selected) < max_terms:
            leftovers = sorted(
                [item for item in candidates if str(item["term"]).lower() not in selected_keys],
                key=lambda x: (-int(x["score"]), int(x["order"]), len(str(x["term"]))),
            )
            for item in leftovers:
                if len(selected) >= max_terms:
                    break
                selected.append(item)
                selected_keys.add(str(item["term"]).lower())

        selected.sort(key=lambda x: int(x["order"]))
        selected_terms = [str(item["term"]) for item in selected]
        bucket_counts = {
            bucket: sum(1 for item in selected if item.get("bucket") == bucket)
            for bucket in quota_order
        }

        if len(selected_terms) < len(candidates):
            logger.info(
                "WS sherpa: hotwords trimmed %s -> %s terms (max=%s, profile=%s, bucket_counts=%s)",
                len(candidates),
                len(selected_terms),
                max_terms,
                profile_norm,
                bucket_counts,
            )
        else:
            logger.info(
                "WS sherpa: hotwords selected terms=%s (profile=%s, bucket_counts=%s)",
                len(selected_terms),
                profile_norm,
                bucket_counts,
            )

        def _line_with_score(term: str) -> str:
            t = term.strip()
            if not t:
                return t
            t_upper = t.upper()
            if t_upper in priority_terms:
                return f"{t} :{priority_score}"
            if t_upper in ambiguous_short_acronyms:
                return t
            if _is_acronym_like(t):
                return f"{t} :{acronym_score}"
            if t.lower() in anchor_single_tokens:
                return f"{t} :{anchor_score}"
            return t

        fd, out_path = tempfile.mkstemp(prefix="localscribe_hotwords_", suffix=".txt")
        with os.fdopen(fd, "w", encoding="utf-8") as out:
            out.write("\n".join(_line_with_score(t) for t in selected_terms))
            out.write("\n")
        return out_path, len(selected_terms)
    except Exception as e:
        logger.warning("WS sherpa: Failed to prepare hotwords file %s (%s)", path, e)
        return "", 0


def _get_sherpa_model_files() -> tuple[dict[str, str], Optional[Any]]:
    server_main = _get_server_main_module()
    if server_main is None:
        raise RuntimeError("Unable to resolve server main module for Sherpa model config")

    check_fn = getattr(server_main, "check_sherpa_live_availability", None)
    if callable(check_fn):
        try:
            check_fn()
        except Exception as e:
            logger.warning(f"WS sherpa: check_sherpa_live_availability failed: {e}")

    stt_models = getattr(server_main, "STT_MODELS", {})
    sherpa_cfg = stt_models.get("sherpa", {}) if isinstance(stt_models, dict) else {}
    model_files = sherpa_cfg.get("model_files", {}) if isinstance(sherpa_cfg, dict) else {}
    if not isinstance(model_files, dict):
        model_files = {}

    required = ("tokens", "encoder", "decoder", "joiner")
    missing = [k for k in required if not model_files.get(k) or not os.path.isfile(model_files.get(k))]
    if missing:
        raise RuntimeError(f"Sherpa model files missing: {missing}")

    warmed = None
    try:
        warmed = getattr(server_main, "WARMED_MODELS", {}).get("sherpa")
    except Exception:
        warmed = None
    return {k: str(model_files[k]) for k in required}, warmed


def _get_sherpa_punctuation_model_files() -> dict[str, str]:
    server_main = _get_server_main_module()
    if server_main is None:
        raise RuntimeError("Unable to resolve server main module for Sherpa punctuation config")

    check_fn = getattr(server_main, "check_sherpa_live_availability", None)
    if callable(check_fn):
        try:
            check_fn()
        except Exception as e:
            logger.warning(f"WS sherpa: punctuation availability refresh failed: {e}")

    stt_models = getattr(server_main, "STT_MODELS", {})
    sherpa_cfg = stt_models.get("sherpa", {}) if isinstance(stt_models, dict) else {}
    punct_files = sherpa_cfg.get("punct_model_files", {}) if isinstance(sherpa_cfg, dict) else {}
    punct_available = bool(sherpa_cfg.get("punct_available")) if isinstance(sherpa_cfg, dict) else False
    if not isinstance(punct_files, dict):
        punct_files = {}

    required = ("cnn_bilstm", "bpe_vocab")
    missing = [k for k in required if not punct_files.get(k) or not os.path.isfile(punct_files.get(k))]
    if missing or not punct_available:
        raise RuntimeError(f"Sherpa punctuation files missing: {missing or required}")

    return {k: str(punct_files[k]) for k in required}


def _sherpa_extract_text(result: Any) -> str:
    if result is None:
        return ""
    if isinstance(result, str):
        return result.strip()
    if isinstance(result, dict):
        return str(result.get("text") or "").strip()
    text = getattr(result, "text", None)
    if isinstance(text, str):
        return text.strip()
    if isinstance(result, bytes):
        try:
            return result.decode("utf-8", errors="ignore").strip()
        except Exception:
            return ""
    return str(result).strip()


def _sherpa_create_recognizer(
    model_files: dict[str, str],
    num_threads: int,
    hotwords_profile: str = "core",
) -> tuple[Any, dict[str, Any]]:
    try:
        import sherpa_onnx  # type: ignore
    except Exception as e:
        raise RuntimeError(f"sherpa_onnx_import_failed: {e}") from e

    errors: list[str] = []
    rule1_min_trailing_silence = _env_float(
        "LOCALSCRIBE_SHERPA_RULE1_MIN_TRAILING_SILENCE",
        2.4,
        minimum=0.0,
    )
    rule2_min_trailing_silence = _env_float(
        "LOCALSCRIBE_SHERPA_RULE2_MIN_TRAILING_SILENCE",
        1.25,
        minimum=0.0,
    )
    rule3_min_utterance_length = _env_float(
        "LOCALSCRIBE_SHERPA_RULE3_MIN_UTTERANCE_LENGTH",
        18.0,
        minimum=1.0,
    )
    hotwords_enabled = os.getenv("LOCALSCRIBE_SHERPA_ENABLE_HOTWORDS", "1").strip().lower() not in {"0", "false", "no", "off"}
    hotwords_file_raw = os.getenv("LOCALSCRIBE_SHERPA_HOTWORDS_FILE", "").strip() or _resolve_default_hotwords_file()
    hotwords_file, hotwords_count = _prepare_hotwords_file(hotwords_file_raw, profile=hotwords_profile)
    hotwords_score = _env_float("LOCALSCRIBE_SHERPA_HOTWORDS_SCORE", 5.0, minimum=0.0)
    max_active_paths = _env_int("LOCALSCRIBE_SHERPA_MAX_ACTIVE_PATHS", 20, minimum=1)
    decoding_method = os.getenv("LOCALSCRIBE_SHERPA_DECODING_METHOD", "").strip().lower()
    if decoding_method not in {"greedy_search", "modified_beam_search"}:
        decoding_method = "modified_beam_search" if (hotwords_enabled and hotwords_file and os.path.isfile(hotwords_file)) else "greedy_search"
    common = {
        "tokens": model_files["tokens"],
        "encoder": model_files["encoder"],
        "decoder": model_files["decoder"],
        "joiner": model_files["joiner"],
        "num_threads": int(num_threads),
        "sample_rate": 16000,
        "feature_dim": 80,
        "decoding_method": decoding_method,
        "provider": "cpu",
    }
    if decoding_method == "modified_beam_search":
        common["max_active_paths"] = int(max_active_paths)
    if hotwords_enabled and hotwords_file and os.path.isfile(hotwords_file):
        common["hotwords_file"] = hotwords_file
        common["hotwords_score"] = float(hotwords_score)
        # Zipformer English models are BPE-based; provide tokenizer hints for hotwords parsing.
        common["modeling_unit"] = "bpe"
        common["bpe_vocab"] = model_files["tokens"]
    elif hotwords_enabled and hotwords_file_raw:
        logger.warning("WS sherpa: Hotwords file not found or empty after cleanup: %s", hotwords_file_raw)

    endpoint_cfg = {
        "rule1_min_trailing_silence": float(rule1_min_trailing_silence),
        "rule2_min_trailing_silence": float(rule2_min_trailing_silence),
        "rule3_min_utterance_length": float(rule3_min_utterance_length),
    }

    recog_cls = getattr(sherpa_onnx, "OnlineRecognizer", None)
    if recog_cls is None:
        raise RuntimeError("sherpa_onnx.OnlineRecognizer not found")

    from_builder = getattr(recog_cls, "from_transducer", None)
    if callable(from_builder):
        candidate_kwargs = [
            {
                **common,
                "enable_endpoint_detection": True,
                **endpoint_cfg,
            },
            {
                "tokens": common["tokens"],
                "encoder_filename": common["encoder"],
                "decoder_filename": common["decoder"],
                "joiner_filename": common["joiner"],
                "num_threads": common["num_threads"],
                "sample_rate": common["sample_rate"],
                "feature_dim": common["feature_dim"],
                "decoding_method": common["decoding_method"],
                "provider": common["provider"],
                "enable_endpoint_detection": True,
                **endpoint_cfg,
            },
            {
                **common,
                "enable_endpoint": True,
                **endpoint_cfg,
            },
            {
                "tokens": common["tokens"],
                "encoder": common["encoder"],
                "decoder": common["decoder"],
                "joiner": common["joiner"],
                "num_threads": common["num_threads"],
                "sample_rate": common["sample_rate"],
                "feature_dim": common["feature_dim"],
                "decoding_method": common["decoding_method"],
                "provider": common["provider"],
            },
        ]
        for kwargs in candidate_kwargs:
            try:
                recognizer = from_builder(**kwargs)
                meta = {
                    "decoding_method": common["decoding_method"],
                    "max_active_paths": common.get("max_active_paths"),
                    "hotwords_requested": bool(hotwords_enabled and hotwords_file_raw),
                    "hotwords_active": bool(common.get("hotwords_file")),
                    "hotwords_file": hotwords_file_raw if common.get("hotwords_file") else None,
                    "hotwords_terms_count": hotwords_count if common.get("hotwords_file") else 0,
                    "hotwords_score": common.get("hotwords_score"),
                    "hotwords_profile": hotwords_profile,
                    "rule1_min_trailing_silence": endpoint_cfg["rule1_min_trailing_silence"],
                    "rule2_min_trailing_silence": endpoint_cfg["rule2_min_trailing_silence"],
                    "rule3_min_utterance_length": endpoint_cfg["rule3_min_utterance_length"],
                }
                if meta["hotwords_requested"] and not meta["hotwords_active"]:
                    logger.warning("WS sherpa: Hotwords requested but not active in recognizer config")
                logger.info(
                    "WS sherpa: recognizer endpoint config (%s)",
                    meta,
                )
                return recognizer, meta
            except Exception as e:
                errors.append(f"from_transducer({sorted(kwargs.keys())}): {e}")

    base_common = dict(common)
    common_variants = [dict(base_common)]
    optional_keys = {"hotwords_file", "hotwords_score", "modeling_unit", "bpe_vocab", "max_active_paths"}
    if any(k in base_common for k in optional_keys):
        trimmed = {k: v for k, v in base_common.items() if k not in optional_keys}
        common_variants.append(trimmed)

    for common_variant in common_variants:
        candidate_kwargs = [
            {
                **common_variant,
                "enable_endpoint_detection": True,
                **endpoint_cfg,
            },
            {
                "tokens": common_variant["tokens"],
                "encoder_filename": common_variant["encoder"],
                "decoder_filename": common_variant["decoder"],
                "joiner_filename": common_variant["joiner"],
                "num_threads": common_variant["num_threads"],
                "sample_rate": common_variant["sample_rate"],
                "feature_dim": common_variant["feature_dim"],
                "decoding_method": common_variant["decoding_method"],
                "provider": common_variant["provider"],
                "enable_endpoint_detection": True,
                **endpoint_cfg,
            },
            {
                **common_variant,
                "enable_endpoint": True,
                **endpoint_cfg,
            },
        ]
        for kwargs in candidate_kwargs:
            try:
                recognizer = recog_cls(**kwargs)
                meta = {
                    "decoding_method": common_variant["decoding_method"],
                    "max_active_paths": common_variant.get("max_active_paths"),
                    "hotwords_requested": bool(hotwords_enabled and hotwords_file_raw),
                    "hotwords_active": bool(common_variant.get("hotwords_file")),
                    "hotwords_file": hotwords_file_raw if common_variant.get("hotwords_file") else None,
                    "hotwords_terms_count": hotwords_count if common_variant.get("hotwords_file") else 0,
                    "hotwords_score": common_variant.get("hotwords_score"),
                    "hotwords_profile": hotwords_profile,
                    "rule1_min_trailing_silence": endpoint_cfg["rule1_min_trailing_silence"],
                    "rule2_min_trailing_silence": endpoint_cfg["rule2_min_trailing_silence"],
                    "rule3_min_utterance_length": endpoint_cfg["rule3_min_utterance_length"],
                }
                if meta["hotwords_requested"] and not meta["hotwords_active"]:
                    logger.warning("WS sherpa: Hotwords requested but not active in recognizer config")
                logger.info(
                    "WS sherpa: recognizer config (%s)",
                    meta,
                )
                return recognizer, meta
            except Exception as e:
                errors.append(f"OnlineRecognizer({sorted(kwargs.keys())}): {e}")

    raise RuntimeError("Unable to initialize Sherpa recognizer. Attempts: " + " | ".join(errors))


def _sherpa_create_punctuator(model_files: dict[str, str], num_threads: int) -> Any:
    try:
        import sherpa_onnx  # type: ignore
    except Exception as e:
        raise RuntimeError(f"sherpa_onnx_import_failed_for_punctuation: {e}") from e

    errors: list[str] = []
    model_cfg_cls = getattr(sherpa_onnx, "OnlinePunctuationModelConfig", None)
    cfg_cls = getattr(sherpa_onnx, "OnlinePunctuationConfig", None)
    punct_cls = getattr(sherpa_onnx, "OnlinePunctuation", None)
    if model_cfg_cls is None or cfg_cls is None or punct_cls is None:
        raise RuntimeError("sherpa_onnx online punctuation classes not found")

    try:
        model_cfg = model_cfg_cls(
            cnn_bilstm=model_files["cnn_bilstm"],
            bpe_vocab=model_files["bpe_vocab"],
            num_threads=int(num_threads),
            provider="cpu",
        )
        cfg = cfg_cls(model_config=model_cfg)
        return punct_cls(config=cfg)
    except Exception as e:
        errors.append(f"OnlinePunctuation(model_config=...): {e}")

    try:
        model_cfg = model_cfg_cls(
            model_files["cnn_bilstm"],
            model_files["bpe_vocab"],
            int(num_threads),
            False,
            "cpu",
        )
        cfg = cfg_cls(model_cfg)
        return punct_cls(cfg)
    except Exception as e:
        errors.append(f"OnlinePunctuation(positional): {e}")

    raise RuntimeError("Unable to initialize Sherpa punctuator. Attempts: " + " | ".join(errors))


def _sherpa_apply_punctuation(text: str, punctuator: Any, enabled: bool) -> str:
    if not enabled or not punctuator or not text:
        return text
    raw = re.sub(r"\s+", " ", str(text)).strip()
    if not raw:
        return text

    # Some Sherpa builds expose different punctuation APIs.
    methods = (
        "add_punctuation_with_case",
        "add_punctuation",
        "punctuate",
    )

    letters = re.findall(r"[A-Za-z]", raw)
    upper_ratio = 0.0
    if letters:
        upper_count = sum(1 for ch in letters if ch == ch.upper())
        upper_ratio = upper_count / len(letters)
    candidates = [raw]
    if upper_ratio >= 0.8:
        candidates.append(raw.lower())

    def _result_to_text(value: Any) -> str:
        if isinstance(value, str):
            return value.strip()
        if isinstance(value, dict):
            for key in ("text", "result"):
                v = value.get(key)
                if isinstance(v, str) and v.strip():
                    return v.strip()
            return ""
        if isinstance(value, (list, tuple)):
            for item in value:
                item_text = _result_to_text(item)
                if item_text:
                    return item_text
            return ""
        attr_text = getattr(value, "text", None)
        if isinstance(attr_text, str):
            return attr_text.strip()
        return ""

    last_err: Optional[Exception] = None
    for idx, candidate in enumerate(candidates):
        has_fallback_candidate = idx < (len(candidates) - 1)
        for method in methods:
            fn = getattr(punctuator, method, None)
            if not callable(fn):
                continue
            try:
                out = _result_to_text(fn(candidate))
                if not out:
                    continue
                out = re.sub(r"\s+", " ", out).strip()
                punct_count = len(re.findall(r"[.,!?;:]", out))
                changed = out != candidate
                if not changed and punct_count == 0 and has_fallback_candidate:
                    # Common with all-caps/live output: first pass can noop.
                    # Try fallback candidate (usually lowercased) before returning.
                    logger.info(
                        "WS sherpa: punctuation_retry method=%s in_len=%s (unchanged, trying fallback)",
                        method,
                        len(candidate),
                    )
                    continue
                logger.info(
                    "WS sherpa: punctuation_result method=%s in_len=%s out_len=%s punct_count=%s changed=%s",
                    method,
                    len(raw),
                    len(out),
                    punct_count,
                    out != raw,
                )
                return out
            except Exception as e:
                last_err = e

    if last_err is not None:
        logger.warning(f"WS sherpa: punctuation failed, using raw text ({last_err})")
    else:
        logger.info(
            "WS sherpa: punctuation_noop in_len=%s (no supported method or unchanged output)",
            len(raw),
        )
    return raw


def _sherpa_accept_waveform(stream: Any, sample_rate: int, samples: np.ndarray) -> None:
    try:
        stream.accept_waveform(sample_rate, samples)
        return
    except TypeError:
        pass
    stream.accept_waveform(samples, sample_rate)


def _sherpa_decode_pending(recognizer: Any, stream: Any) -> None:
    for _ in range(2048):
        try:
            ready = recognizer.is_ready(stream)
        except TypeError:
            ready = recognizer.is_ready(stream=stream)
        if not ready:
            return
        try:
            recognizer.decode_stream(stream)
        except TypeError:
            recognizer.decode_stream(stream=stream)
        except Exception:
            # Some builds expose only batch decode.
            recognizer.decode_streams([stream])


def _sherpa_get_result_text(recognizer: Any, stream: Any) -> str:
    result = None
    try:
        result = recognizer.get_result(stream)
    except TypeError:
        result = recognizer.get_result(stream=stream)
    return _sherpa_extract_text(result)


def _sherpa_is_endpoint(recognizer: Any, stream: Any) -> bool:
    try:
        return bool(recognizer.is_endpoint(stream))
    except TypeError:
        return bool(recognizer.is_endpoint(stream=stream))
    except Exception:
        return False


def _sherpa_mark_input_finished(stream: Any) -> None:
    fn = getattr(stream, "input_finished", None)
    if callable(fn):
        try:
            fn()
            return
        except Exception:
            pass
    fn = getattr(stream, "set_finished", None)
    if callable(fn):
        try:
            fn()
        except Exception:
            pass


def _sherpa_reset_or_recreate_stream(recognizer: Any, stream: Any) -> Any:
    try:
        recognizer.reset(stream)
        return stream
    except TypeError:
        try:
            recognizer.reset(stream=stream)
            return stream
        except Exception:
            pass
    except Exception:
        pass

    stream_reset = getattr(stream, "reset", None)
    if callable(stream_reset):
        try:
            stream_reset()
            return stream
        except Exception:
            pass

    return recognizer.create_stream()


def _sherpa_finalize_stream(recognizer: Any, stream: Any) -> tuple[str, Any]:
    _sherpa_mark_input_finished(stream)
    _sherpa_decode_pending(recognizer, stream)
    text = _sherpa_get_result_text(recognizer, stream)
    stream = _sherpa_reset_or_recreate_stream(recognizer, stream)
    return text, stream


async def _stt_live_sherpa(ws: WebSocket, live_engine: str) -> None:
    sample_rate = 16000
    log_audio_frame_progress = _env_bool("LOCALSCRIBE_SHERPA_LOG_AUDIO_FRAMES", False)
    requested_profile = ""
    try:
        requested_profile = str(ws.query_params.get("hotwordsProfile", "")).strip().lower()
    except Exception:
        requested_profile = ""
    hotwords_profile = requested_profile if requested_profile in {"core", "report"} else "core"
    recognizer = None
    stream = None
    punctuator = None
    punct_enabled = False
    recognizer_meta: dict[str, Any] = {
        "decoding_method": None,
        "max_active_paths": None,
        "hotwords_requested": None,
        "hotwords_active": None,
        "hotwords_file": None,
        "hotwords_terms_count": 0,
        "hotwords_score": None,
        "hotwords_profile": hotwords_profile,
    }
    try:
        model_files, warmed = _get_sherpa_model_files()
        if warmed is not None:
            recognizer = warmed
            logger.info("WS sherpa: Using warmed recognizer from main")
            recognizer_meta.update({
                "source": "warmed",
            })
        else:
            num_threads = _resolve_live_num_threads()
            recognizer, recognizer_meta = _sherpa_create_recognizer(
                model_files,
                num_threads=num_threads,
                hotwords_profile=hotwords_profile,
            )
            logger.info(f"WS sherpa: Recognizer initialized (threads={num_threads}, model={model_files})")

        stream = recognizer.create_stream()
        if stream is None:
            raise RuntimeError("Failed to create Sherpa online stream")
    except Exception as e:
        logger.error(f"WS sherpa: init failed: {e}")
        try:
            await ws.send_text(json.dumps({"type": "error", "detail": str(e)}))
        except Exception:
            pass
        await ws.close()
        return

    last_partial = ""
    last_final = ""
    segment_id = 0
    frame_count = 0
    last_final_sent_at_ms: Optional[int] = None
    pending_fragment_text: str = ""
    salvage_short_tokens: set[str] = {
        # Common short clinical acronyms we should preserve.
        "SI", "HI", "MI", "ED", "ER",
        # School/report style grades if user dictates isolated letters.
        "A", "B", "C", "D", "F",
    }
    salvage_short_acronyms: set[str] = {
        "CBT", "DBT", "ACT", "ERP", "MSE", "ADHD", "OCD", "GAD", "MDD", "PTSD", "ASD", "SUD",
        "AVH", "NSSI", "IEP", "MTSS", "RTI", "FBA", "BIP",
        "WAIS", "WISC", "WPPSI", "NEPSY", "WMS", "RBANS", "RAVLT", "CVLT", "TOMM",
        "MMPI", "PAI", "MCMI", "BASC", "BRIEF", "ADOS", "ADIR", "SRS", "CARS", "ASRS", "MDQ",
    }
    common_short_words: set[str] = {
        "a", "i", "an", "to", "of", "in", "on", "at", "be", "we", "he", "it", "is", "or", "if",
        "do", "go", "no", "so", "by", "my", "me", "us", "up", "as",
    }

    def _is_alpha(ch: str) -> bool:
        return bool(ch) and ch.isalpha()

    def _edge_token_lengths(prev_text: str, curr_text: str) -> tuple[int, int]:
        prev = (prev_text or "").strip()
        curr = (curr_text or "").strip()
        prev_match = re.search(r"([A-Za-z]+)$", prev)
        curr_match = re.search(r"^([A-Za-z]+)", curr)
        prev_len = len(prev_match.group(1)) if prev_match else 0
        curr_len = len(curr_match.group(1)) if curr_match else 0
        return prev_len, curr_len

    def _log_boundary(prev_text: str, curr_text: str, reason: str, seg_id: int, since_last_ms: Optional[int]) -> None:
        prev = (prev_text or "").strip()
        curr = (curr_text or "").strip()
        prev_tail = prev[-8:] if prev else ""
        curr_head = curr[:8] if curr else ""
        prev_end = prev[-1] if prev else ""
        curr_start = curr[0] if curr else ""
        prev_ends_alpha = _is_alpha(prev_end)
        curr_starts_alpha = _is_alpha(curr_start)
        prev_edge_token_len, curr_edge_token_len = _edge_token_lengths(prev, curr)
        likely_mid_word_boundary = (
            prev_ends_alpha
            and curr_starts_alpha
            and (
                prev_edge_token_len <= 2
                or curr_edge_token_len <= 2
            )
        )
        logger.info(
            "WS sherpa: FINAL_BOUNDARY seg=%s reason=%s prev_len=%s curr_len=%s prev_tail=%r curr_head=%r prev_ends_alpha=%s curr_starts_alpha=%s prev_edge_token_len=%s curr_edge_token_len=%s likely_mid_word_boundary=%s since_last_ms=%s",
            seg_id,
            reason,
            len(prev),
            len(curr),
            prev_tail,
            curr_head,
            prev_ends_alpha,
            curr_starts_alpha,
            prev_edge_token_len,
            curr_edge_token_len,
            likely_mid_word_boundary,
            since_last_ms,
        )

    async def _send_final(final_text: str, reason: str) -> bool:
        nonlocal segment_id, last_final, last_final_sent_at_ms
        nonlocal pending_fragment_text
        text = (final_text or "").strip()
        now_ms = int(time.time() * 1000)

        token_only = re.sub(r"[^A-Za-z]", "", text).upper()
        token_lower = re.sub(r"[^A-Za-z]", "", text).lower()
        is_tiny_endpoint_token = reason == "endpoint" and bool(re.fullmatch(r"[A-Za-z]{1,2}", text))
        if is_tiny_endpoint_token and token_lower in common_short_words:
            is_tiny_endpoint_token = False

        # Buffer suspicious tiny endpoint tokens (e.g., "T", "Ph") so they don't pollute committed text.
        if is_tiny_endpoint_token:
            combined = f"{pending_fragment_text}{token_only}".upper()
            # Keep only the trailing few letters to avoid unbounded noise accumulation.
            pending_fragment_text = combined[-6:]
            logger.info(
                "WS sherpa: Pending tiny endpoint fragment buffered: %r -> %r",
                text,
                pending_fragment_text,
            )
            return False

        if not text:
            # On flush/disconnect with no new text, only emit buffered fragment if it's a known short token/acronym.
            if pending_fragment_text:
                carry = pending_fragment_text
                pending_fragment_text = ""
                if carry in salvage_short_tokens or carry in salvage_short_acronyms:
                    text = carry
                else:
                    logger.info("WS sherpa: Dropping pending fragment noise at %s: %r", reason, carry)
                    return False
            else:
                return False

        # Merge buffered short fragments only when they form known tokens/acronyms; otherwise drop as noise.
        if pending_fragment_text:
            carry = pending_fragment_text
            pending_fragment_text = ""
            if carry in salvage_short_tokens or carry in salvage_short_acronyms:
                text = f"{carry} {text}".strip()
                logger.info("WS sherpa: Merged pending fragment into final: %r", carry)
            else:
                logger.info("WS sherpa: Dropping pending fragment noise before final: %r", carry)

        if not text:
            return False

        if text == last_final:
            logger.info("WS sherpa: DUP_FINAL_SUPPRESSED reason=%s len=%s", reason, len(text))
            return False
        since_last_ms = (now_ms - last_final_sent_at_ms) if last_final_sent_at_ms is not None else None
        segment_id += 1
        tokens = re.findall(r"[A-Za-z0-9-]+", text)
        tiny_tokens = sum(1 for t in tokens if len(t) <= 2)
        acronym_tokens = [t for t in tokens if re.fullmatch(r"[A-Z]{2,6}", t or "")]
        noisy_short_caps = [
            t for t in tokens
            if re.fullmatch(r"[A-Z]{1,3}", t or "")
            and t not in salvage_short_tokens
            and t not in salvage_short_acronyms
        ]
        has_cbt_phrase = bool(re.search(r"\bcognit\w*\s+behav\w*\s+therap\w*\b", text, re.IGNORECASE))
        logger.info(
            "WS sherpa: FINAL_QUALITY seg=%s reason=%s chars=%s tokens=%s tiny_tokens=%s acronym_tokens=%s noisy_short_caps=%s has_cbt_phrase=%s",
            segment_id,
            reason,
            len(text),
            len(tokens),
            tiny_tokens,
            acronym_tokens[:6],
            noisy_short_caps[:8],
            has_cbt_phrase,
        )
        payload = {
            "type": "final",
            "text": text,
            "segmentId": segment_id,
            "endpointReason": reason,
        }
        if since_last_ms is not None:
            payload["sinceLastFinalMs"] = since_last_ms
        await ws.send_text(json.dumps(payload))
        _log_boundary(last_final, text, reason, segment_id, since_last_ms)
        last_final = text
        last_final_sent_at_ms = now_ms
        return True

    def _configure_punctuation_from_payload(payload: dict[str, Any]) -> None:
        nonlocal punct_enabled, punctuator
        requested = payload.get("enablePunctuation")
        if requested is None:
            requested = payload.get("sherpaPunctuation")
        if requested is None:
            requested = payload.get("punctuation")
        if requested is None:
            return

        new_value = bool(requested)
        if new_value == punct_enabled:
            return

        punct_enabled = new_value
        if not punct_enabled:
            logger.info("WS sherpa: Punctuation disabled by client setting")
            return

        try:
            punct_model_files = _get_sherpa_punctuation_model_files()
            punctuator = _sherpa_create_punctuator(
                punct_model_files,
                num_threads=max(1, min(2, _resolve_live_num_threads())),
            )
            logger.info(f"WS sherpa: Punctuation enabled ({punct_model_files})")
        except Exception as e:
            punct_enabled = False
            punctuator = None
            logger.warning(f"WS sherpa: Unable to enable punctuation: {e}")

    try:
        while True:
            msg = await ws.receive()
            if 'type' in msg and msg['type'] == 'websocket.disconnect':
                logger.info("WS sherpa: Client disconnected, flushing final result")
                final_text, stream = _sherpa_finalize_stream(recognizer, stream)
                final_text = _sherpa_apply_punctuation(final_text, punctuator, punct_enabled)
                if final_text:
                    try:
                        await _send_final(final_text, reason="disconnect")
                    except Exception as e:
                        msg = str(e)
                        if "Unexpected ASGI message 'websocket.send'" in msg:
                            logger.info("WS sherpa: Final text dropped on disconnect (socket already closed)")
                        else:
                            logger.exception("WS sherpa: Failed to send final text on disconnect")
                raise WebSocketDisconnect()

            text_data = msg.get('text')
            if text_data:
                payload = None
                try:
                    payload = json.loads(text_data)
                except Exception:
                    logger.debug(f"WS sherpa: Non-JSON text frame ignored ({len(text_data)} characters)")

                if isinstance(payload, dict):
                    msg_type = payload.get('type')
                    if msg_type == 'flush':
                        logger.info("WS sherpa: FLUSH REQUEST received")
                        final_text, stream = _sherpa_finalize_stream(recognizer, stream)
                        final_text = _sherpa_apply_punctuation(final_text, punctuator, punct_enabled)
                        last_partial = ""
                        if final_text:
                            await _send_final(final_text, reason="flush")
                            logger.info(f"WS sherpa: FLUSH SENT ({len(final_text)} characters)")
                        continue
                    if msg_type == 'config':
                        requested_engine = payload.get('engine')
                        _configure_punctuation_from_payload(payload)
                        logger.info(f"WS sherpa: Received config {payload}")
                        if requested_engine and requested_engine != live_engine:
                            detail = (
                                f"Unsupported engine '{requested_engine}'. "
                                f"Active live engine is '{live_engine}'."
                            )
                            try:
                                await ws.send_text(json.dumps({"type": "error", "detail": detail}))
                            except Exception:
                                pass
                            logger.warning(f"WS sherpa: Client requested unsupported engine '{requested_engine}'")
                        continue
                    if msg_type == 'settings':
                        _configure_punctuation_from_payload(payload)
                        try:
                            await ws.send_text(json.dumps({
                                "type": "settings_ack",
                                "punctuationEnabled": bool(punct_enabled),
                                "punctuatorReady": bool(punctuator),
                                "decodingMethod": recognizer_meta.get("decoding_method"),
                                "hotwordsRequested": recognizer_meta.get("hotwords_requested"),
                                "hotwordsActive": recognizer_meta.get("hotwords_active"),
                                "hotwordsTermsCount": recognizer_meta.get("hotwords_terms_count"),
                                "hotwordsScore": recognizer_meta.get("hotwords_score"),
                                "hotwordsProfile": recognizer_meta.get("hotwords_profile"),
                                "maxActivePaths": recognizer_meta.get("max_active_paths"),
                            }))
                        except Exception:
                            pass
                        continue
                    if msg_type in {'ping', 'pong'}:
                        continue
                continue

            data = msg.get('bytes')
            if not data:
                continue
            frame_count += 1
            if frame_count <= 5 or (log_audio_frame_progress and frame_count % 250 == 0):
                logger.info(
                    "WS sherpa: audio frame received idx=%s bytes=%s",
                    frame_count,
                    len(data),
                )

            try:
                float32 = np.frombuffer(data, dtype=np.float32)
            except Exception:
                continue
            if float32.size == 0:
                logger.warning("WS sherpa: decoded empty float32 frame idx=%s", frame_count)
                continue

            _sherpa_accept_waveform(stream, sample_rate, float32)
            _sherpa_decode_pending(recognizer, stream)
            text = _sherpa_get_result_text(recognizer, stream)

            if text and text != last_partial:
                last_partial = text
                await ws.send_text(json.dumps({"type": "partial", "text": text}))

            if _sherpa_is_endpoint(recognizer, stream):
                final_text = text or _sherpa_get_result_text(recognizer, stream)
                final_text = _sherpa_apply_punctuation(final_text, punctuator, punct_enabled)
                if final_text:
                    await _send_final(final_text, reason="endpoint")
                stream = _sherpa_reset_or_recreate_stream(recognizer, stream)
                last_partial = ""

    except WebSocketDisconnect:
        logger.info("WS sherpa: DISCONNECTED")
    except Exception as e:
        logger.error(f"WS sherpa: error {e}")
        try:
            await ws.close()
        except Exception:
            pass


def _coerce_whisper_text(result: Any) -> str:
    if result is None:
        return ""
    if isinstance(result, str):
        return result.strip()
    if isinstance(result, (list, tuple)):
        parts: list[str] = []
        for item in result:
            if item is None:
                continue
            if isinstance(item, dict):
                text = str(item.get("text") or "").strip()
                if text:
                    parts.append(text)
                continue
            text_attr = getattr(item, "text", None)
            if text_attr is not None:
                text = str(text_attr).strip()
                if text:
                    parts.append(text)
                continue
            text = str(item).strip()
            if text:
                parts.append(text)
        return " ".join(parts).strip()
    text_attr = getattr(result, "text", None)
    if text_attr is not None:
        return str(text_attr).strip()
    return str(result).strip()


def _trim_overlap_words(prev_text: str, curr_text: str, max_words: int = 18) -> str:
    prev = (prev_text or "").strip()
    curr = (curr_text or "").strip()
    if not curr:
        return ""
    if not prev:
        return curr

    token_re = re.compile(r"\b[\w']+\b", re.UNICODE)
    prev_tokens = [m.group(0).lower() for m in token_re.finditer(prev)]
    curr_matches = list(token_re.finditer(curr))
    curr_tokens = [m.group(0).lower() for m in curr_matches]
    if not prev_tokens or not curr_tokens:
        return curr

    max_n = min(max_words, len(prev_tokens), len(curr_tokens))
    overlap = 0
    for n in range(max_n, 0, -1):
        if prev_tokens[-n:] != curr_tokens[:n]:
            continue
        if n == 1:
            # For single-word overlap, require a meaningful token length to avoid
            # dropping legitimate short repeats ("I I", "to to") from true speech.
            if len(curr_tokens[0]) < 4:
                continue
        overlap = n
        break
    if overlap <= 0:
        return curr
    if overlap >= len(curr_matches):
        return ""
    cut_idx = curr_matches[overlap].start()
    return curr[cut_idx:].lstrip()


async def _stt_live_whispercpp(ws: WebSocket) -> None:
    sample_rate = 16000
    # Tune defaults for higher stability/accuracy and smoother cross-chunk continuity.
    silence_cut_seconds = max(0.2, float(os.getenv("LOCALSCRIBE_LIVE_WHISPER_VAD_SILENCE_SECONDS", "1.35")))
    max_utterance_seconds = max(2.5, float(os.getenv("LOCALSCRIBE_LIVE_WHISPER_VAD_MAX_UTTERANCE_SECONDS", "12.0")))
    min_speech_seconds = max(0.15, float(os.getenv("LOCALSCRIBE_LIVE_WHISPER_VAD_MIN_SPEECH_SECONDS", "1.00")))
    pre_roll_seconds = max(0.0, float(os.getenv("LOCALSCRIBE_LIVE_WHISPER_VAD_PRE_ROLL_SECONDS", "0.55")))
    carry_overlap_seconds = max(0.0, float(os.getenv("LOCALSCRIBE_LIVE_WHISPER_CARRY_OVERLAP_SECONDS", "1.00")))
    silence_bridge_seconds = max(0.0, float(os.getenv("LOCALSCRIBE_LIVE_WHISPER_SILENCE_BRIDGE_SECONDS", "1.20")))
    force_emit_seconds = max(1.0, float(os.getenv("LOCALSCRIBE_LIVE_WHISPER_FORCE_EMIT_SECONDS", "8.4")))
    rms_floor = max(1e-5, float(os.getenv("LOCALSCRIBE_LIVE_WHISPER_VAD_RMS_FLOOR", "0.0045")))
    rms_multiplier = max(1.1, float(os.getenv("LOCALSCRIBE_LIVE_WHISPER_VAD_RMS_MULTIPLIER", "2.1")))
    min_tail_seconds = max(0.25, float(os.getenv("LOCALSCRIBE_LIVE_WHISPER_MIN_TAIL_SECONDS", "0.80")))
    soft_trigger_frames = max(1, int(os.getenv("LOCALSCRIBE_LIVE_WHISPER_SOFT_TRIGGER_FRAMES", "2")))
    diag_enabled = _env_bool("LOCALSCRIBE_STT_LIVE_DIAG", False)
    diag_interval_frames = max(60, _env_int("LOCALSCRIBE_STT_LIVE_DIAG_INTERVAL_FRAMES", 320, minimum=60))

    silence_cut_samples = int(sample_rate * silence_cut_seconds)
    max_utterance_samples = int(sample_rate * max_utterance_seconds)
    min_speech_samples = int(sample_rate * min_speech_seconds)
    pre_roll_samples = int(sample_rate * pre_roll_seconds)
    carry_overlap_samples = int(sample_rate * carry_overlap_seconds)
    silence_bridge_samples = int(sample_rate * silence_bridge_seconds)

    runtime = "pywhispercpp"
    model = None
    model_file = None
    transcribe_cli = None

    try:
        server_main = _get_server_main_module()
        if server_main is None:
            logger.warning("WS whispercpp: server main module unavailable; using local fallback runtime resolver")
            check_whispercpp = _fallback_check_whispercpp_availability
            ensure_model_file = _fallback_ensure_whispercpp_live_model
            resolve_runtime = _fallback_resolve_session_stt_runtime
            apply_backend_env = _fallback_apply_whispercpp_backend_env
            warmed_models = _FALLBACK_WARMED_MODELS
            transcribe_cli = _fallback_transcribe_float32_pcm_with_whisper_cli
            backend_target = os.getenv("LOCALSCRIBE_STT_BACKEND_TARGET", "auto").strip().lower() or "auto"
        else:
            check_whispercpp = getattr(server_main, "check_whispercpp_availability")
            ensure_model_file = getattr(server_main, "_ensure_whispercpp_live_model", None)
            if ensure_model_file is None:
                ensure_model_file = getattr(server_main, "_ensure_whispercpp_session_model")
            resolve_runtime = getattr(server_main, "_resolve_session_stt_runtime")
            apply_backend_env = getattr(server_main, "_apply_whispercpp_backend_env")
            warmed_models = getattr(server_main, "WARMED_MODELS")
            transcribe_cli = getattr(server_main, "_transcribe_float32_pcm_with_whisper_cli", None)
            backend_target = getattr(server_main, "STT_BACKEND_TARGET", "auto")
        check_whispercpp()

        model_file = ensure_model_file(download_if_missing=False)
        if not model_file:
            raise RuntimeError("stt_live_model_missing")

        runtime, runtime_error, _cli_path = resolve_runtime()
        if runtime is None:
            raise RuntimeError(runtime_error or "stt_session_model_unavailable")

        if runtime == "pywhispercpp":
            model = warmed_models.get("whispercpp_live")
            if model is None:
                # An already loaded session model saves memory, but not when the user chose a live model.
                custom_live = getattr(server_main, "_active_custom_stt_model", lambda _role: None)("live")
                if not custom_live:
                    model = warmed_models.get("whispercpp")
            if model is None:
                apply_backend_env(backend_target)
                from pywhispercpp.model import Model as WhisperCppModel  # type: ignore
                model = WhisperCppModel(model_file)
            warmed_models["whispercpp_live"] = model

        logger.info("WS whispercpp: runtime=%s model=%s", runtime, model_file)
    except Exception as e:
        logger.exception("WS whispercpp: init failed")
        await ws.send_text(json.dumps({"type": "error", "detail": f"whispercpp_init_failed:{e}"}))
        await ws.close()
        return

    frame_count = 0
    segment_id = 0
    last_emit_ts: Optional[float] = None
    speech_active = False
    silence_samples = 0
    utterance_samples = 0
    noise_rms = rms_floor
    speech_trigger_run = 0
    pre_roll = deque(maxlen=max(1, pre_roll_samples))
    utterance_parts: list[np.ndarray] = []
    pending_bridge = np.zeros((0,), dtype=np.float32)
    last_emitted_text = ""
    chunks_emitted = 0
    chunks_dropped_short = 0
    chunks_dropped_empty = 0
    chunks_dropped_duplicate = 0
    speech_starts = 0
    silence_cuts = 0
    max_cuts = 0
    timer_cuts = 0

    async def _emit_diag(event: str, **fields: Any) -> None:
        if not diag_enabled:
            return
        payload = {"type": "diag", "event": event}
        payload.update(fields)
        try:
            await ws.send_text(json.dumps(payload))
        except Exception:
            # Diagnostics are best-effort only.
            pass

    def _concat_utterance() -> np.ndarray:
        if not utterance_parts:
            return np.zeros((0,), dtype=np.float32)
        if len(utterance_parts) == 1:
            return np.ascontiguousarray(utterance_parts[0], dtype=np.float32)
        return np.ascontiguousarray(np.concatenate(utterance_parts), dtype=np.float32)

    def _soften_silence_boundary_punctuation(text: str, reason: str, chunk_ms: int) -> str:
        """
        Reduce over-punctuation at short VAD silence boundaries.
        Keep natural punctuation for longer chunks and non-silence boundary reasons.
        """
        norm = (text or "").strip()
        if not norm:
            return norm
        if reason != "endpoint_silence":
            return norm
        words = re.findall(r"\b[\w']+\b", norm)
        # Short phrase chunks frequently get a hard period that feels noisy when speaking in bursts.
        if chunk_ms <= 5200 and len(words) <= 14:
            norm = re.sub(r"\.(\s*)$", r"\1", norm)
        return norm

    async def _emit_chunk(reason: str, chunk_pcm: np.ndarray) -> None:
        nonlocal segment_id, last_emitted_text, last_emit_ts
        nonlocal chunks_emitted, chunks_dropped_short, chunks_dropped_empty, chunks_dropped_duplicate
        chunk_ms = int((chunk_pcm.size / sample_rate) * 1000.0) if chunk_pcm.size else 0
        logger.info(
            "LIVE_DIAG CHUNK_START reason=%s runtime=%s chunk_ms=%s samples=%s",
            reason,
            runtime,
            chunk_ms,
            int(chunk_pcm.size),
        )
        await _emit_diag("chunk_start", reason=reason, runtime=runtime, chunkMs=chunk_ms, samples=int(chunk_pcm.size))
        if chunk_pcm.size < int(sample_rate * min_tail_seconds):
            chunks_dropped_short += 1
            logger.info("LIVE_DIAG CHUNK_DROPPED_SHORT reason=%s chunk_ms=%s", reason, chunk_ms)
            await _emit_diag("chunk_dropped_short", reason=reason, chunk_ms=chunk_ms)
            return
        transcribe_started_at = time.perf_counter()
        if runtime == "whisper_cli":
            if transcribe_cli is None or not model_file:
                raise RuntimeError("stt_whisper_cli_unavailable")
            text, _mode = transcribe_cli(np.ascontiguousarray(chunk_pcm, dtype=np.float32), model_file, backend_target)
        else:
            if model is None:
                raise RuntimeError("stt_pywhispercpp_unavailable")
            raw = model.transcribe(np.ascontiguousarray(chunk_pcm, dtype=np.float32))
            text = _coerce_whisper_text(raw)
        drop_non_speech = getattr(server_main, "_drop_non_speech_text", None)
        if drop_non_speech is not None:
            text = drop_non_speech(text, chunk_pcm)
        transcribe_elapsed_ms = int((time.perf_counter() - transcribe_started_at) * 1000.0)
        logger.info(
            "LIVE_DIAG TRANSCRIBE_DONE reason=%s runtime=%s chunk_ms=%s elapsed_ms=%s text_chars=%s",
            reason,
            runtime,
            chunk_ms,
            transcribe_elapsed_ms,
            len(text or ""),
        )
        await _emit_diag(
            "transcribe_done",
            reason=reason,
            runtime=runtime,
            chunkMs=chunk_ms,
            elapsedMs=transcribe_elapsed_ms,
            textChars=len(text or ""),
        )
        if not text:
            chunks_dropped_empty += 1
            logger.info("LIVE_DIAG CHUNK_EMPTY reason=%s elapsed_ms=%s", reason, transcribe_elapsed_ms)
            await _emit_diag("chunk_dropped_empty", reason=reason)
            return
        norm = text.strip()
        norm = _trim_overlap_words(last_emitted_text, norm, max_words=20)
        if not norm or norm == last_emitted_text:
            chunks_dropped_duplicate += 1
            logger.info(
                "LIVE_DIAG CHUNK_DUP_SUPPRESSED reason=%s chars=%s prev_chars=%s",
                reason,
                len(norm or ""),
                len(last_emitted_text or ""),
            )
            await _emit_diag("chunk_dropped_duplicate", reason=reason, chars=len(norm or ""))
            return
        norm = _soften_silence_boundary_punctuation(norm, reason, chunk_ms)
        if not norm:
            chunks_dropped_empty += 1
            logger.info("LIVE_DIAG CHUNK_EMPTY_POST_SOFTEN reason=%s", reason)
            return
        last_emitted_text = norm
        segment_id += 1
        chunks_emitted += 1
        now = time.time()
        since_last_ms = int((now - last_emit_ts) * 1000.0) if last_emit_ts else None
        last_emit_ts = now
        logger.debug(
            "WS whispercpp: emit seg=%s reason=%s chunk_ms=%s since_last_ms=%s chars=%s",
            segment_id,
            reason,
            chunk_ms,
            since_last_ms,
            len(norm),
        )
        payload = json.dumps({
            "type": "final",
            "text": norm,
            "segmentId": segment_id,
            "endpointReason": reason,
            "sinceLastFinalMs": since_last_ms,
            "chunkMs": chunk_ms,
        })
        try:
            await ws.send_text(payload)
            logger.info(
                "LIVE_DIAG FINAL_SENT seg=%s reason=%s chunk_ms=%s chars=%s since_last_ms=%s",
                segment_id,
                reason,
                chunk_ms,
                len(norm),
                since_last_ms,
            )
            await _emit_diag(
                "chunk_emitted",
                reason=reason,
                segmentId=segment_id,
                chunkMs=chunk_ms,
                chars=len(norm),
                runtime=runtime,
            )
        except RuntimeError as send_err:
            # Normal during disconnect race: ASGI already closed websocket.
            if "after sending 'websocket.close'" in str(send_err):
                logger.info("WS whispercpp: final dropped on closed socket (reason=%s, seg=%s)", reason, segment_id)
                return
            raise

    try:
        while True:
            msg = await ws.receive()
            if msg.get("type") == "websocket.disconnect":
                if speech_active:
                    pending = _concat_utterance()
                    if pending.size >= min_speech_samples:
                        await _emit_chunk("disconnect", pending)
                raise WebSocketDisconnect()

            text_data = msg.get("text")
            if text_data:
                payload = None
                try:
                    payload = json.loads(text_data)
                except Exception:
                    payload = None
                if isinstance(payload, dict):
                    msg_type = payload.get("type")
                    if msg_type == "settings":
                        await ws.send_text(json.dumps({
                            "type": "settings_ack",
                            "punctuationEnabled": False,
                            "punctuatorReady": False,
                            "decodingMethod": "whisper_chunked",
                            "hotwordsRequested": False,
                            "hotwordsActive": False,
                            "hotwordsTermsCount": 0,
                            "hotwordsScore": 0,
                            "maxActivePaths": None,
                        }))
                        continue
                    if msg_type == "flush":
                        logger.info(
                            "LIVE_DIAG FLUSH_RECEIVED speech_active=%s utterance_ms=%s",
                            speech_active,
                            int((utterance_samples / sample_rate) * 1000.0) if utterance_samples else 0,
                        )
                        await _emit_diag(
                            "flush_received",
                            speechActive=speech_active,
                            utteranceMs=int((utterance_samples / sample_rate) * 1000.0) if utterance_samples else 0,
                        )
                        if speech_active:
                            pending = _concat_utterance()
                            if pending.size >= min_speech_samples:
                                await _emit_chunk("flush", pending)
                            speech_active = False
                            silence_samples = 0
                            utterance_samples = 0
                            utterance_parts.clear()
                        continue
                    if msg_type in {"config", "ping", "pong"}:
                        continue
                continue

            data = msg.get("bytes")
            if not data:
                continue
            frame_count += 1
            if frame_count <= 5 or frame_count % 1000 == 0:
                logger.info("WS whispercpp: audio frame received idx=%s bytes=%s", frame_count, len(data))
            if frame_count % 500 == 0:
                logger.info(
                    "WS whispercpp: vad_status speech_active=%s noise_rms=%.4f utterance_s=%.2f silence_s=%.2f emitted=%s starts=%s silence_cuts=%s max_cuts=%s timer_cuts=%s dropped_short=%s dropped_empty=%s dropped_dup=%s",
                    speech_active,
                    noise_rms,
                    (utterance_samples / sample_rate) if utterance_samples else 0.0,
                    (silence_samples / sample_rate) if silence_samples else 0.0,
                    chunks_emitted,
                    speech_starts,
                    silence_cuts,
                    max_cuts,
                    timer_cuts,
                    chunks_dropped_short,
                    chunks_dropped_empty,
                    chunks_dropped_duplicate,
                )
            if diag_enabled and (frame_count <= 5 or frame_count % diag_interval_frames == 0):
                await _emit_diag(
                    "vad_tick",
                    frame=frame_count,
                    speechActive=speech_active,
                    utteranceMs=int((utterance_samples / sample_rate) * 1000.0) if utterance_samples else 0,
                    silenceMs=int((silence_samples / sample_rate) * 1000.0) if silence_samples else 0,
                    noiseRms=round(float(noise_rms), 6),
                    emitted=chunks_emitted,
                    silenceCuts=silence_cuts,
                    maxCuts=max_cuts,
                    timerCuts=timer_cuts,
                )
            float32 = np.frombuffer(data, dtype=np.float32)
            if float32.size == 0:
                continue

            # Keep a short pre-roll so we do not clip first phonemes on speech start.
            if pre_roll.maxlen > 0:
                pre_roll.extend(float32.tolist())

            frame_rms = float(np.sqrt(np.mean(np.square(float32), dtype=np.float64))) if float32.size else 0.0
            adaptive_threshold = max(rms_floor, noise_rms * rms_multiplier)
            # Backup trigger: if RMS stays above a softer floor for several frames,
            # start speech even when adaptive threshold is miscalibrated.
            soft_trigger = max(rms_floor * 1.10, noise_rms * 1.20)
            is_speech = frame_rms >= adaptive_threshold
            if frame_rms >= soft_trigger:
                speech_trigger_run = min(64, speech_trigger_run + 1)
            else:
                speech_trigger_run = max(0, speech_trigger_run - 2)

            if not speech_active and not is_speech and speech_trigger_run < soft_trigger_frames:
                # Keep a conservative noise floor; avoid runaway growth that can block re-triggering.
                if frame_rms <= noise_rms:
                    noise_rms = (0.90 * noise_rms) + (0.10 * frame_rms)
                else:
                    capped = min(frame_rms, max(rms_floor * 1.6, noise_rms * 1.10))
                    noise_rms = (0.995 * noise_rms) + (0.005 * capped)
                # Prevent adaptive threshold from drifting so high that normal speech no longer retriggers.
                noise_rms = max(rms_floor, min(noise_rms, 0.018))
                continue

            if not speech_active and (is_speech or speech_trigger_run >= soft_trigger_frames):
                speech_active = True
                speech_starts += 1
                silence_samples = 0
                utterance_samples = 0
                utterance_parts.clear()
                speech_trigger_run = 0
                if pending_bridge.size > 0:
                    utterance_parts.append(np.ascontiguousarray(pending_bridge, dtype=np.float32))
                    utterance_samples += int(pending_bridge.size)
                    pending_bridge = np.zeros((0,), dtype=np.float32)
                if pre_roll:
                    preroll_arr = np.asarray(list(pre_roll), dtype=np.float32)
                    if preroll_arr.size > 0:
                        utterance_parts.append(preroll_arr)
                        utterance_samples += int(preroll_arr.size)

            if speech_active:
                utterance_parts.append(np.ascontiguousarray(float32, dtype=np.float32))
                utterance_samples += int(float32.size)
                if is_speech:
                    silence_samples = 0
                else:
                    silence_samples += int(float32.size)

                should_cut_on_silence = silence_samples >= silence_cut_samples and utterance_samples >= min_speech_samples
                should_cut_on_max = utterance_samples >= max_utterance_samples
                elapsed_since_emit = (time.time() - last_emit_ts) if last_emit_ts else 0.0
                should_cut_on_timer = (
                    utterance_samples >= min_speech_samples
                    and elapsed_since_emit >= force_emit_seconds
                    and (utterance_samples / sample_rate) >= max(1.0, force_emit_seconds * 0.75)
                )

                if should_cut_on_silence or should_cut_on_max or should_cut_on_timer:
                    utter = _concat_utterance()
                    if should_cut_on_max:
                        cut_reason = "endpoint_max_utterance"
                    elif should_cut_on_timer:
                        cut_reason = "endpoint_force_timer"
                    else:
                        cut_reason = "endpoint_silence"
                    if utter.size >= min_speech_samples:
                        await _emit_chunk(cut_reason, utter)
                    if should_cut_on_max:
                        max_cuts += 1
                        # Keep speech flowing without requiring re-trigger:
                        # carry a small overlap into the next chunk to reduce boundary loss.
                        carry = np.zeros((0,), dtype=np.float32)
                        if carry_overlap_samples > 0 and utter.size > 0:
                            carry = np.ascontiguousarray(utter[-carry_overlap_samples:], dtype=np.float32)
                        utterance_parts.clear()
                        if carry.size > 0:
                            utterance_parts.append(carry)
                            utterance_samples = int(carry.size)
                        else:
                            utterance_samples = 0
                        silence_samples = 0
                        speech_active = True
                    elif should_cut_on_timer:
                        timer_cuts += 1
                        carry = np.zeros((0,), dtype=np.float32)
                        if carry_overlap_samples > 0 and utter.size > 0:
                            carry = np.ascontiguousarray(utter[-carry_overlap_samples:], dtype=np.float32)
                        utterance_parts.clear()
                        if carry.size > 0:
                            utterance_parts.append(carry)
                            utterance_samples = int(carry.size)
                        else:
                            utterance_samples = 0
                        silence_samples = 0
                        speech_active = True
                    else:
                        silence_cuts += 1
                        if silence_bridge_samples > 0 and utter.size > 0:
                            pending_bridge = np.ascontiguousarray(utter[-silence_bridge_samples:], dtype=np.float32)
                        else:
                            pending_bridge = np.zeros((0,), dtype=np.float32)
                        speech_active = False
                        silence_samples = 0
                        utterance_samples = 0
                        utterance_parts.clear()

    except WebSocketDisconnect:
        logger.info("WS whispercpp: DISCONNECTED")
    except Exception as e:
        logger.exception("WS whispercpp: error %s", e)
        try:
            await ws.close()
        except Exception:
            pass


@router.websocket("/stt/live")
async def stt_live(ws: WebSocket):
    """
    WebSocket endpoint for near-live dictation.

    This build uses Whisper.cpp Distil-small chunked decoding over WebSocket audio frames.
    For audio attachments/session recording, /stt/stream remains the primary endpoint.
    
    Protocol:
    - Accepts: Binary frames (Float32 PCM, 16kHz mono)
    - Emits: JSON messages with partial/final transcriptions
    - Control messages: flush (finalize current text), config (engine check)
    """
    if not _ws_origin_allowed(ws) or not _ws_token_allowed(ws):
        logger.warning("WS stt_live: unauthorized connection rejected")
        await ws.close(code=1008)
        return

    # Accept connection and emit settings frame
    await ws.accept()
    logger.info("WS stt_live: CONNECTED")
    live_engine = _get_configured_live_engine()
    try:
        await ws.send_text(json.dumps({
            "type": "settings",
            "engineDefault": live_engine
        }))
    except Exception:
        pass

    await _stt_live_whispercpp(ws)
    return
