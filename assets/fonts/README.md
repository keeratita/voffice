# Self-hosted typography

Everything the UI needs ships in this directory; there are no font CDN requests and no
third-party origins at runtime. The `@font-face` declarations are in the head of
`client/index.html` (roles and tokens in `docs/DESIGN.md` → Typography).

| Role | Family | Files | Notes |
|---|---|---|---|
| UI / body / controls (`--font`) | **Bitcount Prop Single** | `BitcountPropSingle-latin.woff2`, `BitcountPropSingle-latin-ext.woff2` | Variable weight 100–900; Latin + Latin-ext sliced subsets. SIL OFL 1.1 (`OFL-BitcountPropSingle.txt`). |
| Display / wordmark (`--font-display`) | **Doto** | `Doto-latin.woff2`, `Doto-latin-ext.woff2` | Variable weight 100–900; Latin + Latin-ext sliced subsets. SIL OFL 1.1 (`OFL-Doto.txt`). |
| Thai + fallback | **Chakra Petch** | `ChakraPetch-400-thai.woff2`, `ChakraPetch-700-thai.woff2` | Thai Unicode-range subsets at explicit 400 / 700 weights. SIL OFL 1.1 (`OFL-ChakraPetch.txt`). |

## Provenance

The Latin pixel faces and Thai subsets were obtained from the official Google Fonts CSS API
(`https://fonts.googleapis.com/css2?...` served from `fonts.gstatic.com`) on 2026-12-27, keeping
Google's per-subset WOFF2 slicing and license files from the upstream
[`google/fonts`](https://github.com/google/fonts) repository (`ofl/bitcountpropsingle`,
`ofl/doto`, `ofl/chakrapetch`).

Licenses (SIL Open Font License 1.1):

- Bitcount Prop Single — Copyright 1980 The Bitcount Project Authors
- Doto — Copyright 2024 The Doto Project Authors
- Chakra Petch — Copyright 2018 The Chakra Petch Project Authors

The fonts are served same-origin under `/fonts/*` by the Rust static server in dev/single-binary
mode and directly from `<release>/assets/fonts` by Caddy in production (`ops/build-release.sh`
copies this directory wholesale). When swapping or regenerating a face, keep the matching
`OFL-*.txt` beside it, preserve the Thai glyph coverage and mark shaping, and re-run
`bun run test:bundle` plus the font/Thai rendering check before publishing.
