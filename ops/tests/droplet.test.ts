import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import type { RunResult } from "./helpers.ts";
import { REPO_ROOT, run, tempDir, writeExecutable } from "./helpers.ts";

const VERIFY_SH = path.join(REPO_ROOT, "ops/verify_droplet.sh");
const HOST = "operator@203.0.113.10";
const DOMAIN = "office.example.test";
const IDENTITY_CONTENT = "AGE-SECRET-KEY-1FAKEFIXTURE\n";

const EXPECTED_CHECK_NAMES = [
  "ssh_access",
  "dns_a_record",
  "https_status",
  "hsts_header",
  "readyz",
  "tls_certificate_validity",
  "https_redirect",
  "caddy_validate",
  "services_active",
  "tls_renewal_dry_run",
  "loopback_listeners",
  "no_heavy_runtime",
  "ufw_policy",
  "external_port_scan",
  "backup_restore_drill",
  "rollback_drill",
  "soak_100ccu",
  "stretch_512mb",
  "traffic_cost_model",
  "https_browser_media_smoke",
  "runbook_recorded",
] as const;

interface VerifyCheck {
  name: string;
  status: "pass" | "fail";
  detail: string;
}

interface VerifyOutput {
  schema: string;
  generatedAt: string;
  host: string;
  domain: string;
  turnEnabled: boolean;
  passed: boolean;
  checks: VerifyCheck[];
}

function mustMatch(pattern: RegExp, text: string, label: string): string {
  const match = pattern.exec(text);
  const value = match?.[1];
  if (value === undefined) throw new Error(`missing ${label}`);
  return value;
}

const BOOTSTRAP_TEXT = readFileSync(path.join(REPO_ROOT, "ops/bootstrap.sh"), "utf8");
const CADDY_TEXT = readFileSync(path.join(REPO_ROOT, "ops/config/caddy/Caddyfile"), "utf8");
const HSTS_MAX_AGE = mustMatch(/max-age=([0-9]+)/, CADDY_TEXT, "Caddy HSTS max-age");

function bootstrapDefault(variable: string, envName: string): string {
  const marker = `${variable}="\${${envName}:-`;
  const line = BOOTSTRAP_TEXT.split("\n").find((entry) => entry.startsWith(marker));
  if (!line) throw new Error(`missing bootstrap default for ${variable}`);
  const tail = line.slice(marker.length);
  const value = tail.slice(0, tail.indexOf("}"));
  if (!/^[0-9]+$/.test(value))
    throw new Error(`invalid bootstrap default for ${variable}: ${value}`);
  return value;
}

const BOOTSTRAP = {
  serverPort: bootstrapDefault("PORT", "PORT"),
  sshPort: bootstrapDefault("SSH_PORT", "VOFFICE_SSH_PORT"),
  turnPort: bootstrapDefault("TURN_PORT", "VOFFICE_TURN_PORT"),
  turnTlsPort: bootstrapDefault("TURN_TLS_PORT", "VOFFICE_TURN_TLS_PORT"),
  turnMinPort: bootstrapDefault("TURN_MIN_PORT", "VOFFICE_TURN_MIN_PORT"),
  turnMaxPort: bootstrapDefault("TURN_MAX_PORT", "VOFFICE_TURN_MAX_PORT"),
} as const;

const ACTUAL_SQLITE3 = run("sh", ["-c", "command -v sqlite3"]).stdout.trim();

interface SoakReport {
  schema: string;
  generatedAt: string;
  durationSeconds: number;
  clients: number;
  joined: number;
  tick: {
    p95UpperBoundUs: number | null;
    p99UpperBoundUs: number | null;
  };
  server: {
    rssMb: { count: number; p50: number; p95: number; max: number };
    rssGrowthMb: number;
    fds: { count: number; p50: number; p95: number; max: number };
    fdGrowth: number;
    egressBytesPerSecond: number;
  };
  budgets: {
    tickP95Us: number;
    tickP99Us: number;
    rssMb: number;
    egressBytesPerSecond: number;
  };
  failures: string[];
  passed: boolean;
}

function baseSoak(): SoakReport {
  return {
    schema: "voffice-soak-100/1",
    generatedAt: "2026-12-25T00:00:00.000Z",
    durationSeconds: 1_000_000,
    clients: 100,
    joined: 100,
    tick: { p95UpperBoundUs: 800, p99UpperBoundUs: 1_500 },
    server: {
      rssMb: { count: 10, p50: 110, p95: 120, max: 130 },
      rssGrowthMb: 2,
      fds: { count: 10, p50: 40, p95: 50, max: 60 },
      fdGrowth: 0,
      egressBytesPerSecond: 50_000,
    },
    budgets: {
      tickP95Us: 2_000,
      tickP99Us: 5_000,
      rssMb: 180,
      egressBytesPerSecond: 1_000_000,
    },
    failures: [],
    passed: true,
  };
}

function baseStretch(): Record<string, unknown> {
  return {
    schema: "voffice-stretch-512/1",
    memoryMaxMib: 512,
    coturnEnabled: false,
    passed: true,
    evidence: "100-CCU soak passed with MemoryMax=512M and coturn disabled.",
  };
}

function baseSmoke(): Record<string, unknown> {
  return {
    schema: "voffice-https-smoke/1",
    url: `https://${DOMAIN}/`,
    passed: true,
    multiContextMedia: true,
    videoDecoded: true,
    sessionRestore: true,
    keyboardOnly: true,
    failures: [],
  };
}

const BASE_COST_TEXT = "Monthly traffic estimate: 40 GB egress, USD 4.00 per month.\n";

interface ReportOverrides {
  soak?: unknown;
  soakRaw?: string;
  stretch?: unknown;
  stretchRaw?: string;
  cost?: string;
  smoke?: unknown;
  smokeRaw?: string;
}

interface Reports {
  dir: string;
  identity: string;
  soak: string;
  stretch: string;
  cost: string;
  smoke: string;
  jsonOut: string;
}

function writeReports(work: string, overrides: ReportOverrides = {}): Reports {
  const dir = path.join(work, "reports");
  mkdirSync(dir, { recursive: true });

  const identity = path.join(dir, "age.key");
  writeFileSync(identity, IDENTITY_CONTENT);

  const soak = path.join(dir, "soak-100.json");
  if (overrides.soakRaw !== undefined) {
    writeFileSync(soak, overrides.soakRaw);
  } else {
    const payload = overrides.soak !== undefined ? overrides.soak : baseSoak();
    writeFileSync(soak, `${JSON.stringify(payload, null, 2)}\n`);
  }

  const stretch = path.join(dir, "stretch-512mb.json");
  if (overrides.stretchRaw !== undefined) {
    writeFileSync(stretch, overrides.stretchRaw);
  } else {
    const payload = overrides.stretch !== undefined ? overrides.stretch : baseStretch();
    writeFileSync(stretch, `${JSON.stringify(payload, null, 2)}\n`);
  }

  const cost = path.join(dir, "traffic-cost.md");
  writeFileSync(cost, overrides.cost ?? BASE_COST_TEXT);

  const smoke = path.join(dir, "https-smoke.json");
  if (overrides.smokeRaw !== undefined) {
    writeFileSync(smoke, overrides.smokeRaw);
  } else {
    const payload = overrides.smoke !== undefined ? overrides.smoke : baseSmoke();
    writeFileSync(smoke, `${JSON.stringify(payload, null, 2)}\n`);
  }

  return {
    dir,
    identity,
    soak,
    stretch,
    cost,
    smoke,
    jsonOut: path.join(dir, "verify.json"),
  };
}

interface Harness {
  work: string;
  bin: string;
  fixtures: string;
  sshKey: string;
  sshPort: string;
  turn: boolean;
  logs: {
    ssh: string;
    curl: string;
    nc: string;
    openssl: string;
    age: string;
    dig: string;
  };
  files: {
    hostname: string;
    env: string;
    ss: string;
    ssUdp: string;
    ps: string;
    ufw: string;
    newest: string;
    encrypted: string;
    sqliteDb: string;
  };
  initial: {
    env: string;
    ss: string;
    ps: string;
    ufw: string;
  };
  openPorts: string[];
  env(extra?: Record<string, string>): Record<string, string>;
}

function createDatabaseFixture(dbPath: string): void {
  if (!ACTUAL_SQLITE3) throw new Error("sqlite3 CLI not found on PATH");
  const sql =
    "CREATE TABLE accounts (username TEXT PRIMARY KEY, display_name TEXT);" +
    " INSERT INTO accounts VALUES ('maya','Maya');" +
    " INSERT INTO accounts VALUES ('lee','Lee');";
  const created = run(ACTUAL_SQLITE3, [dbPath, sql]);
  expect(created.status, created.stderr || created.stdout).toBe(0);
  const verified = run(ACTUAL_SQLITE3, [dbPath, "SELECT count(*) FROM accounts;"]);
  expect(verified.status, verified.stderr || verified.stdout).toBe(0);
  expect(verified.stdout.trim()).toBe("2");
}

function writeShims(bin: string): void {
  const sshShim = [
    "#!/usr/bin/env bash",
    'printf "ssh %s\\n" "$*" >> "$FAKE_SSH_LOG"',
    'if [ "${FAKE_SSH_BROKEN:-0}" = "1" ]; then',
    '  echo "ssh: connect failed" >&2',
    "  exit 255",
    "fi",
    'cmd="${!#}"',
    'case "$cmd" in',
    '  *"hostname -s && uname -sr"*)',
    '    cat "$FAKE_SSH_DIR/hostname.txt"',
    "    ;;",
    '  *"voffice.env"*)',
    '    cat "$FAKE_SSH_DIR/env.txt"',
    "    ;;",
    '  *"certbot renew"*)',
    '    mode="${FAKE_TLS_RENEWAL_MODE:-caddy}"',
    '    if [ "$mode" = "fail" ]; then',
    '      echo "certbot renewal dry-run failed" >&2',
    "      exit 1",
    "    fi",
    '    if [ "$mode" = "silent" ]; then',
    "      exit 0",
    '    elif [ "$mode" = "certbot" ]; then',
    '      echo "Simulated certbot renewal dry-run succeeded"',
    "    else",
    '      echo "Caddy automatic ACME renewal active (certbot not installed; certificate lifetime verified externally)"',
    "    fi",
    "    ;;",
    '  *"sudo caddy validate"*)',
    '    if [ "${FAKE_CADDY_VALIDATE_FAIL:-0}" = "1" ]; then',
    '      echo "Caddyfile invalid" >&2',
    "      exit 1",
    "    fi",
    '    echo "Valid configuration"',
    "    ;;",
    '  *"systemctl is-active"*)',
    '    if [ "${FAKE_SERVICE_FAIL:-}" != "" ]; then',
    '      echo "$FAKE_SERVICE_FAIL"',
    "      exit 1",
    "    fi",
    "    printf 'active\\nactive\\nactive\\n'",
    "    ;;",
    '  *"ss -ltnH"*)',
    '    cat "$FAKE_SSH_DIR/ss.txt"',
    "    ;;",
    '  *"ss -lnuH"*)',
    '    cat "$FAKE_SSH_DIR/ss-udp.txt"',
    "    ;;",
    '  *"ps -eo comm="*)',
    '    cat "$FAKE_SSH_DIR/ps.txt"',
    "    ;;",
    '  *"ufw status verbose"*)',
    '    cat "$FAKE_SSH_DIR/ufw.txt"',
    "    ;;",
    '  *"date -u +%F"*)',
    '    echo "2026-12-25"',
    "    ;;",
    '  *"backup.sh"*)',
    '    if [ "${FAKE_BACKUP_FAIL:-0}" = "1" ]; then',
    '      echo "backup failed" >&2',
    "      exit 1",
    "    fi",
    '    echo "daily backup: /var/backups/voffice/daily/2026-12-25.sqlite3"',
    '    if [ "${FAKE_BACKUP_NO_ENCRYPT:-0}" != "1" ]; then',
    '      echo "encrypted copy: /var/backups/voffice/encrypted/2026-12-25.sqlite3.age"',
    "    fi",
    "    ;;",
    '  *"sudo test -s "*)',
    '    if [ "${FAKE_BACKUP_MISSING:-0}" = "1" ]; then exit 1; fi',
    "    exit 0 ;;",
    '  *"ls -1t "*)',
    '    cat "$FAKE_SSH_DIR/newest.txt"',
    "    ;;",
    '  *"sudo cat"*)',
    '    cat "$FAKE_SSH_DIR/encrypted.age"',
    "    ;;",
    '  *"readlink /opt/voffice/current"*)',
    '    echo "/opt/voffice/releases/2026.12.1"',
    "    ;;",
    '  *"rollback.sh"*)',
    '    case "${FAKE_ROLLBACK_MODE:-ok}" in',
    "      fail)",
    '        echo "rollback failed" >&2',
    "        exit 1",
    "        ;;",
    "      noconfirm)",
    '        echo "rollback completed"',
    "        ;;",
    "      *)",
    '        echo "ops: rolled back to 2026.12.0 (previous: 2026.12.1)"',
    "        ;;",
    "    esac",
    "    ;;",
    "  *)",
    '    echo "fake ssh: unhandled remote command: $cmd" >&2',
    "    exit 1",
    "    ;;",
    "esac",
  ].join("\n");

  const curlShim = [
    "#!/usr/bin/env bash",
    'printf "curl %s\\n" "$*" >> "$FAKE_CURL_LOG"',
    'out=""',
    'dump=""',
    'write=""',
    'url=""',
    "while [ $# -gt 0 ]; do",
    '  case "$1" in',
    '    -o|--output) out="${2:-}"; shift 2 ;;',
    '    -D|--dump-header) dump="${2:-}"; shift 2 ;;',
    '    -w|--write-out) write="${2:-}"; shift 2 ;;',
    "    -m|--max-time) shift 2 ;;",
    "    -s|-sS|-S|-f|-fsS|-sf) shift ;;",
    '    http://*|https://*) url="$1"; shift ;;',
    "    *) shift ;;",
    "  esac",
    "done",
    '[ -n "$url" ] || exit 7',
    'case "$url" in',
    '  "https://$FAKE_DOMAIN/")',
    '    if [ "${FAKE_CURL_FAIL:-}" = "https_root" ]; then exit 7; fi',
    '    code="${FAKE_HTTPS_CODE:-200}"',
    '    body="<!doctype html><title>vOffice</title>"',
    '    hsts="${FAKE_HSTS_HEADER:-strict-transport-security: max-age=$FAKE_HSTS_VALUE; includeSubDomains}"',
    '    hdr=$(printf "HTTP/2 %s\\r\\ncontent-type: text/html\\r\\n%s\\r\\n" "$code" "$hsts")',
    "    ;;",
    '  "https://$FAKE_DOMAIN/readyz")',
    '    code="${FAKE_READYZ_CODE:-200}"',
    '    body=\'{"status":"ok"}\'',
    '    if [ -n "${FAKE_READYZ_BODY:-}" ]; then body="$FAKE_READYZ_BODY"; fi',
    '    hdr="HTTP/2 $code"',
    "    ;;",
    '  "http://$FAKE_DOMAIN/")',
    '    code="${FAKE_REDIRECT_CODE:-301}"',
    '    loc="${FAKE_REDIRECT_LOCATION:-https://$FAKE_DOMAIN/}"',
    '    body=""',
    '    hdr=$(printf "HTTP/1.1 %s Moved\\r\\nlocation: %s\\r\\n" "$code" "$loc")',
    "    ;;",
    "  *)",
    '    echo "fake curl: unhandled url $url" >&2',
    "    exit 7",
    "    ;;",
    "esac",
    'if [ -n "$dump" ] && [ "$dump" != "/dev/null" ]; then printf "%s\\r\\n" "$hdr" > "$dump"; fi',
    'if [ -n "$out" ] && [ "$out" != "/dev/null" ]; then printf "%s\\n" "$body" > "$out"; fi',
    'if [ "$write" = "%{http_code}" ]; then printf "%s" "$code"; fi',
    "exit 0",
  ].join("\n");

  const digShim = [
    "#!/usr/bin/env bash",
    'printf "dig %s\\n" "$*" >> "$FAKE_DIG_LOG"',
    'if [ "${FAKE_DIG_FAIL:-0}" = "1" ]; then echo "dig failed" >&2; exit 1; fi',
    'if [ "${FAKE_DIG_EMPTY:-0}" = "1" ]; then exit 0; fi',
    'printf "%s\\n" "${FAKE_DIG_ADDRESS:-203.0.113.10}"',
  ].join("\n");

  const opensslShim = [
    "#!/usr/bin/env bash",
    'printf "openssl %s\\n" "$*" >> "$FAKE_OPENSSL_LOG"',
    'if [ "${1:-}" = "s_client" ]; then',
    '  if [ "${FAKE_TLS_VERIFY_FAIL:-0}" = "1" ]; then',
    '    echo "Verify return code: 20 (unable to verify the first certificate)" >&2',
    "    exit 1",
    "  fi",
    '  printf "CONNECTED(00000003)\\n-----BEGIN CERTIFICATE-----\\nRkFLRQ==\\n-----END CERTIFICATE-----\\n"',
    "  exit 0",
    "fi",
    'if [ "${1:-}" = "x509" ]; then',
    "  cat >/dev/null",
    '  printf "notBefore=Dec  1 00:00:00 2026 GMT\\nnotAfter=Mar  1 00:00:00 2027 GMT\\n"',
    '  if [ "${FAKE_CERT_EXPIRED:-0}" = "1" ]; then',
    '    echo "Certificate will expire" >&2',
    "    exit 1",
    "  fi",
    '  echo "Certificate will not expire"',
    "  exit 0",
    "fi",
    'echo "fake openssl: unhandled arguments $*" >&2',
    "exit 2",
  ].join("\n");

  const ncShim = [
    "#!/usr/bin/env bash",
    'printf "nc %s\\n" "$*" >> "$FAKE_NC_LOG"',
    'port="${!#}"',
    'case ":${FAKE_NC_OPEN_PORTS:-}:" in',
    '  *":$port:"*) exit 0 ;;',
    "  *) exit 1 ;;",
    "esac",
  ].join("\n");

  const ageShim = [
    "#!/usr/bin/env bash",
    'printf "age %s\\n" "$*" >> "$FAKE_AGE_LOG"',
    'if [ "${FAKE_AGE_FAIL:-0}" = "1" ]; then echo "age failed" >&2; exit 1; fi',
    "decrypt=0",
    'input=""',
    'output=""',
    'identity=""',
    "while [ $# -gt 0 ]; do",
    '  case "$1" in',
    "    -d) decrypt=1; shift ;;",
    '    -i) identity="${2:-}"; shift 2 ;;',
    '    -o) output="${2:-}"; shift 2 ;;',
    "    -r) shift 2 ;;",
    '    *) input="$1"; shift ;;',
    "  esac",
    "done",
    'if [ "$decrypt" != "1" ]; then echo "fake age only supports -d" >&2; exit 1; fi',
    'if [ -z "$identity" ] || [ ! -f "$identity" ]; then echo "identity missing" >&2; exit 1; fi',
    'if [ -z "$input" ] || [ ! -s "$input" ]; then echo "input missing/empty" >&2; exit 1; fi',
    'if [ -z "$output" ]; then echo "output missing" >&2; exit 1; fi',
    'cp "$FAKE_AGE_DB" "$output" || exit 1',
    "exit 0",
  ].join("\n");

  writeExecutable(path.join(bin, "ssh"), `${sshShim}\n`);
  writeExecutable(path.join(bin, "curl"), `${curlShim}\n`);
  writeExecutable(path.join(bin, "dig"), `${digShim}\n`);
  writeExecutable(path.join(bin, "openssl"), `${opensslShim}\n`);
  writeExecutable(path.join(bin, "nc"), `${ncShim}\n`);
  writeExecutable(path.join(bin, "age"), `${ageShim}\n`);
}

function createHarness(
  options: { turn?: boolean; sshPort?: string; turnTls?: boolean } = {}
): Harness {
  const turn = options.turn ?? false;
  const turnTls = options.turnTls ?? true;
  const sshPort = options.sshPort ?? "2222";
  const work = tempDir("voffice-droplet-");
  const bin = path.join(work, "bin");
  const fixtures = path.join(work, "fixtures");
  mkdirSync(bin, { recursive: true });
  mkdirSync(fixtures, { recursive: true });

  const logs = {
    ssh: path.join(work, "ssh.log"),
    curl: path.join(work, "curl.log"),
    nc: path.join(work, "nc.log"),
    openssl: path.join(work, "openssl.log"),
    age: path.join(work, "age.log"),
    dig: path.join(work, "dig.log"),
  };

  const files = {
    hostname: path.join(fixtures, "hostname.txt"),
    env: path.join(fixtures, "env.txt"),
    ss: path.join(fixtures, "ss.txt"),
    ssUdp: path.join(fixtures, "ss-udp.txt"),
    ps: path.join(fixtures, "ps.txt"),
    ufw: path.join(fixtures, "ufw.txt"),
    newest: path.join(fixtures, "newest.txt"),
    encrypted: path.join(fixtures, "encrypted.age"),
    sqliteDb: path.join(fixtures, "fixture.sqlite3"),
  };

  writeFileSync(files.hostname, "voffice-droplet\nLinux 6.8.0-voffice-test\n");
  writeFileSync(
    files.env,
    [
      `PORT=${BOOTSTRAP.serverPort}`,
      `VOFFICE_TURN_DISABLED=${turn ? "0" : "1"}`,
      `VOFFICE_TURN_HOST=${turn ? DOMAIN : ""}`,
      `VOFFICE_TURN_PORT=${BOOTSTRAP.turnPort}`,
      `VOFFICE_TURN_TLS_PORT=${turn && !turnTls ? "0" : BOOTSTRAP.turnTlsPort}`,
      "VOFFICE_TURN_TTL_SECONDS=3600",
      `VOFFICE_TURN_SECRET=${turn ? "fixture-turn-secret" : ""}`,
    ].join("\n") + "\n"
  );

  const ssLines = [
    `LISTEN 0 4096 127.0.0.1:${BOOTSTRAP.serverPort} 0.0.0.0:*`,
    "LISTEN 0 4096 127.0.0.1:2019 0.0.0.0:*",
    "LISTEN 0 4096 [::1]:2019 [::]:*",
    "LISTEN 0 4096 0.0.0.0:80 0.0.0.0:*",
    "LISTEN 0 4096 [::]:443 [::]:*",
    `LISTEN 0 4096 0.0.0.0:${sshPort} 0.0.0.0:*`,
  ];
  if (turn) {
    ssLines.push(`LISTEN 0 4096 0.0.0.0:${BOOTSTRAP.turnPort} 0.0.0.0:*`);
    if (turnTls) ssLines.push(`LISTEN 0 4096 [::]:${BOOTSTRAP.turnTlsPort} [::]:*`);
  }
  const ssText = `${ssLines.join("\n")}\n`;
  writeFileSync(files.ss, ssText);
  writeFileSync(files.ssUdp, "UNCONN 0 0 127.0.0.1:12345 0.0.0.0:*\n");

  const psText = ["systemd", "caddy", "voffice-server", "sshd", "agetty", "cron"].join("\n") + "\n";
  writeFileSync(files.ps, psText);

  const ufwLines = [
    "Status: active",
    "Logging: on (low)",
    "Default: deny (incoming), allow (outgoing), disabled (routed)",
    "New profiles: skip",
    "",
    "To                         Action      From",
    "--                         ------      ----",
    "80/tcp                     ALLOW IN    Anywhere",
    "443/tcp                    ALLOW IN    Anywhere",
    `${sshPort}/tcp             ALLOW IN    203.0.113.0/24`,
    "80/tcp (v6)                ALLOW IN    Anywhere (v6)",
    "443/tcp (v6)               ALLOW IN    Anywhere (v6)",
    `${sshPort}/tcp (v6)        ALLOW IN    203.0.113.0/24 (v6)`,
  ];
  if (turn) {
    ufwLines.push(
      `${BOOTSTRAP.turnPort}/udp ALLOW IN Anywhere`,
      `${BOOTSTRAP.turnPort}/tcp ALLOW IN Anywhere`,
      `${BOOTSTRAP.turnMinPort}:${BOOTSTRAP.turnMaxPort}/udp ALLOW IN Anywhere`
    );
    if (turnTls) ufwLines.push(`${BOOTSTRAP.turnTlsPort}/tcp ALLOW IN Anywhere`);
  }
  const ufwText = `${ufwLines.join("\n")}\n`;
  writeFileSync(files.ufw, ufwText);

  const newestText = "/var/backups/voffice/encrypted/2026-12-25.sqlite3.age\n";
  writeFileSync(files.newest, newestText);
  writeFileSync(files.encrypted, Buffer.from("FAKE-AGE-CIPHERTEXT\u0000voffice\n"));

  createDatabaseFixture(files.sqliteDb);

  const sshKey = path.join(work, "id_test");
  writeFileSync(sshKey, "FAKE-SSH-PRIVATE-KEY\n", { mode: 0o600 });

  writeShims(bin);

  const openPorts = ["80", "443", sshPort];
  if (turn) {
    openPorts.push(BOOTSTRAP.turnPort);
    if (turnTls) openPorts.push(BOOTSTRAP.turnTlsPort);
  }

  return {
    work,
    bin,
    fixtures,
    sshKey,
    sshPort,
    turn,
    logs,
    files,
    initial: {
      env: readFileSync(files.env, "utf8"),
      ss: ssText,
      ps: psText,
      ufw: ufwText,
    },
    openPorts,
    env(extra: Record<string, string> = {}): Record<string, string> {
      return {
        PATH: `${bin}:${process.env["PATH"] ?? ""}`,
        FAKE_SSH_DIR: fixtures,
        FAKE_SSH_LOG: logs.ssh,
        FAKE_CURL_LOG: logs.curl,
        FAKE_NC_LOG: logs.nc,
        FAKE_OPENSSL_LOG: logs.openssl,
        FAKE_AGE_LOG: logs.age,
        FAKE_DIG_LOG: logs.dig,
        FAKE_DOMAIN: DOMAIN,
        FAKE_HSTS_VALUE: HSTS_MAX_AGE,
        FAKE_AGE_DB: files.sqliteDb,
        FAKE_NC_OPEN_PORTS: openPorts.join(":"),
        ...extra,
      };
    },
  };
}

function invokeVerify(
  harness: Harness,
  args: string[],
  envExtra: Record<string, string> = {}
): RunResult {
  return run("bash", [VERIFY_SH, ...args], {
    env: harness.env(envExtra),
    timeout: 45_000,
  });
}

interface ArgOptions {
  includeSshPort?: boolean;
  includeSshKey?: boolean;
}

function baseArgs(harness: Harness, options: ArgOptions = {}): string[] {
  const includeSshPort = options.includeSshPort ?? true;
  const includeSshKey = options.includeSshKey ?? true;
  const args = ["--host", HOST, "--domain", DOMAIN];
  if (includeSshPort) args.push("--ssh-port", harness.sshPort);
  if (includeSshKey) args.push("--ssh-key", harness.sshKey);
  return args;
}

function reportArgs(reports: Reports): string[] {
  return [
    "--age-identity",
    reports.identity,
    "--soak-report",
    reports.soak,
    "--stretch-report",
    reports.stretch,
    "--cost-estimate",
    reports.cost,
    "--https-smoke-report",
    reports.smoke,
    "--json-out",
    reports.jsonOut,
  ];
}

function fullArgs(harness: Harness, reports: Reports, options: ArgOptions = {}): string[] {
  return [...baseArgs(harness, options), ...reportArgs(reports)];
}

function parseOutput(result: RunResult): VerifyOutput {
  const preview = result.stdout.slice(0, 200);
  expect(
    result.stdout.trim().startsWith("{"),
    `expected JSON on stdout; stdout=${preview} stderr=${result.stderr}`
  ).toBe(true);
  const parsed: unknown = JSON.parse(result.stdout);
  return parsed as VerifyOutput;
}

function checkFor(output: VerifyOutput, name: string): VerifyCheck {
  const found = output.checks.find((item) => item.name === name);
  if (!found) throw new Error(`missing gate ${name}`);
  return found;
}

function statusOf(output: VerifyOutput, name: string): VerifyCheck["status"] {
  return checkFor(output, name).status;
}

function detailOf(output: VerifyOutput, name: string): string {
  return checkFor(output, name).detail;
}

function failedGateNames(output: VerifyOutput): string[] {
  return output.checks.filter((item) => item.status === "fail").map((item) => item.name);
}

function failureSummary(output: VerifyOutput): string {
  return output.checks
    .filter((item) => item.status === "fail")
    .map((item) => `${item.name}: ${item.detail}`)
    .join(" | ");
}

function expectAllPass(
  result: RunResult,
  expectedTurn: boolean
): { output: VerifyOutput; failureText: string } {
  const output = parseOutput(result);
  const failureText = failureSummary(output);
  expect(result.status, `stderr=${result.stderr} failures=${failureText}`).toBe(0);
  expect(output.schema).toBe("voffice-droplet-verify/1");
  expect(output.host).toBe(HOST);
  expect(output.domain).toBe(DOMAIN);
  expect(output.turnEnabled).toBe(expectedTurn);
  expect(output.passed).toBe(true);
  expect(output.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  expect(Number.isNaN(Date.parse(output.generatedAt))).toBe(false);
  expect(output.checks.map((item) => item.name)).toEqual([...EXPECTED_CHECK_NAMES]);
  for (const item of output.checks) {
    expect(item.status, `${item.name}: ${item.detail}`).toBe("pass");
    expect(item.detail.length).toBeGreaterThan(0);
  }
  return { output, failureText };
}

describe("ops/verify_droplet.sh offline contract", () => {
  test("script is executable, bash -n clean and help/argument validation is strict", () => {
    expect(statSync(VERIFY_SH).mode & 0o111).toBeGreaterThan(0);
    const syntax = run("bash", ["-n", VERIFY_SH]);
    expect(syntax.status, syntax.stderr).toBe(0);

    const help = run("bash", [VERIFY_SH, "--help"]);
    expect(help.status, help.stderr).toBe(0);
    expect(help.stdout).toContain("usage: ops/verify_droplet.sh");
    expect(help.stdout).toContain("--host");
    expect(help.stdout).toContain("--domain");
    expect(help.stdout).toContain("--soak-report");
    expect(help.stdout).toContain("--json-out");

    const unknown = run("bash", [VERIFY_SH, "--host", HOST, "--domain", DOMAIN, "--bogus"]);
    expect(unknown.status).not.toBe(0);
    expect(unknown.stderr).toContain("unknown argument: --bogus");

    const missingHost = run("bash", [VERIFY_SH, "--domain", DOMAIN]);
    expect(missingHost.status).not.toBe(0);
    expect(missingHost.stderr).toContain("--host is required");

    const missingDomain = run("bash", [VERIFY_SH, "--host", HOST]);
    expect(missingDomain.status).not.toBe(0);
    expect(missingDomain.stderr).toContain("--domain is required");

    const missingValue = run("bash", [VERIFY_SH, "--host"]);
    expect(missingValue.status).not.toBe(0);
    expect(missingValue.stderr).toContain("--host requires a value");

    const badPort = run("bash", [
      VERIFY_SH,
      "--host",
      HOST,
      "--domain",
      DOMAIN,
      "--ssh-port",
      "nope",
    ]);
    expect(badPort.status).not.toBe(0);
    expect(badPort.stderr).toContain("--ssh-port must be numeric");

    const outOfRange = run("bash", [
      VERIFY_SH,
      "--host",
      HOST,
      "--domain",
      DOMAIN,
      "--ssh-port",
      "70000",
    ]);
    expect(outOfRange.status).not.toBe(0);
    expect(outOfRange.stderr).toContain("--ssh-port out of range");
  });

  test("all gates pass with TURN disabled while enforcing loopback, restricted UFW, drills and reports", () => {
    const harness = createHarness({ turn: false, sshPort: "2222" });
    const reports = writeReports(harness.work);
    const result = invokeVerify(harness, fullArgs(harness, reports));
    const { output } = expectAllPass(result, false);

    const persisted: unknown = JSON.parse(readFileSync(reports.jsonOut, "utf8"));
    expect(persisted).toEqual(output);

    expect(detailOf(output, "ssh_access")).toContain("voffice-droplet");
    expect(detailOf(output, "ssh_access")).toContain("6.8.0-voffice-test");
    expect(detailOf(output, "dns_a_record")).toContain("203.0.113.10");
    expect(detailOf(output, "hsts_header")).toContain(HSTS_MAX_AGE);
    expect(detailOf(output, "tls_certificate_validity")).toContain("notBefore");
    expect(detailOf(output, "https_redirect")).toContain("https://");
    expect(detailOf(output, "loopback_listeners")).toContain("loopback-only");
    expect(statusOf(output, "loopback_listeners")).toBe("pass");
    expect(detailOf(output, "ufw_policy")).toContain("source-restricted");
    expect(detailOf(output, "ufw_policy")).toContain("TURN disabled");
    expect(detailOf(output, "external_port_scan")).toContain("5432");
    expect(detailOf(output, "backup_restore_drill")).toContain("accounts=2");
    expect(detailOf(output, "rollback_drill")).toContain("rolled back");
    expect(detailOf(output, "soak_100ccu")).toContain("duration=");

    const sshLog = readFileSync(harness.logs.ssh, "utf8");
    expect(sshLog).toContain("-o BatchMode=yes");
    expect(sshLog).toContain("-o StrictHostKeyChecking=accept-new");
    expect(sshLog).toContain("-o ConnectTimeout=10");
    expect(sshLog).toContain("-p 2222");
    expect(sshLog).toContain(`-i ${harness.sshKey}`);
    expect(sshLog).toContain("sudo ufw status verbose");
    expect(sshLog).toContain(
      "backup.sh --data-dir /var/lib/voffice --backup-dir /var/backups/voffice"
    );
    expect(sshLog).toContain("/etc/voffice/backup.env");
    expect(sshLog).toContain("VOFFICE_BACKUP_RECIPIENT");
    expect(sshLog).toContain("--encrypt-recipient");
    expect(sshLog).toContain("sudo cat '/var/backups/voffice/encrypted/2026-12-25.sqlite3.age'");
    expect(sshLog).toContain("rollback.sh --to 2026.12.1");

    const opensslLog = readFileSync(harness.logs.openssl, "utf8");
    expect(opensslLog).toContain(
      `s_client -connect ${DOMAIN}:443 -servername ${DOMAIN} -verify_return_error`
    );
    expect(opensslLog).toContain("-checkend 2592000");
    expect(opensslLog).toContain("-dates");
    expect(readFileSync(harness.logs.age, "utf8")).toContain("-d -i");
    expect(readFileSync(harness.logs.age, "utf8")).toContain(reports.identity);

    const ncLog = readFileSync(harness.logs.nc, "utf8");
    expect(ncLog).toContain(`-z -w 3 ${DOMAIN} 80`);
    expect(ncLog).toContain(`-z -w 3 ${DOMAIN} 443`);
    expect(ncLog).toContain(`-z -w 3 ${DOMAIN} 2222`);
    expect(ncLog).toContain(`-z -w 3 ${DOMAIN} 5432`);
    // TURN signaling ports stay closed externally when the TURN kill-switch is off.
    expect(ncLog).toContain(`-z -w 3 ${DOMAIN} ${BOOTSTRAP.turnPort}`);
    expect(ncLog).toContain(`-z -w 3 ${DOMAIN} ${BOOTSTRAP.turnTlsPort}`);
    expect(detailOf(output, "external_port_scan")).toContain(BOOTSTRAP.turnPort);
  });

  test("all gates pass with TURN enabled and default SSH port 22", () => {
    const harness = createHarness({ turn: true, sshPort: BOOTSTRAP.sshPort });
    const reports = writeReports(harness.work);
    const result = invokeVerify(harness, fullArgs(harness, reports, { includeSshPort: false }));
    const { output } = expectAllPass(result, true);

    expect(detailOf(output, "loopback_listeners")).toContain("TURN enabled");
    expect(detailOf(output, "ufw_policy")).toContain("TURN enabled");
    expect(detailOf(output, "external_port_scan")).toContain(BOOTSTRAP.turnPort);
    expect(detailOf(output, "external_port_scan")).toContain(BOOTSTRAP.turnTlsPort);

    const sshLog = readFileSync(harness.logs.ssh, "utf8");
    expect(sshLog).toContain(`-p ${BOOTSTRAP.sshPort}`);
    expect(sshLog).toContain("backup.sh");

    const ncLog = readFileSync(harness.logs.nc, "utf8");
    expect(ncLog).toContain(`-z -w 3 ${DOMAIN} ${BOOTSTRAP.turnPort}`);
    expect(ncLog).toContain(`-z -w 3 ${DOMAIN} ${BOOTSTRAP.turnTlsPort}`);
    expect(ncLog).toContain(`-z -w 3 ${DOMAIN} 5432`);
  });

  test("TURN enabled without TLS cert/key advertises and opens only UDP/TCP TURN", () => {
    const harness = createHarness({ turn: true, turnTls: false, sshPort: BOOTSTRAP.sshPort });
    const reports = writeReports(harness.work);
    const result = invokeVerify(harness, fullArgs(harness, reports, { includeSshPort: false }));
    const { output } = expectAllPass(result, true);
    const loopback = detailOf(output, "loopback_listeners");
    expect(loopback).toContain("TURN enabled");
    expect(loopback).not.toContain("TLS(");
    const ufw = detailOf(output, "ufw_policy");
    expect(ufw).toContain("TURN enabled");
    expect(ufw).not.toContain(`${BOOTSTRAP.turnTlsPort}/tcp`);
    const scan = detailOf(output, "external_port_scan");
    const openSegment = scan.split(";")[0] ?? "";
    expect(openSegment).toContain(BOOTSTRAP.turnPort);
    expect(openSegment).not.toContain(BOOTSTRAP.turnTlsPort);
    expect(scan.split(";")[1] ?? "").toContain(BOOTSTRAP.turnTlsPort);
  });

  test("missing reports and missing age identity fail their gates honestly while still emitting full JSON", () => {
    const harness = createHarness({ turn: false, sshPort: "2222" });

    const minimal = invokeVerify(harness, [
      "--host",
      HOST,
      "--domain",
      DOMAIN,
      "--ssh-port",
      "2222",
      "--json-out",
      path.join(harness.work, "minimal.json"),
    ]);
    expect(minimal.status).not.toBe(0);
    const minimalOutput = parseOutput(minimal);
    expect(minimalOutput.passed).toBe(false);
    expect(minimalOutput.schema).toBe("voffice-droplet-verify/1");
    expect(minimalOutput.turnEnabled).toBe(false);
    expect(minimalOutput.checks.map((item) => item.name)).toEqual([...EXPECTED_CHECK_NAMES]);
    expect(failedGateNames(minimalOutput)).toEqual([
      "backup_restore_drill",
      "soak_100ccu",
      "stretch_512mb",
      "traffic_cost_model",
      "https_browser_media_smoke",
    ]);
    expect(detailOf(minimalOutput, "backup_restore_drill")).toContain("--age-identity");
    expect(detailOf(minimalOutput, "soak_100ccu")).toContain("--soak-report");
    expect(detailOf(minimalOutput, "stretch_512mb")).toContain("--stretch-report");
    expect(detailOf(minimalOutput, "traffic_cost_model")).toContain("--cost-estimate");
    expect(detailOf(minimalOutput, "https_browser_media_smoke")).toContain("--https-smoke-report");
    expect(JSON.parse(readFileSync(path.join(harness.work, "minimal.json"), "utf8"))).toEqual(
      minimalOutput
    );

    const reports = writeReports(harness.work, {});
    const noIdentityArgs = fullArgs(harness, reports, { includeSshKey: false });
    const identityIndex = noIdentityArgs.indexOf(reports.identity);
    expect(identityIndex).toBeGreaterThan(0);
    expect(noIdentityArgs[identityIndex - 1]).toBe("--age-identity");
    noIdentityArgs.splice(identityIndex - 1, 2);
    const missingIdentity = invokeVerify(harness, noIdentityArgs);
    expect(missingIdentity.status).not.toBe(0);
    const missingIdentityOutput = parseOutput(missingIdentity);
    expect(missingIdentityOutput.passed).toBe(false);
    expect(failedGateNames(missingIdentityOutput)).toEqual(["backup_restore_drill"]);
    expect(detailOf(missingIdentityOutput, "backup_restore_drill")).toContain("age-identity");
  });

  test("malformed and under-budget reports fail only their corresponding gates", () => {
    const harness = createHarness({ turn: false, sshPort: "2222" });

    const invalidReports = writeReports(harness.work, {
      soakRaw: "{not valid json",
      stretchRaw: "not json at all",
      cost: "Traffic estimate: 40 GB at USD 4.00.\n",
      smokeRaw: "{",
    });
    const invalidResult = invokeVerify(harness, fullArgs(harness, invalidReports));
    expect(invalidResult.status).not.toBe(0);
    const invalidOutput = parseOutput(invalidResult);
    expect(invalidOutput.passed).toBe(false);
    expect(failedGateNames(invalidOutput), failureSummary(invalidOutput)).toEqual([
      "soak_100ccu",
      "stretch_512mb",
      "traffic_cost_model",
      "https_browser_media_smoke",
    ]);
    expect(detailOf(invalidOutput, "soak_100ccu")).toContain("invalid JSON");
    expect(detailOf(invalidOutput, "stretch_512mb")).toContain("invalid JSON");
    expect(detailOf(invalidOutput, "traffic_cost_model")).toContain("month");
    expect(detailOf(invalidOutput, "https_browser_media_smoke")).toContain("invalid JSON");

    const badSoak = baseSoak();
    badSoak.schema = "voffice-soak-100/99";
    badSoak.durationSeconds = 900;
    badSoak.clients = 40;
    badSoak.joined = 40;
    badSoak.tick.p95UpperBoundUs = null;
    badSoak.tick.p99UpperBoundUs = 6_000;
    badSoak.server.rssMb.max = 500;
    badSoak.server.egressBytesPerSecond = 5_000_000;
    badSoak.server.fdGrowth = 11;
    badSoak.passed = false;
    badSoak.failures = ["synthetic failure"];
    const badStretch = {
      ...baseStretch(),
      memoryMaxMib: 256,
      coturnEnabled: true,
      evidence: "",
    };
    const badSmoke = {
      ...baseSmoke(),
      url: "https://wrong.example/",
      videoDecoded: false,
      failures: ["media stalled"],
    };
    const budgetReports = writeReports(harness.work, {
      soak: badSoak,
      stretch: badStretch,
      smoke: badSmoke,
    });
    const budgetResult = invokeVerify(harness, fullArgs(harness, budgetReports));
    expect(budgetResult.status).not.toBe(0);
    const budgetOutput = parseOutput(budgetResult);
    expect(budgetOutput.passed).toBe(false);
    expect(failedGateNames(budgetOutput), failureSummary(budgetOutput)).toEqual([
      "soak_100ccu",
      "stretch_512mb",
      "https_browser_media_smoke",
    ]);
    const soakDetail = detailOf(budgetOutput, "soak_100ccu");
    for (const token of [
      "schema=",
      "clients=",
      "joined=",
      "durationSeconds=",
      "passed is not true",
      "failures reported",
      "tick p95 missing/null",
      "tick p99",
      "rss max",
      "egress",
      "fdGrowth",
    ]) {
      expect(soakDetail, `soak detail missing ${token}: ${soakDetail}`).toContain(token);
    }
    const stretchDetail = detailOf(budgetOutput, "stretch_512mb");
    expect(stretchDetail).toContain("memoryMaxMib");
    expect(stretchDetail).toContain("coturnEnabled");
    expect(stretchDetail).toContain("evidence");
    const smokeDetail = detailOf(budgetOutput, "https_browser_media_smoke");
    expect(smokeDetail).toContain("url=");
    expect(smokeDetail).toContain("videoDecoded");
    expect(smokeDetail).toContain("failures");

    // A truthful failed 512 MB stretch attempt is reported honestly but still
    // fails its acceptance gate (a FAIL outcome cannot count as a pass).
    const honestFail = writeReports(harness.work, {
      stretch: {
        ...baseStretch(),
        passed: false,
        evidence: "100-CCU soak exceeded RSS budget under MemoryMax=512M; 1GB required.",
      },
    });
    const honestResult = invokeVerify(harness, fullArgs(harness, honestFail));
    expect(honestResult.status).not.toBe(0);
    const honestOutput = parseOutput(honestResult);
    expect(failedGateNames(honestOutput)).toEqual(["stretch_512mb"]);
    expect(detailOf(honestOutput, "stretch_512mb")).toContain("FAIL");
    expect(detailOf(honestOutput, "stretch_512mb")).toContain("honest");
  });

  test("unsafe firewall rules fail UFW policy checks", () => {
    const harness = createHarness({ turn: false, sshPort: "2222" });
    const mutatedLines = harness.initial.ufw
      .split("\n")
      .filter((line) => line.length > 0 && !line.startsWith("443/tcp"))
      .map((line) =>
        line.replace(/^2222\/tcp\s+ALLOW IN\s+203\.0\.113\.0\/24$/, "2222/tcp ALLOW IN Anywhere")
      );
    mutatedLines.push(
      "5432/tcp ALLOW IN Anywhere",
      "6379/udp ALLOW IN Anywhere",
      `${BOOTSTRAP.turnPort}/udp ALLOW IN Anywhere`
    );
    writeFileSync(harness.files.ufw, `${mutatedLines.join("\n")}\n`);

    const reports = writeReports(harness.work);
    const result = invokeVerify(harness, fullArgs(harness, reports));
    expect(result.status).not.toBe(0);
    const output = parseOutput(result);
    expect(output.passed).toBe(false);
    expect(failedGateNames(output), failureSummary(output)).toEqual(["ufw_policy"]);
    const detail = detailOf(output, "ufw_policy");
    expect(detail).toContain("not source-restricted");
    expect(detail).toContain("5432");
    expect(detail).toContain("6379");
    expect(detail).toContain("TURN allow rule");
    expect(detail).toContain("TURN is disabled");
    expect(detail).toContain("missing UFW allow rule for 443/tcp");
  });

  test("TURN enabled without TURN firewall rules or public TURN signaling fails both gates", () => {
    const harness = createHarness({ turn: true, sshPort: "2222" });
    // Keep TURN enabled in env/ss fixtures but remove TURN UFW rules and leave
    // TURN signaling ports externally unreachable.
    const turnPrefixes = [
      `${BOOTSTRAP.turnPort}/`,
      `${BOOTSTRAP.turnTlsPort}/`,
      `${BOOTSTRAP.turnMinPort}:${BOOTSTRAP.turnMaxPort}/`,
    ];
    const baseOnly = harness.initial.ufw
      .split("\n")
      .filter((line) => !turnPrefixes.some((prefix) => line.trimStart().startsWith(prefix)))
      .join("\n");
    writeFileSync(harness.files.ufw, baseOnly);
    const reports = writeReports(harness.work);
    const result = invokeVerify(harness, fullArgs(harness, reports), {
      FAKE_NC_OPEN_PORTS: `80:443:${harness.sshPort}`,
    });
    expect(result.status).not.toBe(0);
    const output = parseOutput(result);
    expect(output.turnEnabled).toBe(true);
    expect(failedGateNames(output), failureSummary(output)).toEqual([
      "ufw_policy",
      "external_port_scan",
    ]);
    expect(detailOf(output, "ufw_policy")).toContain("missing UFW allow rule for TURN");
    expect(detailOf(output, "external_port_scan")).toContain(BOOTSTRAP.turnPort);
    expect(detailOf(output, "external_port_scan")).toContain(BOOTSTRAP.turnTlsPort);
  });

  test("non-loopback listener, heavy process, exposed blocked port and unconfirmed rollback fail", () => {
    const harness = createHarness({ turn: false, sshPort: "2222" });
    writeFileSync(
      harness.files.ss,
      harness.initial.ss.replace(
        `127.0.0.1:${BOOTSTRAP.serverPort}`,
        `0.0.0.0:${BOOTSTRAP.serverPort}`
      )
    );
    writeFileSync(harness.files.ps, `${harness.initial.ps}node\nredis-server\n`);
    writeFileSync(harness.files.ssUdp, "UNCONN 0 0 0.0.0.0:3478 0.0.0.0:*\n");
    const reports = writeReports(harness.work);
    const result = invokeVerify(harness, fullArgs(harness, reports), {
      FAKE_NC_OPEN_PORTS: `${harness.openPorts.join(":")}:5432`,
      FAKE_ROLLBACK_MODE: "noconfirm",
    });
    expect(result.status).not.toBe(0);
    const output = parseOutput(result);
    expect(output.passed).toBe(false);
    expect(failedGateNames(output), failureSummary(output)).toEqual([
      "loopback_listeners",
      "no_heavy_runtime",
      "external_port_scan",
      "rollback_drill",
    ]);
    expect(detailOf(output, "loopback_listeners")).toContain(String(BOOTSTRAP.serverPort));
    expect(detailOf(output, "loopback_listeners")).toContain("unexpected public listener");
    expect(detailOf(output, "loopback_listeners")).toContain("UDP/3478");
    expect(detailOf(output, "no_heavy_runtime")).toContain("node");
    expect(detailOf(output, "no_heavy_runtime")).toContain("redis-server");
    expect(detailOf(output, "external_port_scan")).toContain("5432");
    expect(detailOf(output, "rollback_drill")).toContain("without 'rolled back' confirmation");
  });

  test("weak runbook stub, vague cost doc, empty renewal output and stale backup fail their gates", () => {
    const harness = createHarness({ turn: false, sshPort: "2222" });
    const reports = writeReports(harness.work, { cost: "USD GB month\n" });
    const stub = path.join(harness.work, "stub-runbook.md");
    writeFileSync(stub, "runbook\n");
    const result = invokeVerify(harness, fullArgs(harness, reports), {
      VOFFICE_RUNBOOK_CHECKLIST: stub,
      FAKE_BACKUP_NO_ENCRYPT: "1",
      FAKE_TLS_RENEWAL_MODE: "silent",
    });
    expect(result.status).not.toBe(0);
    const output = parseOutput(result);
    expect(failedGateNames(output)).toEqual([
      "tls_renewal_dry_run",
      "backup_restore_drill",
      "traffic_cost_model",
      "runbook_recorded",
    ]);
    expect(detailOf(output, "runbook_recorded")).toContain("too small");
    expect(detailOf(output, "traffic_cost_model")).toContain("USD amount");
    expect(detailOf(output, "traffic_cost_model")).toContain("GB quantity");
    expect(detailOf(output, "tls_renewal_dry_run")).toContain("no output");
    expect(detailOf(output, "backup_restore_drill")).toContain("fresh dated encrypted copy");
  });

  test("TLS, redirect, HSTS and runbook checks report failures honestly", () => {
    const harness = createHarness({ turn: false, sshPort: "2222" });
    const reports = writeReports(harness.work);
    const result = invokeVerify(harness, fullArgs(harness, reports), {
      FAKE_TLS_VERIFY_FAIL: "1",
      FAKE_HSTS_HEADER: "strict-transport-security: max-age=60; includeSubDomains",
      FAKE_REDIRECT_LOCATION: `http://${DOMAIN}/`,
      VOFFICE_RUNBOOK_CHECKLIST: path.join(harness.work, "missing-runbook.md"),
    });
    expect(result.status).not.toBe(0);
    const output = parseOutput(result);
    expect(failedGateNames(output), failureSummary(output)).toEqual([
      "hsts_header",
      "tls_certificate_validity",
      "https_redirect",
      "runbook_recorded",
    ]);
    expect(detailOf(output, "hsts_header")).toContain("below required");
    expect(detailOf(output, "tls_certificate_validity")).toContain("TLS chain verification");
    expect(detailOf(output, "https_redirect")).toContain("not https://");
    expect(detailOf(output, "runbook_recorded")).toContain("not found");
  });
});
