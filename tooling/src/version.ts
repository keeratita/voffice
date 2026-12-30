import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");

/**
 * Build identifier in `<package-version>-<short-git-commit>` form.
 * `VOFFICE_BUILD_VERSION` overrides the computed value for reproducible builds
 * without a git checkout; outside a repository the commit suffix is `dev`.
 */
export function appVersion(root = ROOT): string {
  const override = process.env["VOFFICE_BUILD_VERSION"]?.trim();
  if (override) return override;
  let base = "0.2.0";
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
      version?: string;
    };
    if (pkg.version?.trim()) base = pkg.version.trim();
  } catch {
    // fall through to the default base version
  }
  let commit = "dev";
  try {
    const out = execFileSync("git", ["rev-parse", "--short=7", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (out) commit = out;
  } catch {
    // not a git checkout (for example a source archive)
  }
  return `${base}-${commit}`;
}
