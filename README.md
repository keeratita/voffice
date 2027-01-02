# vOffice

vOffice is an open-source (non-commercial) 2D virtual office: a Gather-style pixel world where
physical proximity naturally brings people into voice, chat, and screen-share contact. Walk
through the office and café, claim a pod, customize your **Character**, join voice cohorts by
Region or shared floor, share screens, moderate your space, or decorate and publish your own
map.

The product is a **single Space** served by a single Rust binary with an Angular 22 browser
client rendering the world on native Canvas2D.

## Screenshots

| Lobby | Live office |
|---|---|
| ![Lobby with sign-in card](docs/screenshots/lobby.png) | ![Office world with characters and HUD](docs/screenshots/office.png) |
| **Overview map** | **Character customizer** |
| ![Zoomed-out overview with logical Regions](docs/screenshots/overview.png) | ![Character customizer with layer tabs](docs/screenshots/customizer.png) |

## Highlights

- **Hard-pixel office map** — a composed 3200×1800 office and Espresso Café wing with 43
  rooms, logical Regions, doors, seating and animated environmental details, rendered at
  integer zoom with hard alpha and a locked palette.
- **Layered Characters** — layered 2D pixel compositor with gender-aware layers, extended
  outfit/accessory wardrobes (tops, bottoms, shoes, glasses, hats and seasonal pieces),
  palettes (`Winter`, `Spooky`, `Lunar` presets), hair and baked directional seated poses;
  looks persist per account.
- **Voice by geography** — join-muted WebRTC mesh cohorts scoped to a Region or an open-floor
  proximity group; large rooms switch to a listen-only stage with a raise-hand speaker queue.
  Optional LiveKit SFU support serves large cohorts while the Rust server stays the policy
  authority. Camera video is never supported.
- **Screen sharing** — one presenter per voice scope with Data saver / Balanced / Sharp
  presets, optional tab audio, hand-over requests, viewer stage with zoom/pan/fullscreen and
  Picture-in-Picture.
- **Chat** — contextual ephemeral **Here** chat (Region / Nearby), persisted **Messages** DMs
  and group DMs, whispers with an offline inbox, mentions, reactions, edits, search, replies
  and bounded image attachments.
- **Pod workflow & decoration** — exclusive Home pod claims, locks, knocks and admitted
  guests; live pod decorating with drag-to-pod placement, movable and rotatable base desk/chair,
  170 everyday, seasonal and cozy objects (Everyday, Christmas, Halloween, CNY, Cozy) with theme
  filters and up to 8 wall items; desk bookings with calendar export; and staff moderation
  through the Liquid Glass Filing Cabinet (roles, bans, mutes, timeouts, invites, guest
  passes and reset links).
- **Map Editor** — Keeper-only in-browser layout editor with undo/redo, snapping,
  diagnostics, walk test, hard-pixel validation and live publish/hot-reload.
- **Comfort features** — Mini mode Document PiP controls, Virtual D-pad on touch devices,
  reduced-motion support, keyboard accessibility, self-hosted fonts, offline/reconnect
  recovery and a branded first-load experience.

## Tech stack

- **Client:** Angular 22 (standalone components, zoneless signals, Signal Forms,
  `httpResource`) + native Canvas2D world runtime, WebRTC mesh and optional `livekit-client`
  SFU adapter.
- **Server:** Rust 1.97 modular monolith — Axum + Tokio WebSocket/HTTP, a 20 Hz Space actor,
  SQLx persistence (embedded SQLite by default; PostgreSQL/MySQL supported), optional Redis
  cache/rate-limit coordination, optional coturn config.
- **Offline tooling:** Bun and Rust deterministic compilers for maps and art
  (`maps/layout-v2.json` → map/fixtures/golden; `art/masters/` → baked runtime art), plus
  generated protocol bindings from `server/contract/`.

## Quick start

### Minimum requirements

| Profile | CPU | RAM | Storage | Notes |
|---|---|---|---|---|
| Mesh-only binary (SQLite, no SFU) | 1 vCPU | 512 MiB | 1 GiB | Distributed rooms/pods; matches the default `ops/` stretch host (32 MiB default attachment cap + logs/backups). |
| Hybrid SFU (binary + LiveKit) | 2 vCPU | 2 GiB | 5 GiB | Needed for 30–40 person all-hands listen-only stage / screen-share audiences. |
| Docker Compose full stack (`voffice` + `postgres` + `redis` + `livekit` + `coturn`) | 2 vCPU | 4 GiB | 10 GiB | Includes container images, build cache, and persistent DB/Redis/data volumes. Recommended for 30–40 CCU: 4 vCPU, 4–8 GiB RAM, 20 GiB SSD. |
| Optional Compose profiles (`--profile s3` MinIO, `--profile proxy` Caddy) | +0.5 vCPU | +512 MiB–1 GiB | +bucket size | Size disk for attachment uploads (`VOFFICE_ATTACHMENT_MAX_TOTAL_BYTES`, 4 MiB–10 GiB). |
| Local build (Rust + Bun) | 2+ vCPU | 4 GiB | 10 GiB | Covers `node_modules/`, `server/target/`, and Docker build layers. |

### Prerequisites

- [Bun](https://bun.sh) 1.5+ for workspace scripts and tools
- [Rust](https://rustup.rs) with the toolchain pinned in `rust-toolchain.toml`
- Chromium for Playwright E2E tests (`bun x playwright install chromium`, or set
  `CHROME_PATH` to an existing Chrome/Chromium binary)

### Setup

```sh
bun install --frozen-lockfile
cp .env.example .env
# edit .env: set SESSION_SECRET, VOFFICE_INVITE, VOFFICE_ADMIN_USER and VOFFICE_ADMIN_PASSWORD
openssl rand -hex 32   # generate a secret / invitation code
```

Build the production client and start the embedded server:

```sh
set -a; source .env; set +a
bun run build
cargo run --manifest-path server/Cargo.toml
```

Open **http://localhost:8080**. Sign in with the seeded admin account or create an account
using the invitation code from `.env`. The server embeds `client/dist` through `rust-embed`;
rebuild the client and restart the server after client changes. The map also resolves from the
current working directory or the repository root, so run the server from the repository root.

### Development mode with hot reload

Run the Rust backend and Angular CLI dev server side by side (see
[`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md)):

```sh
# terminal 1 — backend on :8080 expecting the Angular dev origin
VOFFICE_ORIGIN=http://localhost:5173 cargo run --manifest-path server/Cargo.toml
# terminal 2 — Angular dev server on :5173 with API/WS proxying
bun run --cwd client dev

# or manage both processes together (logs under .dev/)
scripts/dev.sh start | status | logs | stop
```

### Manual admin seeding

If `VOFFICE_ADMIN_USER` / `VOFFICE_ADMIN_PASSWORD` are not set at first boot, create the admin
account explicitly (idempotent):

```sh
set -a; source .env; set +a
cargo run --manifest-path server/Cargo.toml -- seed-admin \
  --username root --password change-me-strong-passphrase --display-name Root
```

### Build version

Client and server builds stamp the version as `<package-version>-<short-commit>`, e.g.
`0.6.1-abc1234` (`VOFFICE_BUILD_VERSION` overrides it). The version is shown in the lobby and
returned by `GET /healthz`.

## Configuration

Environment variables only. See [`.env.example`](.env.example) for the complete annotated
list.

| Variable | Purpose |
|---|---|
| `PORT` | HTTP/WS port (default `8080`, loopback-bound; terminate TLS at a reverse proxy). |
| `VOFFICE_ORIGIN` | Public origin used by the WebSocket Origin check (loopback hosts are equivalent). Use an `https://` origin for phone/tablet access: mobile browsers expose microphone and display-capture APIs only in a secure context, and the server sends `Permissions-Policy: camera=(), microphone=(self), display-capture=(self)`. |
| `VOFFICE_MAP` | Path to the compiled map document (default `maps/office.json`). |
| `DATA_DIR` | Writable data directory for the database, attachments and backups; must stay outside any served static tree. |
| `VOFFICE_DB_BACKEND` / `VOFFICE_DB_URL` | Persistence engine (`sqlite` default, `postgres`, `mysql`) and URL; the SQLite database lives under `DATA_DIR`. Run one server process per Space. |
| `VOFFICE_DB_READ_POOL` | Bounded SQL read-pool size. |
| `VOFFICE_MAX_PARTICIPANTS` | Admission cap (16–240, default 128; the upper bound leaves outbox headroom for a full-world resync snapshot plus protected frames). |
| `VOFFICE_REDIS_URL` / `VOFFICE_REDIS_KEY_PREFIX` | Optional single-node plaintext Redis cache/rate-limit coordinator; requires an explicit strong `SESSION_SECRET`. |
| `SESSION_SECRET` | Log-masking pepper and Redis session-cache signing key; required (32+ bytes) when Redis is enabled. |
| `VOFFICE_INVITE` | Invitation code required to create an account; required at boot and never logged. |
| `VOFFICE_ADMIN_USER` / `VOFFICE_ADMIN_PASSWORD` | First-boot admin seeding credentials. |
| `VOFFICE_SFU_*` | Optional hybrid LiveKit SFU sidecar settings (disabled by default). |
| `VOFFICE_TURN_*` | Optional co-located coturn TURN credentials for NAT traversal (STUN is always configured). |
| `VOFFICE_RESET_*` / `VOFFICE_PUBLIC_URL` | Optional self-service password-reset mail/webhook delivery. |

One server process owns one Space; live WebSocket state is process-local. Switching SQL
engines starts a fresh schema and does not migrate an existing SQLite database automatically.

## Office map metrics

<!-- current-metrics:begin -->
**Current layout metrics** (generated from the single-source layout, golden and fixtures by `node scripts/metrics_snapshot.mjs --update`; do not hand-edit): **2576×1449** reference render (3200×1800 source lattice) · 43 rooms (2 large rooms, 4 meeting rooms, 30 pods, 6 booths, 1 café) · **53 logical regions = 42 walled room regions + 11 wall-less open regions** (north_commons, west_lounge, south_lounge, coffee_bar, coffee_corner_booth, coffee_nook, coffee_communal_north, coffee_communal_south, coffee_reading_nook, coffee_private_booth, coffee_lounge; coffee shop room acts as open floor, no Coffee Shop region) · 43 doors (N11/S7/E15/W10; 1 connecting) · 42 shared-wall pairs · 52 floors (44 base/room + 8 rugs) · **585 props = 542 scene + 43 wall** · 165 ground SOLIDS + 121 passable ground props + 256 tabletop · **149 seats** (104 office + 45 café; 78 chair, 12 stool, 18 sofa seats, 11 armchair, 30 bench) · **1 nav component · 11,392 free nav cells · 149/149 routes from 4 starts · 45/45 café seats bidirectional** · **251 opaque colours / 0 partial-alpha** · previews pinned in `art/reports/preview-digests.json`; timing/cache ranges in `art/reports/preview-metrics.json`.
<!-- current-metrics:end -->

The map is compiled from [`maps/layout-v2.json`](maps/layout-v2.json) into the shared
footprint/Region/seat/route document [`maps/office.json`](maps/office.json), golden geometry
and client fixtures. The client renderer and the server collision/audit code both consume
those facts.

## Checks and tests

Run commands from the repository root:

```sh
bun run verify             # fast gate: contract/types, lint/format/clippy, tests, pipeline drift
bun run verify:full        # + production build, bundle budgets, embedded server, perf, Playwright E2E
bun run test:client        # Bun client tests + Angular TestBed specs
bun run test:tooling       # tooling + ops suites
bun run test:rust          # Cargo tests
bun run test:pipeline      # layout/art/pipeline suites
bun run e2e                # Playwright E2E (auto-starts an isolated test server)
bun run test:bundle        # production bundle and baked asset budgets
```

Extra probes: `bun run soak:40` (30–40 CCU walk/talk/share-signalling validation, optional
`--rtt-ms`/`--rtt-jitter-ms` latency simulation and `--sfu` stage-policy validation),
`bun run bench:rust`, `bun run fuzz`, `bun run ops:test`, `bun run baseline`.

## Project layout

| Path | Contents |
|---|---|
| `client/` | Angular 22 application shell, native Canvas2D runtime, map/stack painter, Character compositor, media and editor code, baked runtime assets under `src/assets/baked/`. |
| `server/` | Rust single-binary workspace: HTTP/WS edge, Space actor, domain rules, persistence backends, map compiler/audit, protocol contract crate and offline tools. |
| `maps/` | Layout source, compiled map, geometry golden and client fixtures. |
| `art/` | Build-time HD masters, manifests, previews and generated reports; runtime downloads baked outputs only. |
| `assets/fonts/` | Self-hosted OFL typography (Bitcount Prop Single, Doto, Chakra Petch). |
| `scripts/` | Deterministic map/art authoring, baking, preview and metrics tools. |
| `tooling/` | Verification runner, budgets, performance probes and offline tests. |
| `e2e/` | Playwright browser coverage with isolated test server fixtures. |
| `ops/` | Optional host bootstrap, release/deploy/rollback, backup/restore and deployment verification scripts. |
| `docs/` | Concise architecture, design, contributing guide and screenshots. |

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — system design, client/server boundaries,
  data flow, contracts and build pipelines.
- [`docs/DESIGN.md`](docs/DESIGN.md) — visual language, screens, UX flows, motion and
  accessibility.
- [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md) — setup, development mode, map/art workflow
  and code conventions.
- [`CONTEXT.md`](CONTEXT.md) — canonical product glossary and domain rules.
- [`ops/README.md`](ops/README.md) — optional host operations toolbox.
- [`art/masters/README.md`](art/masters/README.md) — HD master and bake pipeline reference.
- [`CREDITS.md`](CREDITS.md) — thank-you message and attributions for fonts, vendored pixel
  tooling, and the agent skills that inspired and guided this project.

## License

vOffice is released under the **PolyForm Noncommercial License 1.0.0** — see
[`LICENSE`](LICENSE). You may use, study, modify and redistribute the software for permitted
non-commercial purposes; commercial use is not permitted without a separate license from the
rights holders. Third-party components retain their own licenses (for example, the self-hosted
fonts are under the SIL Open Font License; see `assets/fonts/`).
