#!/usr/bin/env bash
#
# dev.sh — start and stop Voffice dev mode.
#
# Dev mode runs two processes side by side (see docs/CONTRIBUTING.md →
# "Development mode"):
#
#   1. the Rust server (cargo run) on :8080, with VOFFICE_ORIGIN pointed at the
#      Angular CLI dev-server origin so the WS upgrade origin-check passes
#   2. the Angular CLI dev server (bun run --cwd client dev) on :5173,
#      proxying /login,/signup,/me,/ws,/rtc,/admin,/maps,/fonts,/healthz to Rust
#
# Usage:
#   scripts/dev.sh start      start both servers (logs under .dev/)
#   scripts/dev.sh stop       stop both servers
#   scripts/dev.sh restart    stop, then start
#   scripts/dev.sh reseed-map stop, drop cached seed map row, then start
#   scripts/dev.sh status     show whether dev mode is running
#   scripts/dev.sh logs       tail the dev logs
#
# State (pidfile + logs) lives in .dev/ at the repo root (gitignored).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE_DIR="$REPO_ROOT/.dev"
PID_FILE="$STATE_DIR/dev.pid"
SERVER_LOG="$STATE_DIR/server.log"
CLIENT_LOG="$STATE_DIR/client.log"

DEV_PORT=5173

log() { printf '\033[1;34m[dev]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[dev]\033[0m %s\n' "$*" >&2; exit 1; }

# proc_start — kernel-reported start timestamp for PID reuse defense.
proc_start() {
  LC_ALL=C ps -p "$1" -o lstart= 2>/dev/null | sed 's/^ *//;s/ *$//'
}

# read_pids — load recorded "pid|start" entries (bash 3.2-safe). A stale
# legalese pid that was recycled by an unrelated process never matches its
# original start time, so status/stop will never signal an innocent process.
read_pids() {
  PIDS=()
  PSTARTS=()
  if [[ -f "$PID_FILE" ]]; then
    local line pid start
    while IFS= read -r line; do
      [[ -n "$line" ]] || continue
      [[ "$line" == *"|"* ]] || continue
      pid="${line%%|*}"
      start="${line#*|}"
      [[ "$pid" =~ ^[0-9]+$ && -n "$start" ]] || continue
      PIDS+=("$pid")
      PSTARTS+=("$start")
    done < "$PID_FILE"
  fi
}

# pid_owned — true if the PID exists and still has the recorded start time.
pid_owned() {
  local pid="$1" start="$2" current
  [[ -n "$pid" && -n "$start" ]] || return 1
  current="$(proc_start "$pid")"
  [[ -n "$current" && "$current" == "$start" ]]
}

# any_alive — true if any recorded live dev process is still running.
any_alive() {
  local i
  for i in "${!PIDS[@]}"; do
    if pid_owned "${PIDS[$i]}" "${PSTARTS[$i]}"; then
      return 0
    fi
  done
  return 1
}

# kill_tree — signal a process and all of its descendants (children first), so
# `cargo run`'s server binary and `bun run dev`'s vite child are stopped too.
kill_tree() {
  local sig="${1:-TERM}" pid="$2"
  local child
  for child in $(pgrep -P "$pid" 2>/dev/null || true); do
    kill_tree "$sig" "$child"
  done
  kill "-$sig" "$pid" 2>/dev/null || true
}

# wait_for_url — poll until the URL answers, the owning PID exits, or the
# timeout (seconds) elapses. Uses `localhost` (not 127.0.0.1) so IPv6-only
# listeners are reachable too.
wait_for_url() {
  local url="$1"
  local name="$2"
  local timeout="${3:-60}"
  local owner_pid="${4:-}"
  local tries=0
  until curl -fsS -o /dev/null "$url" 2>/dev/null; do
    if [[ -n "$owner_pid" ]] && ! kill -0 "$owner_pid" 2>/dev/null; then
      echo "  $name exited before answering $url" >&2
      return 1
    fi
    tries=$((tries + 1))
    if (( tries > timeout )); then
      echo "  $name did not come up at $url (gave up after ${timeout}s)" >&2
      return 1
    fi
    sleep 1
  done
}

# port_in_use — true if something is already listening on the port.
port_in_use() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}

cmd_start() {
  mkdir -p "$STATE_DIR"
  read_pids
  if any_alive; then
    die "dev mode is already running — scripts/dev.sh status"
  fi

  if [[ ! -f "$REPO_ROOT/.env" ]]; then
    die "missing $REPO_ROOT/.env — copy .env.example and fill in the secrets (README → Setup)"
  fi

  # shellcheck disable=SC1091
  set -a; source "$REPO_ROOT/.env"; set +a
  local server_port="${PORT:-8080}"

  # refuse to double-start: ports already taken (even without a pidfile)
  if port_in_use "$server_port"; then
    die "port :$server_port is already in use — is dev mode already running? (scripts/dev.sh status)"
  fi
  if port_in_use "$DEV_PORT"; then
    die "port :$DEV_PORT is already in use — is dev mode already running? (scripts/dev.sh status)"
  fi

  if [[ ! -d "$REPO_ROOT/node_modules" ]]; then
    log "workspace dependencies missing — running bun install"
    (cd "$REPO_ROOT" && bun install --frozen-lockfile) >> "$CLIENT_LOG" 2>&1
  fi

  log "starting Rust server on :$server_port (VOFFICE_ORIGIN=http://localhost:$DEV_PORT)"
  (
    cd "$REPO_ROOT"
    VOFFICE_ORIGIN="http://localhost:$DEV_PORT" \
      cargo run --manifest-path server/Cargo.toml
  ) >> "$SERVER_LOG" 2>&1 &
  local server_pid=$!

  log "starting Angular CLI dev server on :$DEV_PORT"
  (
    cd "$REPO_ROOT/client"
    # .env exports PORT for the Rust server; ng serve would otherwise bind to
    # it instead of angular.json's:5173 dev-server port.
    unset PORT
    bun run dev
  ) >> "$CLIENT_LOG" 2>&1 &
  local client_pid=$!

  printf '%s|%s\n%s|%s\n' \
    "$server_pid" "$(proc_start "$server_pid")" \
    "$client_pid" "$(proc_start "$client_pid")" > "$PID_FILE"

  # cold cargo builds can take a while — give the server a long leash
  if ! wait_for_url "http://localhost:$server_port/healthz" "Rust server" 300 "$server_pid"; then
    cmd_stop
    die "Rust server failed to start — see $SERVER_LOG"
  fi
  if ! wait_for_url "http://localhost:$DEV_PORT/" "Angular CLI dev server" 60 "$client_pid"; then
    cmd_stop
    die "Angular CLI dev server failed to start — see $CLIENT_LOG"
  fi

  log "dev mode is up:"
  log "  client → http://localhost:$DEV_PORT"
  log "  server → http://localhost:$server_port (proxied by Angular CLI dev server)"
  log "  logs   → scripts/dev.sh logs"
}

cmd_stop() {
  read_pids
  if ! any_alive; then
    log "dev mode is not running"
    rm -f "$PID_FILE"
    return 0
  fi
  local i pid attempts
  for i in "${!PIDS[@]}"; do
    if pid_owned "${PIDS[$i]}" "${PSTARTS[$i]}"; then
      log "stopping pid ${PIDS[$i]}"
      kill_tree TERM "${PIDS[$i]}"
    fi
  done
  # Wait for graceful shutdown so `restart` can rebind ports immediately
  # instead of racing a lingering child process.
  attempts=0
  while any_alive && (( attempts < 50 )); do
    sleep 0.1
    attempts=$((attempts + 1))
  done
  if any_alive; then
    for i in "${!PIDS[@]}"; do
      if pid_owned "${PIDS[$i]}" "${PSTARTS[$i]}"; then
        kill_tree KILL "${PIDS[$i]}"
      fi
    done
    attempts=0
    while any_alive && (( attempts < 20 )); do
      sleep 0.1
      attempts=$((attempts + 1))
    done
  fi
  rm -f "$PID_FILE"
  log "dev mode stopped"
}

cmd_status() {
  read_pids
  if any_alive; then
    log "dev mode is RUNNING:"
    local i pid
    for i in "${!PIDS[@]}"; do
      pid="${PIDS[$i]}"
      if pid_owned "$pid" "${PSTARTS[$i]}"; then
        log "  pid $pid — $(ps -p "$pid" -o command= 2>/dev/null || echo '?')"
      fi
    done
    log "  client → http://localhost:$DEV_PORT"
  else
    log "dev mode is not running"
    if [[ -f "$PID_FILE" ]]; then
      log "  (stale pidfile $PID_FILE — run scripts/dev.sh stop to clear)"
    fi
  fi
}

cmd_logs() {
  read_pids
  if ! any_alive; then
    log "dev mode is not running — showing the last log lines"
  fi
  tail -f "$SERVER_LOG" "$CLIENT_LOG"
}

cmd_reseed_map() {
  local data_dir="$REPO_ROOT/data"
  local space_id="voffice-v1"
  local db_backend=""
  local db_url=""
  if [[ -f "$REPO_ROOT/.env" ]]; then
    # shellcheck disable=SC1091
    set -a; source "$REPO_ROOT/.env"; set +a
    data_dir="${DATA_DIR:-$data_dir}"
    space_id="${VOFFICE_SPACE_ID:-$space_id}"
    db_backend="${VOFFICE_DB_BACKEND:-}"
    db_url="${VOFFICE_DB_URL:-}"
  fi
  if [[ -n "$db_backend" && "$db_backend" != "sqlite" ]] || [[ -n "$db_url" && "$db_url" != sqlite:* ]]; then
    die "reseed-map only supports the default SQLite backend"
  fi
  if [[ "$data_dir" != /* ]]; then
    data_dir="$REPO_ROOT/$data_dir"
  fi
  local db_path="$data_dir/voffice.sqlite3"
  if [[ -n "$db_url" ]]; then
    db_path="${db_url#sqlite://}"
    db_path="${db_path#sqlite:}"
    db_path="${db_path%%\?*}"
    if [[ "$db_path" != /* ]]; then
      db_path="$REPO_ROOT/$db_path"
    fi
  fi

  cmd_stop
  if [[ ! -f "$db_path" ]]; then
    log "no SQLite DB at $db_path — starting fresh so the server seeds maps/office.json"
  else
    command -v sqlite3 >/dev/null 2>&1 || die "sqlite3 is required for reseed-map"
    local escaped_space="${space_id//\'/\'\'}"
    local deleted
    deleted="$(sqlite3 "$db_path" "DELETE FROM maps WHERE space_id = '${escaped_space}' AND map_id = 'default' AND updated_by = 'seed'; SELECT changes();")"
    log "cleared $deleted cached seed map row(s) for space '$space_id' in $db_path"
  fi
  cmd_start
}

case "${1:-}" in
  start)      cmd_start ;;
  stop)       cmd_stop ;;
  restart)    cmd_stop; cmd_start ;;
  reseed-map) cmd_reseed_map ;;
  status)     cmd_status ;;
  logs)       cmd_logs ;;
  *)
    echo "usage: $0 {start|stop|restart|reseed-map|status|logs}" >&2
    exit 1
    ;;
esac
