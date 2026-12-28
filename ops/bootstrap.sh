#!/usr/bin/env bash
# Idempotent Ubuntu/Debian bootstrap for the vOffice single-binary host.
#
# Installs packages, creates the unprivileged service user/directories,
# renders hardened systemd/Caddy/journald/coturn configs, applies default-deny
# firewall rules, and copies the backup/restore helpers. Safe to run repeatedly:
# files are written atomically only when bytes change and existing secrets are
# preserved.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=ops/lib/common.sh
. "$SCRIPT_DIR/lib/common.sh"

TURN_MODE="${VOFFICE_TURN_ENABLED:-off}"
while [ $# -gt 0 ]; do
  case "$1" in
    --turn)
      [ $# -ge 2 ] || die "--turn requires on|off"
      TURN_MODE="$2"
      shift 2
      ;;
    --help|-h)
      echo "usage: ops/bootstrap.sh [--turn on|off]  (env: VOFFICE_DOMAIN required)"
      exit 0
      ;;
    *) die "unknown argument: $1" ;;
  esac
done
case "$TURN_MODE" in
  1|true|TRUE|on|ON|yes|YES) TURN_FLAG=1 ;;
  0|false|FALSE|off|OFF|no|NO) TURN_FLAG=0 ;;
  *) die "--turn/VOFFICE_TURN_ENABLED must be on or off (got '$TURN_MODE')" ;;
esac

ROOT_RAW="${VOFFICE_BOOTSTRAP_ROOT:-/}"
[ -n "$ROOT_RAW" ] || die "VOFFICE_BOOTSTRAP_ROOT cannot be empty"
case "$ROOT_RAW" in
  */) ROOT_PREFIX="${ROOT_RAW%/}" ;;
  *) ROOT_PREFIX="$ROOT_RAW" ;;
esac
[ "$ROOT_RAW" = "/" ] && ROOT_PREFIX=""
rp() {
  if [ -z "$ROOT_PREFIX" ]; then printf '%s' "$1"; else printf '%s%s' "$ROOT_PREFIX" "$1"; fi
}
# An offline root stages rendered files on disk only. Host package, user,
# service and firewall mutations are only performed against the real root.
ONLINE=1
if [ -n "$ROOT_PREFIX" ]; then ONLINE=0; fi
if [ "$ONLINE" = "1" ] && [ "$(id -u)" != "0" ]; then
  die "run bootstrap as root (or set VOFFICE_BOOTSTRAP_ROOT for an offline root)"
fi

DOMAIN="${VOFFICE_DOMAIN:-}"
[ -n "$DOMAIN" ] || die "VOFFICE_DOMAIN is required"
case "$DOMAIN" in
  *[!A-Za-z0-9.-]*|.*|*.|*..*) die "VOFFICE_DOMAIN must be a plain hostname" ;;
esac
LE_EMAIL="${VOFFICE_LE_EMAIL:-admin@$DOMAIN}"
case "$LE_EMAIL" in
  *[!A-Za-z0-9._@+-]*|*@|@*) die "VOFFICE_LE_EMAIL looks invalid" ;;
esac
PORT="${PORT:-8080}"
case "$PORT" in ''|*[!0-9]*) die "PORT must be numeric" ;; esac
if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then die "PORT out of range"; fi
UPSTREAM="${VOFFICE_UPSTREAM:-127.0.0.1:$PORT}"
case "$UPSTREAM" in *[!A-Za-z0-9.:-]*) die "VOFFICE_UPSTREAM looks invalid" ;; esac
MEMORY_MAX="${VOFFICE_MEMORY_MAX:-300M}"
MEMORY_HIGH="${VOFFICE_MEMORY_HIGH:-240M}"
LIMIT_NOFILE="${VOFFICE_LIMIT_NOFILE:-4096}"
TASKS_MAX="${VOFFICE_TASKS_MAX:-128}"
for mem in "$MEMORY_MAX" "$MEMORY_HIGH"; do
  case "$mem" in ''|*[!0-9KMGkmg]*) die "memory cap '$mem' must look like 300M" ;; esac
done
for lim in "$LIMIT_NOFILE" "$TASKS_MAX"; do
  case "$lim" in ''|*[!0-9]*) die "systemd limit '$lim' must be numeric" ;; esac
done
if [ "$LIMIT_NOFILE" -lt 1024 ] || [ "$LIMIT_NOFILE" -gt 1048576 ]; then
  die "VOFFICE_LIMIT_NOFILE out of range"
fi
if [ "$TASKS_MAX" -lt 32 ] || [ "$TASKS_MAX" -gt 65536 ]; then
  die "VOFFICE_TASKS_MAX out of range"
fi
SSH_PORT="${VOFFICE_SSH_PORT:-22}"
case "$SSH_PORT" in ''|*[!0-9]*) die "VOFFICE_SSH_PORT must be numeric" ;; esac
if [ "$SSH_PORT" -lt 1 ] || [ "$SSH_PORT" -gt 65535 ]; then die "SSH port out of range"; fi
SSH_ALLOW_FROM="${VOFFICE_SSH_ALLOW_FROM:-any}"
case "$SSH_ALLOW_FROM" in
  any) ;;
  *[!A-Za-z0-9.:/-]*) die "VOFFICE_SSH_ALLOW_FROM must be 'any' or an IP/CIDR" ;;
esac
TURN_HOST="${VOFFICE_TURN_HOST:-$DOMAIN}"
case "$TURN_HOST" in *[!A-Za-z0-9.-]*) die "VOFFICE_TURN_HOST looks invalid" ;; esac
TURN_PORT="${VOFFICE_TURN_PORT:-3478}"
TURN_TLS_PORT="${VOFFICE_TURN_TLS_PORT:-5349}"
TURN_MIN_PORT="${VOFFICE_TURN_MIN_PORT:-49160}"
TURN_MAX_PORT="${VOFFICE_TURN_MAX_PORT:-49200}"
for p in "$TURN_PORT" "$TURN_TLS_PORT" "$TURN_MIN_PORT" "$TURN_MAX_PORT"; do
  case "$p" in ''|*[!0-9]*) die "TURN port '$p' must be numeric" ;; esac
  if [ "$p" -lt 1024 ] || [ "$p" -gt 65535 ]; then
    die "TURN ports must be in 1024..65535"
  fi
done
[ "$TURN_MIN_PORT" -lt "$TURN_MAX_PORT" ] || die "TURN relay min must be below max"
[ $((TURN_MAX_PORT - TURN_MIN_PORT)) -le 64 ] || die "TURN relay range exceeds the capped 64-port window"
[ "$TURN_PORT" != "$TURN_TLS_PORT" ] || die "TURN UDP and TLS ports must differ"
TURN_TLS_CERT="${VOFFICE_TURN_TLS_CERT:-}"
TURN_TLS_KEY="${VOFFICE_TURN_TLS_KEY:-}"
TURN_TLS_ENABLED=0
if [ -n "$TURN_TLS_CERT" ] || [ -n "$TURN_TLS_KEY" ]; then
  if [ -z "$TURN_TLS_CERT" ] || [ -z "$TURN_TLS_KEY" ]; then
    die "VOFFICE_TURN_TLS_CERT and VOFFICE_TURN_TLS_KEY must be supplied together"
  fi
  if [ ! -f "$TURN_TLS_CERT" ] || [ ! -r "$TURN_TLS_CERT" ]; then
    die "VOFFICE_TURN_TLS_CERT is not a readable file: $TURN_TLS_CERT"
  fi
  if [ ! -f "$TURN_TLS_KEY" ] || [ ! -r "$TURN_TLS_KEY" ]; then
    die "VOFFICE_TURN_TLS_KEY is not a readable file: $TURN_TLS_KEY"
  fi
  TURN_TLS_ENABLED=1
fi

for cmd in id mkdir chmod cp sed awk mktemp stat; do need_cmd "$cmd"; done
PKG_LIST="caddy ufw sqlite3 curl age openssh-server"
if [ "$TURN_FLAG" = "1" ]; then PKG_LIST="$PKG_LIST coturn"; fi
if [ "$ONLINE" = "1" ]; then
  for cmd in apt-get useradd chown systemctl ufw; do need_cmd "$cmd"; done
  # -- packages (idempotent marker records the installed set) ---------------
  MARKER="$(rp /var/lib/voffice/.bootstrap-packages)"
  mkdir -p "$(dirname "$MARKER")"
  if [ ! -f "$MARKER" ] || [ "$(cat "$MARKER")" != "$PKG_LIST" ]; then
    apt-get update -qq
    # shellcheck disable=SC2086
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $PKG_LIST
    printf '%s' "$PKG_LIST" | write_atomic "$MARKER" 0600
  fi

  # -- user ----------------------------------------------------------------
  if ! id -u voffice >/dev/null 2>&1; then
    useradd --system --user-group --home-dir "$(rp /var/lib/voffice)" \
      --shell /usr/sbin/nologin voffice
  fi
else
  log "offline root $ROOT_PREFIX: skipping package/user/service/firewall host mutations"
fi

for dir in \
  "$(rp /etc/voffice)" "$(rp /etc/caddy)" "$(rp /etc/systemd/system)" \
  "$(rp /etc/systemd/journald.conf.d)" "$(rp /etc/coturn)" \
  "$(rp /etc/ssh/sshd_config.d)" "$(rp /opt/voffice)" \
  "$(rp /opt/voffice/releases)" "$(rp /var/lib/voffice)" \
  "$(rp /var/backups/voffice)" "$(rp /usr/local/lib/voffice/ops/lib)"; do
  mkdir -p "$dir"
done
chmod 0750 "$(rp /etc/voffice)"
# /opt/voffice is a root-owned deployment tree: Caddy only needs read/traverse,
# and the compromised app user must not be able to replace releases/static
# files. Backups are root-only too (the backup unit runs privileged and is
# protected by systemd sandboxing), so the app user cannot tamper with them.
chmod 0755 "$(rp /opt/voffice)" "$(rp /opt/voffice/releases)"
chmod 0700 "$(rp /var/lib/voffice)"
chmod 0700 "$(rp /var/backups/voffice)"
if [ "$ONLINE" = "1" ]; then
  chown -R voffice:voffice "$(rp /var/lib/voffice)"
  chown -R root:root "$(rp /opt/voffice)" "$(rp /var/backups/voffice)"
fi

# -- environment file (secrets generated once and preserved) ----------------
ENV_FILE="$(rp /etc/voffice/voffice.env)"

set_env_kv() {
  local file="$1" key="$2" value="$3" tmp
  tmp="$(mktemp)"
  awk -v k="$key" -v v="$value" '
    BEGIN { done = 0 }
    $0 ~ ("^" k "=") { if (!done) { print k "=" v; done = 1 }; next }
    { print }
    END { if (!done) print k "=" v }
  ' "$file" > "$tmp"
  write_atomic "$file" 0600 < "$tmp"
  rm -f "$tmp"
}

env_get() {
  local file="$1" key="$2"
  awk -F= -v k="$key" '$1 == k { sub(/^[^=]*=/, ""); print; exit }' "$file"
}

if [ ! -f "$ENV_FILE" ]; then
  SESSION_SECRET_VAL="$(rand_hex 32)"
  INVITE_VAL="${VOFFICE_INVITE:-$(rand_hex 16)}"
  TMP_ENV="$(mktemp)"
  cat > "$TMP_ENV" <<ENV
# Generated by ops/bootstrap.sh. Existing secrets are preserved on reruns.
PORT=$PORT
VOFFICE_ORIGIN=https://$DOMAIN
VOFFICE_MAP=maps/office.json
DATA_DIR=/var/lib/voffice
SESSION_SECRET=$SESSION_SECRET_VAL
VOFFICE_INVITE=$INVITE_VAL
VOFFICE_TURN_DISABLED=1
VOFFICE_TURN_HOST=
VOFFICE_TURN_PORT=$TURN_PORT
VOFFICE_TURN_TLS_PORT=0
VOFFICE_TURN_TTL_SECONDS=3600
VOFFICE_TURN_SECRET=
# Set VOFFICE_ADMIN_USER / VOFFICE_ADMIN_PASSWORD on first boot, or run:
#   /opt/voffice/current/voffice-server seed-admin --username <u> --password <p>
ENV
  write_atomic "$ENV_FILE" 0600 < "$TMP_ENV"
  rm -f "$TMP_ENV"
fi
# Reconcile managed non-secret keys on reruns (changed domain/port), while
# preserving existing secrets.
set_env_kv "$ENV_FILE" PORT "$PORT"
set_env_kv "$ENV_FILE" VOFFICE_ORIGIN "https://$DOMAIN"
set_env_kv "$ENV_FILE" VOFFICE_MAP maps/office.json
set_env_kv "$ENV_FILE" DATA_DIR /var/lib/voffice
EXISTING_SESSION_SECRET="$(env_get "$ENV_FILE" SESSION_SECRET)"
if [ -z "$EXISTING_SESSION_SECRET" ]; then
  set_env_kv "$ENV_FILE" SESSION_SECRET "$(rand_hex 32)"
fi
EXISTING_INVITE="$(env_get "$ENV_FILE" VOFFICE_INVITE)"
if [ -z "$EXISTING_INVITE" ]; then
  set_env_kv "$ENV_FILE" VOFFICE_INVITE "${VOFFICE_INVITE:-$(rand_hex 16)}"
fi
chmod 0600 "$ENV_FILE"

if [ "$TURN_FLAG" = "1" ]; then
  EXISTING_TURN_SECRET="$(env_get "$ENV_FILE" VOFFICE_TURN_SECRET)"
  TURN_SECRET="${VOFFICE_TURN_SECRET:-$EXISTING_TURN_SECRET}"
  if [ -z "$TURN_SECRET" ]; then TURN_SECRET="$(rand_hex 32)"; fi
  case "$TURN_SECRET" in *[!A-Za-z0-9._-]*) die "VOFFICE_TURN_SECRET must be URL-safe opaque text" ;; esac
  set_env_kv "$ENV_FILE" VOFFICE_TURN_DISABLED 0
  set_env_kv "$ENV_FILE" VOFFICE_TURN_HOST "$TURN_HOST"
  set_env_kv "$ENV_FILE" VOFFICE_TURN_PORT "$TURN_PORT"
  if [ "$TURN_TLS_ENABLED" = "1" ]; then
    set_env_kv "$ENV_FILE" VOFFICE_TURN_TLS_PORT "$TURN_TLS_PORT"
  else
    set_env_kv "$ENV_FILE" VOFFICE_TURN_TLS_PORT 0
  fi
  set_env_kv "$ENV_FILE" VOFFICE_TURN_TTL_SECONDS 3600
  set_env_kv "$ENV_FILE" VOFFICE_TURN_SECRET "$TURN_SECRET"
else
  set_env_kv "$ENV_FILE" VOFFICE_TURN_DISABLED 1
  set_env_kv "$ENV_FILE" VOFFICE_TURN_HOST ""
  set_env_kv "$ENV_FILE" VOFFICE_TURN_TLS_PORT 0
  set_env_kv "$ENV_FILE" VOFFICE_TURN_SECRET ""
fi

# -- rendered service/caddy/systemd/journald/sshd configs -------------------
TMP="$(mktemp)"
WORK_CADDY="$(mktemp)"
trap 'rm -f "$TMP" "$WORK_CADDY"' EXIT
sed -e "s|__VOFFICE_MEMORY_HIGH__|$MEMORY_HIGH|g" \
    -e "s|__VOFFICE_MEMORY_MAX__|$MEMORY_MAX|g" \
    -e "s|__VOFFICE_LIMIT_NOFILE__|$LIMIT_NOFILE|g" \
    -e "s|__VOFFICE_TASKS_MAX__|$TASKS_MAX|g" \
    "$SCRIPT_DIR/config/systemd/voffice.service" > "$TMP"
if grep -q '__VOFFICE_' "$TMP"; then die "unrendered placeholder in voffice.service template"; fi
write_atomic "$(rp /etc/systemd/system/voffice.service)" 0644 < "$TMP"
write_atomic "$(rp /etc/systemd/system/voffice-backup.service)" 0644 \
  < "$SCRIPT_DIR/config/systemd/voffice-backup.service"
write_atomic "$(rp /etc/systemd/system/voffice-backup.timer)" 0644 \
  < "$SCRIPT_DIR/config/systemd/voffice-backup.timer"
CADDY_RENDER="$WORK_CADDY"
sed -e "s|__VOFFICE_DOMAIN__|$DOMAIN|g" \
    -e "s|__VOFFICE_LE_EMAIL__|$LE_EMAIL|g" \
    -e "s|__VOFFICE_UPSTREAM__|$UPSTREAM|g" \
    "$SCRIPT_DIR/config/caddy/Caddyfile" > "$CADDY_RENDER"
if grep -q '__VOFFICE_' "$CADDY_RENDER"; then die "unrendered placeholder in Caddyfile template"; fi
if [ "$ONLINE" = "1" ] && command -v caddy >/dev/null 2>&1; then
  if ! CADDY_OUT="$(caddy validate --config "$CADDY_RENDER" --adapter caddyfile 2>&1)"; then
    die "rendered Caddyfile validation failed before apply: $CADDY_OUT"
  fi
fi
write_atomic "$(rp /etc/caddy/Caddyfile)" 0644 < "$CADDY_RENDER"
write_atomic "$(rp /etc/systemd/journald.conf.d/10-voffice.conf)" 0644 \
  < "$SCRIPT_DIR/config/journald/voffice.conf"
SSHD_DROPIN="$(rp /etc/ssh/sshd_config.d/10-voffice.conf)"
SSHD_BACKUP=""
if [ -f "$SSHD_DROPIN" ]; then
  SSHD_BACKUP="$(mktemp)"
  cp -p "$SSHD_DROPIN" "$SSHD_BACKUP"
fi
write_atomic "$SSHD_DROPIN" 0600 < "$SCRIPT_DIR/config/sshd/10-voffice.conf"
if [ "$ONLINE" = "1" ]; then
  SSHD_BIN="$(command -v sshd 2>/dev/null || true)"
  if [ -z "$SSHD_BIN" ] && [ -x /usr/sbin/sshd ]; then SSHD_BIN=/usr/sbin/sshd; fi
  if [ -n "$SSHD_BIN" ]; then
    if ! SSHD_OUT="$("$SSHD_BIN" -t 2>&1)"; then
      if [ -n "$SSHD_BACKUP" ]; then
        cp "$SSHD_BACKUP" "$SSHD_DROPIN"
        chmod 0600 "$SSHD_DROPIN"
      else
        rm -f "$SSHD_DROPIN"
      fi
      rm -f "$SSHD_BACKUP"
      die "sshd config validation failed (drop-in restored): $SSHD_OUT"
    fi
    if systemctl is-active --quiet ssh 2>/dev/null; then
      systemctl reload ssh >/dev/null 2>&1 || log "warning: could not reload ssh after sshd drop-in change"
    elif systemctl is-active --quiet sshd 2>/dev/null; then
      systemctl reload sshd >/dev/null 2>&1 || log "warning: could not reload sshd after sshd drop-in change"
    fi
  fi
fi
rm -f "$SSHD_BACKUP"

# Optional backup recipient env (preserve existing if not supplied).
BACKUP_ENV="$(rp /etc/voffice/backup.env)"
if [ ! -f "$BACKUP_ENV" ]; then
  printf '# Optional age recipient for encrypted off-droplet backup copies.\nVOFFICE_BACKUP_RECIPIENT=%s\n' \
    "${VOFFICE_BACKUP_RECIPIENT:-}" | write_atomic "$BACKUP_ENV" 0600
elif [ -n "${VOFFICE_BACKUP_RECIPIENT:-}" ]; then
  set_env_kv "$BACKUP_ENV" VOFFICE_BACKUP_RECIPIENT "$VOFFICE_BACKUP_RECIPIENT"
fi
chmod 0600 "$ENV_FILE" "$BACKUP_ENV"

# -- optional coturn (capped relay settings, kill-switch aware) --------------
TURN_CONF="$(rp /etc/coturn/turnserver.conf)"
COTURN_DEFAULT="$(rp /etc/default/coturn)"
if [ "$TURN_FLAG" = "1" ]; then
  if [ "$TURN_TLS_ENABLED" = "1" ]; then
    sed -e "s|__VOFFICE_DOMAIN__|$DOMAIN|g" \
        -e "s|__VOFFICE_TURN_PORT__|$TURN_PORT|g" \
        -e "s|__VOFFICE_TURN_SECRET__|$TURN_SECRET|g" \
        -e "s|__VOFFICE_TURN_MIN_PORT__|$TURN_MIN_PORT|g" \
        -e "s|__VOFFICE_TURN_MAX_PORT__|$TURN_MAX_PORT|g" \
        "$SCRIPT_DIR/config/coturn/turnserver.conf.tmpl" | grep -v '^no-tls$' > "$TMP"
  else
    sed -e "s|__VOFFICE_DOMAIN__|$DOMAIN|g" \
        -e "s|__VOFFICE_TURN_PORT__|$TURN_PORT|g" \
        -e "s|__VOFFICE_TURN_SECRET__|$TURN_SECRET|g" \
        -e "s|__VOFFICE_TURN_MIN_PORT__|$TURN_MIN_PORT|g" \
        -e "s|__VOFFICE_TURN_MAX_PORT__|$TURN_MAX_PORT|g" \
        "$SCRIPT_DIR/config/coturn/turnserver.conf.tmpl" > "$TMP"
  fi
  TURN_TLS_CRT="$(rp /etc/coturn/tls.crt)"
  TURN_TLS_PKEY="$(rp /etc/coturn/tls.key)"
  if [ "$TURN_TLS_ENABLED" = "1" ]; then
    printf 'tls-listening-port=%s\ncert=/etc/coturn/tls.crt\npkey=/etc/coturn/tls.key\n' \
      "$TURN_TLS_PORT" >> "$TMP"
    write_atomic "$TURN_TLS_CRT" 0640 < "$TURN_TLS_CERT"
    write_atomic "$TURN_TLS_PKEY" 0640 < "$TURN_TLS_KEY"
    if [ "$ONLINE" = "1" ]; then chown root:turnserver "$TURN_TLS_CRT" "$TURN_TLS_PKEY" 2>/dev/null || true; fi
  else
    rm -f "$TURN_TLS_CRT" "$TURN_TLS_PKEY"
  fi
  write_atomic "$TURN_CONF" 0640 < "$TMP"
  printf 'TURNSERVER_ENABLED=1\n' | write_atomic "$COTURN_DEFAULT" 0644
  if [ "$ONLINE" = "1" ]; then chown root:turnserver "$TURN_CONF" 2>/dev/null || true; fi
else
  rm -f "$TURN_CONF" "$(rp /etc/coturn/tls.crt)" "$(rp /etc/coturn/tls.key)"
  printf 'TURNSERVER_ENABLED=0\n' | write_atomic "$COTURN_DEFAULT" 0644
fi
rm -f "$TMP"

# -- maintenance scripts used by the systemd timers --------------------------
for file_pair in \
  "lib/common.sh:$(rp /usr/local/lib/voffice/ops/lib/common.sh):0644" \
  "backup.sh:$(rp /usr/local/lib/voffice/ops/backup.sh):0755" \
  "restore.sh:$(rp /usr/local/lib/voffice/ops/restore.sh):0755" \
  "rollback.sh:$(rp /usr/local/lib/voffice/ops/rollback.sh):0755"; do
  IFS=: read -r src dest mode <<< "$file_pair"
  write_atomic "$dest" "$mode" < "$SCRIPT_DIR/$src"
done

# -- systemd + firewall hardening (real host only) --------------------------
if [ "$ONLINE" = "1" ]; then
  systemctl daemon-reload
  systemctl enable caddy.service
  systemctl restart caddy.service
  systemctl enable voffice.service
  systemctl enable voffice-backup.timer
  if [ "$TURN_FLAG" = "1" ]; then
    systemctl enable coturn.service
    systemctl restart coturn.service
  else
    systemctl disable --now coturn.service >/dev/null 2>&1 || true
  fi

  # Reconcile the SSH rule when port/source changed on a rerun; otherwise the
  # previous allowance stays open alongside the new one.
  FW_STATE="$(rp /etc/voffice/ufw-ssh.state)"
  if [ -f "$FW_STATE" ]; then
    OLD_SSH_PORT=""
    OLD_SSH_ALLOW=""
    IFS=' ' read -r OLD_SSH_PORT OLD_SSH_ALLOW < "$FW_STATE" || true
    if [ -n "$OLD_SSH_PORT" ] &&
       { [ "$OLD_SSH_PORT" != "$SSH_PORT" ] || [ "$OLD_SSH_ALLOW" != "$SSH_ALLOW_FROM" ]; }; then
      if [ "$OLD_SSH_ALLOW" = "any" ]; then
        ufw delete allow "$OLD_SSH_PORT/tcp" >/dev/null 2>&1 || true
      else
        ufw delete allow from "$OLD_SSH_ALLOW" to any port "$OLD_SSH_PORT" proto tcp >/dev/null 2>&1 || true
      fi
    fi
  fi

  ufw --force default deny incoming
  ufw --force default allow outgoing
  ufw allow 80/tcp
  ufw allow 443/tcp
  if [ "$SSH_ALLOW_FROM" = "any" ]; then
    ufw allow "$SSH_PORT/tcp"
  else
    ufw allow from "$SSH_ALLOW_FROM" to any port "$SSH_PORT" proto tcp
  fi
  if [ "$TURN_FLAG" = "1" ]; then
    ufw allow "$TURN_PORT/udp"
    ufw allow "$TURN_PORT/tcp"
    if [ "$TURN_TLS_ENABLED" = "1" ]; then
      ufw allow "$TURN_TLS_PORT/tcp"
    else
      ufw delete allow "$TURN_TLS_PORT/tcp" >/dev/null 2>&1 || true
    fi
    ufw allow "$TURN_MIN_PORT:$TURN_MAX_PORT/udp"
  else
    # Ensure stale TURN allowances from a previous enabled run are removed.
    ufw delete allow "$TURN_PORT/udp" >/dev/null 2>&1 || true
    ufw delete allow "$TURN_PORT/tcp" >/dev/null 2>&1 || true
    ufw delete allow "$TURN_TLS_PORT/tcp" >/dev/null 2>&1 || true
    ufw delete allow "$TURN_MIN_PORT:$TURN_MAX_PORT/udp" >/dev/null 2>&1 || true
  fi
  ufw --force enable
  printf '%s %s\n' "$SSH_PORT" "$SSH_ALLOW_FROM" | write_atomic "$FW_STATE" 0600
fi

log "bootstrap complete: domain=$DOMAIN turn=$TURN_FLAG ssh=$SSH_ALLOW_FROM:$SSH_PORT upstream=$UPSTREAM$([ "$ONLINE" = "1" ] && printf '' || printf ' (offline root: host mutations skipped)')"
