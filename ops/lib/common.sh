#!/usr/bin/env bash
# Shared shell helpers for the vOffice ops toolkit (bash 3.2+ / Ubuntu/Debian).

log() { printf 'ops: %s\n' "$*" >&2; }
die() { printf 'ops error: %s\n' "$*" >&2; exit 1; }
need_cmd() { command -v "$1" >/dev/null 2>&1 || die "missing required command: $1"; }

# Write stdin to a file atomically, but only when bytes changed.
# Usage: write_atomic <dest> <mode>
write_atomic() {
  local dest="$1" mode="$2" dir tmp
  dir="$(dirname "$dest")"
  mkdir -p "$dir"
  tmp="$(mktemp "${dest}.tmp.XXXXXX")" || die "cannot create temp file for $dest"
  cat > "$tmp"
  if [ -f "$dest" ] && cmp -s "$tmp" "$dest"; then
    rm -f "$tmp"
    chmod "$mode" "$dest" 2>/dev/null || true
    return 0
  fi
  chmod "$mode" "$tmp"
  mv -f "$tmp" "$dest"
}

# Atomically replace/create a symlink: temp symlink + rename(2) via mv.
# Usage: atomic_symlink <target> <link>
atomic_symlink() {
  local target="$1" link="$2" dir tmp
  dir="$(dirname "$link")"
  mkdir -p "$dir"
  tmp="${link}.next.$$"
  rm -f "$tmp"
  ln -s "$target" "$tmp"
  case "$(uname -s)" in
    Darwin) mv -f -h "$tmp" "$link" ;;
    *) mv -T -f "$tmp" "$link" ;;
  esac
}

# SHA-256 of a file across GNU coreutils (Linux) / BSD shasum (macOS).
sha256_file() {
  local file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$file" | awk '{print $NF}'
  else
    die "no sha256 utility (sha256sum/shasum/openssl)"
  fi
}

rand_hex() {
  local bytes="${1:-32}"
  if [ -r /dev/urandom ]; then
    od -An -N"$bytes" -tx1 /dev/urandom | tr -d ' \n'
  else
    openssl rand -hex "$bytes"
  fi
}

# Portable date-cell query for YYYY-MM-DD (macOS BSD date / GNU date).
date_format() {
  local day="$1" fmt="$2"
  if date -u -j -f "%Y-%m-%d" "$day" "+$fmt" >/dev/null 2>&1; then
    date -u -j -f "%Y-%m-%d" "$day" "+$fmt"
  else
    date -u -d "$day" "+$fmt"
  fi
}
