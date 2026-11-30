#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST="${AGY_BRIDGE_HOST:-127.0.0.1}"
PORT="${AGY_BRIDGE_PORT:-3080}"
TOKEN="${AGY_BRIDGE_TOKEN:-}"
CWD_DIR="${AGY_BRIDGE_CWD:-$PWD}"
AGY_BIN_ARG="${AGY_BIN:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host|-H) HOST="$2"; shift 2 ;;
    --port|-p) PORT="$2"; shift 2 ;;
    --token|-t) TOKEN="$2"; shift 2 ;;
    --cwd|-C) CWD_DIR="$2"; shift 2 ;;
    --agy-bin) AGY_BIN_ARG="$2"; shift 2 ;;
    *) shift ;;
  esac
done

ARGS=(
  "$SCRIPT_DIR/packages/agy-dsh-bridge/bin/agy-bridge.mjs"
  --host "$HOST"
  --port "$PORT"
  --cwd "$CWD_DIR"
)
if [[ -n "$TOKEN" ]]; then
  ARGS+=(--token "$TOKEN")
fi
if [[ -n "$AGY_BIN_ARG" ]]; then
  ARGS+=(--agy-bin "$AGY_BIN_ARG")
fi

exec node "${ARGS[@]}"
