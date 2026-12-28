#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync } from "node:fs";
import path from "node:path";

export const COMMIT_TEMPLATE = ".gitmessage";
export const HOOKS_PATH = ".githooks";

export interface InstallResult {
  hook: string;
  hooks: string[];
  hooksPath: string;
  commitTemplate: string;
  changed: boolean;
}

function gitConfigGet(root: string, key: string): string {
  try {
    return execFileSync("git", ["config", "--get", key], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    // `git config --get` exits 1 for an unset key; treat any failure as unset.
    return "";
  }
}

/**
 * Point git at the checked-in `.githooks` directory and `.gitmessage` template.
 * Files are validated first so a partial checkout cannot leave git configured
 * to run missing hooks.
 */
export function installHooks(root = process.cwd()): InstallResult {
  for (const name of ["pre-commit", "pre-push"]) {
    const hook = path.join(root, ".githooks", name);
    if (!existsSync(hook)) throw new Error(`missing hook file: ${hook}`);
    chmodSync(hook, 0o755);
  }
  const template = path.join(root, COMMIT_TEMPLATE);
  if (!existsSync(template)) throw new Error(`missing commit template file: ${template}`);
  const hooksChanged = gitConfigGet(root, "core.hooksPath") !== HOOKS_PATH;
  const templateChanged = gitConfigGet(root, "commit.template") !== COMMIT_TEMPLATE;
  if (hooksChanged) {
    execFileSync("git", ["config", "core.hooksPath", HOOKS_PATH], { cwd: root, stdio: "inherit" });
  }
  if (templateChanged) {
    execFileSync("git", ["config", "commit.template", COMMIT_TEMPLATE], {
      cwd: root,
      stdio: "inherit",
    });
  }
  return {
    hook: path.join(root, ".githooks/pre-push"),
    hooks: ["pre-commit", "pre-push"].map((name) => path.join(root, ".githooks", name)),
    hooksPath: HOOKS_PATH,
    commitTemplate: COMMIT_TEMPLATE,
    changed: hooksChanged || templateChanged,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const result = installHooks();
  console.log(
    `lint hooks + commit template installed (${result.hooks}); core.hooksPath=${result.hooksPath}; commit.template=${result.commitTemplate}${result.changed ? " (updated)" : ""}`
  );
}
