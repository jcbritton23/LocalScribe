from __future__ import annotations

from dataclasses import dataclass
import re
import secrets
from typing import Mapping, Optional


TRUTHY_VALUES = {"1", "true", "yes", "on"}
DEFAULT_ALLOWED_ORIGINS = (
    "tauri://localhost",
    "https://tauri.localhost",
    "http://tauri.localhost",
    "http://localhost",
    "https://localhost",
    "http://127.0.0.1",
    "https://127.0.0.1",
)
DEFAULT_ALLOWED_ORIGIN_REGEX = (
    r"^(tauri://localhost|https?://tauri\.localhost(?::\d{1,5})?|"
    r"https?://(localhost|127\.0\.0\.1)(?::\d{1,5})?)$"
)


@dataclass(frozen=True)
class SidecarSecurityConfig:
    auth_token: str
    allow_origins: tuple[str, ...]
    allow_origin_regex: str
    allow_debug_endpoints: bool


def _stripped(value: Optional[str]) -> str:
    if value is None:
        return ""
    return str(value).strip()


def _is_truthy(value: Optional[str]) -> bool:
    return _stripped(value).lower() in TRUTHY_VALUES


def _split_csv(value: Optional[str]) -> list[str]:
    raw = _stripped(value)
    if not raw:
        return []
    out: list[str] = []
    for item in raw.split(","):
        cleaned = item.strip()
        if cleaned:
            out.append(cleaned)
    return out


def load_sidecar_security_config(env: Optional[Mapping[str, str]] = None) -> SidecarSecurityConfig:
    source: Mapping[str, str]
    if env is None:
        import os

        source = os.environ
    else:
        source = env

    token = _stripped(source.get("LOCALSCRIBE_SIDECAR_TOKEN"))
    custom_origins = _split_csv(source.get("LOCALSCRIBE_ATTACHMENTS_ALLOWED_ORIGINS"))
    # Keep insertion order while deduplicating.
    allow_origins = tuple(dict.fromkeys([*DEFAULT_ALLOWED_ORIGINS, *custom_origins]))
    allow_origin_regex = (
        _stripped(source.get("LOCALSCRIBE_ATTACHMENTS_ALLOWED_ORIGIN_REGEX"))
        or DEFAULT_ALLOWED_ORIGIN_REGEX
    )
    allow_debug_endpoints = _is_truthy(source.get("LOCALSCRIBE_ATTACHMENTS_DEBUG_ENDPOINTS"))

    return SidecarSecurityConfig(
        auth_token=token,
        allow_origins=allow_origins,
        allow_origin_regex=allow_origin_regex,
        allow_debug_endpoints=allow_debug_endpoints,
    )


def matching_allowed_origin(origin_header: Optional[str], config: SidecarSecurityConfig) -> Optional[str]:
    origin = _stripped(origin_header)
    if not origin:
        return None
    if origin in config.allow_origins:
        return origin
    try:
        if re.fullmatch(config.allow_origin_regex, origin):
            return origin
    except re.error:
        return None
    return None


def token_is_valid(incoming_token: Optional[str], config: SidecarSecurityConfig) -> bool:
    if not config.auth_token:
        return True
    candidate = _stripped(incoming_token)
    if not candidate:
        return False
    return secrets.compare_digest(candidate, config.auth_token)
