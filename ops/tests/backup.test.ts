import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { REPO_ROOT, run, tempDir, writeExecutable } from "./helpers.ts";

function sql(db: string, statement: string): string {
  const res = run("sqlite3", [db, statement]);
  expect(res.status, res.stderr || res.stdout).toBe(0);
  return res.stdout.trim();
}

function makeDatabase(dir: string): string {
  const dataDir = path.join(dir, "data");
  mkdirSync(dataDir, { recursive: true });
  const db = path.join(dataDir, "voffice.sqlite3");
  const sqlText = `
PRAGMA journal_mode=WAL;
CREATE TABLE accounts (username TEXT PRIMARY KEY, display_name TEXT, hue TEXT);
CREATE TABLE claims (region_id TEXT PRIMARY KEY, username TEXT);
INSERT INTO accounts VALUES ('maya','Maya','hsl(10,50%,40%)');
INSERT INTO accounts VALUES ('lee','Lee','hsl(200,50%,40%)');
INSERT INTO claims VALUES ('pod1','maya');
`;
  writeFileSync(path.join(dir, "setup.sql"), sqlText);
  const res = run("sh", ["-c", `sqlite3 "${db}" < "${path.join(dir, "setup.sql")}"`]);
  expect(res.status, res.stderr).toBe(0);
  return db;
}

function backup(
  dataDir: string,
  backupDir: string,
  date: string,
  extraArgs: string[] = [],
  extraEnv: Record<string, string> = {}
) {
  return run(
    "bash",
    [
      path.join(REPO_ROOT, "ops/backup.sh"),
      "--data-dir",
      dataDir,
      "--backup-dir",
      backupDir,
      "--date",
      date,
      ...extraArgs,
    ],
    { env: extraEnv }
  );
}

function restore(
  backupPath: string,
  dataDir: string,
  extraArgs: string[] = [],
  extraEnv: Record<string, string> = {}
) {
  return run(
    "bash",
    [
      path.join(REPO_ROOT, "ops/restore.sh"),
      "--backup",
      backupPath,
      "--data-dir",
      dataDir,
      ...extraArgs,
    ],
    { env: extraEnv }
  );
}

describe("ops/backup.sh + ops/restore.sh", () => {
  test("daily SQLite .backup is consistent, verified and pruned at exact 7-file boundary", () => {
    const work = tempDir("voffice-backup-daily-");
    const db = makeDatabase(work);
    const dataDir = path.dirname(db);
    const backupDir = path.join(work, "backups");
    const dates = [
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
      "2026-12-07",
      "2026-12-08",
    ];
    for (const day of dates) {
      const res = backup(dataDir, backupDir, day);
      expect(res.status, res.stderr || res.stdout).toBe(0);
    }
    const daily = path.join(backupDir, "daily");
    expect(
      readdirSync(daily)
        .filter((f) => f.endsWith(".sqlite3"))
        .sort()
    ).toEqual(dates.map((d) => `${d}.sqlite3`));
    // Unrelated file is never pruned by retention.
    writeFileSync(path.join(daily, "README.txt"), "keep");
    const eighth = backup(dataDir, backupDir, "2026-12-09");
    expect(eighth.status, eighth.stderr || eighth.stdout).toBe(0);
    expect(
      readdirSync(daily)
        .filter((f) => f.endsWith(".sqlite3"))
        .sort()
    ).toEqual(
      [
        "2026-12-03.sqlite3",
        "2026-12-04.sqlite3",
        "2026-12-05.sqlite3",
        "2026-12-07.sqlite3",
        "2026-12-08.sqlite3",
        "2026-12-09.sqlite3",
        ...(existsSync(path.join(daily, "2026-12-02.sqlite3")) ? ["2026-12-02.sqlite3"] : []),
      ]
        .sort()
        .slice(-7)
    );
    // Exact expected newest 7 (days 02..09; only the oldest day 01 pruned).
    const remaining = readdirSync(daily)
      .filter((f) => f.endsWith(".sqlite3"))
      .sort();
    expect(remaining).toEqual(
      [
        "2026-12-03.sqlite3",
        "2026-12-04.sqlite3",
        "2026-12-05.sqlite3",
        "2026-12-07.sqlite3",
        "2026-12-08.sqlite3",
        "2026-12-09.sqlite3",
        "2026-12-02.sqlite3",
      ].sort()
    );
    expect(existsSync(path.join(daily, "2026-12-01.sqlite3"))).toBe(false);
    expect(existsSync(path.join(daily, "README.txt"))).toBe(true);

    const newest = path.join(daily, "2026-12-09.sqlite3");
    expect(sql(newest, "PRAGMA integrity_check;")).toBe("ok");
    expect(sql(newest, "SELECT count(*) FROM accounts;")).toBe("2");
    expect(sql(newest, "SELECT username FROM claims WHERE region_id='pod1';")).toBe("maya");
    expect(statSync(newest).mode & 0o777).toBe(0o600);
    expect(statSync(daily).mode & 0o777).toBe(0o700);
  });

  test("weekly retention keeps exactly 4 Sunday snapshots and daily backups keep separate 7", () => {
    const work = tempDir("voffice-backup-weekly-");
    const db = makeDatabase(work);
    const dataDir = path.dirname(db);
    const backupDir = path.join(work, "backups");
    const sundays = ["2026-11-01", "2026-11-08", "2026-11-15", "2026-11-22"];
    for (const day of sundays) {
      const res = backup(dataDir, backupDir, day);
      expect(res.status, res.stderr || res.stdout).toBe(0);
    }
    const weekly = path.join(backupDir, "weekly");
    expect(
      readdirSync(weekly)
        .filter((f) => f.endsWith(".sqlite3"))
        .sort()
    ).toEqual(sundays.map((d) => `${d}.sqlite3`));
    // Fourth Sunday means 4 daily backups too; Mondays add daily files only.
    for (const day of ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26"]) {
      expect(backup(dataDir, backupDir, day).status).toBe(0);
    }
    const fifthSunday = backup(dataDir, backupDir, "2026-11-29");
    expect(fifthSunday.status, fifthSunday.stderr || fifthSunday.stdout).toBe(0);
    expect(
      readdirSync(weekly)
        .filter((f) => f.endsWith(".sqlite3"))
        .sort()
    ).toEqual([
      "2026-11-08.sqlite3",
      "2026-11-15.sqlite3",
      "2026-11-22.sqlite3",
      "2026-11-29.sqlite3",
    ]);
    expect(
      readdirSync(path.join(backupDir, "daily")).filter((f) => f.endsWith(".sqlite3")).length
    ).toBe(7);
  });

  test("age encrypted copy round-trips through restore into a fresh DB and matches baseline", () => {
    const work = tempDir("voffice-backup-restore-");
    const db = makeDatabase(work);
    const dataDir = path.dirname(db);
    const backupDir = path.join(work, "backups");
    const bin = path.join(work, "bin");
    writeExecutable(
      path.join(bin, "age"),
      `#!/usr/bin/env bash
echo "age $*" >> "$FAKE_AGE_LOG"
mode=enc; recipient=""; identity=""; output=""; input=""
while [ $# -gt 0 ]; do
  case "$1" in
    -r) recipient="$2"; shift 2 ;;
    -d) mode=dec; shift ;;
    -i) identity="$2"; shift 2 ;;
    -o) output="$2"; shift 2 ;;
    *) input="$1"; shift ;;
  esac
done
if [ "$mode" = "dec" ]; then
  [ -f "$identity" ] || exit 2
  grep -q '^fake-age-identity' "$identity" || exit 2
  [ -f "$input" ] || exit 2
  tail -c +9 "$input" > "$output"
  exit 0
fi
[ -n "$recipient" ] || exit 2
printf 'MAGICAGE' > "$output"
cat "$input" >> "$output"
`
    );
    const env = {
      PATH: `${bin}:${process.env["PATH"] ?? ""}`,
      FAKE_AGE_LOG: path.join(work, "age.log"),
    };
    const res = backup(
      dataDir,
      backupDir,
      "2026-12-25",
      ["--encrypt-recipient", "age1example"],
      env
    );
    expect(res.status, res.stderr || res.stdout).toBe(0);
    const enc = path.join(backupDir, "encrypted", "2026-12-25.sqlite3.age");
    expect(existsSync(enc)).toBe(true);
    expect(statSync(enc).mode & 0o777).toBe(0o600);
    expect(readFileSync(enc).subarray(0, 8).toString()).toBe("MAGICAGE");
    expect(readFileSync(enc).subarray(0, 6).toString()).not.toBe("SQLite");
    expect(readFileSync(path.join(work, "age.log"), "utf8")).toContain("-r age1example");

    const identity = path.join(work, "age.key");
    writeFileSync(identity, "fake-age-identity-1\n");
    const fresh = path.join(work, "restored-data");
    const restoreRes = restore(enc, fresh, ["--identity", identity], env);
    expect(restoreRes.status, restoreRes.stderr || restoreRes.stdout).toBe(0);
    const restoredDb = path.join(fresh, "voffice.sqlite3");
    expect(statSync(restoredDb).mode & 0o777).toBe(0o600);
    expect(sql(restoredDb, "PRAGMA integrity_check;")).toBe("ok");
    expect(sql(db, "SELECT * FROM accounts ORDER BY username;")).toBe(
      sql(restoredDb, "SELECT * FROM accounts ORDER BY username;")
    );
    expect(sql(db, "SELECT * FROM claims ORDER BY region_id;")).toBe(
      sql(restoredDb, "SELECT * FROM claims ORDER BY region_id;")
    );

    // Plain backup restore refuses a non-empty target unless --force, then
    // atomically replaces it and removes stale WAL/SHM sidecars.
    const plain = path.join(backupDir, "daily", "2026-12-25.sqlite3");
    expect(restore(plain, fresh).status).not.toBe(0);
    writeFileSync(path.join(fresh, "voffice.sqlite3-wal"), "stale-wal");
    writeFileSync(path.join(fresh, "voffice.sqlite3-shm"), "stale-shm");
    const forced = restore(plain, fresh, ["--force"]);
    expect(forced.status, forced.stderr || forced.stdout).toBe(0);
    expect(existsSync(path.join(fresh, "voffice.sqlite3-wal"))).toBe(false);
    expect(existsSync(path.join(fresh, "voffice.sqlite3-shm"))).toBe(false);
    expect(sql(restoredDb, "SELECT count(*) FROM accounts;")).toBe("2");

    // Encrypted restore without identity fails; corrupt payload fails closed.
    expect(restore(enc, path.join(work, "no-identity"), [], env).status).not.toBe(0);
    writeFileSync(identity, "wrong-identity\n");
    expect(
      restore(enc, path.join(work, "wrong-identity"), ["--identity", identity], env).status
    ).not.toBe(0);
    const corrupt = path.join(work, "corrupt.sqlite3");
    writeFileSync(corrupt, "not a sqlite database");
    const bad = restore(corrupt, path.join(work, "corrupt-restore"));
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain("integrity_check");
    expect(existsSync(path.join(work, "corrupt-restore", "voffice.sqlite3"))).toBe(false);
  });

  test("missing database, bad date and invalid age recipient fail cleanly", () => {
    const work = tempDir("voffice-backup-errors-");
    const emptyData = path.join(work, "empty");
    mkdirSync(emptyData, { recursive: true });
    const res = backup(emptyData, path.join(work, "backups"), "2026-12-25");
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("database not found");
    const db = makeDatabase(work);
    expect(backup(path.dirname(db), path.join(work, "backups"), "2026-99-99").status).not.toBe(0);
    const noAge = backup(
      path.dirname(db),
      path.join(work, "backups"),
      "2026-12-25",
      ["--encrypt-recipient", "age1example"],
      { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` }
    );
    expect(noAge.status).not.toBe(0);
    expect(noAge.stderr).toContain("age");
  });

  test("disk attachments directory is archived and restored alongside sqlite", () => {
    const work = tempDir("voffice-backup-att-");
    const db = makeDatabase(work);
    const dataDir = path.dirname(db);
    const backupDir = path.join(work, "backups");
    const attDir = path.join(dataDir, "attachments");
    mkdirSync(attDir, { recursive: true });
    const sha = "a".repeat(64);
    writeFileSync(path.join(attDir, sha), "disk-image-bytes");

    const res = backup(dataDir, backupDir, "2026-12-25");
    expect(res.status, res.stderr || res.stdout).toBe(0);
    const attArchive = path.join(backupDir, "daily", "2026-12-25.attachments.tar.gz");
    expect(existsSync(attArchive)).toBe(true);

    const fresh = path.join(work, "restored");
    const restored = restore(path.join(backupDir, "daily", "2026-12-25.sqlite3"), fresh);
    expect(restored.status, restored.stderr || restored.stdout).toBe(0);
    expect(readFileSync(path.join(fresh, "attachments", sha), "utf8")).toBe("disk-image-bytes");
  });
});
