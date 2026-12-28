# Vendored ply2d runtime

- Upstream: `ply2d` v0.1.1 (MIT, Copyright (c) 2026 Daniel White).
- Source of this copy: the upstream `ply2d` v0.1.1 global/IIFE build
  (SHA-256 `7e4705b6e1df4e72545799e66310751be6dc0e5a0deeb80038b743fa8323fc3c`).
  `PLY2D-LICENSE.txt` is copied verbatim beside it.
- Shape: the prebuilt global/IIFE subset exposing `window.PLY2D`. The file is
  unmodified and isolated behind `client/src/map/stack/vendor/ply2d.ts`; no
  other stack module reaches for the global directly.
- No network/WebGL dependency: volumes, turntable span-sprite caches and the
  depth-sorted stage all run against plain typed arrays (Canvas2D presentation
  happens in `scene.ts`).
