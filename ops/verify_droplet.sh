#!/usr/bin/env bash
# Real-droplet verification orchestrator (run from the workstation/ops host).
#
# Runs host-over-SSH acceptance gates and external probes, collecting one TSV
# record per gate in a fixed order and emitting machine-readable JSON with
# schema "voffice-droplet-verify/1". Missing or failed evidence is recorded as
# a failed gate: every gate still runs and JSON is always printed.
set -euo pipefail
# Embedded Bun checks use single-quoted JavaScript where `$` and `${...}` are
# JS regex/template syntax rather than shell expansion.
# shellcheck disable=SC2016

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=ops/lib/common.sh
. "$SCRIPT_DIR/lib/common.sh"

HOST=""
DOMAIN=""
SSH_PORT="22"
SSH_KEY=""
AGE_IDENTITY=""
SOAK_REPORT=""
STRETCH_REPORT=""
COST_ESTIMATE=""
HTTPS_SMOKE_REPORT=""
JSON_OUT=""
BACKUP_DIR="/var/backups/voffice"
DATA_DIR="/var/lib/voffice"

HTTP_PORT="80"
HTTPS_PORT="443"
HTTP_OK="200"
HSTS_MIN_AGE="31536000"
CERT_MIN_SECONDS="2592000"
SOAK_SCHEMA="voffice-soak-100/1"
SOAK_CLIENTS_MIN="100"
SOAK_DURATION_SECONDS="28800"
SOAK_P95_US="2000"
SOAK_P99_US="5000"
SOAK_RSS_MB="180"
SOAK_EGRESS_BPS="1000000"
SOAK_FD_GROWTH_MAX="10"

BOOTSTRAP_SERVER_PORT="8080"
BOOTSTRAP_TURN_PORT="3478"
BOOTSTRAP_TURN_TLS_PORT="5349"
BOOTSTRAP_TURN_MIN_PORT="49160"
BOOTSTRAP_TURN_MAX_PORT="49200"

SERVER_PORT="$BOOTSTRAP_SERVER_PORT"
TURN_ENABLED="0"
TURN_PORT="$BOOTSTRAP_TURN_PORT"
TURN_TLS_PORT="$BOOTSTRAP_TURN_TLS_PORT"
TURN_MIN_PORT="$BOOTSTRAP_TURN_MIN_PORT"
TURN_MAX_PORT="$BOOTSTRAP_TURN_MAX_PORT"

WORK=""
TSV_REPORT=""
CURRENT_GATE=""
SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 -p 22)

usage() {
  cat <<'USAGE'
usage: ops/verify_droplet.sh --host USER@HOST --domain office.example.com [options]

Runs real-droplet verification gates over SSH and external probes and prints
machine-readable JSON (schema "voffice-droplet-verify/1").

Options:
  --host USER@HOST           SSH destination (required)
  --domain DOMAIN            Public service domain (required)
  --ssh-port PORT            SSH port (default: 22)
  --ssh-key FILE             SSH private key
  --age-identity FILE        Local age identity for encrypted backup drill
  --soak-report FILE         tooling/perf/soak100 JSON report
  --stretch-report FILE      512 MiB stretch evidence JSON
  --cost-estimate FILE       Monthly traffic/cost estimate document
  --https-smoke-report FILE  Browser HTTPS/media smoke JSON report
  --json-out FILE            Also write the JSON result to FILE
  --backup-dir DIR           Remote backup dir (default: /var/backups/voffice)
  --data-dir DIR             Remote data dir (default: /var/lib/voffice)
  -h, --help                 Show this help

Exit status is 0 only when every gate passes; failed gates still print JSON.
USAGE
}

is_port_number() {
  case "$1" in
    ''|*[!0-9]*) return 1 ;;
  esac
  [ "$1" -ge 1 ] && [ "$1" -le 65535 ]
}

sh_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

sh_arg() {
  case "$1" in
    *[!A-Za-z0-9._/-]*) sh_quote "$1" ;;
    *) printf '%s' "$1" ;;
  esac
}

record() {
  local name="$1" status="$2" detail="$3"
  detail="$(printf '%s' "$detail" | tr '\n\r\t' '   ' | tr -s ' ' | cut -c1-900)"
  [ -n "$detail" ] || detail="-"
  printf '%s\t%s\t%s\n' "$name" "$status" "$detail" >> "$TSV_REPORT"
}

pass() {
  record "$CURRENT_GATE" pass "$1"
}

fail() {
  record "$CURRENT_GATE" fail "$1"
}

ssh_remote() {
  # Expansion is intentional locally: callers pass one complete remote command.
  # shellcheck disable=SC2029
  ssh "${SSH_OPTS[@]}" "$HOST" "$@"
}

remote_env_get() {
  printf '%s\n' "$1" | awk -F= -v k="$2" '$1 == k { sub(/^[^=]*=/, ""); print; exit }' | tr -d '\r'
}

gate_ssh_access() {
  local out err_file="$WORK/ssh-access.err"
  if out="$(ssh_remote "hostname -s && uname -sr" 2>"$err_file")"; then
    if [ -n "$out" ]; then
      pass "ssh ok: $out"
    else
      fail "ssh succeeded but hostname/uname output was empty"
    fi
  else
    fail "ssh failed: $(tail -n 3 "$err_file" 2>/dev/null || true)"
  fi
}

gate_dns_a_record() {
  local out err_file="$WORK/dig.err" first
  if out="$(dig +short A "$DOMAIN" 2>"$err_file")"; then
    first="$(printf '%s\n' "$out" | awk -F. '
      NF == 4 && $1 ~ /^[0-9]+$/ && $2 ~ /^[0-9]+$/ && $3 ~ /^[0-9]+$/ && $4 ~ /^[0-9]+$/ &&
      length($1) <= 3 && length($2) <= 3 && length($3) <= 3 && length($4) <= 3 &&
      $1 <= 255 && $2 <= 255 && $3 <= 255 && $4 <= 255 {
        sub(/\r$/, "");
        print $0;
        exit;
      }')"
    if [ -n "$first" ]; then
      pass "$DOMAIN A -> $first"
    else
      fail "no IPv4 A record in dig +short output: $out"
    fi
  else
    fail "dig failed: $(tail -n 3 "$err_file" 2>/dev/null || true)"
  fi
}

gate_https_status() {
  local body="$WORK/https-root.body" hdr="$WORK/https-root.headers"
  local code
  local err_file="$WORK/https-root.err"
  if code="$(curl -sS --max-time 20 -o "$body" -D "$hdr" -w '%{http_code}' "https://$DOMAIN/" 2>"$err_file")"; then
    if [ "$code" = "$HTTP_OK" ]; then
      pass "https root returned HTTP $code"
    else
      fail "https root returned HTTP ${code:-unknown} (expected $HTTP_OK)"
    fi
  else
    fail "curl https root failed: $(tail -n 3 "$err_file" 2>/dev/null || true)"
  fi
}

gate_hsts_header() {
  local hdr="$WORK/https-hsts.headers" err_file="$WORK/https-hsts.err"
  local header age
  if ! curl -sS --max-time 20 -D "$hdr" -o /dev/null "https://$DOMAIN/" 2>"$err_file"; then
    fail "curl https root for HSTS failed: $(tail -n 3 "$err_file" 2>/dev/null || true)"
    return
  fi
  header="$(tr '[:upper:]' '[:lower:]' < "$hdr" | tr -d '\r' | awk '/^strict-transport-security:/ { sub(/^[^:]*:/, ""); print; exit }')"
  if [ -z "$header" ]; then
    fail "missing Strict-Transport-Security header"
    return
  fi
  age="$(printf '%s' "$header" | tr -d '[:space:]' | sed -n 's/.*max-age=\([0-9][0-9]*\).*/\1/p')"
  if [ -z "$age" ]; then
    fail "HSTS header has no numeric max-age: $header"
    return
  fi
  if [ "$age" -ge "$HSTS_MIN_AGE" ]; then
    pass "HSTS max-age=$age (>= $HSTS_MIN_AGE): $header"
  else
    fail "HSTS max-age=$age below required $HSTS_MIN_AGE: $header"
  fi
}

gate_readyz() {
  local body_file="$WORK/readyz.json" code err_file="$WORK/readyz.err"
  if ! code="$(curl -sS --max-time 20 -o "$body_file" -w '%{http_code}' "https://$DOMAIN/readyz" 2>"$err_file")"; then
    fail "curl /readyz failed: $(tail -n 3 "$err_file" 2>/dev/null || true)"
    return
  fi
  if [ "$code" != "$HTTP_OK" ]; then
    fail "GET /readyz returned HTTP $code (expected $HTTP_OK)"
    return
  fi
  if bun -e 'const fs = require("node:fs"); const text = fs.readFileSync(process.argv[1], "utf8"); process.exit(/"status"\s*:\s*"ok"/.test(text) ? 0 : 1);' "$body_file"
  then
    pass "GET /readyz HTTP $code body status ok"
  else
    fail "readyz body missing status ok: $(head -c 200 "$body_file" 2>/dev/null | tr '\n' ' ')"
  fi
}

gate_tls_certificate_validity() {
  local pem="$WORK/sclient.pem" s_err="$WORK/sclient.err"
  local x_err="$WORK/x509.err" info
  if ! openssl s_client -connect "${DOMAIN}:${HTTPS_PORT}" -servername "$DOMAIN" -verify_return_error </dev/null >"$pem" 2>"$s_err"; then
    fail "TLS chain verification failed: $(tail -n 3 "$s_err" 2>/dev/null || true)"
    return
  fi
  if info="$(openssl x509 -noout -checkend "$CERT_MIN_SECONDS" -dates <"$pem" 2>"$x_err")"; then
    pass "TLS chain verified; valid for > ${CERT_MIN_SECONDS}s; $(printf '%s' "$info" | tr '\n' ' ')"
  else
    fail "certificate invalid or expires within ${CERT_MIN_SECONDS}s: $(printf '%s' "$info" | tr '\n' ' ') $(tail -n 2 "$x_err" 2>/dev/null || true)"
  fi
}

gate_https_redirect() {
  local hdr="$WORK/http-redirect.headers" err_file="$WORK/http-redirect.err"
  local code header_code loc
  if ! code="$(curl -sS --max-time 20 -o /dev/null -D "$hdr" -w '%{http_code}' "http://$DOMAIN/" 2>"$err_file")"; then
    fail "curl http root failed: $(tail -n 3 "$err_file" 2>/dev/null || true)"
    return
  fi
  header_code="$(head -n 1 "$hdr" 2>/dev/null | tr -d '\r' | awk '{ print $2 }')"
  if [ -n "$header_code" ]; then
    case "$header_code" in
      *[!0-9]*)
        fail "HTTP response status line malformed: $(head -n 1 "$hdr" 2>/dev/null | tr -d '\r')"
        return
        ;;
    esac
    if [ -n "$code" ] && [ "$code" != "$header_code" ]; then
      fail "HTTP status mismatch between curl code ($code) and status header ($header_code)"
      return
    fi
    code="$header_code"
  fi
  case "$code" in
    301|302|307|308) ;;
    *)
      fail "http root returned HTTP $code (expected redirect 301/302/307/308)"
      return
      ;;
  esac
  loc="$(tr '[:upper:]' '[:lower:]' < "$hdr" | tr -d '\r' | awk '/^location:/ { sub(/^[^:]*:/, ""); sub(/^[ \t]+/, ""); print; exit }')"
  if [ -z "$loc" ]; then
    fail "HTTP $code redirect missing Location header"
    return
  fi
  case "$loc" in
    https://*) pass "HTTP $code redirect -> $loc" ;;
    *) fail "HTTP $code redirect Location is not https://: $loc" ;;
  esac
}

gate_caddy_validate() {
  local out err_file="$WORK/caddy.err"
  if out="$(ssh_remote "sudo caddy validate --config /etc/caddy/Caddyfile" 2>"$err_file")"; then
    pass "caddy validate ok: ${out:-Valid configuration}"
  else
    fail "caddy validate failed: ${out:-} $(tail -n 2 "$err_file" 2>/dev/null || true)"
  fi
}

gate_services_active() {
  local out err_file="$WORK/services.err"
  if out="$(ssh_remote "systemctl is-active voffice.service && systemctl is-active caddy.service && systemctl is-active voffice-backup.timer" 2>"$err_file")"; then
    pass "services active (voffice.service, caddy.service, voffice-backup.timer): $(printf '%s' "$out" | tr '\n' ' ')"
  else
    fail "service active check failed: ${out:-} $(tail -n 2 "$err_file" 2>/dev/null || true)"
  fi
}

gate_tls_renewal_dry_run() {
  local out err_file="$WORK/tls-renewal.err"
  local cmd="if command -v certbot >/dev/null 2>&1; then sudo certbot renew --dry-run; elif sudo caddy validate --config /etc/caddy/Caddyfile >/dev/null; then echo 'Caddy automatic ACME renewal active (certbot not installed; certificate lifetime verified externally)'; else false; fi"
  if out="$(ssh_remote "$cmd" 2>&1)"; then
    if [ -z "$(printf '%s' "$out" | tr -d '[:space:]')" ]; then
      fail "renewal check produced no output (cannot confirm certbot dry-run or Caddy ACME)"
    elif printf '%s' "$out" | grep -Eiq 'renew(al|al|ed)?|acme|certbot|simulat'; then
      pass "renewal dry-run ok: $out"
    else
      fail "renewal check output did not confirm renewal/ACME: $(printf '%s' "$out" | tr '\n' ' ' | cut -c1-300)"
    fi
  else
    fail "renewal dry-run failed: $out"
  fi
}

detect_turn() {
  local raw val
  raw="$(ssh_remote "sudo sed -n -e '/^PORT=/p' -e '/^VOFFICE_TURN_/p' /etc/voffice/voffice.env" 2>/dev/null || true)"

  SERVER_PORT="$BOOTSTRAP_SERVER_PORT"
  TURN_ENABLED="0"
  TURN_PORT="$BOOTSTRAP_TURN_PORT"
  TURN_TLS_PORT="$BOOTSTRAP_TURN_TLS_PORT"
  TURN_MIN_PORT="$BOOTSTRAP_TURN_MIN_PORT"
  TURN_MAX_PORT="$BOOTSTRAP_TURN_MAX_PORT"

  val="$(remote_env_get "$raw" PORT)"
  if is_port_number "$val"; then SERVER_PORT="$val"; fi

  val="$(remote_env_get "$raw" VOFFICE_TURN_DISABLED)"
  if [ "$val" = "0" ]; then TURN_ENABLED="1"; fi

  val="$(remote_env_get "$raw" VOFFICE_TURN_PORT)"
  if is_port_number "$val"; then TURN_PORT="$val"; fi

  if printf '%s\n' "$raw" | grep -q '^VOFFICE_TURN_TLS_PORT='; then
    val="$(remote_env_get "$raw" VOFFICE_TURN_TLS_PORT)"
    if [ "$val" = "0" ] || [ -z "$val" ]; then
      TURN_TLS_PORT="0"
    elif is_port_number "$val"; then
      TURN_TLS_PORT="$val"
    fi
  fi

  val="$(remote_env_get "$raw" VOFFICE_TURN_MIN_PORT)"
  if is_port_number "$val"; then TURN_MIN_PORT="$val"; fi

  val="$(remote_env_get "$raw" VOFFICE_TURN_MAX_PORT)"
  if is_port_number "$val"; then TURN_MAX_PORT="$val"; fi

  if [ "$TURN_MIN_PORT" -ge "$TURN_MAX_PORT" ]; then
    TURN_MIN_PORT="$BOOTSTRAP_TURN_MIN_PORT"
    TURN_MAX_PORT="$BOOTSTRAP_TURN_MAX_PORT"
  fi
}

gate_loopback_listeners() {
  local out udp_out err_file="$WORK/ss.err" listeners udp_listeners
  if ! out="$(ssh_remote "sudo ss -ltnH" 2>"$err_file")"; then
    fail "ss -ltnH failed: $(tail -n 2 "$err_file" 2>/dev/null || true)"
    return
  fi
  if [ -z "$(printf '%s' "$out" | tr -d '[:space:]')" ]; then
    fail "ss -ltnH returned no listening TCP sockets"
    return
  fi
  if ! udp_out="$(ssh_remote "sudo ss -lnuH" 2>"$err_file")"; then
    fail "ss -lnuH failed: $(tail -n 2 "$err_file" 2>/dev/null || true)"
    return
  fi

  parse_ss() {
    awk '
      NF >= 4 {
        addr = $4
        if (addr !~ /:/) next
        port = addr
        sub(/^.*:/, "", port)
        if (port !~ /^[0-9]+$/) next
        host = addr
        sub(/:[^:]*$/, "", host)
        loopback = (host ~ /^127\./ || host == "[::1]" || host == "::1" || host ~ /^\[::ffff:127\./)
        print (loopback ? "loop" : "public"), port, addr
      }
    ' <<< "$1"
  }
  listeners="$(parse_ss "$out")"
  if [ -z "$listeners" ]; then
    fail "ss -ltnH output contained no parsable TCP listeners"
    return
  fi
  udp_listeners="$(parse_ss "$udp_out")"

  local kind port addr pub_allowed="" errors="" pubs="" seen_server="0" udp_pubs=""
  while IFS=' ' read -r kind port addr; do
    [ -n "${kind:-}" ] || continue
    if [ "$kind" = "loop" ]; then
      if [ "$port" = "$SERVER_PORT" ]; then seen_server="1"; fi
      continue
    fi
    pub_allowed="0"
    case "$port" in
      "$HTTP_PORT"|"$HTTPS_PORT"|"$SSH_PORT") pub_allowed="1" ;;
    esac
    if [ "$TURN_ENABLED" = "1" ]; then
      if [ "$port" = "$TURN_PORT" ]; then pub_allowed="1"; fi
      if [ "$TURN_TLS_PORT" != "0" ] && [ "$port" = "$TURN_TLS_PORT" ]; then pub_allowed="1"; fi
    fi
    if [ "$pub_allowed" != "1" ]; then
      errors="${errors:+$errors; }unexpected public listener $addr on TCP/$port"
    fi
    case " $pubs " in
      *" $port "*) ;;
      *) pubs="${pubs:+$pubs,}$port" ;;
    esac
  done <<< "$listeners"

  while IFS=' ' read -r kind port addr; do
    [ -n "${kind:-}" ] || continue
    if [ "$kind" = "loop" ]; then continue; fi
    pub_allowed="0"
    if [ "$TURN_ENABLED" = "1" ]; then
      # coturn exposes UDP twice: its listening port and the capped relay window.
      if [ "$port" = "$TURN_PORT" ] ||
         { [ "$port" -ge "$TURN_MIN_PORT" ] && [ "$port" -le "$TURN_MAX_PORT" ]; }; then
        pub_allowed="1"
      fi
    fi
    if [ "$pub_allowed" != "1" ]; then
      errors="${errors:+$errors; }unexpected public listener $addr on UDP/$port"
    fi
    case " $udp_pubs " in
      *" $port "*) ;;
      *) udp_pubs="${udp_pubs:+$udp_pubs,}$port" ;;
    esac
  done <<< "$udp_listeners"

  if [ "$seen_server" != "1" ]; then
    errors="${errors:+$errors; }server port $SERVER_PORT has no loopback (127.* or ::1) listener"
  fi
  if [ -n "$errors" ]; then
    fail "$errors"
    return
  fi
  if [ "$TURN_ENABLED" = "1" ]; then
    turn_tls_desc=""
    if [ "$TURN_TLS_PORT" != "0" ]; then turn_tls_desc=",TLS($TURN_TLS_PORT)"; fi
    pass "server port $SERVER_PORT loopback-only; public TCP listeners allowed: 80,443,ssh($SSH_PORT),TURN($TURN_PORT)tcp$turn_tls_desc (seen: ${pubs:-none}); public UDP allowed: TURN $TURN_PORT + relay $TURN_MIN_PORT:$TURN_MAX_PORT (seen: ${udp_pubs:-none}); TURN enabled"
  else
    pass "server port $SERVER_PORT loopback-only; public TCP listeners allowed: 80,443,ssh($SSH_PORT) (seen: ${pubs:-none}); public UDP allowed: none (seen: ${udp_pubs:-none}); TURN disabled"
  fi
}

gate_no_heavy_runtime() {
  local out err_file="$WORK/ps.err" line name bad=""
  if ! out="$(ssh_remote "ps -eo comm=" 2>"$err_file")"; then
    fail "ps failed: $(tail -n 2 "$err_file" 2>/dev/null || true)"
    return
  fi
  if [ -z "$(printf '%s' "$out" | tr -d '[:space:]')" ]; then
    fail "ps returned no processes"
    return
  fi
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    name="${line%%[[:space:]]*}"
    name="${name##*/}"
    case "$name" in
      node|nodejs|redis-server|redis|postgres|postmaster|mysqld|mariadbd|mongod|nginx|php-fpm|php-fpm*|docker-proxy|containerd|dockerd)
        bad="${bad:+$bad, }$name"
        ;;
    esac
  done <<< "$out"
  if [ -n "$bad" ]; then
    fail "heavy/runtime processes present on host: $bad"
  else
    pass "no forbidden runtime processes (node/redis/postgres/mysql/mongo/nginx/php-fpm/docker)"
  fi
}

gate_ufw_policy() {
  local out err_file="$WORK/ufw.err" ufw_file="$WORK/ufw.txt" detail
  if ! out="$(ssh_remote "sudo ufw status verbose" 2>"$err_file")"; then
    fail "ufw status failed: $(tail -n 2 "$err_file" 2>/dev/null || true)"
    return
  fi
  printf '%s\n' "$out" > "$ufw_file"
  if detail="$(bun -e '
const fs = require("node:fs");
const [sshPortS, turnFlag, turnPortS, turnTlsS, turnMinS, turnMaxS, serverPortS, ufwPath] = process.argv.slice(1);
const sshPort = Number(sshPortS);
const turnEnabled = turnFlag === "1";
const turnPort = Number(turnPortS);
const turnTlsPort = Number(turnTlsS);
const turnMinPort = Number(turnMinS);
const turnMaxPort = Number(turnMaxS);
const serverPort = Number(serverPortS);
const text = fs.readFileSync(ufwPath, "utf8");
const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
const errors = [];
let active = false;
let defaultDeny = false;
const rules = [];
for (const raw of lines) {
  const stripped = raw.trim();
  if (!stripped) continue;
  if (/^Status:\s*active\s*$/.test(stripped)) active = true;
  if (/^Default:\s*deny\s*\(incoming\)/.test(stripped)) defaultDeny = true;
  const m = stripped.match(/^(\S+)(?:\s+\(v6\))?\s+(ALLOW|DENY|REJECT)(?:\s+(?:IN|OUT|FWD))?\s+(.+)$/);
  if (!m) continue;
  const [, dest, action, rawSource] = m;
  const source = rawSource.trim();
  if (action !== "ALLOW") continue;
  const slash = dest.lastIndexOf("/");
  const portSpec = slash >= 0 ? dest.slice(0, slash) : dest;
  const proto = slash >= 0 ? dest.slice(slash + 1).toLowerCase() : "";
  let low, high;
  if (portSpec.includes(":")) {
    const parts = portSpec.split(":");
    if (parts.length !== 2 || !/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1])) {
      errors.push(`unrecognized UFW destination ${JSON.stringify(dest)}`);
      continue;
    }
    low = Number(parts[0]);
    high = Number(parts[1]);
  } else if (/^\d+$/.test(portSpec)) {
    low = high = Number(portSpec);
  } else {
    errors.push(`unrecognized UFW destination ${JSON.stringify(dest)}`);
    continue;
  }
  rules.push({ dest, low, high, proto, source });
}
if (!active) errors.push("UFW is not active");
if (!defaultDeny) errors.push("UFW default incoming policy is not deny");
let seen80 = false, seen443 = false, seenSsh = false, sshUnrestricted = false;
let seenTurnUdp = false, seenTurnTcp = false, seenTurnTls = false, seenTurnRelay = false;
const internalPorts = new Set([serverPort, 8080, 8090, 5432, 5433, 6379, 6388, 3306, 27017]);
const turnPorts = new Set([turnPort]);
if (turnTlsPort > 0) turnPorts.add(turnTlsPort);
for (const { low, high, proto, source, dest } of rules) {
  if (proto === "tcp" && low === 80 && high === 80) { seen80 = true; continue; }
  if (proto === "tcp" && low === 443 && high === 443) { seen443 = true; continue; }
  if (proto === "tcp" && low === sshPort && high === sshPort) {
    seenSsh = true;
    if (source.toLowerCase().includes("anywhere")) sshUnrestricted = true;
    continue;
  }
  if (turnEnabled) {
    if (proto === "udp" && low === turnPort && high === turnPort) { seenTurnUdp = true; continue; }
    if (proto === "tcp" && low === turnPort && high === turnPort) { seenTurnTcp = true; continue; }
    if (turnTlsPort > 0 && proto === "tcp" && low === turnTlsPort && high === turnTlsPort) { seenTurnTls = true; continue; }
    if (proto === "udp" && low === turnMinPort && high === turnMaxPort) { seenTurnRelay = true; continue; }
  }
  if (!turnEnabled && ((low === high && turnPorts.has(low)) || (low <= turnMaxPort && high >= turnMinPort && high - low + 1 === turnMaxPort - turnMinPort + 1))) {
    errors.push(`TURN allow rule ${dest} present while TURN is disabled`);
    continue;
  }
  const exposed = [...internalPorts].filter((p) => low <= p && p <= high).sort((a, b) => a - b);
  if (exposed.length) errors.push(`internal port(s) ${exposed.join(",")} exposed by UFW rule ${dest}`);
  else errors.push(`unexpected UFW allow rule ${dest} from ${source}`);
}
if (!seen80) errors.push("missing UFW allow rule for 80/tcp");
if (!seen443) errors.push("missing UFW allow rule for 443/tcp");
if (!seenSsh) errors.push(`missing UFW allow rule for SSH port ${sshPort}/tcp`);
else if (sshUnrestricted) errors.push(`SSH port ${sshPort}/tcp allow rule is not source-restricted (Anywhere)`);
if (turnEnabled) {
  if (!seenTurnUdp) errors.push(`missing UFW allow rule for TURN ${turnPort}/udp`);
  if (!seenTurnTcp) errors.push(`missing UFW allow rule for TURN ${turnPort}/tcp`);
  if (turnTlsPort > 0 && !seenTurnTls) errors.push(`missing UFW allow rule for TURN TLS ${turnTlsPort}/tcp`);
  if (!seenTurnRelay) errors.push(`missing UFW allow rule for TURN relay ${turnMinPort}:${turnMaxPort}/udp`);
}
if (errors.length) {
  console.log("UFW policy violations: " + errors.join("; "));
  process.exit(1);
}
const tlsPart = turnTlsPort > 0 ? `${turnTlsPort}/tcp, ` : "";
const turnSummary = turnEnabled
  ? `TURN enabled (${turnPort}/udp, ${turnPort}/tcp, ${tlsPart}${turnMinPort}:${turnMaxPort}/udp)`
  : "TURN disabled (no TURN allow rules)";
console.log(`ufw active, default deny incoming; allow 80/tcp, 443/tcp, SSH ${sshPort}/tcp source-restricted; ${turnSummary}`);
' "$SSH_PORT" "$TURN_ENABLED" "$TURN_PORT" "$TURN_TLS_PORT" "$TURN_MIN_PORT" "$TURN_MAX_PORT" "$SERVER_PORT" "$ufw_file")"; then
    pass "$detail"
  else
    fail "${detail:-UFW policy validation failed}"
  fi
}

gate_external_port_scan() {
  local errors="" detail_open="" detail_closed=""
  local open_ports=("$HTTP_PORT" "$HTTPS_PORT" "$SSH_PORT")
  local closed_ports=("$SERVER_PORT" 5432 6379 3306 27017)
  local p
  if [ "$TURN_ENABLED" = "1" ]; then
    open_ports+=("$TURN_PORT")
    if [ "$TURN_TLS_PORT" != "0" ]; then
      open_ports+=("$TURN_TLS_PORT")
    else
      closed_ports+=("$BOOTSTRAP_TURN_TLS_PORT")
    fi
  else
    closed_ports+=("$TURN_PORT")
    if [ "$TURN_TLS_PORT" != "0" ]; then closed_ports+=("$TURN_TLS_PORT");
    else closed_ports+=("$BOOTSTRAP_TURN_TLS_PORT"); fi
  fi

  for p in "${open_ports[@]}"; do
    if nc -z -w 3 "$DOMAIN" "$p" >/dev/null 2>&1; then
      detail_open="${detail_open:+$detail_open,}$p"
    else
      errors="${errors:+$errors; }port $p expected open but unreachable"
    fi
  done
  for p in "${closed_ports[@]}"; do
    if nc -z -w 3 "$DOMAIN" "$p" >/dev/null 2>&1; then
      errors="${errors:+$errors; }port $p publicly reachable (expected closed)"
    else
      detail_closed="${detail_closed:+$detail_closed,}$p"
    fi
  done

  if [ -n "$errors" ]; then
    fail "external port scan violations: $errors"
  else
    pass "expected open reachable: $detail_open; expected closed filtered externally: $detail_closed"
  fi
}

gate_backup_restore_drill() {
  local err_file="$WORK/backup.err" backup_cmd enc_path pulled db
  local expected_date expected_enc backup_out remote_backup
  local integrity count
  pulled="$WORK/pulled.age"
  db="$WORK/restored.sqlite3"

  if [ -z "$AGE_IDENTITY" ]; then
    fail "missing --age-identity FILE for local decryption"
    return
  fi
  if [ ! -f "$AGE_IDENTITY" ]; then
    fail "age identity file not found: $AGE_IDENTITY"
    return
  fi
  if ! command -v age >/dev/null 2>&1; then
    fail "local age command not found in PATH"
    return
  fi

  if ! expected_date="$(ssh_remote "date -u +%F" 2>"$err_file")"; then
    fail "remote date lookup failed: $(tail -n 3 "$err_file" 2>/dev/null || true)"
    return
  fi
  expected_date="$(printf '%s' "$expected_date" | tr -d '\r\n' | head -n 1)"
  case "$expected_date" in
    [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]) ;;
    *) fail "remote UTC date malformed: ${expected_date:-empty}"; return ;;
  esac
  expected_enc="$BACKUP_DIR/encrypted/$expected_date.sqlite3.age"

  # Mirror the systemd ExecStart environment: source backup.env and pass the
  # configured age recipient so the drill proves the scheduled nightly path,
  # not an unconfigured manual invocation.
  remote_backup="set -eu; if [ -r /etc/voffice/backup.env ]; then . /etc/voffice/backup.env; fi; if [ -n \"\${VOFFICE_BACKUP_RECIPIENT:-}\" ]; then exec /usr/local/lib/voffice/ops/backup.sh --data-dir $(sh_arg "$DATA_DIR") --backup-dir $(sh_arg "$BACKUP_DIR") --encrypt-recipient \"\$VOFFICE_BACKUP_RECIPIENT\"; else exec /usr/local/lib/voffice/ops/backup.sh --data-dir $(sh_arg "$DATA_DIR") --backup-dir $(sh_arg "$BACKUP_DIR"); fi"
  backup_cmd="sudo sh -c $(sh_quote "$remote_backup")"
  if ! backup_out="$(ssh_remote "$backup_cmd" 2>"$err_file")"; then
    fail "remote backup failed: $(tail -n 3 "$err_file" 2>/dev/null || true)"
    return
  fi
  # Require this run to actually produce today's encrypted copy (a stale
  # .age picked via `ls -1t` must never satisfy the drill).
  if ! printf '%s\n' "$backup_out" | grep -Fq "encrypted copy: $expected_enc"; then
    fail "remote backup did not create fresh dated encrypted copy $expected_enc (missing backup.env recipient?)"
    return
  fi
  if ! ssh_remote "sudo test -s $(sh_quote "$expected_enc")" 2>"$err_file"; then
    fail "fresh encrypted backup missing or empty on host: $expected_enc"
    return
  fi
  enc_path="$expected_enc"

  if ! ssh_remote "sudo cat $(sh_quote "$enc_path")" >"$pulled" 2>"$err_file"; then
    fail "pulling encrypted backup failed: $(tail -n 3 "$err_file" 2>/dev/null || true)"
    return
  fi
  if [ ! -s "$pulled" ]; then
    fail "pulled encrypted backup is empty: $enc_path"
    return
  fi

  if ! age -d -i "$AGE_IDENTITY" -o "$db" "$pulled" 2>"$err_file"; then
    fail "age decryption failed: $(tail -n 3 "$err_file" 2>/dev/null || true)"
    return
  fi

  if ! integrity="$(sqlite3 "$db" 'PRAGMA integrity_check;' 2>"$err_file")"; then
    fail "sqlite3 integrity_check command failed: $(tail -n 3 "$err_file" 2>/dev/null || true)"
    return
  fi
  integrity="$(printf '%s' "$integrity" | tr -d '[:space:]')"
  if [ "$integrity" != "ok" ]; then
    fail "restored SQLite integrity_check = ${integrity:-empty} (expected ok)"
    return
  fi

  if ! count="$(sqlite3 "$db" 'SELECT count(*) FROM accounts;' 2>"$err_file")"; then
    fail "sqlite3 accounts count query failed: $(tail -n 3 "$err_file" 2>/dev/null || true)"
    return
  fi
  count="$(printf '%s' "$count" | tr -d '[:space:]')"
  case "$count" in
    ''|*[!0-9]*)
      fail "restored database accounts count is not numeric: ${count:-empty}"
      return
      ;;
  esac
  if [ "$count" -lt 1 ]; then
    fail "restored database has no accounts (count=$count)"
    return
  fi

  pass "remote backup created; pulled ${enc_path##*/} ($(wc -c < "$pulled" | tr -d '[:space:]') bytes); age decrypt ok; SQLite integrity ok; accounts=$count"
}

gate_rollback_drill() {
  local out restore_out err_file="$WORK/rollback.err" original original_path
  if ! original_path="$(ssh_remote "readlink /opt/voffice/current" 2>"$err_file")"; then
    fail "rollback drill could not read active release: $(tail -n 3 "$err_file" 2>/dev/null || true)"
    return
  fi
  original_path="$(printf '%s' "$original_path" | tr -d '\r\n' | head -n 1)"
  original="${original_path##*/}"
  case "$original" in
    ''|*[!A-Za-z0-9._-]*)
      fail "rollback drill active release name is invalid/empty: ${original:-empty}"
      return
      ;;
  esac
  if out="$(ssh_remote "sudo /usr/local/lib/voffice/ops/rollback.sh" 2>&1)"; then
    if grep -qi 'rolled back' <<< "$out"; then
      # Always re-activate the original release after a successful drill.
      if restore_out="$(ssh_remote "sudo /usr/local/lib/voffice/ops/rollback.sh --to $(sh_arg "$original")" 2>&1)"; then
        if grep -qi 'rolled back' <<< "$restore_out"; then
          pass "rollback confirmed: $(printf '%s' "$out" | tr '\n' ' ' | cut -c1-220); restored original release $original"
        else
          fail "rollback drill switched releases but restoring original $original gave no 'rolled back' confirmation: $(printf '%s' "$restore_out" | tr '\n' ' ' | cut -c1-220)"
        fi
      else
        fail "rollback drill switched releases but restoring original $original failed: $(printf '%s' "$restore_out" | tr '\n' ' ' | cut -c1-220)"
      fi
    else
      fail "rollback exited 0 without 'rolled back' confirmation: ${out:-no output}"
    fi
  else
    fail "rollback script failed: ${out:-no output}"
  fi
}

gate_soak_100ccu() {
  local file="$SOAK_REPORT" detail
  if [ -z "$file" ]; then
    fail "missing required --soak-report FILE"
    return
  fi
  if [ ! -f "$file" ]; then
    fail "soak report not found: $file"
    return
  fi
  if detail="$(bun -e '
const fs = require("node:fs");
const [file, schema, minClientsS, minDurS, defP95S, defP99S, defRssS, defEgressS, fdMaxS] = process.argv.slice(1);
const minClients = Number(minClientsS), minDur = Number(minDurS);
const defP95 = Number(defP95S), defP99 = Number(defP99S), defRss = Number(defRssS);
const defEgress = Number(defEgressS), fdMax = Number(fdMaxS);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
let report;
try {
  report = JSON.parse(fs.readFileSync(file, "utf8"));
} catch (err) {
  console.log(`invalid JSON in soak report: ${err}`);
  process.exit(1);
}
if (!report || typeof report !== "object" || Array.isArray(report)) {
  console.log("soak report must be a JSON object");
  process.exit(1);
}
const budget = (name, def) => {
  const b = report.budgets;
  if (b && typeof b === "object" && !Array.isArray(b) && isNum(b[name]) && b[name] > 0) return Math.min(b[name], def);
  return def;
};
const errors = [];
if (report.schema !== schema) errors.push(`schema=${JSON.stringify(report.schema)} (expected ${JSON.stringify(schema)})`);
if (!isNum(report.clients) || report.clients < minClients) errors.push(`clients=${JSON.stringify(report.clients)} below minimum ${minClients}`);
if (!isNum(report.joined) || report.joined < minClients) errors.push(`joined=${JSON.stringify(report.joined)} below minimum ${minClients}`);
if (!isNum(report.durationSeconds) || report.durationSeconds < minDur) errors.push(`durationSeconds=${JSON.stringify(report.durationSeconds)} below minimum ${minDur}`);
if (report.passed !== true) errors.push("passed is not true");
if (Array.isArray(report.failures) ? report.failures.length > 0 : Boolean(report.failures)) errors.push(`failures reported: ${JSON.stringify(report.failures)}`);
const p95Limit = budget("tickP95Us", defP95);
const p99Limit = budget("tickP99Us", defP99);
const rssLimit = budget("rssMb", defRss);
const egressLimit = budget("egressBytesPerSecond", defEgress);
const tick = report.tick && typeof report.tick === "object" ? report.tick : null;
const p95 = tick ? tick.p95UpperBoundUs : null;
const p99 = tick ? tick.p99UpperBoundUs : null;
if (!isNum(p95)) errors.push("tick p95 missing/null");
else if (p95 > p95Limit) errors.push(`tick p95 ${p95.toFixed(1)}us > ${p95Limit.toFixed(1)}us`);
if (!isNum(p99)) errors.push("tick p99 missing/null");
else if (p99 > p99Limit) errors.push(`tick p99 ${p99.toFixed(1)}us > ${p99Limit.toFixed(1)}us`);
const server = report.server && typeof report.server === "object" ? report.server : null;
const rssObj = server ? server.rssMb : null;
const rssMax = rssObj && typeof rssObj === "object" ? rssObj.max : rssObj;
const egress = server ? server.egressBytesPerSecond : null;
const fdGrowth = server ? server.fdGrowth : null;
if (!isNum(rssMax)) errors.push("server rss max missing/null");
else if (rssMax > rssLimit) errors.push(`rss max ${rssMax.toFixed(1)}MB > ${rssLimit.toFixed(1)}MB`);
if (!isNum(egress)) errors.push("server egressBytesPerSecond missing/null");
else if (egress > egressLimit) errors.push(`egress ${egress.toFixed(0)}B/s > ${egressLimit.toFixed(0)}B/s`);
if (!isNum(fdGrowth)) errors.push("server fdGrowth missing/null");
else if (fdGrowth > fdMax) errors.push(`fdGrowth ${fdGrowth.toFixed(1)} > ${fdMax.toFixed(1)}`);
if (errors.length) {
  console.log("soak report rejected: " + errors.join("; "));
  process.exit(1);
}
console.log(`soak report ok: clients=${report.clients.toFixed(0)} joined=${report.joined.toFixed(0)} duration=${report.durationSeconds.toFixed(0)}s tick p95=${p95.toFixed(1)}us p99=${p99.toFixed(1)}us rssMax=${rssMax.toFixed(1)}MB fdGrowth=${fdGrowth.toFixed(1)} egress=${egress.toFixed(0)}B/s`);
' "$file" "$SOAK_SCHEMA" "$SOAK_CLIENTS_MIN" "$SOAK_DURATION_SECONDS" "$SOAK_P95_US" "$SOAK_P99_US" "$SOAK_RSS_MB" "$SOAK_EGRESS_BPS" "$SOAK_FD_GROWTH_MAX")"; then
    pass "$detail"
  else
    fail "${detail:-soak report validation failed}"
  fi
}

gate_stretch_512mb() {
  local file="$STRETCH_REPORT" detail
  if [ -z "$file" ]; then
    fail "missing required --stretch-report FILE"
    return
  fi
  if [ ! -f "$file" ]; then
    fail "stretch report not found: $file"
    return
  fi
  if detail="$(bun -e '
const fs = require("node:fs");
const file = process.argv[1];
const nonempty = (v) => {
  if (typeof v === "string") return v.trim().length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (v && typeof v === "object") return Object.keys(v).length > 0;
  return false;
};
let report;
try {
  report = JSON.parse(fs.readFileSync(file, "utf8"));
} catch (err) {
  console.log(`invalid JSON in stretch report: ${err}`);
  process.exit(1);
}
if (!report || typeof report !== "object" || Array.isArray(report)) {
  console.log("stretch report must be a JSON object");
  process.exit(1);
}
const errors = [];
if (typeof report.memoryMaxMib !== "number" || report.memoryMaxMib !== 512) errors.push(`memoryMaxMib=${JSON.stringify(report.memoryMaxMib)} (expected 512)`);
if (report.coturnEnabled !== false) errors.push(`coturnEnabled=${JSON.stringify(report.coturnEnabled)} (expected false)`);
if (typeof report.passed !== "boolean") errors.push(`passed=${JSON.stringify(report.passed)} is not boolean`);
if (!nonempty(report.evidence)) errors.push("evidence missing/empty");
if (errors.length) {
  console.log("stretch report rejected: " + errors.join("; "));
  process.exit(1);
}
const outcome = report.passed ? "PASS" : "FAIL";
let ev = String(report.evidence);
if (ev.length > 200) ev = ev.slice(0, 197) + "...";
console.log(`honest stretch outcome recorded: ${outcome} (memoryMaxMib=512, coturnEnabled=false); evidence=${ev}`);
if (!report.passed) process.exit(2);
' "$file")"; then
    pass "$detail"
  else
    fail "${detail:-stretch report validation failed}"
  fi
}

gate_traffic_cost_model() {
  local file="$COST_ESTIMATE" content missing=""
  if [ -z "$file" ]; then
    fail "missing required --cost-estimate FILE"
    return
  fi
  if [ ! -f "$file" ]; then
    fail "cost estimate file not found: $file"
    return
  fi
  content="$(cat "$file" 2>/dev/null || true)"
  if ! grep -Eiq '(usd[[:space:]]*\$?|\$)[[:space:]]*[0-9]+(\.[0-9]+)?' <<< "$content"; then
    missing="${missing} USD amount"
  fi
  if ! grep -Eiq '[0-9]+(\.[0-9]+)?[[:space:]]*GB' <<< "$content"; then
    missing="${missing} GB quantity"
  fi
  if ! grep -Eiq '(per|a|each)[[:space:]]+month|/[[:space:]]*(month|mo)|monthly' <<< "$content"; then
    missing="${missing} month cadence"
  fi
  if [ -n "$missing" ]; then
    fail "cost estimate missing required figures:$missing"
  else
    pass "cost estimate includes USD amount, GB quantity and month cadence ($(wc -c < "$file" | tr -d '[:space:]') bytes)"
  fi
}

gate_https_browser_media_smoke() {
  local file="$HTTPS_SMOKE_REPORT" detail
  if [ -z "$file" ]; then
    fail "missing required --https-smoke-report FILE"
    return
  fi
  if [ ! -f "$file" ]; then
    fail "https smoke report not found: $file"
    return
  fi
  if detail="$(bun -e '
const fs = require("node:fs");
const [file, domain] = process.argv.slice(1);
const expectedUrl = `https://${domain}/`;
const flags = ["passed", "multiContextMedia", "videoDecoded", "sessionRestore", "keyboardOnly"];
let report;
try {
  report = JSON.parse(fs.readFileSync(file, "utf8"));
} catch (err) {
  console.log(`invalid JSON in https smoke report: ${err}`);
  process.exit(1);
}
if (!report || typeof report !== "object" || Array.isArray(report)) {
  console.log("https smoke report must be a JSON object");
  process.exit(1);
}
const errors = [];
if (report.schema !== "voffice-https-smoke/1") errors.push(`schema=${JSON.stringify(report.schema)} (expected "voffice-https-smoke/1")`);
if (report.url !== expectedUrl) errors.push(`url=${JSON.stringify(report.url)} (expected ${JSON.stringify(expectedUrl)})`);
for (const flag of flags) {
  if (report[flag] !== true) errors.push(`${flag}=${JSON.stringify(report[flag])} (expected true)`);
}
if (!Array.isArray(report.failures) || report.failures.length !== 0) errors.push(`failures must be an empty list (got ${JSON.stringify(report.failures)})`);
if (errors.length) {
  console.log("https smoke report rejected: " + errors.join("; "));
  process.exit(1);
}
console.log(`https browser/media smoke ok for ${expectedUrl}: multiContextMedia, videoDecoded, sessionRestore, keyboardOnly true; failures=[]`);
' "$file" "$DOMAIN")"; then
    pass "$detail"
  else
    fail "${detail:-https smoke report validation failed}"
  fi
}

gate_runbook_recorded() {
  local file="${VOFFICE_RUNBOOK_CHECKLIST:-$SCRIPT_DIR/README.md}"
  local term missing="" size
  if [ ! -f "$file" ]; then
    fail "runbook checklist not found: $file"
    return
  fi
  size="$(wc -c < "$file" | tr -d '[:space:]')"
  if [ "${size:-0}" -lt 500 ]; then
    fail "runbook checklist is too small to be substantive (${size:-0} bytes): $file"
    return
  fi
  for term in runbook backup restore rollback deploy firewall; do
    if ! grep -Eiq "$term" "$file" 2>/dev/null; then missing="${missing} $term"; fi
  done
  if [ -n "$missing" ]; then
    fail "runbook checklist missing required operational topics:$missing"
  else
    pass "runbook recorded with operational checklist coverage ($size bytes): $file"
  fi
}

main() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --host)
        [ $# -ge 2 ] || die "--host requires a value"
        HOST="$2"
        shift 2
        ;;
      --domain)
        [ $# -ge 2 ] || die "--domain requires a value"
        DOMAIN="$2"
        shift 2
        ;;
      --ssh-port)
        [ $# -ge 2 ] || die "--ssh-port requires a value"
        SSH_PORT="$2"
        shift 2
        ;;
      --ssh-key)
        [ $# -ge 2 ] || die "--ssh-key requires a value"
        SSH_KEY="$2"
        shift 2
        ;;
      --age-identity)
        [ $# -ge 2 ] || die "--age-identity requires a value"
        AGE_IDENTITY="$2"
        shift 2
        ;;
      --soak-report)
        [ $# -ge 2 ] || die "--soak-report requires a value"
        SOAK_REPORT="$2"
        shift 2
        ;;
      --stretch-report)
        [ $# -ge 2 ] || die "--stretch-report requires a value"
        STRETCH_REPORT="$2"
        shift 2
        ;;
      --cost-estimate)
        [ $# -ge 2 ] || die "--cost-estimate requires a value"
        COST_ESTIMATE="$2"
        shift 2
        ;;
      --https-smoke-report)
        [ $# -ge 2 ] || die "--https-smoke-report requires a value"
        HTTPS_SMOKE_REPORT="$2"
        shift 2
        ;;
      --json-out)
        [ $# -ge 2 ] || die "--json-out requires a value"
        JSON_OUT="$2"
        shift 2
        ;;
      --backup-dir)
        [ $# -ge 2 ] || die "--backup-dir requires a value"
        BACKUP_DIR="$2"
        shift 2
        ;;
      --data-dir)
        [ $# -ge 2 ] || die "--data-dir requires a value"
        DATA_DIR="$2"
        shift 2
        ;;
      --help|-h)
        usage
        exit 0
        ;;
      *)
        die "unknown argument: $1"
        ;;
    esac
  done

  [ -n "$HOST" ] || die "--host is required"
  [ -n "$DOMAIN" ] || die "--domain is required"
  case "$HOST" in
    -*) die "--host must not start with '-'" ;;
    *[[:space:]]*) die "--host must not contain whitespace" ;;
  esac
  case "$DOMAIN" in
    *[!A-Za-z0-9.-]*|.*|*.|*..*) die "--domain must be a plain hostname" ;;
  esac
  case "$SSH_PORT" in
    ''|*[!0-9]*) die "--ssh-port must be numeric" ;;
  esac
  if ! is_port_number "$SSH_PORT"; then
    die "--ssh-port out of range (1..65535)"
  fi

  for cmd in ssh curl dig nc openssl sqlite3 bun; do
    need_cmd "$cmd"
  done

  WORK="$(mktemp -d "${TMPDIR:-/tmp}/voffice-droplet-verify.XXXXXX")" || die "cannot create temp directory"
  TSV_REPORT="$WORK/checks.tsv"
  : > "$TSV_REPORT"
  trap 'rm -rf "$WORK"' EXIT

  SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10)
  if [ -n "$SSH_KEY" ]; then
    SSH_OPTS+=(-i "$SSH_KEY")
  fi
  SSH_OPTS+=(-p "$SSH_PORT")

  # Each gate records its own pass/fail result. Err-exit stays off across the
  # gate phase so an unexpected probe failure can never suppress the JSON report;
  # expected failures are handled inside each function.
  set +e
  CURRENT_GATE="ssh_access"
  gate_ssh_access
  CURRENT_GATE="dns_a_record"
  gate_dns_a_record
  CURRENT_GATE="https_status"
  gate_https_status
  CURRENT_GATE="hsts_header"
  gate_hsts_header
  CURRENT_GATE="readyz"
  gate_readyz
  CURRENT_GATE="tls_certificate_validity"
  gate_tls_certificate_validity
  CURRENT_GATE="https_redirect"
  gate_https_redirect
  CURRENT_GATE="caddy_validate"
  gate_caddy_validate
  CURRENT_GATE="services_active"
  gate_services_active
  CURRENT_GATE="tls_renewal_dry_run"
  gate_tls_renewal_dry_run

  detect_turn

  CURRENT_GATE="loopback_listeners"
  gate_loopback_listeners
  CURRENT_GATE="no_heavy_runtime"
  gate_no_heavy_runtime
  CURRENT_GATE="ufw_policy"
  gate_ufw_policy
  CURRENT_GATE="external_port_scan"
  gate_external_port_scan
  CURRENT_GATE="backup_restore_drill"
  gate_backup_restore_drill
  CURRENT_GATE="rollback_drill"
  gate_rollback_drill
  CURRENT_GATE="soak_100ccu"
  gate_soak_100ccu
  CURRENT_GATE="stretch_512mb"
  gate_stretch_512mb
  CURRENT_GATE="traffic_cost_model"
  gate_traffic_cost_model
  CURRENT_GATE="https_browser_media_smoke"
  gate_https_browser_media_smoke
  CURRENT_GATE="runbook_recorded"
  gate_runbook_recorded
  set -e

  local json_tmp="$WORK/report.json" json_failed="0"
  if ! bun -e '
const fs = require("node:fs");
const [tsvPath, host, domain, turnFlag, outPath] = process.argv.slice(1);
const checks = [];
for (const raw of fs.readFileSync(tsvPath, "utf8").split("\n")) {
  if (!raw) continue;
  const i1 = raw.indexOf("\t");
  if (i1 < 0) continue;
  const i2 = raw.indexOf("\t", i1 + 1);
  if (i2 < 0) continue;
  checks.push({ name: raw.slice(0, i1), status: raw.slice(i1 + 1, i2), detail: raw.slice(i2 + 1) });
}
const passed = checks.length > 0 && checks.every((c) => c.status === "pass");
const payload = {
  schema: "voffice-droplet-verify/1",
  generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  host,
  domain,
  turnEnabled: turnFlag === "1",
  passed,
  checks,
};
fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n");
process.exit(passed ? 0 : 1);
' "$TSV_REPORT" "$HOST" "$DOMAIN" "$TURN_ENABLED" "$json_tmp"
  then
    json_failed="1"
  fi

  if [ ! -s "$json_tmp" ]; then
    die "failed to render verification JSON"
  fi

  if [ -n "$JSON_OUT" ]; then
    mkdir -p "$(dirname "$JSON_OUT")" || die "cannot create --json-out directory: $JSON_OUT"
    cp "$json_tmp" "$JSON_OUT" || die "cannot write --json-out: $JSON_OUT"
  fi

  cat "$json_tmp"
  if [ "$json_failed" = "1" ]; then
    exit 1
  fi
  exit 0
}

main "$@"
