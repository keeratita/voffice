# vOffice host operations

Checked-in host bootstrap, release, deploy, rollback, backup and restore scripts with offline
test coverage under `ops/tests/`. The reference production topology is **Caddy + systemd +
the single Rust binary + SQLite + optional co-located coturn**. There is **No Node/Redis/PostgreSQL/SFU process** on the default host; Docker is used
locally only to build the Linux release artifact.

> **External persistence:** the binary may select PostgreSQL/MySQL
> (`VOFFICE_DB_BACKEND`/`VOFFICE_DB_URL`) and an optional shared Redis cache
> (`VOFFICE_REDIS_URL`, plaintext `redis://` only). Those services are operator-managed
> outside this default bootstrap/backup toolbox; `ops/backup.sh` and `ops/restore.sh` cover
> only the embedded SQLite store plus `DATA_DIR/attachments/`.

> **Optional hybrid SFU profile (≥2 vCPU / ≥2 GiB host):** the default 1-vCPU / 512 MB
> profile is mesh-only and partitions large-room cohorts over ten into bounded spatial
> huddles. An all-hands 30–40 person listen-only stage or single screen-share audience
> requires the SFU path (`VOFFICE_SFU_ENABLED=true`) with a self-hosted **LiveKit Server**
> sidecar (sample under `ops/config/livekit/livekit.yaml.example`). The Rust Space remains the
> sole room/policy authority and revokes peers via Room Service. Grants default to a 3,600 s
> TTL so meetings do not trigger a mid-call LiveKit reconnect; lower
> `VOFFICE_SFU_TTL_SECS` if a shorter credential window is required. LiveKit JWTs are
> self-contained, so a kicked/banned/muted participant holding a cached token can reconnect
> directly to LiveKit until it expires even after best-effort Room Service revocation. See
> `.env.example` for all SFU variables.

## Host bootstrap (Ubuntu/Debian)

```sh
sudo VOFFICE_DOMAIN=office.example.com \
  VOFFICE_SSH_ALLOW_FROM=203.0.113.0/24 \
  ops/bootstrap.sh --turn off
```

- Installs `caddy ufw sqlite3 curl age openssh-server` (plus `coturn` when enabled), creates
  the `voffice` system user and `/var/lib/voffice` / `/var/backups/voffice` (`0700`), renders
  a hardened `voffice.service` (non-root, `NoNewPrivileges`, `ProtectSystem=strict`,
  `ProtectHome`, empty capability sets, `MemoryMax`, `LimitNOFILE=4096`, loopback-only bind),
  Caddy config, journald 50 MB caps, backup timer and optional capped coturn config.
- Firewall: `ufw` default deny incoming, allow only 80/443 TCP, SSH restricted to `VOFFICE_SSH_ALLOW_FROM` on `VOFFICE_SSH_PORT`, and TURN UDP/TCP/(optional TLS)/relay range only when `--turn on`. Running with `--turn off` writes `VOFFICE_TURN_DISABLED=1` (STUN stays in server ICE config), removes the generated coturn config + TLS key material and deletes stale TURN firewall allowances.
- TURN TLS is opt-in: default `--turn on` configures UDP/TCP TURN (`3478`) and writes
  `VOFFICE_TURN_TLS_PORT=0` so clients are not advertised an unusable `turns:`. Supply
  `VOFFICE_TURN_TLS_CERT=/path/cert.pem` and `VOFFICE_TURN_TLS_KEY=/path/key.pem` to copy
  them to `/etc/coturn/tls.{crt,key}` (`0640 root:turnserver`), append the TLS listener to
  coturn, advertise `turns:` in ICE config, and open `5349/tcp` in UFW. Without those files
  the TLS listener and firewall rule are removed/not advertised.
- Files are written atomically only when bytes change; existing `/etc/voffice/voffice.env`
  secrets (`SESSION_SECRET`, `VOFFICE_INVITE`, `VOFFICE_TURN_SECRET`) are preserved across
  reruns.

## Release, deploy and rollback

```sh
bun run verify:full
# set VOFFICE_RELEASE_PLATFORM=linux/amd64 when the target host is x86_64 (default follows Docker host)
ops/build-release.sh --out dist/release.tar.gz --checksum dist/release.sha256
# copy the archive + checksum to the host/ops workstation, then:
ops/deploy.sh --release dist/release.tar.gz --checksum dist/release.sha256
ops/rollback.sh                 # previous release
ops/rollback.sh --to <version>  # explicit version
```

### Nginx reverse-proxy example

If you prefer nginx instead of Caddy, `ops/config/nginx/nginx.conf.example` is a standalone
TLS-terminating reverse proxy for the loopback vOffice server. It adds HTTP-to-HTTPS
redirects, unknown Host/SNI rejection, path-scoped auth rate limiting, overwritten
`X-Forwarded-For`, WebSocket upgrade and long timeouts, body-size caps, and edge security
headers. Replace `office.example.com` and the certificate paths, set `VOFFICE_ORIGIN` to
the same https origin, and validate with `nginx -t`. It does not provision nginx or
certificates; `ops/bootstrap.sh` continues to install the default Caddy + systemd topology.

`ops/deploy.sh` swaps only the application release tree and service; it does not install
host configuration. Whenever `ops/config/caddy/Caddyfile` changes (for example the `/maps/*`
API proxy added for versioned map revisions), rerun `ops/bootstrap.sh` on the host before or
alongside the deploy, then verify a published `/maps/default/<rev>/office.json` response is
proxied with the expected cache/ETag headers.

`ops/build-release.sh` runs the multi-stage `server/Dockerfile` (`rust:1.97-bookworm` build
with `strip=true`, Debian bookworm slim runtime, non-root user). Before packaging it rejects
placeholder `index.html`, any `*.map` source maps and build/env/Node artifacts; the archive
is deterministic (fixed owner/mode/mtime ordering via the Rust release packager) and
checksummed.

`ops/deploy.sh` verifies sha256 first, validates the extracted tree (`voffice-server` ELF,
production `client/dist`, `maps/office.json`, `VERSION`, no maps/symlinks/traversal), switches
`/opt/voffice/current` with an atomic symlink rename, restarts `voffice.service`, waits for
`/readyz`, and reverts both the symlink and service to the prior release on failure.
`ops/rollback.sh` uses the recorded `previous` symlink (or `--to VERSION`) with the same
readiness check and restores the original release if the target fails.

## Backups and restore

`voffice-backup.timer` runs daily at 02:30 with `ops/backup.sh`:
`sqlite3 .backup` of `voffice.sqlite3` (integrity checked, `0600`) plus a companion
`attachments.tar.gz` archive of `DATA_DIR/attachments/` when present. Both halves share
retention: daily keeps 7 backups, weekly (Sunday) keeps 4 (`<YYYY-MM-DD>.sqlite3` and
`<YYYY-MM-DD>.attachments.tar.gz`). With `VOFFICE_BACKUP_RECIPIENT` in
`/etc/voffice/backup.env`, encrypted `age` copies are written under
`$BACKUP_DIR/encrypted/` as `<YYYY-MM-DD>.sqlite3.age` and
`<YYYY-MM-DD>.attachments.tar.gz.age`, each pruned to 7 files. PostgreSQL/MySQL deployments
must back up with their engine tooling and include `DATA_DIR/attachments/` separately.

```sh
ops/restore.sh --backup /var/backups/voffice/daily/2026-12-25.sqlite3 \
  --data-dir /var/lib/voffice --force
ops/restore.sh --backup /var/backups/voffice/encrypted/2026-12-25.sqlite3.age \
  --identity ~/.config/voffice/age.key --data-dir /tmp/restore-drill
```

Restore verifies SQLite `PRAGMA integrity_check`, removes stale `-wal`/`-shm` sidecars, and
installs the database atomically (`0700` dir/0600 file). It refuses to overwrite an existing
`DATA_DIR/voffice.sqlite3` unless `--force` is given. Keep the companion attachment archive
next to the database backup with the matching stem; `restore.sh` auto-detects and restores
it, replacing `DATA_DIR/attachments/` when found. Restoring without the sibling archive
leaves existing attachments untouched.

## Deployment verification

Run the verification runner from the ops workstation after a deploy and keep the emitted
JSON report as evidence:

```sh
ops/verify_droplet.sh --host user@host --domain office.example.com \
  --ssh-port 22 --ssh-key ~/.ssh/voffice \
  --age-identity ~/.config/voffice/age.key \
  --soak-report art/reports/soak-100.json \
  --stretch-report art/reports/stretch-512mb.json \
  --https-smoke-report art/reports/https-smoke.json \
  --json-out dist/droplet-verify.json
```

`ops/verify_droplet.sh` records every gate (`ssh_access`, DNS/TLS/HSTS, `/readyz`,
Caddy/service checks, renewal dry-run, loopback/public listeners, UFW policy, external port
scan, encrypted backup/restore drill, rollback drill, 100-CCU soak/512 MiB stretch honesty,
HTTPS browser/media smoke, runbook evidence) in schema `voffice-droplet-verify/1`. It prints
JSON even when gates fail and exits non-zero unless every gate passes. Missing report flags
or credentials fail their own gates rather than aborting the run.

The real-host verification gates require a provisioned host/domain and credentials and are
not counted as passed by local verify; `ops/tests/` covers the local script/config logic
offline with hermetic command doubles.
