# HD master art sources

This directory holds the build-time source masters for the vOffice hard-pixel art pipeline.
Nothing here ships to the browser: `scripts/bake_art.mjs` deterministically downscales the
layered RGBA PNG masters to the native targets under `client/src/assets/baked/`. The runtime
never loads a master or resamples HD art live.

## Layout

```text
art/masters/
├── README.md                       ← this file
├── _manifest.example.json          ← schema reference (entries starting with "_" are ignored)
└── <family>/                       ← character | world | hud | …
    ├── manifest.json               ← voffice-art-manifest/1 (source of truth for the family)
    └── *.png                       ← layered RGBA8 masters at the family supersample scale
```

Every `<family>/manifest.json` declares:

- **`supersample`** — integer working supersample scale (for example `4`). Master PNG
  dimensions must equal `targetWidth × supersample` by `targetHeight × supersample`.
- **`bake`** — sampler config (`sampler: "palette-vote"`, `coverageThreshold`,
  `maxColorDistance` fail-fast gate).
- **`paletteGroups`** — locked semantic token → RGB ramps. Every opaque source colour must
  resolve within `maxColorDistance`; the bake aborts with the file/layer/pixel coordinate on
  mismatch.
- **`artifacts[]`** — runtime outputs with stable id, `deliveryClass`
  (`boot-critical` / `contextual-lazy` / `deferred-decorative`), dependencies, runtime
  image/meta paths, output shape, ordered layers, optional outside 1px outline, pixel gates
  and consumption metadata.

## Conventions

- Masters are authored on the logical target pixel grid; each target pixel is a solid
  `supersample × supersample` block at source resolution.
- Coordinates are top-left origin, integer pixels. Grids are single tiles/images/nine-slices
  or uniform sheets. The Character sheet uses 32×46 cells, 40 column-major local frames,
  16 columns: four walk directions × (stand + 8 walk) plus `sitS`/`sitN`/`sitE`/`sitW`.
- Sampling is deterministic: alpha coverage over each supersample block picks the
  alpha-weighted winning palette token (ties → nearest block mean RGB, then token name) and
  thresholds alpha to hard 0/255. Layers quantize independently and overlay in manifest
  order; optional outlines add a 1px ink border inside each frame cell.
- Output gates reject partial alpha, >256 rendered colours, empty frames or opaque pixels in
  spare cells.

## World master authoring

`world/recipes/*.json` hold checked-in logical pixel grids for the 4× world master layers as
legend tokens plus row strings (`.` transparent). Regenerate or remap deterministically:

```sh
bun scripts/world_masters.mjs --check          # recipes, manifest + exact 4× PNG bytes match
bun scripts/world_masters.mjs --write          # regenerate world 4× PNG layers
bun scripts/world_masters.mjs --remap floorA=floorB   # dry-run unless --write
bun scripts/world_masters.mjs --export-current # bootstrap recipes from uniform 4× token layers
bun scripts/author_world_decor.mjs --write     # re-author wall-life/board recipes + manifest entries
```

Token values in `art/masters/world/manifest.json` stay lock-checked against
`client/src/map/stack/palette.ts`; intentional rethemes change named tokens and regenerate
exact bytes rather than remapping distances.

## Bake command

Run from the repository root with Bun (pure JS stdlib, no native canvas/PIL):

```sh
bun scripts/bake_art.mjs                        # bake all families → runtime outputs + manifest + previews
bun scripts/bake_art.mjs --family hud           # bake one family (merges into the manifest)
bun scripts/bake_art.mjs --check                # verify committed outputs/previews/manifest + gates
bun scripts/bake_art.mjs --measure              # timed runs → art/reports/bake-baseline.json
bun run test:pipeline                           # focused pipeline test suites
```

Generated runtime layout (`client/src/assets/baked/`):

```text
manifest.json                        ← voffice-delivery-manifest/1 (delivery classes/deps/sizes/hashes)
<family>/<artifact>.png              ← baked hard-pixel target
<family>/<artifact>.json             ← voffice-baked-art/1 metadata (frames/palette/slice/usage)
```

`art/previews/pilot-<family>-{1,2,3}x.png` hold deterministic side-by-side review sheets;
`art/reports/bake-baseline.json` records measured bytes/timings and loader-facing sizes.

## Ownership

| Family | Runtime consumer | Delivery class |
|---|---|---|
| `character` | Layered Character compositor (`characterCompositor.ts`), palette recolour cache | `boot-critical` |
| `world` | Stack backdrop tile kit / Canvas2D backdrop painter; prop detail/material inputs | `contextual-lazy` |
| `hud` | HUD decorative layer (9-slice frames, ornaments, icons) — never type/layout/states | `deferred-decorative` |

Typography stays crisp DOM text; layout, spacing, hit targets, focus rings, hover/pressed/
selected states and keyboard/ARIA behaviour stay in DOM/CSS. Masters never include rasterised
text. Every manifest entry carries its `deliveryClass` and dependencies so the client loading
scheduler can load `boot-critical` artifacts for the first playable frame, queue
`contextual-lazy` assets by distance/visibility, and defer `decorative` chrome behind the
skeleton frame.
