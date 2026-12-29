#!/bin/bash
set -euo pipefail

if [[ $# -eq 0 ]]; then
  exit 0
fi

ensure_signing_identity() {
  if [[ -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
    return 0
  fi

  local desired_team_id="${APPLE_TEAM_ID:-}"
  local identities
  identities="$(security find-identity -v -p codesigning 2>/dev/null | grep 'Developer ID Application:' || true)"
  if [[ -z "$identities" ]]; then
    return 0
  fi

  local -a candidates=()
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    if [[ -n "$desired_team_id" && "$line" != *"(${desired_team_id})"* ]]; then
      continue
    fi
    candidates+=("${line#*\"}")
    candidates[${#candidates[@]}-1]="${candidates[${#candidates[@]}-1]%\"*}"
  done <<< "$identities"

  if [[ ${#candidates[@]} -eq 1 ]]; then
    export APPLE_SIGNING_IDENTITY="${candidates[0]}"
    if [[ -z "$desired_team_id" && "${candidates[0]}" =~ \(([A-Z0-9]+)\)$ ]]; then
      export APPLE_TEAM_ID="${BASH_REMATCH[1]}"
    fi
    return 0
  fi

  if [[ ${#candidates[@]} -gt 1 ]]; then
    echo "Multiple Developer ID Application identities found; set APPLE_SIGNING_IDENTITY or APPLE_TEAM_ID." >&2
    exit 1
  fi
}

ensure_signing_identity

is_macho_file() {
  local target="$1"
  [[ -f "$target" ]] || return 1
  file -b "$target" 2>/dev/null | grep -q 'Mach-O'
}

is_macho_executable() {
  local target="$1"
  [[ -f "$target" ]] || return 1
  local desc
  desc="$(file -b "$target" 2>/dev/null || true)"
  [[ "$desc" == *"executable"* ]]
}

sign_path() {
  local target="$1"
  local -a cmd
  cmd=(codesign --force)
  if [[ -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
    cmd+=(--timestamp)
    if [[ -f "$target" ]] && is_macho_executable "$target"; then
      cmd+=(--options runtime)
    fi
    cmd+=(--sign "${APPLE_SIGNING_IDENTITY}")
  else
    cmd+=(--sign -)
  fi
  "${cmd[@]}" "$target" >/dev/null
}

sign_tree() {
  local root="$1"
  [[ -e "$root" ]] || return 0

  while IFS= read -r -d '' target; do
    if is_macho_file "$target"; then
      xcrun codesign --remove-signature "$target" >/dev/null 2>&1 || true
      sign_path "$target"
    fi
  done < <(find "$root" -type f -print0 2>/dev/null)

  while IFS= read -r -d '' framework; do
    sign_path "$framework"
  done < <(find "$root" -depth -type d -name '*.framework' -print0 2>/dev/null)
}

for root in "$@"; do
  sign_tree "$root"
done
