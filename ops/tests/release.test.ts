import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { REPO_ROOT, run, tempDir, writeExecutable } from "./helpers.ts";

function fakeDocker(dir: string): { bin: string; log: string; fixture: string } {
  const bin = path.join(dir, "bin");
  const fixture = path.join(dir, "image");
  const log = path.join(dir, "docker.log");
  mkdirSync(path.join(fixture, "app/maps"), { recursive: true });
  mkdirSync(path.join(fixture, "app/client/dist"), { recursive: true });
  mkdirSync(path.join(fixture, "app/assets/fonts"), { recursive: true });
  mkdirSync(path.join(fixture, "app/usr/local/bin"), { recursive: true });
  const elf = Buffer.concat([
    Buffer.from([0x7f, 0x45, 0x4c, 0x46]),
    Buffer.from("fake-elf-binary"),
  ]);
  writeFileSync(path.join(fixture, "app/usr/local/bin/voffice-server"), elf);
  writeFileSync(
    path.join(fixture, "app/client/dist/index.html"),
    '<!doctype html><html><body><script src="main-ABCDEFGH.js"></script></body></html>'
  );
  writeFileSync(path.join(fixture, "app/client/dist/main-ABCDEFGH.js"), "console.log('ok')");
  writeFileSync(path.join(fixture, "app/assets/fonts/TA8bit.otf"), "font");
  writeFileSync(
    path.join(fixture, "app/maps/office.json"),
    JSON.stringify({ size: { w: 1, h: 1 } })
  );
  writeExecutable(
    path.join(bin, "docker"),
    `#!/usr/bin/env bash
echo "docker $*" >> "$FAKE_DOCKER_LOG"
case "\${1:-}" in
  build) exit 0 ;;
  create) echo "fakecontainer"; exit 0 ;;
  rm) exit 0 ;;
  cp)
    spec="\${2:-}"; dest="\${3:-}"
    case "$spec" in
      fakecontainer:/usr/local/bin/voffice-server) cp "$FAKE_IMAGE/app/usr/local/bin/voffice-server" "$dest" ;;
      fakecontainer:/app/maps) rm -rf "$dest"; cp -R "$FAKE_IMAGE/app/maps" "$dest" ;;
      fakecontainer:/app/client/dist) rm -rf "$dest"; cp -R "$FAKE_IMAGE/app/client/dist" "$dest" ;;
      fakecontainer:/app/assets) rm -rf "$dest"; cp -R "$FAKE_IMAGE/app/assets" "$dest" ;;
      *) echo "unknown cp source $spec" >&2; exit 1 ;;
    esac
    ;;
  *) echo "unknown docker command $*" >&2; exit 1 ;;
esac
`
  );
  return { bin, log, fixture };
}

function distFixture(dir: string, withMap: boolean): string {
  const dist = path.join(dir, "client/dist");
  mkdirSync(path.join(dist, "assets"), { recursive: true });
  writeFileSync(
    path.join(dist, "index.html"),
    '<!doctype html><html><body><script src="main-ABCDEFGH.js"></script></body></html>'
  );
  writeFileSync(path.join(dist, "main-ABCDEFGH.js"), "console.log('production');");
  writeFileSync(path.join(dist, "assets/logo-ABCDEFGH.png"), Buffer.from([137, 80, 78, 71]));
  if (withMap) writeFileSync(path.join(dist, "main-ABCDEFGH.js.map"), "{}");
  return dist;
}

function mapsFixture(dir: string): string {
  const maps = path.join(dir, "maps");
  mkdirSync(maps, { recursive: true });
  writeFileSync(path.join(maps, "office.json"), JSON.stringify({ size: { w: 1, h: 1 } }));
  return maps;
}

describe("ops/build-release.sh + deterministic packaging", () => {
  test("Docker build/extract produces deterministic checksummed archive with no maps/env/node artifacts", () => {
    const work = tempDir("voffice-release-");
    const fake = fakeDocker(work);
    const dist = distFixture(work, false);
    const maps = mapsFixture(work);
    const out = path.join(work, "out/release.tar.gz");
    const checksum = path.join(work, "out/release.sha256");
    const env = {
      PATH: `${fake.bin}:${process.env["PATH"] ?? ""}`,
      FAKE_DOCKER_LOG: fake.log,
      FAKE_IMAGE: fake.fixture,
      VOFFICE_RELEASE_DIST: dist,
      VOFFICE_RELEASE_MAPS: maps,
      VOFFICE_RELEASE_VERSION: "2026.12.25-test",
    };
    const first = run(
      "bash",
      [path.join(REPO_ROOT, "ops/build-release.sh"), "--out", out, "--checksum", checksum],
      {
        env,
      }
    );
    expect(first.status, first.stderr || first.stdout).toBe(0);
    const digest1 = readFileSync(checksum, "utf8").trim();
    expect(digest1).toMatch(/^[0-9a-f]{64} {2}release\.tar\.gz$/);
    const log = readFileSync(fake.log, "utf8");
    expect(log).toContain("docker build --file server/Dockerfile --tag voffice:release");
    expect(log).toContain("docker cp fakecontainer:/usr/local/bin/voffice-server");
    expect(log).toContain("docker rm -f fakecontainer");

    const list = run("tar", ["-tzf", out]);
    expect(list.status).toBe(0);
    const entries = list.stdout.trim().split("\n");
    expect(entries).toContain("VERSION");
    expect(entries).toContain("voffice-server");
    expect(entries).toContain("client/dist/index.html");
    expect(entries).toContain("client/dist/main-ABCDEFGH.js");
    expect(entries).toContain("maps/office.json");
    expect(entries).toContain("assets/fonts/TA8bit.otf");
    expect(
      entries.some((e) => e.endsWith(".map") || e.includes(".env") || e.includes("node_modules"))
    ).toBe(false);
    const extract = path.join(work, "extract");
    mkdirSync(extract);
    expect(run("tar", ["-xzf", out, "-C", extract]).status).toBe(0);
    expect(readFileSync(path.join(extract, "VERSION"), "utf8").trim()).toBe("2026.12.25-test");
    expect((readFileSync(path.join(extract, "voffice-server")) as Buffer).subarray(0, 4)).toEqual(
      Buffer.from([0x7f, 0x45, 0x4c, 0x46])
    );
    expect(statSync(path.join(extract, "voffice-server")).mode & 0o111).toBeGreaterThan(0);

    // Rebuild from the same inputs: byte-identical archive/checksum.
    const second = run(
      "bash",
      [path.join(REPO_ROOT, "ops/build-release.sh"), "--out", out, "--checksum", checksum],
      {
        env,
      }
    );
    expect(second.status, second.stderr || second.stdout).toBe(0);
    expect(readFileSync(checksum, "utf8").trim()).toBe(digest1);
  });

  test("rejects source maps in production dist and placeholder builds before Docker", () => {
    const work = tempDir("voffice-release-reject-");
    const fake = fakeDocker(work);
    const distWithMap = distFixture(work, true);
    const maps = mapsFixture(work);
    const out = path.join(work, "out/release.tar.gz");
    const checksum = path.join(work, "out/release.sha256");
    const baseEnv = {
      PATH: `${fake.bin}:${process.env["PATH"] ?? ""}`,
      FAKE_DOCKER_LOG: fake.log,
      FAKE_IMAGE: fake.fixture,
      VOFFICE_RELEASE_DIST: distWithMap,
      VOFFICE_RELEASE_MAPS: maps,
      VOFFICE_RELEASE_VERSION: "1.0.0",
    };
    const withMap = run(
      "bash",
      [path.join(REPO_ROOT, "ops/build-release.sh"), "--out", out, "--checksum", checksum],
      { env: baseEnv }
    );
    expect(withMap.status).not.toBe(0);
    expect(withMap.stderr).toContain("source maps");
    expect(existsSync(fake.log)).toBe(false);

    const placeholderDir = path.join(work, "placeholder");
    mkdirSync(placeholderDir);
    const placeholderDist = distFixture(placeholderDir, false);
    writeFileSync(path.join(placeholderDist, "index.html"), "<!-- Rust-embed placeholder -->");
    const placeholder = run(
      "bash",
      [path.join(REPO_ROOT, "ops/build-release.sh"), "--out", out, "--checksum", checksum],
      { env: { ...baseEnv, VOFFICE_RELEASE_DIST: placeholderDist } }
    );
    expect(placeholder.status).not.toBe(0);
    expect(placeholder.stderr).toContain("placeholder");
  });
});
