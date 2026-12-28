# Credits & Thank You

vOffice is built with care on top of the work of many generous people and communities. Thank
you to everyone who shared their fonts, pixel-art tools, libraries, documentation, and agent
skills so others could learn from and build upon them.

## Fonts

The self-hosted typography in `assets/fonts/` is used under the **SIL Open Font License 1.1**.
Thank you to the designers, type engineers, and project authors who made these faces freely
available:

| Font | Owner / Project | Source | License |
|---|---|---|---|
| **Bitcount Prop Single** | The Bitcount Project Authors (Petr van Blokland / TYPETR) | <https://github.com/petrvanblokland/TYPETR-Bitcount> | SIL OFL 1.1 (`OFL-BitcountPropSingle.txt`) |
| **Doto** | The Doto Project Authors | <https://github.com/oliverlalan/Doto> | SIL OFL 1.1 (`OFL-Doto.txt`) |
| **Chakra Petch** | The Chakra Petch Project Authors | <https://github.com/m4rc1e/Chakra-Petch> | SIL OFL 1.1 (`OFL-ChakraPetch.txt`) |

The WOFF2 subsets were sourced through Google Fonts and the upstream `google/fonts`
repository. Their copyright notices and full license texts remain alongside the font files.

## Pixel-art engine & vendored code

- **ply2d v0.1.1** — Copyright (c) 2026 **Daniel White**, MIT License. Thank you for the
  compact voxel volume, span-sprite caching, and depth-stage building blocks that power the
  stack-map furniture and turntable rendering. See
  `client/src/map/stack/vendor/PLY2D-LICENSE.txt`.
- **Codixel** — Copyright (c) 2026 **mankidev**, MIT License. Thank you for the minimal pixel
  buffer primitives (`P.Buf`) and pixel-art authoring toolkit. The project's 32×46 layered
  **Character** sprite pipeline is authored with Codixel; its core module is vendored at
  `art/hero/vendor/codixel/pixel.js` with `LICENSE` beside it. Source:
  <https://github.com/mankidev/codixel>.

## Agent skills

During the design and development of vOffice, the project used the following publicly shared
agent skills as reference guidance. Each skill taught us how to approach a specific part of
the work, from architecture and code review to pixel art, accessibility, and release
discipline. Although the skill files are not redistributed in this repository (apart from the
Codixel core noted above), their influence is woven into the project. Thank you sincerely to
their authors and maintainers!

| Skill(s) | Author / Source | What we learned to appreciate |
|---|---|---|
| `pixel-art-sprites` | **omer-metin** — [skills-for-antigravity](https://github.com/omer-metin/skills-for-antigravity) | Palette discipline, crisp silhouettes, outlines, and integer scaling for pixel art. |
| `codixel` | **mankidev** — [codixel](https://github.com/mankidev/codixel) | Authoring layered pixel characters with a compact buffer engine. |
| `frontend-design` | **Anthropic** — [skills](https://github.com/anthropics/skills) | Intentional visual direction, typography, and interface polish. |
| `web-design-guidelines` | **Vercel Labs** — [agent-skills](https://github.com/vercel-labs/agent-skills) | Web interface accessibility, responsiveness, and interaction hygiene. |
| `interaction-design` | **wshobson** — [agents](https://github.com/wshobson/agents) | Microinteractions, motion tokens, and thoughtful feedback states. |
| `architecture-decision-records` | **wshobson** — [agents](https://github.com/wshobson/agents) | Recording technical decisions responsibly and keeping rationale discoverable. |
| `typescript-advanced-types` | **wshobson** — [agents](https://github.com/wshobson/agents) | Precise TypeScript contracts for protocol and fixture types. |
| `rust-best-practices` | **Apollo GraphQL** — [skills](https://github.com/apollographql/skills) | Idiomatic ownership, error handling, and clean Rust module design. |
| `rust-async-patterns` | **wshobson** — [agents](https://github.com/wshobson/agents) | Structured Tokio concurrency, channels, and async service boundaries. |
| `code-review-and-quality` | **Addy Osmani** — [agent-skills](https://github.com/addyosmani/agent-skills) | Reviewing correctness, quality, and maintainability with rigor. |
| `diagnosing-bugs`, `handoff`, `writing-for-agents` | **Matt Pocock** — [skills](https://github.com/mattpocock/skills) | Systematic debugging, clear handoffs, and concise instructions for agents. |
| `vitest` | **Anthony Fu** — [skills](https://github.com/antfu/skills) | Confident, fast unit testing patterns. |
| `playwright-cli` | **Microsoft** — [playwright-cli](https://github.com/microsoft/playwright-cli) | Reliable browser verification and end-to-end testing workflows. |
| `security-audit` | **Cloudflare** — [security-audit-skill](https://github.com/cloudflare/security-audit-skill) | Structured threat modelling and secure-by-default review habits. |
| `design-patterns` | **ratacat** — [claude-skills](https://github.com/ratacat/claude-skills) | Choosing pragmatic module boundaries and reusable design vocabulary. |
| Phaser 4 skill pack (33 skills: `phaser4-core`, `scenes`, `sprites-and-images`, `animations`, `cameras`, `tweens`, `particles`, `tilemaps`, `physics-arcade`, `physics-matter`, `lighting`, `filters-and-postfx`, `custom-rendering`, `world3d`, and more) | **Phaser team** — [phaserjs/phaser](https://github.com/phaserjs/phaser) | Deep, generous teaching about game loops, rendering architecture, input, and pixel-art worlds. |

Thank you also to the broader **agent-skills** community for openly sharing practical,
hard-won knowledge. Even where the final implementation chose native Canvas2D and custom
tooling, those lessons shaped how we reasoned about the systems we built.

## Software, data, and services

vOffice would not exist without the open-source community. Heartfelt thanks to the teams and
maintainers behind the tools and libraries that make this project run:

- **Angular** (standalone components, signals, Signal Forms, `httpResource`)
- **Bun** and the **Rust** toolchain, including **Tokio**, **Axum**, **Serde**, and **SQLx**
- **SQLite**, **PostgreSQL**, and **MySQL** for dependable persistence
- **LiveKit** for the optional hybrid SFU path
- **Playwright** and **Vitest/Bun test** for thorough automated verification
- **Caddy**, **coturn**, and the **Docker** ecosystem for deployment options

Third-party packages are listed in `bun.lock` and `server/Cargo.lock` and retain their own
licenses. The same applies to the assets and vendored files noted above.

## A final thank-you

To every designer, maintainer, contributor, and teacher who shared their work: **thank you!**
Open-source knowledge lets small projects reach far beyond what any one person could build,
and we are grateful for your generosity.

— The vOffice contributors
