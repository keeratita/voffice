#!/usr/bin/env bash
# Atomic versioned release deploy for the vOffice host.
#
# Verifies the release sha256, validates the extracted tree (binary, dist,
# maps, VERSION, no source maps), switches /opt/voffice/current atomically,
# restarts the systemd service, waits for /readyz and automatically reverts
# both symlink + service to the previous release on any failure.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=ops/lib/common.sh
. "$SCRIPT_DIR/lib/common.sh"

RELEASE=""
CHECKSUM=""
while [ $# -gt 0 ]; do
  case "$1" in
    --release) RELEASE="${2:-}"; shift 2 ;;
    --checksum) CHECKSUM="${2:-}"; shift 2 ;;
    --help|-h)
      echo "usage: ops/deploy.sh --release FILE.tar.gz --checksum FILE.sha256"
      echo "env: VOFFICE_DEPLOY_ROOT (default /opt/voffice), VOFFICE_HEALTH_URL, VOFFICE_HEALTH_TIMEOUT"
      exit 0
      ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "$RELEASE" ] || die "--release is required"
[ -n "$CHECKSUM" ] || die "--checksum is required"
[ -f "$RELEASE" ] || die "release archive not found: $RELEASE"
[ -f "$CHECKSUM" ] || die "checksum file not found: $CHECKSUM"

DEPLOY_ROOT="${VOFFICE_DEPLOY_ROOT:-/opt/voffice}"
SERVICE="${VOFFICE_SERVICE_NAME:-voffice.service}"
SYSTEMCTL="${VOFFICE_SYSTEMCTL:-systemctl}"
HEALTH_URL="${VOFFICE_HEALTH_URL:-http://127.0.0.1:8080/readyz}"
HEALTH_TIMEOUT="${VOFFICE_HEALTH_TIMEOUT:-15}"
RELEASES_DIR="$DEPLOY_ROOT/releases"
CURRENT="$DEPLOY_ROOT/current"
PREVIOUS="$DEPLOY_ROOT/previous"

for cmd in tar sha256sum shasum openssl "$SYSTEMCTL" curl awk sed find mktemp; do
  if [ "$cmd" = "sha256sum" ] || [ "$cmd" = "shasum" ] || [ "$cmd" = "openssl" ]; then continue; fi
  need_cmd "$cmd"
done
case "$HEALTH_TIMEOUT" in ''|*[!0-9]*) die "VOFFICE_HEALTH_TIMEOUT must be numeric seconds" ;; esac
[ "$HEALTH_TIMEOUT" -ge 1 ] || die "VOFFICE_HEALTH_TIMEOUT must be >= 1"

wait_health() {
  local deadline=$(( $(date +%s) + HEALTH_TIMEOUT ))
  while [ "$(date +%s)" -le "$deadline" ]; do
    if curl -fsS -m 2 "$HEALTH_URL" >/dev/null 2>&1; then return 0; fi
    sleep 0.25
  done
  return 1
}

restart_service() {
  "$SYSTEMCTL" restart "$SERVICE"
}

# 1) Checksum first: a bad archive must never touch an existing deployment.
EXPECTED_LINE="$(head -n 1 "$CHECKSUM" | tr -d '\r')"
EXPECTED="$(printf '%s\n' "$EXPECTED_LINE" | awk '{print $1}' | tr 'A-F' 'a-f')"
case "$EXPECTED" in
  [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]*) ;;
  *) die "checksum file does not start with a sha256 hex digest" ;;
esac
[ "${#EXPECTED}" -eq 64 ] || die "checksum digest must be 64 hex chars"
ACTUAL="$(sha256_file "$RELEASE" | tr 'A-F' 'a-f')"
[ "$ACTUAL" = "$EXPECTED" ] || die "checksum mismatch for $RELEASE (expected $EXPECTED, got $ACTUAL)"

# 2) Archive path safety + extraction.
if tar -tzf "$RELEASE" | grep -E '(^/|(^|/)\.\.(/|$))' >/dev/null 2>&1; then
  die "release archive contains absolute or parent-traversal paths"
fi
mkdir -p "$RELEASES_DIR"
STAGING="$(mktemp -d "$RELEASES_DIR/.staging.XXXXXX")"
cleanup() {
  if [ -n "${STAGING:-}" ] && [ -d "$STAGING" ]; then rm -rf "$STAGING"; fi
  rm -f "${CURRENT}.next.$$" 2>/dev/null || true
}
trap cleanup EXIT
tar -xzf "$RELEASE" -C "$STAGING"

[ -f "$STAGING/voffice-server" ] || die "release is missing voffice-server"
[ -x "$STAGING/voffice-server" ] || die "release voffice-server is not executable"
ELF_MAGIC="$(od -An -N4 -tx1 "$STAGING/voffice-server" 2>/dev/null | tr -d ' \n' || true)"
[ "$ELF_MAGIC" = "7f454c46" ] || die "release voffice-server is not a Linux ELF binary"
[ -d "$STAGING/assets" ] || die "release is missing assets/"
[ -f "$STAGING/client/dist/index.html" ] || die "release is missing client/dist/index.html"
if grep -q "Rust-embed placeholder" "$STAGING/client/dist/index.html"; then
  die "release contains the placeholder index.html, not a production build"
fi
[ -f "$STAGING/maps/office.json" ] || die "release is missing maps/office.json"
[ -f "$STAGING/VERSION" ] || die "release is missing VERSION"
if find "$STAGING" -name '*.map' -print | grep -q .; then
  die "release contains source maps (*.map)"
fi
if find "$STAGING" -type l -print | grep -q .; then
  die "release must contain regular files only (symlink found)"
fi
VERSION="$(tr -d ' \r\n' < "$STAGING/VERSION")"
case "$VERSION" in
  ''|.|..|*[!A-Za-z0-9._-]*) die "release VERSION '$VERSION' must be a safe identifier" ;;
esac
TARGET="$RELEASES_DIR/$VERSION"
[ ! -e "$TARGET" ] || die "release $VERSION already exists at $TARGET"
chmod a+rX "$STAGING" "$STAGING/voffice-server"
# Caddy serves static files from the release tree as its own unprivileged user.
chmod -R a+rX "$STAGING"
mv "$STAGING" "$TARGET"
STAGING=""

# 3) Switch symlink atomically, restart, wait for readiness; revert on failure.
OLD_TARGET=""
if [ -L "$CURRENT" ]; then OLD_TARGET="$(readlink "$CURRENT")"; fi
rollback_link() {
  if [ -n "$OLD_TARGET" ]; then
    atomic_symlink "$OLD_TARGET" "$CURRENT"
    restart_service >/dev/null 2>&1 || log "warning: old service restart also failed"
  else
    rm -f "$CURRENT"
    "$SYSTEMCTL" stop "$SERVICE" >/dev/null 2>&1 || true
  fi
}
rollback_and_prune() {
  rollback_link
  # A failed release must not occupy the versioned release slot; a later
  # retry/repackage with the same VERSION would otherwise be refused forever.
  if [ -n "${TARGET:-}" ] && [ -d "$TARGET" ]; then rm -rf "$TARGET"; fi
}
atomic_symlink "$TARGET" "$CURRENT"
if ! restart_service; then
  log "service restart failed for release $VERSION; reverting"
  rollback_and_prune
  die "deploy failed: service restart failed (previous release kept)"
fi
if ! wait_health; then
  log "health check failed at $HEALTH_URL for release $VERSION; reverting"
  rollback_and_prune
  die "deploy failed: /readyz did not become healthy within ${HEALTH_TIMEOUT}s (previous release kept)"
fi

if [ -n "$OLD_TARGET" ]; then atomic_symlink "$OLD_TARGET" "$PREVIOUS"; else rm -f "$PREVIOUS"; fi
log "deployed $VERSION to $CURRENT (previous: ${OLD_TARGET:-none})"
