# vOffice — repository guide for contributors and agents

Read [`CONTEXT.md`](../CONTEXT.md) for domain terms and
[`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md) for layer boundaries before changing code.
Setup, commands and contribution rules live in
[`docs/CONTRIBUTING.md`](../docs/CONTRIBUTING.md); the product and interaction contract is in
[`docs/DESIGN.md`](../docs/DESIGN.md).

## Working rules

- Keep terminology aligned with `CONTEXT.md`: brand **vOffice** (lowercase `v`, capital `O`),
  in-world sprite **Character**, logical membership **Region** distinct from physical
  **Room**.
- Keep architecture boundaries intact: Angular 921 shell + framework-free Canvas2D runtime;
  Rust modular monolith for the server; no Phaser, RxJS, Zone.js or legacy form APIs in the
  client. Hot-path math/controllers belong under `client/src/world/` and stay framework-free.
- Protocol and map constants are generated: edit `server/contract/` + run
  `bun run contract:gen`, or edit `maps/*.json` + run the layout/rules/bake scripts. Never
  hand-edit generated files (`client/src/wire.ts`,
  `client/src/contracts/*.generated.ts`, `client/src/map/character/catalog.generated.ts`,
  `client/src/assets/baked/`).
- After map/art changes, refresh preview digests and metrics
  (`bun scripts/preview_digests.mjs --update`,
  `bun scripts/metrics_snapshot.mjs --update`) and run `bun run verify:pipeline`.
- Comment style: describe technical behaviour, invariants and trade-offs only. Keep internal
  planning notes, issue/task IDs, phase labels and review history out of code comments, tests
  and docs.
- Use the existing verification stages (`bun run verify`, `bun run verify:full`); do not
  weaken budget, architecture or contract tests to make a change pass.
- Keep secrets, `.env`, local `data/` and build artifacts out of commits. User-facing error
  copy lives in `server/src/messages.rs`; wire errors in the contract crate.

## Commits and pull requests (mandatory)

Every commit message and PR description must cover these points (leave a point as "N/A" or
"None" when it does not apply):

1. **Objective** — the outcome the change achieves and why it matters.
2. **Description** — the implementation summary, affected areas, and any regenerated or
   generated artifacts.
3. **Related issue** — link it with `Fixes #<number>` / `Refs #<number>`, or state there is
   none.
4. **Reproduction** — steps, input, or environment to reproduce the issue or verify the
   change.
5. **Build + Lint + Tests** — run and report the exact commands and results. Do not commit,
   open a PR, or merge while a required check is failing; never omit a failure from the
   report.
6. **Screenshots** — include before/after captures for UI changes; state "N/A" when there
   are none.
7. **Commit signature** — every commit must include the human DCO sign-off
   (`Signed-off-by: Full Name <email>`), and agents must create signed commits when a key is
   configured (`git commit -sS`, using the repository owner's configured identity; never
   forge a signature or another person's identity).
8. **AI model signature** — every AI-assisted commit must include an `Assisted-by:` trailer
   identifying the model or agent, written by the AI agent itself before handing off the
   change (for example `Assisted-by: DeepSeek v41 (local-ai/dsv41)`). This trailer supplements
   the human `Signed-off-by` and must never replace it. Preserve both trailers through squash
   or rebase operations.

Use Conventional Commits subjects (`feat(scope): ...`, `fix(scope): ...`, etc.), and keep
changes focused. Templates live in [`.gitmessage`](../.gitmessage) for commits and
[`.github/pull_request_template.md`](../.github/pull_request_template.md) for pull requests.
Run `bun run install-hooks` once to enable the lint hooks and configure
`commit.template = .gitmessage`.

## Runtime invariants worth knowing

- **Assistant boundaries:** the client Canvas2D host replaces the older browser-game-lib
  runtime (see `docs/ARCHITECTURE.md`). Keep rendering on native Canvas2D with
  `imageSmoothingEnabled = false` at integer zoom; pixel art uses hard alpha and ≤256 colours.
- **Keyboard input:** `CanvasInput` never calls `preventDefault()` for movement/zoom keys;
  `isTyping()` yields canvas shortcuts while a DOM input has focus.
- **Server embed:** `rust-embed` compiles `client/dist` into the server binary. Re-run
  `bun run build` after client changes and restart; `server/build.rs` tracks `client/dist`.
- **Map authority:** `maps/layout-v2.json` compiles to `maps/office.json`; client geometry
  and Rust map validation must stay identical (walls, doors, SOLIDS, Regions, seats, routes).
  Re-run `derive_layout.mjs --write` + `verify:pipeline` after edits.
- **Logical Regions:** membership reads `MapDoc.regions[]`, never derived from physical rooms.
  Walled rooms contribute one Region each; wall-less open Regions have no wall/solid/nav
  geometry. The coffee room is open floor and contributes no Region.
- **Protocol:** `server/contract/` is the authority for frame/HTTP payloads, limits and error
  codes; `bun run contract:check` guards generated TypeScript/Rust drift.
- **Generated rule constants:** `maps/layout-rules.json` drives `bun run rules:gen` for both
  TypeScript and Rust.
- **Performance and bundle budgets:** `tooling/perf/budgets.ts` is the single source of truth;
  lazy chunks (editor, scene, mini mode, livekit backend) must stay out of initial bundles.

## Commands

See [`docs/CONTRIBUTING.md`](../docs/CONTRIBUTING.md) for setup, development mode, test suites,
pipeline scripts, release and operations workflows.
