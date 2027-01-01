# Current metrics snapshot (generated)

> **Generated file — do not hand-edit.** Regenerate with `node scripts/metrics_snapshot.mjs --update`.
> Authority: `art/reports/metrics-snapshot.json`; layout source `maps/layout-v2.json` (vOffice — Office + Coffee Shop (layout v3 Option C), source hash `b2272137f602d257d3022898c74f012d1faf434390c9a3358d203621012b0a9b`).

<!-- current-metrics:begin -->
**Current layout metrics** (generated from the single-source layout, golden and fixtures by `node scripts/metrics_snapshot.mjs --update`; do not hand-edit): **2576×1449** reference render (3200×1800 source lattice) · 43 rooms (2 large rooms, 4 meeting rooms, 30 pods, 6 booths, 1 café) · **53 logical regions = 42 walled room regions + 11 wall-less open regions** (north_commons, west_lounge, south_lounge, coffee_bar, coffee_corner_booth, coffee_nook, coffee_communal_north, coffee_communal_south, coffee_reading_nook, coffee_private_booth, coffee_lounge; coffee shop room acts as open floor, no Coffee Shop region) · 43 doors (N11/S7/E15/W10; 1 connecting) · 42 shared-wall pairs · 52 floors (44 base/room + 8 rugs) · **585 props = 542 scene + 43 wall** · 165 ground SOLIDS + 121 passable ground props + 256 tabletop · **149 seats** (104 office + 45 café; 78 chair, 12 stool, 18 sofa seats, 11 armchair, 30 bench) · **1 nav component · 10,921 free nav cells · 149/149 routes from 4 starts · 45/45 café seats bidirectional** · **251 opaque colours / 0 partial-alpha** · previews pinned in `art/reports/preview-digests.json`; timing/cache ranges in `art/reports/preview-metrics.json`.
<!-- current-metrics:end -->

## Layout and navigation

- Canvas: 3200×1800; rooms {"large":2,"meeting":4,"pod":30,"booth":6,"coffee":1}; doors {"north":11,"south":7,"east":15,"west":10} (1 connecting); shared-wall pairs 42.
- Regions: 53 logical regions = 42 walled room regions + 11 wall-less open regions (north_commons, west_lounge, south_lounge, coffee_bar, coffee_corner_booth, coffee_nook, coffee_communal_north, coffee_communal_south, coffee_reading_nook, coffee_private_booth, coffee_lounge); open-area rooms ["coffee"]; Coffee Shop region present false.
- Floors: 52 total ({"wood":1,"terrazzo":1,"carpet":42,"rug":8}); rugs 8, base/room 44.
- Routes: 149/149 from 4 starts; 45/45 café bidirectional; 1 nav component; 10921 free cells.
- Source provenance: map voffice-map/2, fixtures voffice-layout-fixtures/2, golden voffice-geometry-golden/2; layout voffice-layout/2 v2.

## Composed preview facts

- `art/previews/stack-map-1x.png`: 2576×1449, 251 opaque colours, 0 partial-alpha, 3732624 opaque pixels.
- Preview digest baseline: 23 composed PNGs in `art/reports/preview-digests.json` (`voffice-preview-digests/1`, sha256 `11b6801c42e1053f4fb07a632c5e7184ad4316188efbd8161d10efe3d367aafc`).

## Prop counts by object

| Object | Count |
|---|---:|
| `all_in_one` | 1 |
| `armchair` | 11 |
| `bar_return` | 1 |
| `bar_stool` | 12 |
| `bistro_table` | 5 |
| `book_stack` | 7 |
| `bookshelf` | 6 |
| `bottle_set` | 3 |
| `bread_basket` | 2 |
| `cash_register` | 1 |
| `chair` | 78 |
| `coffee_machine` | 1 |
| `coffee_table` | 4 |
| `communal_bench` | 4 |
| `communal_table` | 2 |
| `counter_bar` | 1 |
| `cup_stack` | 1 |
| `desk` | 36 |
| `ficus_tree` | 6 |
| `floor_lamp` | 4 |
| `flower_vase` | 23 |
| `fountain` | 2 |
| `framed_print` | 12 |
| `fruit_bowl` | 2 |
| `garden_bench` | 7 |
| `high_table` | 3 |
| `jar_set` | 1 |
| `keyboard` | 14 |
| `keyboard_compact` | 16 |
| `laptop` | 4 |
| `laptop_air` | 4 |
| `long_table` | 2 |
| `low_coffee_station` | 1 |
| `meeting_table` | 4 |
| `menu_board` | 3 |
| `monitor` | 14 |
| `monitor_dual` | 1 |
| `monitor_wide` | 14 |
| `mouse` | 19 |
| `mouse_slim` | 17 |
| `mug` | 53 |
| `notebook` | 11 |
| `paper` | 20 |
| `pastry_case` | 2 |
| `pastry_dome` | 1 |
| `pen_cup` | 20 |
| `pinboard` | 4 |
| `plant_large` | 22 |
| `plant_small` | 52 |
| `presentation_screen` | 2 |
| `retro_fridge` | 1 |
| `serving_tray` | 3 |
| `side_table` | 5 |
| `sleeping_cat` | 1 |
| `sofa` | 9 |
| `tablet` | 1 |
| `topiary_tree` | 5 |
| `vending_machine` | 1 |
| `wall_clock` | 7 |
| `wall_plaque` | 2 |
| `wall_shelf` | 1 |
| `water_cooler` | 1 |
| `whiteboard` | 4 |
| `window` | 8 |

## Performance (informational)

- Source: `art/reports/preview-metrics.json` measured 2027-01-01T13:36:29.486Z (v26.12.1 on darwin).
- Reported as ranges only; see `art/reports/preview-metrics.json` for cold/warm samples, cache counts and map audit. These are not exact contract gates.
