#!/usr/bin/env bash
# Atomic rollback to the previous (or explicitly named) release with readiness
# verification; restores the pre-rollback release if the target fails health.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=ops/lib/common.sh
. "$SCRIPT_DIR/lib/common.sh"

TO=""
while [ $# -gt 0 ]; do
  case "$1" in
    --to) TO="${2:-}"; shift 2 ;;
    --help|-h)
      echo "usage: ops/rollback.sh [--to VERSION]"
      exit 0
      ;;
    *) die "unknown argument: $1" ;;
  esac
done

DEPLOY_ROOT="${VOFFICE_DEPLOY_ROOT:-/opt/voffice}"
SERVICE="${VOFFICE_SERVICE_NAME:-voffice.service}"
SYSTEMCTL="${VOFFICE_SYSTEMCTL:-systemctl}"
HEALTH_URL="${VOFFICE_HEALTH_URL:-http://127.0.0.1:8080/readyz}"
HEALTH_TIMEOUT="${VOFFICE_HEALTH_TIMEOUT:-15}"
RELEASES_DIR="$DEPLOY_ROOT/releases"
CURRENT="$DEPLOY_ROOT/current"
PREVIOUS="$DEPLOY_ROOT/previous"

for cmd in "$SYSTEMCTL" curl readlink date; do need_cmd "$cmd"; done
case "$HEALTH_TIMEOUT" in ''|*[!0-9]*) die "VOFFICE_HEALTH_TIMEOUT must be numeric seconds" ;; esac

CURRENT_TARGET=""
if [ -L "$CURRENT" ]; then CURRENT_TARGET="$(readlink "$CURRENT")"; fi
if [ -n "$TO" ]; then
  case "$TO" in *[!A-Za-z0-9._-]*) die "invalid version name" ;; esac
  TARGET="$RELEASES_DIR/$TO"
else
  [ -L "$PREVIOUS" ] || die "no previous release recorded"
  TARGET="$(readlink "$PREVIOUS")"
fi
[ -d "$TARGET" ] || die "rollback target release directory missing: $TARGET"

wait_health() {
  local deadline=$(( $(date +%s) + HEALTH_TIMEOUT ))
  while [ "$(date +%s)" -le "$deadline" ]; do
    if curl -fsS -m 2 "$HEALTH_URL" >/dev/null 2>&1; then return 0; fi
    sleep 0.25
  done
  return 1
}

atomic_symlink "$TARGET" "$CURRENT"
if ! "$SYSTEMCTL" restart "$SERVICE"; then
  log "rollback restart failed; restoring previous state"
  if [ -n "$CURRENT_TARGET" ]; then
    atomic_symlink "$CURRENT_TARGET" "$CURRENT"
    "$SYSTEMCTL" restart "$SERVICE" >/dev/null 2>&1 || true
  fi
  die "rollback failed: service restart failed"
fi
if ! wait_health; then
  log "rollback health check failed; restoring previous state"
  if [ -n "$CURRENT_TARGET" ]; then
    atomic_symlink "$CURRENT_TARGET" "$CURRENT"
    "$SYSTEMCTL" restart "$SERVICE" >/dev/null 2>&1 || true
    wait_health >/dev/null 2>&1 || true
  fi
  die "rollback failed: /readyz did not become healthy within ${HEALTH_TIMEOUT}s"
fi
if [ -n "$CURRENT_TARGET" ]; then atomic_symlink "$CURRENT_TARGET" "$PREVIOUS"; else rm -f "$PREVIOUS"; fi
log "rolled back to $(basename "$TARGET") (previous: ${CURRENT_TARGET:-none})"
