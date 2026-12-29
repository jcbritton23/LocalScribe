"""Smart Retrieval must index only the text the app would put in the prompt, and must never
download its embedding model on its own. Synthetic text only.

Offline tests (no server):
  PYTHONPATH=<pytest dir> .venv/bin/python -m pytest test_rag_effective_text.py -q -p no:cacheprovider
Live tests need a sidecar on a spare port that can read an already downloaded copy of the model:
  LS_TEST_PORT=43991 LS_TEST_TOKEN=abc LS_TEST_MODEL_CACHE=<fastembed cache dir> ...
(start it with VITE_ATTACHMENTS_PORT, LOCALSCRIBE_SIDECAR_TOKEN and LOCALSCRIBE_RAG_EMBEDDING_CACHE_DIR=<same cache>.)
"""
import glob
import os
import shutil
import socket
import subprocess
import sys
import textwrap
import uuid

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = os.environ.get("LS_TEST_PORT")
TOKEN = os.environ.get("LS_TEST_TOKEN", "")
MODEL_CACHE = os.environ.get("LS_TEST_MODEL_CACHE", "")
HF_DIR = "models--qdrant--bge-small-en-v1.5-onnx-q"


def _cached_snapshot():
    hits = glob.glob(os.path.join(MODEL_CACHE, HF_DIR, "snapshots", "*"))
    return hits[0] if hits else None


# ---------------------------------------------------------------- offline: no implicit download

def _run_isolated(code: str, env_extra: dict, tmp_path):
    """Run code in a fresh interpreter so module-level paths (models dir) honour the env."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("LOCALSCRIBE_RAG")}
    env.update({
        "LOCALSCRIBE_MODELS_DIR": str(tmp_path / "models"),
        "FASTEMBED_CACHE_PATH": str(tmp_path / "empty_fastembed_cache"),
        "HF_HOME": str(tmp_path / "hf_home"),
        "PYTHONPATH": HERE,
    })
    env.update(env_extra)
    return subprocess.run([sys.executable, "-c", textwrap.dedent(code)], env=env, cwd=HERE,
                          capture_output=True, text=True, timeout=180)


BLOCK_NETWORK = """
import socket
attempts = []
def _blocked(*a, **k):
    attempts.append(a)
    raise AssertionError("NETWORK ATTEMPT")
socket.socket.connect = _blocked
socket.socket.connect_ex = _blocked
socket.getaddrinfo = _blocked
socket.create_connection = _blocked
"""


def test_missing_model_makes_no_network_call_and_says_so(tmp_path):
    code = BLOCK_NETWORK + """
from services.rag.indexer import RAGIndexer, EmbeddingModelMissing
try:
    RAGIndexer()._load_model()
    print("LOADED")
except EmbeddingModelMissing:
    print("MISSING_OK")
print("ATTEMPTS", len(attempts))
"""
    r = _run_isolated(code, {}, tmp_path)
    assert "MISSING_OK" in r.stdout, r.stdout + r.stderr
    assert "ATTEMPTS 0" in r.stdout, r.stdout + r.stderr
    assert "NETWORK ATTEMPT" not in r.stdout + r.stderr


@pytest.mark.skipif(not MODEL_CACHE or not _cached_snapshot(), reason="LS_TEST_MODEL_CACHE not set")
def test_model_in_localscribe_models_dir_loads_offline(tmp_path):
    dest = tmp_path / "models" / "bge-small-en-v1.5-onnx-q"
    dest.mkdir(parents=True)
    for f in os.listdir(_cached_snapshot()):
        shutil.copy(os.path.join(_cached_snapshot(), f), dest / f)  # follows the cache symlinks
    code = BLOCK_NETWORK + """
from services.rag.indexer import RAGIndexer
v = RAGIndexer().embed_query("sleep and appetite")
print("SHAPE", v.shape, "ATTEMPTS", len(attempts))
"""
    r = _run_isolated(code, {}, tmp_path)
    assert "SHAPE (1, 384) ATTEMPTS 0" in r.stdout, r.stdout + r.stderr


@pytest.mark.skipif(not MODEL_CACHE or not _cached_snapshot(), reason="LS_TEST_MODEL_CACHE not set")
def test_existing_cache_dir_env_is_still_honoured_offline(tmp_path):
    code = BLOCK_NETWORK + """
from services.rag.indexer import RAGIndexer
v = RAGIndexer().embed_query("sleep and appetite")
print("SHAPE", v.shape, "ATTEMPTS", len(attempts))
"""
    r = _run_isolated(code, {"LOCALSCRIBE_RAG_EMBEDDING_CACHE_DIR": MODEL_CACHE}, tmp_path)
    assert "SHAPE (1, 384) ATTEMPTS 0" in r.stdout, r.stdout + r.stderr


def test_partial_model_folder_does_not_count_as_installed(tmp_path):
    (tmp_path / "models" / "bge-small-en-v1.5-onnx-q").mkdir(parents=True)
    (tmp_path / "models" / "bge-small-en-v1.5-onnx-q" / "config.json").write_text("{}")
    code = """
from routes.models import MODEL_MANIFEST, _resolve_existing_path
info = MODEL_MANIFEST["retrieval-bge-small"]
print("TYPE", info["type"], "FOUND", _resolve_existing_path(info, "retrieval-bge-small"))
"""
    r = _run_isolated(code, {}, tmp_path)
    assert "TYPE retrieval FOUND None" in r.stdout, r.stdout + r.stderr


def test_manifest_entry_is_pinned_and_limited_to_needed_files():
    sys.path.insert(0, HERE)
    from routes.models import MODEL_MANIFEST
    info = MODEL_MANIFEST["retrieval-bge-small"]
    assert info["type"] == "retrieval" and info["is_dir"]
    assert len(info["revision"]) == 40 and all(c in "0123456789abcdef" for c in info["revision"])
    assert {f["path"] for f in info["files"]} == {
        "config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "model_optimized.onnx"}
    assert all(len(f["sha256"]) == 64 and f["size_bytes"] > 0 for f in info["files"])
    assert info["name"] == "Document search model"


# ---------------------------------------------------------------- live server

live = pytest.mark.skipif(not PORT, reason="LS_TEST_PORT not set")

PAGE1 = ("The client reported poor sleep and low appetite for three weeks. "
         "Rating scale total score was 82 on the first administration. ") * 6
PAGE2 = ("Excluded page: the collateral informant mentioned a ZEBRAQUARTZ incident at work. "
         "This page must never be searchable once excluded. ") * 6
PAGE3 = ("Follow up plan includes weekly sessions and a safety plan review with the client. ") * 6


def _http():
    import httpx
    return httpx.Client(base_url=f"http://127.0.0.1:{PORT}", headers={"x-localscribe-sidecar-token": TOKEN}, timeout=300)


def _make_txt_attachment(c):
    data = b"placeholder original text that must never be indexed: ORIGINALONLYTOKEN"
    aid = str(uuid.uuid4())
    c.post("/attachments/prepare", json={"attachmentId": aid, "mime": "text/plain", "size": len(data), "name": "n.txt"}).raise_for_status()
    c.put(f"/attachments/{aid}/content", content=data, headers={"content-type": "text/plain"}).raise_for_status()
    import time
    for _ in range(60):
        if c.get(f"/attachments/{aid}/status").json()["textStatus"] in ("completed", "failed"):
            break
        time.sleep(0.25)
    return aid


def _index(c, aid, pages):
    r = c.post(f"/attachments/{aid}/rag/index", params={"force": "true"}, json={"pages": pages})
    return r


def _everything(c, aid, text_hash):
    r = c.get(f"/attachments/{aid}/rag/retrieve", params={
        "section_key": "detailed", "section_instruction": "sleep appetite score safety plan incident work",
        "top_k": 200, "text_hash": text_hash})
    return r


@live
def test_excluded_page_and_old_number_are_not_retrievable_and_reindex_happens():
    with _http() as c:
        aid = _make_txt_attachment(c)
        first = _index(c, aid, {"1": PAGE1, "2": PAGE2, "3": PAGE3})
        assert first.status_code == 200, first.text
        j1 = first.json()
        assert j1["rag_ready"] and not j1.get("cached")
        r = _everything(c, aid, j1["text_hash"])
        assert r.status_code == 200, r.text
        blob = " ".join(ch["text"] for ch in r.json()["chunks"])
        assert "ZEBRAQUARTZ" in blob and "score was 82" in blob
        assert "ORIGINALONLYTOKEN" not in blob  # the server's own original text is never used

        # Same text again: cached.
        again = _index(c, aid, {"1": PAGE1, "2": PAGE2, "3": PAGE3}).json()
        assert again["cached"] is True and again["text_hash"] == j1["text_hash"]

        # Clinician excludes page 2 and corrects the score on page 1.
        pages2 = {"1": PAGE1.replace("score was 82", "score was 28"), "3": PAGE3}
        second = _index(c, aid, pages2).json()
        assert second["rag_ready"] and second["cached"] is False
        assert second["text_hash"] != j1["text_hash"]
        r = _everything(c, aid, second["text_hash"])
        blob = " ".join(ch["text"] for ch in r.json()["chunks"])
        assert "ZEBRAQUARTZ" not in blob and "score was 82" not in blob and "ORIGINALONLYTOKEN" not in blob
        assert "score was 28" in blob

        # A caller holding the old hash is refused instead of being served the new index.
        stale = _everything(c, aid, j1["text_hash"])
        assert stale.status_code == 409

        # Re-including the page re-indexes again.
        third = _index(c, aid, {"1": pages2["1"], "2": PAGE2, "3": PAGE3}).json()
        assert third["cached"] is False
        assert "ZEBRAQUARTZ" in " ".join(ch["text"] for ch in _everything(c, aid, third["text_hash"]).json()["chunks"])


@live
def test_everything_excluded_leaves_nothing_retrievable_and_missing_body_is_refused():
    with _http() as c:
        aid = _make_txt_attachment(c)
        ok = _index(c, aid, {"1": PAGE1, "2": PAGE2}).json()
        assert ok["rag_ready"]
        gone = _index(c, aid, {}).json()
        assert gone["rag_ready"] is False
        assert _everything(c, aid, ok["text_hash"]).status_code in (400, 409)
        assert _everything(c, aid, gone.get("text_hash", "")).status_code in (400, 409)
        assert c.get(f"/attachments/{aid}/rag/status").json()["rag_ready"] is False
        # No body at all: refuse rather than fall back to the original extracted text.
        assert c.post(f"/attachments/{aid}/rag/index", params={"force": "true"}).status_code == 400
        # Retrieval without a hash is refused too.
        assert c.get(f"/attachments/{aid}/rag/retrieve", params={
            "section_key": "s", "section_instruction": "x"}).status_code in (400, 409, 422)
