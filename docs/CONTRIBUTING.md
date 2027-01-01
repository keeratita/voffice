# Contributing

Thanks for improving vOffice. Read [CONTEXT.md](../CONTEXT.md) for terminology and
[ARCHITECTURE.md](ARCHITECTURE.md) for how the client, server and pipelines fit together
before making structural changes.

## Prerequisites

- **Bun 1.5.0** (workspace scripts and tests)
- **Rust 1.97.1** (pinned by `rust-toolchain.toml`)
- A Chromium browser for Playwright (`bun x playwright install chromium` if Chrome is not
  already available; set `CHROME_PATH` to reuse an existing executable)
- Optional: Node 26 for running standalone pipeline commands directly, `shellcheck` for the
  ops shell-contract test, `docker` for building the Linux release artifact

## Local setup

```sh
bun install --frozen-lockfile
cp .env.example .env
# edit .env: SESSION_SECRET, VOFFICE_INVITE, VOFFICE_ADMIN_USER/PASSWORD
set -a; source .env; set +a
bun run build
cargo run --manifest-path server/Cargo.toml
```

Open `http://localhost:8080`. Accounts are invitation-gated: use the `VOFFICE_INVITE` code
to create one, or sign in with the seeded admin credentials.

The Rust server embeds `client/dist` via `rust-embed`. Re-run `bun run build` after client
changes and restart the server (the build script re-runs when `client/dist` changes).

### Development mode

Run the hot-reloading Angular dev server on `:5173` with the Rust backend on `:8080`:

```sh
# terminal 1
VOFFICE_ORIGIN=http://localhost:5173 cargo run --manifest-path server/Cargo.toml
# terminal 2
bun run --cwd client dev

# or both processes with logs under .dev/
scripts/dev.sh start | status | logs | restart | reseed-map | stop
```

`client/proxy.conf.json` forwards API, WebSocket and asset routes to the backend.

## Checks and tests

```sh
bun run verify             # fast gate: typecheck, contract check, lint/format, client+tooling+Rust tests, pipeline drift
bun run verify:full        # verify + production build, bundle budgets, embedded server, perf gate, Playwright E2E
bun run test:client        # Bun client tests + Angular TestBed specs
bun run test:tooling       # tooling + ops suites
bun run test:rust          # cargo tests
bun run test:pipeline      # pipeline Vitest suites
bun run e2e                # Playwright (auto-starts an isolated test server)
bun run test:bundle        # production bundle and baked asset budgets
```

Additional probes: `bun run bench:rust`, `bun run fuzz`, `bun run ops:test`,
`bun run mutation`, `bun run baseline`, and `bun run soak:40` (a 40-client
walk/talk/screen-share signalling probe with optional 600–900 ms RTT simulation and
`--sfu` stage-policy validation).

Most commands can be scoped; for example `bun run verify --stage client` or
`bun run e2e -- e2e/core.spec.ts`. Screenshots and browser traces land under
`e2e/test-results/` (gitignored).

## Changing the map or art

- **Map** — edit `maps/layout-v2.json`, then run
  `bun scripts/derive_layout.mjs --write`. This regenerates `maps/office.json`,
  `maps/geometry-golden.json`, `maps/layout-fixtures.json` and the debug floorplan. Validate
  with `bun run verify:pipeline`; the Rust `audit-map` tool independently checks geometry.
- **Art** — edit layered masters and manifests under `art/masters/<family>/`, then run
  `bun scripts/bake_art.mjs --write`. Outputs go to `client/src/assets/baked/` with previews in
  `art/previews/`. `--check` enforces hard alpha, palette limits and determinism. Character
  styles begin in `art/hero/customization.json` and `art/hero/hero_lib.js`; run
  `bun scripts/author_character_masters.mjs --write` first to regenerate the Character masters
  and `client/src/map/character/catalog.generated.ts`, then re-bake.
- **Rules** — `maps/layout-rules.json` generates TypeScript/Rust constants via
  `bun run rules:gen`.
- **Protocol** — `server/contract/` is the source of truth. Edit the contract and run
  `bun run contract:gen`; both generated sides must stay in sync (`bun run contract:check`).

After map/preview changes, update review digests with
`bun scripts/preview_digests.mjs --update` and refresh the generated metrics block with
`bun scripts/metrics_snapshot.mjs --update`.

## Code conventions

- Keep the application brand spelled **vOffice** and the in-world sprite called a
  **Character** in code, docs and UI copy.
- The client runtime is Angular 22 (standalone, zoneless signals, Signal Forms,
  `httpResource`) plus framework-free Canvas2D modules. Do not introduce Phaser, RxJS,
  Zone.js or the legacy form APIs; keep hot math/path modules under `client/src/world/`.
- The server is a Rust modular monolith. HTTP/WS errors use the typed codes in
  `server/src/messages.rs` / `server/contract`; all user-facing errors and module-scoped
  diagnostic, config, CLI, Redis, email, DB, map and booking copy live in
  `server/src/messages.rs`.
- On the client, keep user-facing copy, errors, statuses, hints and labels in pure,
  framework-free `*Messages.ts` / `*-messages.ts` catalogs (never import `@angular/*` in a
  message module, and keep lazy-chunk catalogs like `editor-messages.ts`,
  `mini-mode-messages.ts`, `podDecorMessages.ts` and `livekitMessages.ts` isolated from
  initial-bundle launchers and bridges). `client/src/map/mapMessages.ts` must stay
  zero-import and Node strip-types safe so `scripts/lib/layout.mjs` can import it directly.
- All SQL backends share one migration/schema definition; new schema changes must update
  SQLite, PostgreSQL and MySQL together and add tests.
- Comments should explain technical behaviour and invariants only — no internal task IDs,
  planning notes or review history. Keep generated files untouched (`wire.ts`,
  `layout-rules.generated.ts`, baked assets) and regenerate their sources instead.
- Keep new modules focused and below the repository's 2,200-line module ceiling; the
  architecture tests enforce import boundaries and framework-free hot paths.

## Commits and pull requests

Run `bun run install-hooks` once to enable the lint hooks and configure the commit template.
Use the checked-in templates: [`.gitmessage`](../.gitmessage) for commit messages and
[`.github/pull_request_template.md`](../.github/pull_request_template.md) for pull requests.

Every commit message and PR should cover these points (write "N/A" or "None" when a point
does not apply):

1. **Objective** — what outcome this change delivers and why.
2. **Description** — summary of the implementation, affected areas, and regenerated assets.
3. **Related issue** — `Fixes #<number>`, `Refs #<number>`, or "None".
4. **Reproduction** — steps/input/environment to reproduce the issue or verify the change.
5. **Build + Lint + Tests** — exact commands and results; do not commit or open a PR with
   failing required checks.
6. **Screenshots** — before/after captures for UI changes, or "N/A".
7. **Commit signature** — every commit carries the human DCO sign-off
   (`Signed-off-by: Full Name <email>`, created with `git commit -s`) and, when a signing key
   is configured, a cryptographic signature (`git commit -S`; agents use `git commit -sS`).
   Never forge a signature or identity.
8. **AI model signature** — every AI-assisted commit carries an `Assisted-by:` trailer
   naming the model/agent, added by the AI agent itself:

   ```text
   Signed-off-by: Full Name <email>
   Assisted-by: <Model or Agent name> (<providerID>/<modelID>)
   ```

   The AI trailer supplements the human `Signed-off-by` and never replaces it; keep both
   trailers through squash/rebase. The human author remains accountable for review and tests.

Use Conventional Commits subjects (`feat(scope): ...`, `fix(scope): ...`). Do not commit
secrets, `.env`, local data directories, generated screenshots/traces, or untracked build
output.
