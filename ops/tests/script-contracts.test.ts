import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { REPO_ROOT } from "./helpers.ts";

function text(rel: string): string {
  return readFileSync(path.join(REPO_ROOT, rel), "utf8");
}

function braceBalanced(source: string): boolean {
  let depth = 0;
  for (const ch of source) {
    if (ch === "{") depth++;
    if (ch === "}") depth--;
    if (depth < 0) return false;
  }
  return depth === 0;
}

describe("ops toolbox static contracts", () => {
  test("all checked-in ops shell scripts are executable and syntactically valid (with Rust packager present)", () => {
    const opsDir = path.join(REPO_ROOT, "ops");
    const scripts: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "tests") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".sh")) scripts.push(full);
      }
    };
    walk(opsDir);
    expect(scripts.length).toBeGreaterThanOrEqual(6);
    for (const file of scripts) {
      expect(statSync(file).mode & 0o111, `${file} executable`).toBeGreaterThan(0);
      const syntax = spawnSync("bash", ["-n", file], { encoding: "utf8" });
      expect(syntax.status, `${file}: ${syntax.stderr}`).toBe(0);
    }
    const packagerRs = path.join(REPO_ROOT, "server/tools/src/bin/package-release.rs");
    expect(statSync(packagerRs).isFile()).toBe(true);
    // shellcheck is pinned in the ops runbook; run it whenever the tool is installed.
    const shellcheck = spawnSync("sh", ["-c", "command -v shellcheck >/dev/null 2>&1"], {
      encoding: "utf8",
    });
    if (shellcheck.status === 0) {
      for (const file of scripts) {
        const res = spawnSync("shellcheck", ["-x", file], { encoding: "utf8" });
        expect(res.status, `${file}: ${res.stdout}\n${res.stderr}`).toBe(0);
      }
    }
  });

  test("systemd unit locks down user, capabilities, filesystem and resource ceilings", () => {
    const unit = text("ops/config/systemd/voffice.service");
    for (const directive of [
      "User=voffice",
      "Group=voffice",
      "NoNewPrivileges=true",
      "PrivateTmp=true",
      "ProtectSystem=strict",
      "ProtectHome=true",
      "ProtectKernelTunables=true",
      "ProtectKernelModules=true",
      "RestrictSUIDSGID=true",
      "RestrictNamespaces=true",
      "MemoryDenyWriteExecute=true",
      "CapabilityBoundingSet=",
      "AmbientCapabilities=",
      "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6",
      "ReadWritePaths=/var/lib/voffice /var/backups/voffice",
      "MemoryMax=__VOFFICE_MEMORY_MAX__",
      "MemoryHigh=__VOFFICE_MEMORY_HIGH__",
      "LimitNOFILE=__VOFFICE_LIMIT_NOFILE__",
      "TasksMax=__VOFFICE_TASKS_MAX__",
      "Restart=on-failure",
    ]) {
      expect(unit, `missing ${directive}`).toContain(directive);
    }
    expect(unit).not.toContain("User=root");
    expect(unit).toContain("ExecStart=/opt/voffice/current/voffice-server");
    expect(unit).toContain("EnvironmentFile=/etc/voffice/voffice.env");
    const timer = text("ops/config/systemd/voffice-backup.timer");
    expect(timer).toContain("OnCalendar=*-*-* 02:30:00");
    expect(timer).toContain("Persistent=true");
    const journald = text("ops/config/journald/voffice.conf");
    expect(journald).toContain("SystemMaxUse=50M");
    expect(journald).toContain("MaxRetentionSec=30day");
    const sshd = text("ops/config/sshd/10-voffice.conf");
    expect(sshd).toContain("PermitRootLogin no");
    expect(sshd).toContain("PasswordAuthentication no");
  });

  test("Caddyfile is structurally valid, serves static release files directly, proxies API/WS and pins caching headers", () => {
    const caddy = text("ops/config/caddy/Caddyfile");
    expect(braceBalanced(caddy)).toBe(true);
    expect(caddy).toContain("encode zstd gzip");
    expect(caddy).toContain('Strict-Transport-Security "max-age=31536000; includeSubDomains"');
    expect(caddy).toContain('X-Content-Type-Options "nosniff"');
    expect(caddy).toMatch(/@api path [^\n]+\/ws/);
    expect(caddy).toContain(
      "@api path /signup /signout /login /resend-verification /me /me/* /members /bookings /bookings/* /guest/* /reset-password /forgot-password /rtc/config /attachments /attachments/* /admin/* /maps/* /readyz /healthz /metrics /ws"
    );
    expect(caddy).toMatch(/@verify_post \{\s*method POST\s*path \/verify-email\s*\}/);
    expect(caddy).toMatch(/handle @api \{[^}]*reverse_proxy __VOFFICE_UPSTREAM__/s);
    expect(caddy).toContain("root * /opt/voffice/current/client/dist");
    expect(caddy).toContain("try_files {path} /index.html");
    expect(caddy).toContain("root * /opt/voffice/current/assets");
    expect(caddy).toContain("root * /opt/voffice/current");
    expect(caddy).toContain("handle {\n\t\troot * /opt/voffice/current/client/dist");
    expect(caddy).toContain("path_regexp immutable");
    expect(caddy).toContain("main-[A-Z0-9]{8,}");
    expect(caddy).toContain("styles-[A-Z0-9]{8,}");
    expect(caddy).toContain(
      'header @immutable Cache-Control "public, max-age=31536000, immutable"'
    );
    expect(caddy).toContain('header @index Cache-Control "no-cache"');
    expect(caddy).toContain('header @fonts Cache-Control "public, max-age=2592000"');
    // Automatic HTTP->HTTPS redirect is Caddy's default for a site address:
    // no explicit ":80" site block should bypass TLS.
    expect(caddy).not.toMatch(/^\s*:80\s*\{/m);
    // Every directive block/regex brace pair remains balanced after rendering.
    const rendered = caddy
      .replaceAll("__VOFFICE_DOMAIN__", "voffice.example.test")
      .replaceAll("__VOFFICE_LE_EMAIL__", "admin@voffice.example.test")
      .replaceAll("__VOFFICE_UPSTREAM__", "127.0.0.1:8080");
    expect(braceBalanced(rendered)).toBe(true);
    expect(rendered).not.toContain("__VOFFICE_");
  });

  test("nginx example proxies loopback with TLS, spoof-resistant forwarding, auth throttling and security headers", () => {
    const nginx = text("ops/config/nginx/nginx.conf.example");
    expect(braceBalanced(nginx)).toBe(true);
    expect(nginx).not.toContain("__VOFFICE_");
    expect(nginx).toContain("server 127.0.0.1:8080;");
    expect(nginx).toContain("proxy_http_version 1.1;");
    expect(nginx).toContain("ssl_protocols TLSv1.2 TLSv1.3;");
    expect(nginx).toContain("ssl_session_tickets off;");
    expect(nginx).toContain("server_tokens off;");
    expect(nginx).toContain("http2 on;");
    expect(nginx).toContain("client_max_body_size 4m;");
    expect(nginx).toContain("location /ws");
    expect(nginx).toContain('proxy_set_header Connection "upgrade";');
    expect(nginx).toContain("proxy_buffering off;");
    expect(nginx).toContain("proxy_read_timeout 3600s;");
    expect(nginx).toContain("proxy_set_header X-Forwarded-For $remote_addr;");
    expect(nginx).not.toMatch(/^\s*proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;/m);
    expect(nginx).toContain("limit_req_zone $voffice_auth_key zone=voffice_auth:10m rate=20r/m;");
    expect(nginx).toContain("~^POST:/(login|signup|reset-password|forgot-password");
    expect(nginx).toContain("~^GET:/guest/ $binary_remote_addr;");
    expect(nginx).toContain("limit_req_status 429;");
    expect(nginx).toContain("return 444;");
    expect(nginx).toContain("return 301 https://office.example.com$request_uri;");
    for (const header of [
      'Strict-Transport-Security "max-age=31536000; includeSubDomains"',
      'X-Content-Type-Options "nosniff"',
      'X-Frame-Options "DENY"',
      "Content-Security-Policy \"frame-ancestors 'none'\"",
      'Referrer-Policy "no-referrer"',
      'Permissions-Policy "camera=(), microphone=(self), display-capture=(self)"',
    ]) {
      expect(nginx).toContain(header);
    }
    expect(nginx).toContain("proxy_hide_header Permissions-Policy;");
    expect(nginx).toContain("proxy_hide_header Referrer-Policy;");
  });

  test("coturn template caps relay ports/bandwidth and uses hashed REST auth", () => {
    const turn = text("ops/config/coturn/turnserver.conf.tmpl");
    expect(turn).toContain("use-auth-secret");
    expect(turn).toContain("static-auth-secret=__VOFFICE_TURN_SECRET__");
    expect(turn).toContain("min-port=__VOFFICE_TURN_MIN_PORT__");
    expect(turn).toContain("max-port=__VOFFICE_TURN_MAX_PORT__");
    expect(turn).toContain("max-bps=500000");
    expect(turn).toContain("user-quota=4");
    expect(turn).toContain("total-quota=100");
    expect(turn).toContain("no-multicast-peers");
    expect(turn).toMatch(/^no-tls$/m);
    expect(turn).not.toContain("no-loopback-peers");
    expect(turn).toContain("realm=__VOFFICE_DOMAIN__");
    expect(turn).not.toMatch(/^tls-listening-port=/m);
    expect(turn).not.toContain("__VOFFICE_TURN_TLS_PORT__");
    expect(turn).toContain("VOFFICE_TURN_TLS_CERT");
  });

  test("Dockerfile is multi-stage, stripped, non-root and excludes source maps/.env from context", () => {
    const dockerfile = text("server/Dockerfile");
    expect(dockerfile).toMatch(/FROM rust:1\.97-bookworm AS build/);
    expect(dockerfile).toMatch(/FROM debian:bookworm-slim AS runtime/);
    expect(dockerfile).toContain("cargo build --release --locked");
    expect(dockerfile).toContain("USER voffice");
    expect(dockerfile).toContain("groupadd --system --gid 10001 voffice");
    expect(dockerfile).toContain("chown -R voffice:voffice");
    expect(dockerfile).toContain("HEALTHCHECK");
    expect(dockerfile).toContain("COPY --from=build /app/server/target/release/voffice-server");
    expect(dockerfile).toContain("COPY client/dist ./client/dist");
    expect(dockerfile).toContain("COPY server/benches ./server/benches");
    expect(dockerfile).not.toContain("sourceMappingURL");
    expect(dockerfile).not.toMatch(/apt-get install[^\n]*nodejs|redis|postgres|nginx/);
    const cargo = text("server/Cargo.toml");
    expect(cargo).toMatch(/\[profile\.release\][\s\S]*strip = true/);
    const dockerignore = text(".dockerignore");
    for (const ignored of [".git", "target", ".env", ".env.*", "docs", "scripts"]) {
      expect(dockerignore.split("\n")).toContain(ignored);
    }
    expect(dockerignore.split("\n")).not.toContain("client/dist");
    expect(dockerignore.split("\n")).not.toContain("client/src");
    // Default v1 production topology: no Node/DB/Redis/SFU processes in
    // server configs; the optional LiveKit sidecar is documented as a
    // separate >=2 GiB profile example and never installed by bootstrap.
    const bootstrap = text("ops/bootstrap.sh");
    expect(bootstrap).not.toMatch(
      /apt-get install[^\n]*(?:nodejs|postgres|redis|mongodb|nginx|livekit)/
    );
    expect(text("ops/README.md")).toContain("No Node/Redis/PostgreSQL/SFU process");
    const livekitExample = text("ops/config/livekit/livekit.yaml.example");
    expect(livekitExample).toContain("port: 7880");
    expect(livekitExample).toContain("__VOFFICE_SFU_API_KEY__");
    expect(livekitExample).toContain("__VOFFICE_SFU_API_SECRET__");
    expect(text(".env.example")).toContain("VOFFICE_SFU_ENABLED");
    expect(text(".env.example")).toContain("VOFFICE_RESET_WEBHOOK_URL");
  });
});
