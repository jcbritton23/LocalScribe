#!/usr/bin/env bash
curl -s localhost:${VITE_ATTACHMENTS_PORT:-43319}/healthz | grep 'ok' >/dev/null && echo OK || (echo FAIL; exit 1)
