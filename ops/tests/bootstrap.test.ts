import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { REPO_ROOT, run, tempDir, treeSnapshot, writeExecutable } from "./helpers.ts";

function fakeOpsBin(dir: string): string {
  const bin = path.join(dir, "bin");
  writeExecutable(
    path.join(bin, "id"),
    `#!/usr/bin/env bash
if [ "\${1:-}" = "-u" ] && [ "\${2:-}" = "voffice" ]; then
  [ -f "$FAKE_USER_STATE" ] && { echo 10001; exit 0; }
  exit 1
fi
if [ "\${1:-}" = "-u" ] && [ "$#" -eq 0 ]; then echo 0; exit 0; fi
exec /usr/bin/id "$@"
`
  );
  writeExecutable(
    path.join(bin, "useradd"),
    `#!/usr/bin/env bash
echo "useradd $*" >> "$FAKE_OPS_LOG"
touch "$FAKE_USER_STATE"
`
  );
  for (const tool of ["apt-get", "chown", "systemctl", "ufw"]) {
    writeExecutable(
      path.join(bin, tool),
      `#!/usr/bin/env bash
echo "${tool} $*" >> "$FAKE_OPS_LOG"
exit 0
`
    );
  }
  return bin;
}

function envMap(envText: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const line of envText.split("\n")) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match?.[1]) map[match[1]] = match[2] ?? "";
  }
  return map;
}

function bootstrapEnv(
  root: string,
  bin: string,
  work: string,
  extra: Record<string, string> = {}
): Record<string, string> {
  return {
    PATH: `${bin}:${process.env["PATH"] ?? ""}`,
    VOFFICE_BOOTSTRAP_ROOT: root,
    VOFFICE_DOMAIN: "office.example.test",
    VOFFICE_SSH_ALLOW_FROM: "203.0.113.7",
    VOFFICE_SSH_PORT: "2222",
    FAKE_USER_STATE: path.join(work, "user-exists"),
    FAKE_OPS_LOG: path.join(work, "ops.log"),
    ...extra,
  };
}

function bootstrap(
  root: string,
  bin: string,
  work: string,
  args: string[] = [],
  extra: Record<string, string> = {}
) {
  return run("bash", [path.join(REPO_ROOT, "ops/bootstrap.sh"), ...args], {
    env: bootstrapEnv(root, bin, work, extra),
  });
}

describe("ops/bootstrap.sh", () => {
  test("runs idempotently and renders hardened systemd/Caddy/firewall/ssh configs", () => {
    const work = tempDir("voffice-bootstrap-");
    const root = path.join(work, "root");
    const bin = fakeOpsBin(work);
    const logPath = path.join(work, "ops.log");

    const first = bootstrap(root, bin, work);
    expect(first.status, first.stderr || first.stdout).toBe(0);
    const snapshot1 = treeSnapshot(root);
    const log1 = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";

    const second = bootstrap(root, bin, work);
    expect(second.status, second.stderr || second.stdout).toBe(0);
    expect(treeSnapshot(root)).toEqual(snapshot1);
    const log2 = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
    // An offline root must never invoke package/user/service/firewall/chown
    // host mutations.
    expect(log1).toBe("");
    expect(log2).toBe("");
    expect(second.stderr).toContain("offline root");
    expect(existsSync(logPath)).toBe(false);

    const envText = readFileSync(path.join(root, "etc/voffice/voffice.env"), "utf8");
    const env = envMap(envText);
    expect(env["PORT"]).toBe("8080");
    expect(env["VOFFICE_ORIGIN"]).toBe("https://office.example.test");
    expect(env["DATA_DIR"]).toBe("/var/lib/voffice");
    expect(env["SESSION_SECRET"]).toMatch(/^[0-9a-f]{64}$/);
    expect(env["VOFFICE_INVITE"]).toMatch(/^[0-9a-f]{32,}$/);
    expect(env["VOFFICE_TURN_DISABLED"]).toBe("1");
    expect(env["VOFFICE_TURN_HOST"]).toBe("");
    expect(env["VOFFICE_TURN_SECRET"]).toBe("");
    expect(statSync(path.join(root, "etc/voffice/voffice.env")).mode & 0o777).toBe(0o600);

    const unit = readFileSync(path.join(root, "etc/systemd/system/voffice.service"), "utf8");
    for (const directive of [
      "User=voffice",
      "NoNewPrivileges=true",
      "ProtectSystem=strict",
      "ProtectHome=true",
      "MemoryMax=300M",
      "MemoryHigh=240M",
      "LimitNOFILE=4096",
      "TasksMax=128",
      "ExecStart=/opt/voffice/current/voffice-server",
    ]) {
      expect(unit).toContain(directive);
    }
    const caddy = readFileSync(path.join(root, "etc/caddy/Caddyfile"), "utf8");
    expect(caddy).toContain("office.example.test {");
    expect(caddy).toContain("admin@office.example.test");
    expect(caddy).toContain("encode zstd gzip");
    expect(caddy).toContain("reverse_proxy 127.0.0.1:8080");
    expect(caddy).toContain("handle @api {");
    expect(caddy).toContain("root * /opt/voffice/current/client/dist");
    expect(caddy).toContain("root * /opt/voffice/current/assets");
    expect(caddy).toContain("try_files {path} /index.html");
    expect(caddy).toContain("max-age=31536000, immutable");
    expect(caddy).not.toContain("__VOFFICE_");

    const scaledRoot = path.join(work, "root-scaled");
    const scaled = bootstrap(scaledRoot, bin, work, [], {
      VOFFICE_LIMIT_NOFILE: "16384",
      VOFFICE_TASKS_MAX: "512",
    });
    expect(scaled.status, scaled.stderr || scaled.stdout).toBe(0);
    const scaledUnit = readFileSync(
      path.join(scaledRoot, "etc/systemd/system/voffice.service"),
      "utf8"
    );
    expect(scaledUnit).toContain("LimitNOFILE=16384");
    expect(scaledUnit).toContain("TasksMax=512");
    expect(scaledUnit).not.toContain("__VOFFICE_");
    const journald = readFileSync(
      path.join(root, "etc/systemd/journald.conf.d/10-voffice.conf"),
      "utf8"
    );
    expect(journald).toContain("SystemMaxUse=50M");
    expect(
      readFileSync(path.join(root, "etc/ssh/sshd_config.d/10-voffice.conf"), "utf8")
    ).toContain("PermitRootLogin no");
    expect(existsSync(path.join(root, "usr/local/lib/voffice/ops/backup.sh"))).toBe(true);
    expect(
      statSync(path.join(root, "usr/local/lib/voffice/ops/backup.sh")).mode & 0o111
    ).toBeGreaterThan(0);
    expect(existsSync(path.join(root, "etc/coturn/turnserver.conf"))).toBe(false);
    expect(readFileSync(path.join(root, "etc/default/coturn"), "utf8")).toContain(
      "TURNSERVER_ENABLED=0"
    );

    // Offline runs render root-owned deployment/backup permissions but do not
    // mutate the host firewall or services.
    expect(statSync(path.join(root, "opt/voffice")).mode & 0o777).toBe(0o755);
    expect(statSync(path.join(root, "var/backups/voffice")).mode & 0o777).toBe(0o700);
    const script = readFileSync(path.join(REPO_ROOT, "ops/bootstrap.sh"), "utf8");
    for (const needle of [
      "ufw allow 80/tcp",
      "ufw allow 443/tcp",
      'ufw allow from "$SSH_ALLOW_FROM" to any port "$SSH_PORT" proto tcp',
      'ufw delete allow from "$OLD_SSH_ALLOW" to any port "$OLD_SSH_PORT" proto tcp',
      "systemctl enable caddy.service",
    ]) {
      expect(script).toContain(needle);
    }
  });

  test("turn toggle writes capped coturn config, preserves secrets, and kill-switch removes TURN", () => {
    const work = tempDir("voffice-bootstrap-turn-");
    const root = path.join(work, "root");
    const bin = fakeOpsBin(work);
    const logPath = path.join(work, "ops.log");

    const base = bootstrap(root, bin, work);
    expect(base.status, base.stderr || base.stdout).toBe(0);
    const baseEnvText = readFileSync(path.join(root, "etc/voffice/voffice.env"), "utf8");
    const baseEnv = envMap(baseEnvText);

    const on = bootstrap(root, bin, work, ["--turn", "on"], {
      VOFFICE_TURN_HOST: "turn.example.test",
      VOFFICE_TURN_MIN_PORT: "49160",
      VOFFICE_TURN_MAX_PORT: "49200",
    });
    expect(on.status, on.stderr || on.stdout).toBe(0);
    const onEnv = envMap(readFileSync(path.join(root, "etc/voffice/voffice.env"), "utf8"));
    expect(onEnv["SESSION_SECRET"]).toBe(baseEnv["SESSION_SECRET"]);
    expect(onEnv["VOFFICE_INVITE"]).toBe(baseEnv["VOFFICE_INVITE"]);
    expect(onEnv["VOFFICE_TURN_DISABLED"]).toBe("0");
    expect(onEnv["VOFFICE_TURN_HOST"]).toBe("turn.example.test");
    expect(onEnv["VOFFICE_TURN_SECRET"]).toMatch(/^[0-9a-f]{64}$/);
    expect(onEnv["VOFFICE_TURN_TTL_SECONDS"]).toBe("3600");
    // Without explicit cert/key files, TURN TLS is not advertised and port 0
    // tells the server to omit the turns: ICE URL.
    expect(onEnv["VOFFICE_TURN_TLS_PORT"]).toBe("0");
    const turnConf = readFileSync(path.join(root, "etc/coturn/turnserver.conf"), "utf8");
    expect(turnConf).toContain("use-auth-secret");
    expect(turnConf).toContain(`static-auth-secret=${onEnv["VOFFICE_TURN_SECRET"]}`);
    expect(turnConf).toContain("min-port=49160");
    expect(turnConf).toContain("max-port=49200");
    expect(turnConf).toContain("max-bps=500000");
    expect(turnConf).toContain("realm=office.example.test");
    expect(turnConf).not.toContain("tls-listening-port=");
    expect(turnConf).not.toContain("cert=");
    expect(turnConf).toMatch(/^no-tls$/m);
    expect(turnConf).not.toContain("no-loopback-peers");
    expect(readFileSync(path.join(root, "etc/default/coturn"), "utf8")).toContain(
      "TURNSERVER_ENABLED=1"
    );
    expect(existsSync(logPath)).toBe(false);
    expect(on.stderr + on.stdout).not.toContain(onEnv["VOFFICE_TURN_SECRET"] ?? "impossible");

    // Re-running with the toggle enabled preserves the same TURN secret.
    const onAgain = bootstrap(root, bin, work, ["--turn", "on"]);
    expect(onAgain.status, onAgain.stderr || onAgain.stdout).toBe(0);
    expect(
      envMap(readFileSync(path.join(root, "etc/voffice/voffice.env"), "utf8"))[
        "VOFFICE_TURN_SECRET"
      ]
    ).toBe(onEnv["VOFFICE_TURN_SECRET"]);

    const off = bootstrap(root, bin, work, ["--turn", "off"]);
    expect(off.status, off.stderr || off.stdout).toBe(0);
    const offEnv = envMap(readFileSync(path.join(root, "etc/voffice/voffice.env"), "utf8"));
    expect(offEnv["VOFFICE_TURN_DISABLED"]).toBe("1");
    expect(offEnv["VOFFICE_TURN_HOST"]).toBe("");
    expect(offEnv["VOFFICE_TURN_SECRET"]).toBe("");
    expect(offEnv["SESSION_SECRET"]).toBe(baseEnv["SESSION_SECRET"]);
    expect(existsSync(path.join(root, "etc/coturn/turnserver.conf"))).toBe(false);
    expect(readFileSync(path.join(root, "etc/default/coturn"), "utf8")).toContain(
      "TURNSERVER_ENABLED=0"
    );
    expect(existsSync(logPath)).toBe(false);
    expect(readFileSync(path.join(REPO_ROOT, "ops/bootstrap.sh"), "utf8")).toContain(
      'ufw delete allow "$TURN_PORT/udp"'
    );
  });

  test("supplying optional TURN TLS cert/key enables TLS listener, copies key material and cleans it when disabled", () => {
    const work = tempDir("voffice-bootstrap-turn-tls-");
    const root = path.join(work, "root");
    const bin = fakeOpsBin(work);
    const logPath = path.join(work, "ops.log");
    const cert = path.join(work, "turn.crt");
    const key = path.join(work, "turn.key");
    writeFileSync(cert, "-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----\n", {
      mode: 0o600,
    });
    writeFileSync(key, "-----BEGIN PRIVATE KEY-----\nFAKE\n-----END PRIVATE KEY-----\n", {
      mode: 0o600,
    });
    const withTls = bootstrap(root, bin, work, ["--turn", "on"], {
      VOFFICE_TURN_TLS_CERT: cert,
      VOFFICE_TURN_TLS_KEY: key,
    });
    expect(withTls.status, withTls.stderr || withTls.stdout).toBe(0);
    const env = envMap(readFileSync(path.join(root, "etc/voffice/voffice.env"), "utf8"));
    expect(env["VOFFICE_TURN_DISABLED"]).toBe("0");
    expect(env["VOFFICE_TURN_TLS_PORT"]).toBe("5349");
    const conf = readFileSync(path.join(root, "etc/coturn/turnserver.conf"), "utf8");
    expect(conf).toContain("listening-port=3478");
    expect(conf).toContain("tls-listening-port=5349");
    expect(conf).toContain("cert=/etc/coturn/tls.crt");
    expect(conf).toContain("pkey=/etc/coturn/tls.key");
    expect(conf).not.toMatch(/^no-tls$/m);
    expect(readFileSync(path.join(root, "etc/coturn/tls.crt"), "utf8")).toBe(
      readFileSync(cert, "utf8")
    );
    expect(readFileSync(path.join(root, "etc/coturn/tls.key"), "utf8")).toBe(
      readFileSync(key, "utf8")
    );
    expect(statSync(path.join(root, "etc/coturn/tls.key")).mode & 0o777).toBe(0o640);
    expect(existsSync(logPath)).toBe(false);
    expect(statSync(path.join(root, "etc/coturn/tls.key")).mode & 0o777).toBe(0o640);

    // Turning TURN off removes both the TLS listener config and copied material.
    const off = bootstrap(root, bin, work, ["--turn", "off"]);
    expect(off.status, off.stderr || off.stdout).toBe(0);
    expect(existsSync(path.join(root, "etc/coturn/turnserver.conf"))).toBe(false);
    expect(existsSync(path.join(root, "etc/coturn/tls.crt"))).toBe(false);
    expect(existsSync(path.join(root, "etc/coturn/tls.key"))).toBe(false);
    expect(
      envMap(readFileSync(path.join(root, "etc/voffice/voffice.env"), "utf8"))[
        "VOFFICE_TURN_TLS_PORT"
      ]
    ).toBe("0");
  });

  test("reruns reconcile domain/port env and Caddy config while preserving secrets", () => {
    const work = tempDir("voffice-bootstrap-reconcile-");
    const root = path.join(work, "root");
    const bin = fakeOpsBin(work);
    const first = bootstrap(root, bin, work);
    expect(first.status, first.stderr || first.stdout).toBe(0);
    const envPath = path.join(root, "etc/voffice/voffice.env");
    const before = envMap(readFileSync(envPath, "utf8"));

    const second = bootstrap(root, bin, work, [], {
      VOFFICE_DOMAIN: "renamed.example.test",
      PORT: "9090",
    });
    expect(second.status, second.stderr || second.stdout).toBe(0);
    const after = envMap(readFileSync(envPath, "utf8"));
    expect(after["PORT"]).toBe("9090");
    expect(after["VOFFICE_ORIGIN"]).toBe("https://renamed.example.test");
    expect(after["SESSION_SECRET"]).toBe(before["SESSION_SECRET"]);
    expect(after["VOFFICE_INVITE"]).toBe(before["VOFFICE_INVITE"]);
    expect(readFileSync(path.join(root, "etc/caddy/Caddyfile"), "utf8")).toContain(
      "renamed.example.test {"
    );
  });

  test("rejects invalid flags/domains/port combos before changing files", () => {
    const work = tempDir("voffice-bootstrap-invalid-");
    const root = path.join(work, "root");
    const bin = fakeOpsBin(work);
    const cert = path.join(work, "partial.crt");
    writeFileSync(cert, "cert");
    const badTurn = bootstrap(root, bin, work, ["--turn", "maybe"]);
    expect(badTurn.status).not.toBe(0);
    const badFlag = bootstrap(root, bin, work, ["--unknown"]);
    expect(badFlag.status).not.toBe(0);
    const badDomain = bootstrap(root, bin, work, [], { VOFFICE_DOMAIN: "bad domain!" });
    expect(badDomain.status).not.toBe(0);
    const badPorts = bootstrap(root, bin, work, ["--turn", "on"], {
      VOFFICE_TURN_MIN_PORT: "49000",
      VOFFICE_TURN_MAX_PORT: "50000",
    });
    expect(badPorts.status).not.toBe(0);
    expect(badPorts.stderr).toContain("capped 64-port window");
    const partialTls = bootstrap(root, bin, work, ["--turn", "on"], {
      VOFFICE_TURN_TLS_CERT: cert,
    });
    expect(partialTls.status).not.toBe(0);
    expect(partialTls.stderr).toContain("must be supplied together");
    expect(existsSync(root)).toBe(false);
    expect(readdirSync(work)).toContain("bin");
  });
});
