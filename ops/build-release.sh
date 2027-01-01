#!/usr/bin/env bash
# Build and package the Linux release artifact from the repo root.
#
# Runs Docker multi-stage `server/Dockerfile` (Rust release, embedded client),
# extracts the stripped binary + embedded assets/maps from the image, validates
# against source maps/placeholders/node artifacts, and writes a deterministic
# tar.gz plus sha256 checksum for ops/deploy.sh.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=ops/lib/common.sh
. "$SCRIPT_DIR/lib/common.sh"

OUT="dist/release.tar.gz"
CHECKSUM="dist/release.sha256"
while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT="${2:-}"; shift 2 ;;
    --checksum) CHECKSUM="${2:-}"; shift 2 ;;
    --help|-h)
      echo "usage: ops/build-release.sh --out dist/release.tar.gz --checksum dist/release.sha256"
      exit 0
      ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "$OUT" ] || die "--out is required"
[ -n "$CHECKSUM" ] || die "--checksum is required"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"
DIST_DIR="${VOFFICE_RELEASE_DIST:-$REPO_ROOT/client/dist}"
MAPS_DIR="${VOFFICE_RELEASE_MAPS:-$REPO_ROOT/maps}"
IMAGE="${VOFFICE_RELEASE_IMAGE:-voffice:release}"
PLATFORM="${VOFFICE_RELEASE_PLATFORM:-}"
VERSION="${VOFFICE_RELEASE_VERSION:-}"
if [ -z "$VERSION" ]; then
  VERSION="$(git describe --always --dirty 2>/dev/null || printf 'dev')"
fi
case "$VERSION" in
  ''|.|..|*[!A-Za-z0-9._-]*) die "release VERSION '$VERSION' must be a safe identifier" ;;
esac

for cmd in docker tar find cargo; do need_cmd "$cmd"; done
[ -f "$DIST_DIR/index.html" ] || die "client dist missing ($DIST_DIR/index.html) — run bun run build"
if grep -q "Rust-embed placeholder" "$DIST_DIR/index.html"; then
  die "client dist holds the placeholder index.html — run bun run build first"
fi
if find "$DIST_DIR" -name '*.map' -print | grep -q .; then
  die "production client dist contains source maps (*.map)"
fi
[ -f "$MAPS_DIR/office.json" ] || die "maps/office.json missing ($MAPS_DIR)"

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/voffice-release.XXXXXX")"
BUILD_CONTEXT="$(mktemp -d "${TMPDIR:-/tmp}/voffice-build-context.XXXXXX")"
CONTAINER=""
cleanup() {
  if [ -n "$CONTAINER" ]; then docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; fi
  rm -rf "$STAGE" "$BUILD_CONTEXT"
}
trap cleanup EXIT

# Assemble the Docker build context from the same (possibly overridden)
# client dist/maps that are validated and packaged below, so
# VOFFICE_RELEASE_DIST/MAPS cannot diverge from what lands in the image.
mkdir -p "$BUILD_CONTEXT/server" "$BUILD_CONTEXT/client" "$BUILD_CONTEXT/assets"
cp "$REPO_ROOT/server/Dockerfile" "$BUILD_CONTEXT/server/Dockerfile"
cp "$REPO_ROOT/server/Cargo.toml" "$REPO_ROOT/server/Cargo.lock" "$BUILD_CONTEXT/server/"
cp -R "$REPO_ROOT/server/contract" "$REPO_ROOT/server/tools" "$REPO_ROOT/server/src" "$REPO_ROOT/server/benches" "$BUILD_CONTEXT/server/"
cp -R "$DIST_DIR" "$BUILD_CONTEXT/client/dist"
cp -R "$MAPS_DIR" "$BUILD_CONTEXT/maps"
cp -R "$REPO_ROOT/assets/fonts" "$BUILD_CONTEXT/assets/fonts"

log "building Linux release image $IMAGE with Docker…"
BUILD_ARGS=(build --file server/Dockerfile --tag "$IMAGE")
if [ -n "$PLATFORM" ]; then BUILD_ARGS+=(--platform "$PLATFORM"); fi
docker "${BUILD_ARGS[@]}" "$BUILD_CONTEXT"
CONTAINER="$(docker create "$IMAGE")"
docker cp "$CONTAINER:/usr/local/bin/voffice-server" "$STAGE/voffice-server"
docker cp "$CONTAINER:/app/maps" "$STAGE/maps"
mkdir -p "$STAGE/client"
docker cp "$CONTAINER:/app/client/dist" "$STAGE/client/dist"
docker cp "$CONTAINER:/app/assets" "$STAGE/assets"
chmod 0755 "$STAGE/voffice-server"

[ -f "$STAGE/voffice-server" ] || die "image extraction produced no voffice-server"
magic="$(od -An -N4 -tx1 "$STAGE/voffice-server" 2>/dev/null | tr -d ' \n' || true)"
[ "$magic" = "7f454c46" ] || die "extracted voffice-server is not a Linux ELF binary"
[ -f "$STAGE/client/dist/index.html" ] || die "image extraction produced no client/dist"
if grep -q "Rust-embed placeholder" "$STAGE/client/dist/index.html"; then
  die "image client dist holds the placeholder index.html"
fi
[ -f "$STAGE/maps/office.json" ] || die "image extraction produced no maps/office.json"
[ -d "$STAGE/assets" ] || die "image extraction produced no assets directory"
if find "$STAGE" \( -name '*.map' -o -name '.env' -o -name '.env.*' -o -name 'node_modules' \) -print | grep -q .; then
  die "release staging contains source maps, env files or node build artifacts"
fi
printf '%s\n' "$VERSION" | write_atomic "$STAGE/VERSION" 0644
mkdir -p "$(dirname "$OUT")" "$(dirname "$CHECKSUM")"
PKG_TOOLS_BIN="$REPO_ROOT/server/target/release-tools/package-release"
PKG_RELEASE_BIN="$REPO_ROOT/server/target/release/package-release"
if [ -x "$PKG_TOOLS_BIN" ] && [ -x "$PKG_RELEASE_BIN" ]; then
  if [ "$PKG_RELEASE_BIN" -nt "$PKG_TOOLS_BIN" ]; then
    PKG_BIN="$PKG_RELEASE_BIN"
  else
    PKG_BIN="$PKG_TOOLS_BIN"
  fi
elif [ -x "$PKG_TOOLS_BIN" ]; then
  PKG_BIN="$PKG_TOOLS_BIN"
elif [ -x "$PKG_RELEASE_BIN" ]; then
  PKG_BIN="$PKG_RELEASE_BIN"
else
  cargo build --offline --profile release-tools --manifest-path "$REPO_ROOT/server/Cargo.toml" -p voffice-tools --bin package-release
  PKG_BIN="$PKG_TOOLS_BIN"
fi
"$PKG_BIN" "$STAGE" "$OUT"
DIGEST="$(sha256_file "$OUT")"
printf '%s  %s\n' "$DIGEST" "$(basename "$OUT")" | write_atomic "$CHECKSUM" 0644
log "release packaged: $OUT (sha256 $DIGEST)"
