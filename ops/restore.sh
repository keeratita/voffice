#!/usr/bin/env bash
# Restore a SQLite backup (plain or age-encrypted) into a fresh DATA_DIR; fails
# closed on corrupt files or non-empty targets unless --force is given.
set -euo pipefail
umask 077
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=ops/lib/common.sh
. "$SCRIPT_DIR/lib/common.sh"

BACKUP=""
DATA_DIR=""
IDENTITY=""
FORCE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --backup) BACKUP="${2:-}"; shift 2 ;;
    --data-dir) DATA_DIR="${2:-}"; shift 2 ;;
    --identity) IDENTITY="${2:-}"; shift 2 ;;
    --force) FORCE=1; shift ;;
    --help|-h)
      echo "usage: ops/restore.sh --backup FILE[.age] --data-dir DIR [--identity AGE_IDENTITY] [--force]"
      exit 0
      ;;
    *) die "unknown argument: $1" ;;
  esac
done
SERVICE="${VOFFICE_SERVICE_NAME:-voffice.service}"
[ -n "$BACKUP" ] || die "--backup is required"
[ -n "$DATA_DIR" ] || die "--data-dir is required"
[ -f "$BACKUP" ] || die "backup not found: $BACKUP"
need_cmd sqlite3
mkdir -p "$DATA_DIR"
chmod 0700 "$DATA_DIR"
TMPDIR_RESTORE="$(mktemp -d "${TMPDIR:-/tmp}/voffice-restore.XXXXXX")"
trap 'rm -rf "$TMPDIR_RESTORE"' EXIT

SRC="$BACKUP"
case "$BACKUP" in
  *.age)
    [ -n "$IDENTITY" ] || die "encrypted backup requires --identity"
    [ -f "$IDENTITY" ] || die "identity file not found: $IDENTITY"
    need_cmd age
    SRC="$TMPDIR_RESTORE/decrypted.sqlite3"
    age -d -i "$IDENTITY" -o "$SRC" "$BACKUP"
    [ -s "$SRC" ] || die "age decryption produced an empty file"
    ;;
esac
[ "$(sqlite3 "$SRC" 'PRAGMA integrity_check;')" = "ok" ] || die "backup failed SQLite integrity_check"
DEST="$DATA_DIR/voffice.sqlite3"
# Refuse to overwrite the live database while the service is running: moving a
# snapshot over an open SQLite file (and deleting its WAL) would corrupt it.
# Take the service offline first (systemctl stop voffice.service), restore,
# then start it again.
RESOLVED_DATA_DIR="$(cd "$DATA_DIR" 2>/dev/null && pwd || printf '%s' "$DATA_DIR")"
if [ -e "$DEST" ] && command -v systemctl >/dev/null 2>&1; then
  if [ "$RESOLVED_DATA_DIR" = "/var/lib/voffice" ] ||
     [ "${VOFFICE_DATA_DIR:-}" = "$RESOLVED_DATA_DIR" ]; then
    if systemctl is-active --quiet "$SERVICE" 2>/dev/null; then
      die "service $SERVICE is active with $DEST open — stop it before restoring (systemctl stop $SERVICE)"
    fi
  fi
fi
if [ -e "$DEST" ] && [ "$FORCE" != "1" ]; then
  die "refusing to overwrite existing $DEST (pass --force)"
fi
TMP_DB="$(mktemp "${DEST}.tmp.XXXXXX")"
rm -f "$TMP_DB"
cp "$SRC" "$TMP_DB"
chmod 0600 "$TMP_DB"
# Preserve ownership of the existing DB / data directory when restoring as
# root (e.g. sudo restore into the voffice-owned live DATA_DIR).
OWNER_REF="$DATA_DIR"
if [ -e "$DEST" ]; then OWNER_REF="$DEST"; fi
if [ "$(id -u)" = "0" ]; then
  if stat -c '%u:%g' "$OWNER_REF" >/dev/null 2>&1; then
    OWNER_GROUP="$(stat -c '%u:%g' "$OWNER_REF")"
  else
    OWNER_GROUP="$(stat -f '%u:%g' "$OWNER_REF")"
  fi
  chown "$OWNER_GROUP" "$TMP_DB"
  chown "$OWNER_GROUP" "$DATA_DIR" 2>/dev/null || true
fi
# Remove any stale WAL/SHM sidecars before atomically installing the restored DB.
rm -f "$DEST-wal" "$DEST-shm"
mv -f "$TMP_DB" "$DEST"
[ "$(sqlite3 "$DEST" 'PRAGMA integrity_check;')" = "ok" ] || die "restored database failed integrity_check"
# SQLite may recreate empty sidecars while opening a WAL-mode DB; clean them so
# the restored snapshot is self-contained (the server recreates them on boot).
rm -f "$DEST-wal" "$DEST-shm"
# Restore optional sibling disk-attachments archive if present.
ATT_SRC=""
case "$BACKUP" in
  *.sqlite3.age)
    cand="${BACKUP%.sqlite3.age}.attachments.tar.gz.age"
    if [ -f "$cand" ]; then
      ATT_SRC="$TMPDIR_RESTORE/attachments.tar.gz"
      age -d -i "$IDENTITY" -o "$ATT_SRC" "$cand"
      [ -s "$ATT_SRC" ] || die "age decryption produced an empty attachment archive"
    fi
    ;;
  *.sqlite3)
    cand="${BACKUP%.sqlite3}.attachments.tar.gz"
    if [ -f "$cand" ]; then
      ATT_SRC="$cand"
    fi
    ;;
esac
if [ -n "$ATT_SRC" ]; then
  if tar -tzf "$ATT_SRC" | grep -Eq '^/|(^|/)\.\.(/|$)'; then
    die "attachment archive contains unsafe path entries"
  fi
  rm -rf "$TMPDIR_RESTORE/att"
  mkdir -p "$TMPDIR_RESTORE/att"
  tar -xzf "$ATT_SRC" -C "$TMPDIR_RESTORE/att"
  [ -d "$TMPDIR_RESTORE/att/attachments" ] || die "attachment archive missing top-level attachments/"
  rm -rf "$DATA_DIR/attachments"
  mv "$TMPDIR_RESTORE/att/attachments" "$DATA_DIR/attachments"
  chmod 0700 "$DATA_DIR/attachments"
  find "$DATA_DIR/attachments" -type f -exec chmod 0600 {} +
  log "restored $DATA_DIR/attachments from $(basename "$ATT_SRC")"
fi
log "restored $DEST from $(basename "$BACKUP")"
