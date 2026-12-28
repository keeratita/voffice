import crypto from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { REPO_ROOT, run, tempDir, writeExecutable } from "./helpers.ts";

function fakeRuntime(dir: string): {
  bin: string;
  log: string;
  healthFile: string;
  systemctlLog: string;
} {
  const bin = path.join(dir, "bin");
  const log = path.join(dir, "curl.log");
  const systemctlLog = path.join(dir, "systemctl.log");
  const healthFile = path.join(dir, "healthy-version");
  writeExecutable(
    path.join(bin, "systemctl"),
    `#!/usr/bin/env bash
echo "systemctl $*" >> "$FAKE_SYSTEMCTL_LOG"
if [ "\${1:-}" = "restart" ]; then
  if [ "\${FAKE_SYSTEMCTL_FAIL:-0}" != "0" ]; then exit "$FAKE_SYSTEMCTL_FAIL"; fi
  if [ -L "$VOFFICE_DEPLOY_ROOT/current" ]; then
    cur="$(readlink "$VOFFICE_DEPLOY_ROOT/current")"
    if [ -f "$cur/VERSION" ]; then tr -d ' \\r\\n' < "$cur/VERSION" > "$FAKE_HEALTH_FILE"; fi
  else
    : > "$FAKE_HEALTH_FILE"
  fi
fi
if [ "\${1:-}" = "stop" ]; then : > "$FAKE_HEALTH_FILE"; fi
exit 0
`
  );
  writeExecutable(
    path.join(bin, "curl"),
    `#!/usr/bin/env bash
echo "curl $*" >> "$FAKE_CURL_LOG"
if [ "\${FAKE_CURL_BROKEN:-0}" = "1" ]; then exit 7; fi
url=""
for a in "$@"; do case "$a" in http*) url="$a" ;; esac; done
[ "$url" = "$VOFFICE_HEALTH_URL" ] || exit 22
[ -L "$VOFFICE_DEPLOY_ROOT/current" ] || exit 22
cur="$(readlink "$VOFFICE_DEPLOY_ROOT/current")"
[ -f "$cur/VERSION" ] || exit 22
live="$(tr -d ' \\r\\n' < "$cur/VERSION")"
healthy="$(cat "$FAKE_HEALTH_FILE" 2>/dev/null || true)"
[ "$live" = "$healthy" ] || exit 22
if [ -n "\${FAKE_HEALTH_FAIL_VERSION:-}" ] && [ "$live" = "$FAKE_HEALTH_FAIL_VERSION" ]; then exit 22; fi
exit 0
`
  );
  return { bin, log, healthFile, systemctlLog };
}

function makeRelease(
  dir: string,
  version: string,
  opts: { sourceMap?: boolean } = {}
): { archive: string; checksum: string } {
  const stage = path.join(dir, `stage-${version}`);
  mkdirSync(path.join(stage, "client/dist"), { recursive: true });
  mkdirSync(path.join(stage, "maps"), { recursive: true });
  mkdirSync(path.join(stage, "assets/fonts"), { recursive: true });
  writeFileSync(
    path.join(stage, "voffice-server"),
    Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from(`fake-${version}`)]),
    { mode: 0o755 }
  );
  writeFileSync(path.join(stage, "assets/fonts/TA8bit.otf"), "font");
  writeFileSync(
    path.join(stage, "client/dist/index.html"),
    `<!doctype html><script src="main-ABCDEFGH.js"></script><!-- ${version} -->`
  );
  writeFileSync(path.join(stage, "client/dist/main-ABCDEFGH.js"), "console.log('ok')");
  if (opts.sourceMap) writeFileSync(path.join(stage, "client/dist/main-ABCDEFGH.js.map"), "{}");
  writeFileSync(path.join(stage, "maps/office.json"), "{}");
  writeFileSync(path.join(stage, "VERSION"), `${version}\n`);
  const archive = path.join(dir, `release-${version}.tar.gz`);
  const tar = run("tar", ["-czf", archive, "-C", stage, "."]);
  expect(tar.status, tar.stderr).toBe(0);
  const digest = crypto.createHash("sha256").update(readFileSync(archive)).digest("hex");
  const checksum = path.join(dir, `release-${version}.sha256`);
  writeFileSync(checksum, `${digest}  ${path.basename(archive)}\n`);
  return { archive, checksum };
}

function deployEnv(
  work: string,
  runtime: ReturnType<typeof fakeRuntime>,
  deployRoot: string,
  extra: Record<string, string> = {}
): Record<string, string> {
  return {
    PATH: `${runtime.bin}:${process.env["PATH"] ?? ""}`,
    VOFFICE_DEPLOY_ROOT: deployRoot,
    VOFFICE_HEALTH_URL: "http://127.0.0.1:8080/readyz",
    VOFFICE_HEALTH_TIMEOUT: "3",
    FAKE_SYSTEMCTL_LOG: runtime.systemctlLog,
    FAKE_CURL_LOG: runtime.log,
    FAKE_HEALTH_FILE: runtime.healthFile,
    ...extra,
  };
}

describe("ops/deploy.sh + ops/rollback.sh (atomic temp target)", () => {
  test("deploy A, reject bad checksum, switch to B, auto-revert failed C, rollback A and fail-safe rollback", () => {
    const work = tempDir("voffice-deploy-");
    const runtime = fakeRuntime(work);
    const deployRoot = path.join(work, "opt/voffice");
    mkdirSync(deployRoot, { recursive: true });
    const relA = makeRelease(work, "2026.1.0");
    const relB = makeRelease(work, "2026.1.1");
    const relC = makeRelease(work, "2026.1.2");
    const relD = makeRelease(work, "2026.1.3");

    const deploy = (
      rel: { archive: string; checksum: string },
      extra: Record<string, string> = {}
    ) =>
      run(
        "bash",
        [
          path.join(REPO_ROOT, "ops/deploy.sh"),
          "--release",
          rel.archive,
          "--checksum",
          rel.checksum,
        ],
        { env: deployEnv(work, runtime, deployRoot, extra) }
      );

    // 1) Baseline A deploy.
    const a = deploy(relA);
    expect(a.status, a.stderr || a.stdout).toBe(0);
    expect(readlinkSync(path.join(deployRoot, "current"))).toBe(
      path.join(deployRoot, "releases", "2026.1.0")
    );
    expect(existsSync(path.join(deployRoot, "previous"))).toBe(false);
    expect(readFileSync(runtime.log, "utf8")).toContain("http://127.0.0.1:8080/readyz");
    expect(readFileSync(runtime.systemctlLog, "utf8")).toContain(
      "systemctl restart voffice.service"
    );

    // 2) Bad checksum leaves A untouched and does not restart the service.
    const badSumFile = path.join(work, "bad.sha256");
    writeFileSync(badSumFile, `${"0".repeat(64)}  ${path.basename(relB.archive)}\n`);
    const restartCountBefore =
      readFileSync(runtime.systemctlLog, "utf8").match(/restart/g)?.length ?? 0;
    const bad = run(
      "bash",
      [path.join(REPO_ROOT, "ops/deploy.sh"), "--release", relB.archive, "--checksum", badSumFile],
      { env: deployEnv(work, runtime, deployRoot) }
    );
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain("checksum mismatch");
    expect(readlinkSync(path.join(deployRoot, "current"))).toBe(
      path.join(deployRoot, "releases", "2026.1.0")
    );
    expect(readFileSync(runtime.systemctlLog, "utf8").match(/restart/g)?.length ?? 0).toBe(
      restartCountBefore
    );
    expect(existsSync(path.join(deployRoot, "releases", "2026.1.1"))).toBe(false);

    // 3) Healthy deploy B switches atomically + records previous A.
    const b = deploy(relB);
    expect(b.status, b.stderr || b.stdout).toBe(0);
    expect(readlinkSync(path.join(deployRoot, "current"))).toBe(
      path.join(deployRoot, "releases", "2026.1.1")
    );
    expect(readlinkSync(path.join(deployRoot, "previous"))).toBe(
      path.join(deployRoot, "releases", "2026.1.0")
    );

    // 4) C fails readiness: auto-reverts symlink and service to B.
    const cFailed = deploy(relC, { FAKE_HEALTH_FAIL_VERSION: "2026.1.2" });
    expect(cFailed.status).not.toBe(0);
    expect(cFailed.stderr).toContain("previous release kept");
    expect(readlinkSync(path.join(deployRoot, "current"))).toBe(
      path.join(deployRoot, "releases", "2026.1.1")
    );
    // Failed release directory is pruned so its VERSION can be retried.
    expect(existsSync(path.join(deployRoot, "releases", "2026.1.2"))).toBe(false);
    expect(readFileSync(runtime.healthFile, "utf8").trim()).toBe("2026.1.1");
    expect(readFileSync(runtime.systemctlLog, "utf8").trim().split("\n").at(-1)).toContain(
      "restart voffice.service"
    );
    expect(readlinkSync(path.join(deployRoot, "current")).endsWith("2026.1.1")).toBe(true);

    // 5) Rollback to A via recorded previous symlink; previous becomes B.
    const rb = run("bash", [path.join(REPO_ROOT, "ops/rollback.sh")], {
      env: deployEnv(work, runtime, deployRoot),
    });
    expect(rb.status, rb.stderr || rb.stdout).toBe(0);
    expect(readlinkSync(path.join(deployRoot, "current"))).toBe(
      path.join(deployRoot, "releases", "2026.1.0")
    );
    expect(readlinkSync(path.join(deployRoot, "previous"))).toBe(
      path.join(deployRoot, "releases", "2026.1.1")
    );
    expect(readFileSync(runtime.healthFile, "utf8").trim()).toBe("2026.1.0");

    // 6) Deploy D healthy; failed rollback back to A restores D (still serving D).
    const d = deploy(relD);
    expect(d.status, d.stderr || d.stdout).toBe(0);
    expect(readlinkSync(path.join(deployRoot, "current"))).toBe(
      path.join(deployRoot, "releases", "2026.1.3")
    );
    expect(readlinkSync(path.join(deployRoot, "previous"))).toBe(
      path.join(deployRoot, "releases", "2026.1.0")
    );
    const rbFail = run("bash", [path.join(REPO_ROOT, "ops/rollback.sh")], {
      env: deployEnv(work, runtime, deployRoot, { FAKE_HEALTH_FAIL_VERSION: "2026.1.0" }),
    });
    expect(rbFail.status).not.toBe(0);
    expect(rbFail.stderr).toContain("rollback failed");
    expect(readlinkSync(path.join(deployRoot, "current"))).toBe(
      path.join(deployRoot, "releases", "2026.1.3")
    );
    expect(readFileSync(runtime.healthFile, "utf8").trim()).toBe("2026.1.3");

    // 7) Archive containing a source map is rejected before switching (D kept).
    const relMap = makeRelease(work, "2026.1.4", { sourceMap: true });
    const rejected = deploy(relMap);
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).toContain("source maps");
    expect(readlinkSync(path.join(deployRoot, "current"))).toBe(
      path.join(deployRoot, "releases", "2026.1.3")
    );
    expect(existsSync(path.join(deployRoot, "releases", "2026.1.4"))).toBe(false);
    // No stray atomic-switch temp symlinks remain.
    expect(readdirSync(deployRoot).filter((name) => name.includes(".next"))).toEqual([]);
  });
});
