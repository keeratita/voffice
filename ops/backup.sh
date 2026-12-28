#!/usr/bin/env bash
# Nightly SQLite online backup + 7 daily / 4 weekly retention + optional age
# encrypted copy for off-droplet workstation pulls.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=ops/lib/common.sh
. "$SCRIPT_DIR/lib/common.sh"

DATA_DIR=""
BACKUP_DIR=""
DAY="$(date -u +%F)"
WEEKLY_DOW="${VOFFICE_WEEKLY_DOW:-0}"
RECIPIENT="${VOFFICE_BACKUP_RECIPIENT:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --data-dir) DATA_DIR="${2:-}"; shift 2 ;;
    --backup-dir) BACKUP_DIR="${2:-}"; shift 2 ;;
    --date) DAY="${2:-}"; shift 2 ;;
    --weekly-dow) WEEKLY_DOW="${2:-}"; shift 2 ;;
    --encrypt-recipient) RECIPIENT="${2:-}"; shift 2 ;;
    --help|-h)
      echo "usage: ops/backup.sh --data-dir DIR --backup-dir DIR [--date YYYY-MM-DD] [--weekly-dow 0-6] [--encrypt-recipient AGE_KEY]"
      exit 0
      ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "$DATA_DIR" ] || die "--data-dir is required"
[ -n "$BACKUP_DIR" ] || die "--backup-dir is required"
case "$DAY" in
  [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]) ;;
  *) die "--date must be YYYY-MM-DD" ;;
esac
[ "$(date_format "$DAY" "%Y-%m-%d")" = "$DAY" ] || die "--date is not a valid calendar date: $DAY"
case "$WEEKLY_DOW" in [0-6]) ;; *) die "--weekly-dow must be 0..6 (0=Sunday)" ;; esac
need_cmd sqlite3
DB="$DATA_DIR/voffice.sqlite3"
[ -f "$DB" ] || die "database not found: $DB"
DAILY="$BACKUP_DIR/daily"
WEEKLY="$BACKUP_DIR/weekly"
mkdir -p "$DAILY" "$WEEKLY"
chmod 0700 "$BACKUP_DIR" "$DAILY" "$WEEKLY"

TMP_FILES=()
cleanup() {
  local f
  for f in "${TMP_FILES[@]:-}"; do
    if [ -n "$f" ]; then
      rm -f "$f" 2>/dev/null || true
    fi
  done
}
trap cleanup EXIT

backup_to() {
  local dest="$1" tmp tmp_sql
  tmp="$(mktemp "${dest}.tmp.XXXXXX")"
  TMP_FILES+=("$tmp")
  rm -f "$tmp"
  # SQL string literal escaping (paths may contain single quotes from TMPDIR or DATA_DIR).
  tmp_sql="$(printf '%s' "$tmp" | sed "s/'/''/g")"
  sqlite3 "$DB" ".timeout 5000" ".backup '$tmp_sql'" >/dev/null
  [ "$(sqlite3 "$tmp" 'PRAGMA integrity_check;')" = "ok" ] || die "backup integrity_check failed for $dest"
  chmod 0600 "$tmp"
  mv -f "$tmp" "$dest"
}

ATT_DIR="$DATA_DIR/attachments"
backup_attachments() {
  local dest="$1" tmp
  [ -d "$ATT_DIR" ] || return 0
  [ -n "$(find "$ATT_DIR" -mindepth 1 -print -quit 2>/dev/null || true)" ] || return 0
  tmp="$(mktemp "${dest}.tmp.XXXXXX")"
  TMP_FILES+=("$tmp")
  rm -f "$tmp"
  tar -czf "$tmp" -C "$DATA_DIR" attachments
  chmod 0600 "$tmp"
  mv -f "$tmp" "$dest"
}

DAILY_FILE="$DAILY/$DAY.sqlite3"
backup_to "$DAILY_FILE"
backup_attachments "$DAILY/$DAY.attachments.tar.gz"
log "daily backup: $DAILY_FILE"

if [ "$(date_format "$DAY" "%w")" = "$WEEKLY_DOW" ]; then
  WEEKLY_FILE="$WEEKLY/$DAY.sqlite3"
  backup_to "$WEEKLY_FILE"
  backup_attachments "$WEEKLY/$DAY.attachments.tar.gz"
  log "weekly backup: $WEEKLY_FILE"
fi

if [ -n "$RECIPIENT" ]; then
  need_cmd age
  ENC_DIR="$BACKUP_DIR/encrypted"
  mkdir -p "$ENC_DIR"
  chmod 0700 "$ENC_DIR"
  ENC_FILE="$ENC_DIR/$DAY.sqlite3.age"
  TMP_ENC="$(mktemp "${ENC_FILE}.tmp.XXXXXX")"
  TMP_FILES+=("$TMP_ENC")
  rm -f "$TMP_ENC"
  age -r "$RECIPIENT" -o "$TMP_ENC" "$DAILY_FILE"
  [ -s "$TMP_ENC" ] || die "age produced an empty encrypted copy"
  chmod 0600 "$TMP_ENC"
  mv -f "$TMP_ENC" "$ENC_FILE"
  if [ -f "$DAILY/$DAY.attachments.tar.gz" ]; then
    ENC_ATT="$ENC_DIR/$DAY.attachments.tar.gz.age"
    TMP_ENC_ATT="$(mktemp "${ENC_ATT}.tmp.XXXXXX")"
    TMP_FILES+=("$TMP_ENC_ATT")
    rm -f "$TMP_ENC_ATT"
    age -r "$RECIPIENT" -o "$TMP_ENC_ATT" "$DAILY/$DAY.attachments.tar.gz"
    [ -s "$TMP_ENC_ATT" ] || die "age produced an empty encrypted attachment archive"
    chmod 0600 "$TMP_ENC_ATT"
    mv -f "$TMP_ENC_ATT" "$ENC_ATT"
  fi
  log "encrypted copy: $ENC_FILE"
fi

# Retention: keep newest 7 daily and newest 4 weekly dated backups exactly.
prune_to() {
  local dir="$1" pattern="$2" max="$3"
  while [ "$(find "$dir" -maxdepth 1 -type f -name "$pattern" | wc -l | tr -d ' ')" -gt "$max" ]; do
    oldest="$(find "$dir" -maxdepth 1 -type f -name "$pattern" | sort | head -n 1)"
    [ -n "$oldest" ] || break
    rm -f -- "$oldest"
  done
}
prune_to "$DAILY" '????-??-??.sqlite3' 7
prune_to "$DAILY" '????-??-??.attachments.tar.gz' 7
prune_to "$WEEKLY" '????-??-??.sqlite3' 4
prune_to "$WEEKLY" '????-??-??.attachments.tar.gz' 4
if [ -n "$RECIPIENT" ]; then
  prune_to "$BACKUP_DIR/encrypted" '????-??-??.sqlite3.age' 7
  prune_to "$BACKUP_DIR/encrypted" '????-??-??.attachments.tar.gz.age' 7
fi
