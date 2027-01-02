# Architecture

vOffice is a single-**Space** 2D virtual office. A browser client renders a hard-pixel
Canvas2D office map and connects over one WebSocket to a single-binary Rust server. Map and
art are compiled deterministically before build time, and the server independently audits the
same map geometry the client walks.

## System overview

```text
Browser (Angular 22 shell + native Canvas2D runtime)
  ├─ DOM chrome      lobby, HUD, chat, customizer, cabinet, editor shell, mini mode
  ├─ Canvas runtime  map painter, camera, Character compositor, props, doors, effects
  ├─ clients         geometry/nav/seats, state projection, WebRTC mesh, SFU adapter
  └─ API             HTTP (auth/attachments/maps/bookings) + one WebSocket
                              │
Rust server (Axum + Tokio, single binary)
  ├─ transport       HTTP routes, auth, WS upgrade, static/font/map/asset serving
  ├─ Space actor     presence, movement validation, rooms/scopes, chat, pods, moderation
  ├─ domain          collision, route/nav rules, voice policy, identity, rate limits
  ├─ persistence     SQLite (default) / PostgreSQL / MySQL, attachments, optional Redis
  └─ maps            compiled map audit + Map Editor validate/publish
```

The client and server do not share runtime code. They exchange versioned data contracts:
the compiled map document, HTTP/WebSocket protocol messages, and the baked art delivery
manifest. Contract parity is enforced by generated TypeScript bindings and shared golden
fixtures.

## Repository layout

| Path | Responsibility |
|---|---|
| `client/` | Angular 22 CLI client (standalone, zoneless, signals, Signal Forms, `httpResource`). `src/app/` holds UI components, bridges and feature-local `*-messages.ts` catalogs; `src/runtime/` hosts the Canvas scene, controllers and `officeMessages.ts`; `src/map/` holds geometry, compiler, stack painter, Character compositor, atlases and `mapMessages.ts`; `src/art/` handles asset loading; `src/media/` handles WebRTC mesh/SFU (with isolated `livekitMessages.ts`); `src/world/` is framework-free math hot paths. Shared root catalogs live at `src/messages.ts`, `src/connectionMessages.ts`, `src/mediaMessages.ts` and `src/podDecorMessages.ts`. |
| `server/` | Rust workspace. `src/infra/` transports/auth/config/maps; `src/app/` the Space coordinator, persistence modules, chat, pods, moderation, SFU, Redis and attachments; `src/domain/` pure rules; `src/messages.rs` centralizes WS/HTTP error codes/copy plus module-scoped `config`, `redis`, `reset_delivery`, `sfu`, `cli`, `db`, `map`, `map_compiler`, `accounts` and `bookings` message submodules; `contract/` protocol types and generated bindings; `tools/` offline CLIs (`audit-map`, `png-tool`, `package-release`). |
| `maps/` | Single map source `layout-v2.json` plus generated `office.json`, golden geometry and client fixtures; `layout-rules.json` drives generated constants. |
| `scripts/` | Deterministic Bun/Node map/art compilers: `derive_layout.mjs`, `bake_art.mjs`, `world_masters.mjs`, `author_*.mjs`, `metrics_snapshot.mjs`, preview digest checks. |
| `art/` | Build-time HD masters (`art/masters/`) and generated preview/digest/metrics reports. Nothing here ships directly except through the bake output. |
| `assets/fonts/` | Self-hosted OFL typography served same-origin. |
| `tooling/` | Verification runners, bundle budgets, performance probes, baseline/version helpers, docs tests. |
| `e2e/` | Playwright browser tests; each suite starts an isolated server on a random port with a temporary data directory. |
| `ops/` | Optional local-first host operations: bootstrap, release build, deploy/rollback, backup/restore and droplet verification scripts. |

## Client runtime

### Boot and loading

The Angular shell mounts the canvas host and bridges, then runs the boot sequence:

1. **Critical assets** — map document, layout fixtures, boot world tiles and the Character
   pack load in parallel with per-stage timeout handling. The first-load page displays a
   pixel façade and progress meter while stages complete.
2. **Session check** — a cookie-backed `GET /me` determines whether a returning member goes
   straight into the office or is handed to the focused login lobby. A critical failure or
   unavailable session check shows the full-screen recoverable fallback instead of a flash of
   login UI.
3. **Live office** — after hand-off, contextual world assets load lazily behind hard-pixel
   placeholder tiles, then deferred decorative chrome. Input remains live throughout.

Assets are declared in `client/src/assets/baked/manifest.json` with delivery classes,
dependencies, hashes and dimensions; the loader schedules by class rather than requesting
everything up front.

### Rendering

- **Map painting** — `MapRepository` loads the compiled map and fixtures. `geometry.ts`
  owns collision and navigation; `map/stack/` paints the composed map (`MapPainter` /
  `StackStyle`) into native Canvas2D textures at integer zoom with smoothing disabled. An
  overview mode fits the whole floor plan with logical Region labels.
- **Characters** — layered 2D pixel sprites (bodies, clothing, hair, accessories, including
  seasonal styles and `Winter`/`Spooky`/`Lunar` presets) compose from baked Character packs;
  looks serialize as compact `c3<base36>` tokens (with legacy `c2`/`c1` decode) inside the
  existing avatar `style` field. The controller handles keyboard movement, click-to-walk
  pathing, seat routing, sit/stand glides and auto-sit. The generated compile-time catalog
  (`catalog.generated.ts`) owns option names, presets, look rules and wire encoding; the
  runtime fetches the baked index alongside `character_sheet.png`, and the Character pack
  module validates it and owns layer/frame addressing, palette derivation and cell caching.
  Build-only `layerRoles` and the presentation catalog are omitted from the shipped index.
- **World layers** — a depth-sorted scene combines floor/backdrop layers, baked props, painted
  wall-face occlusion, Characters, sliding doors, animated fountains, baristas and pets.
  Rendering uses opaque hard-alpha pixels, at most 256 colours per baked image and nearest-
  neighbour integer scaling.
- **Overlay chrome** — HUD, chat, customizer, cabinet, editor and dialogs are Angular
  components styled with the Liquid Glass refresh; the canvas owns only the world view.

### Interaction and media

Pointer/keyboard/wheel/touch input feeds the scene camera and Character controller; all
movement is validated again by the server. The client maintains typed connection state,
replays safe non-position frames after reconnect, and never infers authoritative voice scope
locally.

Voice and screen sharing require a secure browser context (HTTPS, or localhost for development):
iOS Safari and Android Chrome expose `getUserMedia`/`getDisplayMedia` only there, and the app
surfaces the HTTPS requirement or browser-support gap instead of invoking unavailable capture
APIs. The server grants same-origin microphone and display-capture through
`Permissions-Policy: camera=(), microphone=(self), display-capture=(self)`; desktop-oriented
screen constraints fall back to an unconstrained video-only picker on mobile browsers.
Voice and screen sharing use WebRTC mesh transport inside the current conversation scope
(a Region or an open-floor proximity group), capped at ten peers. Screen sharing has one
presenter per scope; a permission handshake supports takeover hand-over and staff can stop an
active share through the audited `end_share` moderation action. When the optional
LiveKit SFU backend is enabled, a large room with more than ten occupants becomes a
listen-only stage: up to three speakers publish, the rest subscribe, and screen share is
routed through the SFU while the Rust Space remains the policy authority and mints
role-scoped grants (camera video is never granted). Without an SFU there is no media
distributor, so a large-room cohort over ten partitions into bounded spatial huddles of at
most ten instead of forming a silent stage; a 30–40 person all-hands meeting therefore
requires the SFU profile (see `ops/README.md`).

### Concurrency and capacity validation

`tooling/perf/soak40.ts` (`bun run soak:40`) drives the release server with 40 real
WebSocket clients: 20–30 Hz walking across one large-room cohort or four ten-person meeting
meshes, full-mesh voice offer/answer/ICE bursts, one presenter per voice scope, and Here chat.
Its optional in-process TCP latency proxy reproduces 600–900 ms RTT links without host
network shaping, while budgets in `tooling/perf/budgets.ts` lock actor tick latency, RSS,
egress, zero move rejections and zero rate-limit errors. The Space actor keeps movement at
20 Hz via interest filtering, builds read snapshots only when membership/occupancy changes,
recomputes voice scopes only on link/huddle changes, and skips SFU grant rescans for routine
move/chat/relay frames. The default mesh-only 1-vCPU/512 MB host supports the office's
distributed rooms and pods; an all-hands 30–40 person stage or screen-share audience needs
the ≥2 vCPU parity SFU sidecar described in `ops/README.md`.

### Additional surfaces

The Home pod decorator is a lazy-loaded folio rail (`client/src/app/pod-decor/`) backed by
`PodDecorController`, a pure per-kind selection strategy table (`pod-decor-selection.ts`),
and a framework-free `CatalogDragController` (`pod-decor-catalog-drag.ts`). Owners can drag
cards straight from the catalog onto the pod or click to arm placement, filter 170 objects
(74 floor, 29 wall, 67 desk) across Everyday, Christmas, Halloween, CNY and Cozy packs, and
reposition or rotate the default desk (`baseDeskPos`/`baseDeskFacing`, preserving its fixture
ID and moving tabletop items with it) or hide/restore the default chair (`hideBaseChair`). Validation in
`client/src/podDecor.ts` mirrors `server/src/app/space/pod_decor.rs` (object/variant
allowlists, bounds, collision, and up to 8 wall items). Doorways and seats may be covered;
click-to-walk/run uses a server-validated explicit warp fallback after 10 seconds for
unreachable or blocked routes.

The Map Editor is a lazy-loaded browser workspace that edits a declarative `LayoutSpec`
with undo/redo, snapping, diagnostics, walk testing and publishing through the server's
validate/publish endpoints. Mini mode uses Document Picture-in-Picture for a compact presence
and voice control window with an availability-aware roster, inline member actions, platform
media chords (`Alt+M`/`Alt+S`, shown as `Option` on macOS) shared with the office chrome, and a
privacy-first sharing confirmation/card; the office overlay routes the matching platform zoom
chords (`Alt`/`Cmd` + `Plus`/`Minus`/`0`) through OverlayBridge. The presenter stage can pop a
viewer-only PiP window. A virtual D-pad appears on coarse-pointer touch devices.

Lazy chunks (`editor`, `pod-decor`, `mini-mode`, `livekitSfu`) keep their message catalogs
isolated from initial-bundle launchers and bridges so unused copy stays out of the initial
download.

## Server runtime

### Request handling and the Space actor

Axum serves the HTTP API, WebSocket upgrade, static client/fonts and map files. Each
connection is bound to a cookie session; the WebSocket origin is checked. The live Space is
owned by one coordinator actor driven by a 20 Hz tick. The actor:

- validates movement against bounds, collisions, speed, swept segments, locked pods and
  room timeouts, and tracks seated-state additions;
- computes logical Region membership and open-floor proximity groups, rebuilding voice
  scopes/targets and playing stage rules (caps, queue, promotions, teardowns);
- routes chat by scope, enforces length/rate/sanction rules and persists only direct/group
  message history;
- coordinates claims/locks/knocks/guests, moderation sanctions/roles, bookings, screen-share
  grants and optional SFU grants;
- pushes presence deltas to interested peers at 20 Hz and flushes thread-safe outboxes
  without blocking the actor on I/O.

Long-running connections drain cleanly on shutdown, flushing pending persistence writes.

### Accounts and roles

Access is invitation-gated with verified email addresses for new signups. Accounts store a
nullable lowercased/trimmed `email` (unique when non-null) and `email_verified_at`; legacy
`email IS NULL` accounts and `seed-admin` without `--email` remain able to sign in so
upgrades do not lock out existing operators. `POST /signup` creates the account unverified
without issuing a session cookie and sends a single-use 24-hour verification link (hashed in
`email_verification_tokens`); `POST /verify-email` consumes it explicitly from the lobby UI
so `GET` link prefetching cannot burn the token. `POST /login` rejects unverified accounts
with `403 email_not_verified` only after password verification; `POST /resend-verification`
and `POST /forgot-password` (accepting username or email) stay constant-shape and
non-enumerating. `POST /me/email` requires password re-authentication and keeps the existing
email until the new verification link is confirmed. Accounts use argon2id password hashes,
seven-day HttpOnly/Secure/SameSite=Strict session cookies rotated at sign-in and revoked at
sign-out. Roles are keeper (seeded admin or promotion), co-moderator and member, with
optional low-rank guest passes. Moderation checks rank server-side; sanctions such as server
mute and timed communications lock are account-keyed and expire in the actor tick. Bans bind
to the durable username and are re-checked on every inbound action.

### Persistence and attachments

The default embedded store is SQLite (`DATA_DIR/voffice.sqlite3`), with optional PostgreSQL or
MySQL via `VOFFICE_DB_BACKEND` / `VOFFICE_DB_URL`. Dialect-aware migrations keep one logical
schema across engines; a single owner/transaction stream serializes writes and a bounded
read pool serves queries. The SQL schema holds accounts/roles/invites, bans, claims, chat
threads/messages/reactions, maps, bookings and moderation/audit data.

Chat images are validated by magic bytes and stored as content-addressed files under
`DATA_DIR/attachments/`; ephemeral Here-chat images live only in bounded RAM. An optional
Redis tier (`VOFFICE_REDIS_URL`) provides signed session caching and shared login throttling
without becoming durable storage. An optional co-located coturn config provides TURN
credentials for NAT traversal.

### Observability and admission

`GET /healthz` returns process liveness and the application version; `GET /readyz` returns 200
only after persistence loaded, map audit passed and the data directory is writable;
`GET /metrics` exposes counters used for smoke and load checks. Logs redact identifiers,
message bodies, invitation codes and raw frame payloads.

## Contracts and pipelines

- **Protocol contract** — `server/contract/` is the authority for wire/HTTP payload types,
  limits and error codes. `bun run contract:gen` regenerates `client/src/wire.ts` and Rust/TS
  validators; `bun run contract:check` detects drift.
- **Map layout** — `maps/layout-v2.json` is the single source. `bun scripts/derive_layout.mjs --write`
  compiles the shared `maps/office.json`, geometry golden, client fixtures and floorplan
  preview. The client, Rust server and the independent `audit-map` tool consume those shared
  facts; editor-generated layouts use the same TypeScript/Rust compiler with matching
  invariants. Client room walls and walkable bounds share one rule module
  (`client/src/map/roomRules.ts`); Rust remains an independent adapter pinned by the same
  golden fixture.
- **Art pipeline** — layered RGBA8 masters under `art/masters/<family>/` are baked by
  `scripts/bake_art.mjs` to palette-locked, hard-alpha runtime assets under
  `client/src/assets/baked/` plus previews and metrics. `scripts/author_character_masters.mjs`
  derives the Character masters plus `client/src/map/character/catalog.generated.ts` from
  `art/hero/customization.json`. `--check` verifies deterministic output, generated drift and
  pixel gates.
- **Generated constants** — `maps/layout-rules.json` generates layout/voice constants for
  TypeScript and Rust via `bun run rules:gen`.
- **Walking protocol** — clients advertise the additive `pose-batch` capability in
  `JoinPayload.capabilities`. Capable recipients receive one compact `pose-batch` frame per
  tick carrying quantised `x`/`y`, facing and run flags keyed by a numeric `uid` alias
  (`PresencePayload.uid`), instead of a full `presence` frame per mover. Full presence
  remains for joins, metadata/media/seat changes, Region crossings, resyncs and clients
  without the capability; older servers simply ignore the join field. Client decoding is
  fault-tolerant per entry: a damaged pose is skipped without dropping the rest of the
  tick, out-of-map/non-finite positions and invalid aliases keep the last known pose,
  duplicate aliases collapse to the latest valid entry, and stale aliases clear on
  reconnect/removal.

## Build and delivery

`bun run build` produces the hashed production Angular client under `client/dist` without
source maps. Locally the Rust server embeds that directory with `rust-embed` and serves it
alongside the API on loopback. The optional release scripts package a Linux binary, production
static tree, fonts, maps and a `VERSION` file; Caddy serves static client/font files directly
and proxies API/WebSocket/map routes to the single server process, so live map revisions and
conditional caching headers stay server-authoritative. One server process owns one Space; live
WebSocket state is process-local.

See [CONTRIBUTING.md](CONTRIBUTING.md) for commands and the change workflow, and
[DESIGN.md](DESIGN.md) for the visual/interaction contract.
