import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { COMMIT_TEMPLATE, HOOKS_PATH, installHooks } from "../scripts/install-hooks.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

describe("lint hook + commit template installer", () => {
  test("sets core.hooksPath and commit.template idempotently and marks hooks executable", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "voffice-hooks-"));
    mkdirSync(path.join(dir, ".githooks"), { recursive: true });
    for (const name of ["pre-commit", "pre-push"]) {
      writeFileSync(path.join(dir, ".githooks", name), "#!/bin/sh\nexit 0\n");
      chmodSync(path.join(dir, ".githooks", name), 0o644);
    }
    writeFileSync(path.join(dir, COMMIT_TEMPLATE), "# template\n");
    execFileSync("git", ["init", "-q"], { cwd: dir });

    const first = installHooks(dir);
    expect(first.hooksPath).toBe(".githooks");
    expect(first.commitTemplate).toBe(".gitmessage");
    expect(first.changed).toBe(true);
    const second = installHooks(dir);
    expect(second.changed).toBe(false);
    expect(second.hooks.length).toBe(2);
    for (const hook of second.hooks) {
      expect((statSync(hook).mode & 0o111) !== 0).toBe(true);
    }
    const hooksPath = execFileSync("git", ["config", "--get", "core.hooksPath"], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
    expect(hooksPath).toBe(HOOKS_PATH);
    const commitTemplate = execFileSync("git", ["config", "--get", "commit.template"], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
    expect(commitTemplate).toBe(COMMIT_TEMPLATE);
  });

  test("checked-in pre-commit and pre-push hooks run only the lint gate", () => {
    for (const name of ["pre-commit", "pre-push"]) {
      const file = path.join(REPO_ROOT, ".githooks", name);
      const hook = execFileSync("cat", [file], { encoding: "utf8" });
      expect(hook).toContain("bun run lint");
      expect(hook).not.toContain("bun run verify");
      expect(hook).not.toContain("test:");
      expect(hook).toContain("set -eu");
      expect(statSync(file).mode & 0o111).not.toBe(0);
    }
  });

  test("checked-in commit and PR templates require sign-off and AI signature trailers", () => {
    const commitTemplate = execFileSync("cat", [path.join(REPO_ROOT, ".gitmessage")], {
      encoding: "utf8",
    });
    for (const heading of [
      "Objective",
      "Description",
      "Related issue",
      "Reproduction",
      "Build + Lint + Tests",
      "Screenshots",
    ]) {
      expect(commitTemplate).toContain(heading);
    }
    expect(commitTemplate).toContain("Signed-off-by:");
    expect(commitTemplate).toContain("Assisted-by:");
    const prTemplate = execFileSync(
      "cat",
      [path.join(REPO_ROOT, ".github/pull_request_template.md")],
      { encoding: "utf8" }
    );
    for (const heading of [
      "Objective",
      "Description",
      "Related Issue",
      "Reproduction",
      "Build + Lint + Tests",
      "Screenshots",
      "Commit Sign-Off",
      "AI Model Signature",
    ]) {
      expect(prTemplate).toContain(`## ${heading}`);
    }
    expect(prTemplate).toContain("Signed-off-by:");
    expect(prTemplate).toContain("Assisted-by:");
  });
});
