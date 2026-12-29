import sys
from pathlib import Path

SERVER_DIR = Path(__file__).parent
sys.path.insert(0, str(SERVER_DIR))

from security import (
    load_sidecar_security_config,
    matching_allowed_origin,
    token_is_valid,
)


def test_load_sidecar_security_config_defaults():
    config = load_sidecar_security_config({})
    assert config.auth_token == ""
    assert "tauri://localhost" in config.allow_origins
    assert config.allow_debug_endpoints is False


def test_load_sidecar_security_config_reads_overrides():
    config = load_sidecar_security_config(
        {
            "LOCALSCRIBE_SIDECAR_TOKEN": " secret-token ",
            "LOCALSCRIBE_ATTACHMENTS_ALLOWED_ORIGINS": "https://app.local, https://admin.local ",
            "LOCALSCRIBE_ATTACHMENTS_DEBUG_ENDPOINTS": "true",
        }
    )
    assert config.auth_token == "secret-token"
    assert "https://app.local" in config.allow_origins
    assert "https://admin.local" in config.allow_origins
    assert config.allow_debug_endpoints is True


def test_matching_allowed_origin_accepts_expected_origins():
    config = load_sidecar_security_config({})
    assert matching_allowed_origin("tauri://localhost", config) == "tauri://localhost"
    assert matching_allowed_origin("http://localhost:5173", config) == "http://localhost:5173"
    assert matching_allowed_origin("https://127.0.0.1:8080", config) == "https://127.0.0.1:8080"
    assert matching_allowed_origin("https://evil.example", config) is None


def test_token_is_valid_enforces_only_when_configured():
    open_config = load_sidecar_security_config({})
    assert token_is_valid(None, open_config) is True
    assert token_is_valid("", open_config) is True

    secure_config = load_sidecar_security_config({"LOCALSCRIBE_SIDECAR_TOKEN": "abc123"})
    assert token_is_valid("abc123", secure_config) is True
    assert token_is_valid("", secure_config) is False
    assert token_is_valid("wrong", secure_config) is False
