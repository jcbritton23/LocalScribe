import os
import json
import logging
import platform
from typing import Dict, List, Tuple, Optional, Any


logger = logging.getLogger(__name__)


def _base_dir() -> str:
    return os.path.abspath(os.path.dirname(__file__))


def _app_data_dir() -> str:
    override = os.getenv("LOCALSCRIBE_APP_DATA_DIR", "").strip()
    if override:
        return os.path.abspath(os.path.expandvars(os.path.expanduser(override)))

    localappdata = os.getenv("LOCALAPPDATA", "").strip()
    if localappdata:
        return os.path.join(localappdata, "com.localscribe.desktop")

    home = os.path.expanduser("~")
    if os.name == "nt":
        return os.path.join(home, "AppData", "Local", "com.localscribe.desktop")
    if platform.system().lower() == "darwin":
        return os.path.join(home, "Library", "Application Support", "com.localscribe.desktop")

    xdg_data_home = os.getenv("XDG_DATA_HOME", "").strip()
    if xdg_data_home:
        return os.path.join(os.path.abspath(os.path.expanduser(xdg_data_home)), "com.localscribe.desktop")

    return os.path.join(home, ".local", "share", "com.localscribe.desktop")


def _legacy_settings_dir() -> str:
    base = os.path.abspath(os.path.join(_base_dir(), '..'))
    return os.path.join(base, 'settings')


def get_settings_dir() -> str:
    return os.path.join(_app_data_dir(), 'settings')


def get_settings_path() -> str:
    return os.path.join(get_settings_dir(), 'terminology.json')


def _legacy_settings_path() -> str:
    return os.path.join(_legacy_settings_dir(), 'terminology.json')


def _ensure_settings() -> None:
    settings_dir = get_settings_dir()
    try:
        os.makedirs(settings_dir, exist_ok=True)
    except Exception:
        # Directory creation failure should not crash the server; log only
        logger.exception("Failed to create settings directory: %s", settings_dir)


def read_settings() -> Dict[str, List[str]]:
    _ensure_settings()
    for path in [get_settings_path(), _legacy_settings_path()]:
        try:
            if os.path.isfile(path):
                with open(path, 'r', encoding='utf-8') as f:
                    data = json.load(f)
                    enabled = data.get('enabledPacks') or []
                    user_terms = data.get('user_boost_terms') or []
                    if not isinstance(enabled, list):
                        enabled = []
                    if not isinstance(user_terms, list):
                        user_terms = []
                    return { 'enabledPacks': enabled, 'user_boost_terms': user_terms }
        except Exception:
            logger.exception("Failed to read terminology settings JSON from %s; using defaults", path)
    return { 'enabledPacks': [], 'user_boost_terms': [] }


def write_settings(settings: Dict[str, List[str]]) -> None:
    _ensure_settings()
    path = get_settings_path()
    tmp_path = path + '.tmp'
    try:
        with open(tmp_path, 'w', encoding='utf-8') as f:
            json.dump(settings, f, ensure_ascii=False, indent=2)
        os.replace(tmp_path, path)
    except Exception:
        logger.exception("Failed to write terminology settings JSON")
        try:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
        except Exception:
            pass


def _pack_search_paths() -> List[str]:
    base = _base_dir()
    # Candidate locations in priority order
    candidates = [
        # Repo root packs (../../../../../../packs from services dir)
        os.path.abspath(os.path.join(base, '..', '..', '..', '..', '..', '..', 'packs')),
        # LocalScribe/localscribe/packs (../../../../packs)
        os.path.abspath(os.path.join(base, '..', '..', '..', '..', 'packs')),
        # attachments/server/packs (../packs)
        os.path.abspath(os.path.join(base, '..', 'packs')),
    ]
    unique = []
    seen = set()
    for p in candidates:
        if p not in seen:
            seen.add(p)
            unique.append(p)
    return unique


def _iter_json_files(directory: str):
    try:
        if not os.path.isdir(directory):
            return
        for name in os.listdir(directory):
            if not name.lower().endswith('.json'):
                continue
            yield os.path.join(directory, name)
    except Exception:
        logger.exception("Failed to list packs directory: %s", directory)


def _read_pack(path: str) -> Optional[Dict]:
    try:
        with open(path, 'r', encoding='utf-8') as f:
            data = json.load(f)
            if not isinstance(data, dict):
                return None
            if not data.get('pack_name'):
                return None
            return data
    except Exception:
        logger.warning("Skipping malformed pack: %s", path)
        return None


def list_packs() -> List[Dict[str, str]]:
    """Return list of available packs with basic metadata and filename."""
    # User-friendly display names mapping
    display_names = {
        'ClinicalMentalHealth': 'Clinical Mental Health',
        'Neuropsych': 'Neuropsychology',
        'PsychMeds': 'Psychopharmacology'
    }
    
    packs: List[Dict[str, str]] = []
    seen_names = set()
    for root in _pack_search_paths():
        for fp in _iter_json_files(root):
            data = _read_pack(fp)
            if not data:
                continue
            name = data.get('pack_name')
            if name in seen_names:
                continue
            seen_names.add(name)
            packs.append({
                'pack_name': name,
                'display_name': display_names.get(name, name),
                'version': str(data.get('version') or ''),
                'language': str(data.get('language') or ''),
                'filename': os.path.basename(fp),
                'path': fp,
            })
    return packs


def _flatten_boost_groups(pack: Dict) -> List[str]:
    result: List[str] = []
    boost_groups = pack.get('boost_groups') or {}
    if isinstance(boost_groups, dict):
        for _group, items in boost_groups.items():
            if isinstance(items, list):
                for term in items:
                    if isinstance(term, str) and term.strip():
                        result.append(term.strip())
    return result


def _dedupe_preserve_order(terms: List[str]) -> List[str]:
    seen = set()
    out: List[str] = []
    for t in terms:
        key = t.strip().lower()
        if key and key not in seen:
            seen.add(key)
            out.append(t.strip())
    return out


def get_active_terms() -> Dict[str, Any]:
    """Flatten enabled pack terms plus user boost terms, dedupe. Returns dict with terms and counts."""
    settings = read_settings()
    enabled = settings.get('enabledPacks') or []  # Preserve order
    user_terms = settings.get('user_boost_terms') or []

    available = list_packs()
    # Map pack_name -> file path for quick lookup
    name_to_path = {p['pack_name']: p['path'] for p in available if p.get('pack_name') and p.get('path')}

    aggregated: List[str] = []

    # Process packs in enabled order to preserve priority
    for name in enabled:
        path = name_to_path.get(name)
        if not path:
            continue
        data = _read_pack(path)
        if not data:
            continue
        aggregated.extend(_flatten_boost_groups(data))

    # Append user-provided terms
    if isinstance(user_terms, list):
        for t in user_terms:
            if isinstance(t, str) and t.strip():
                aggregated.append(t.strip())

    deduped = _dedupe_preserve_order(aggregated)
    total_count = len(deduped)

    return {
        'terms': deduped,
        'totalCount': total_count,
        'exceedsWarningThreshold': total_count > 400
    }


def set_enabled_packs(enabled_names: List[str]) -> Dict[str, List[str]]:
    available_names = set(p['pack_name'] for p in list_packs())
    filtered = [n for n in (enabled_names or []) if n in available_names]
    settings = read_settings()
    settings['enabledPacks'] = filtered
    write_settings(settings)
    return settings


def merge_user_boost_terms(terms: List[str]) -> Dict[str, List[str]]:
    settings = read_settings()
    existing = settings.get('user_boost_terms') or []
    if not isinstance(existing, list):
        existing = []
    to_add = [t.strip() for t in (terms or []) if isinstance(t, str) and t.strip()]
    merged = _dedupe_preserve_order(existing + to_add)
    settings['user_boost_terms'] = merged
    write_settings(settings)
    return settings


