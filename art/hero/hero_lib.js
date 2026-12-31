"use strict";
// vOffice layered Character pixel art builder (codixel core, 32x46 integer cells).
//
// Features:
//  - 40 local frames per layer set:
//      0..8   S stand + 8 walk
//      9..17  N stand + 8 walk
//      18..26 E stand + 8 walk
//      27..35 W stand + 8 walk (mirrored E)
//      36     sitS (facing south)
//      37     sitN (facing north — rear hips + tucked heels)
//      38     sitE (facing east — side profile thighs/legs/shoes pointing east)
//      39     sitW (facing west — mirrored sitE)
//  - Distinct gender-aware faces (eyes, lashes/brows, chin, blush) AND
//    gender-aware silhouettes (tops, bottoms, shoes) for Masc vs Fem.
//  - Cute compact chibi E/W side profile (1px button nose, zero snout).
//  - Natural pendulum S/N/E/W walk/run arm swing with opposite-phase far-arm peek.
//  - Polished pixel clusters for all 15 hairs, 17 tops, 14 bottoms, 9 shoes,
//    9 eyes, 8 glasses, and 9 hats.

const path = require("path");
const P = require(path.join(__dirname, "vendor/codixel/pixel.js"));

const CW = 32;
const CH = 46;
const CX = 15.5;
const SIT_CONTACT_ROW = 34;

const OPTS = { hair: 0, shoes: 0, eyes: 0, top: 0, bottom: 0, gender: "masc" };

const C = (r, g, b) => P.col([r, g, b]);
const PAL = {
  ink: C(38, 47, 74),
  hDeep: C(48, 33, 33), hDark: C(72, 48, 39), hMid: C(103, 68, 50),
  hLit: C(142, 97, 65), hHi: C(186, 134, 83), hGlint: C(228, 184, 116),
  skShade: C(214, 158, 130), skShade2: C(230, 178, 150),
  skin: C(246, 208, 184), skinLit: C(253, 226, 206), skinHi: C(255, 240, 226),
  blush: C(238, 146, 134),
  eyeDark: C(35, 28, 38), irisDark: C(88, 54, 32), iris: C(150, 94, 48),
  irisHi: C(210, 144, 70), glint: C(255, 248, 232),
  almond: C(176, 112, 70),
  mouth: C(168, 99, 94),
  hoodDark: C(174, 122, 78), hood: C(228, 172, 102), hoodLit: C(248, 204, 138),
  hoodHi: C(255, 231, 178), cord: C(126, 86, 56),
  jeansDark: C(44, 57, 94), jeans: C(70, 89, 136), jeansLit: C(104, 128, 176),
  jeansHi: C(144, 166, 206),
  shoeDark: C(42, 46, 70), shoe: C(66, 74, 108), shoeLit: C(102, 112, 152),
  sole: C(220, 224, 236), soleShade: C(184, 188, 208),
  teal: C(84, 172, 158), tealHi: C(166, 230, 212), badge: C(250, 242, 222),
  glassDark: C(56, 36, 28), glass: C(112, 70, 44), glassLit: C(156, 106, 62), glassHi: C(240, 230, 214),
  hatDark: C(116, 54, 46), hat: C(184, 78, 62), hatLit: C(224, 118, 92), hatHi: C(250, 172, 138), hatTrim: C(110, 68, 50),
  lensDark: C(30, 38, 60), lens: C(54, 68, 98), lensHi: C(142, 174, 214),
};

const HAIR_SET = new Set([PAL.hDeep, PAL.hDark, PAL.hMid, PAL.hLit, PAL.hHi, PAL.hGlint]);

// ---- Integer pixel drawing primitives ----
const p = (b, x, y, c) => {
  if (x >= 0 && x < CW && y >= 0 && y < CH) b.pset(x, y, c);
};
const hrow = (b, y, x0, x1, c) => {
  if (y < 0 || y >= CH) return;
  const a = Math.max(0, x0), z = Math.min(CW - 1, x1);
  for (let x = a; x <= z; x++) b.pset(x, y, c);
};
const vcol = (b, x, y0, y1, c) => {
  if (x < 0 || x >= CW) return;
  const a = Math.max(0, y0), z = Math.min(CH - 1, y1);
  for (let y = a; y <= z; y++) b.pset(x, y, c);
};
const rectI = (b, x0, y0, x1, y1, c) => {
  for (let y = y0; y <= y1; y++) hrow(b, y, x0, x1, c);
};
const isHairAt = (b, x, y) => {
  if (x < 0 || x >= CW || y < 0 || y >= CH) return false;
  return HAIR_SET.has(b.px[y * CW + x]);
};
const pHair = (b, x, y, c) => {
  if (isHairAt(b, x, y)) b.px[y * CW + x] = P.col(c);
};

function outlineCell(b, ink) {
  const W = b.w, H = b.h, src = b.px.slice(), col = P.col(ink);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (src[i] >>> 24) continue;
      const n =
        (x > 0 && src[i - 1] >>> 24) ||
        (x < W - 1 && src[i + 1] >>> 24) ||
        (y > 0 && src[i - W] >>> 24) ||
        (y < H - 1 && src[i + W] >>> 24);
      if (n) b.px[i] = col;
    }
  }
  return b;
}

function mirrorBuf(b) {
  const o = new P.Buf(b.w, b.h);
  for (let y = 0; y < b.h; y++) {
    for (let x = 0; x < b.w; x++) {
      o.px[y * b.w + (b.w - 1 - x)] = b.px[y * b.w + x];
    }
  }
  return o;
}

function isFem() {
  return OPTS.gender === "fem";
}

// Recolour existing opaque pixels in a rectangular region, leaving the
// silhouette untouched. Used by additive decor patterns layered over base cuts.
function restyle(b, y0, y1, x0, x1, fn) {
  const ya = Math.max(0, y0);
  const yb = Math.min(CH - 1, y1);
  const xa = Math.max(0, x0);
  const xb = Math.min(CW - 1, x1);
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) {
      const i = y * CW + x;
      const px = b.px[i];
      if ((px >>> 24) === 0) continue;
      const c = fn(x, y, px);
      if (c) b.px[i] = typeof c === "string" ? P.col(PAL[c]) : P.col(c);
    }
  }
}

// ---------------------------------------------------------------------------
// 8-frame walk cycle kinematics (hand-tuned integer table for smooth rhythm)
// ---------------------------------------------------------------------------
// Every frame balances contact, passing, and opposite arm/leg swing cleanly:
//   f=0,4: passing (bob -1, legs neutral, arms at side)
//   f=1,3: mid-stride L forward (near side-arm back, far arm peeks forward)
//   f=2:   peak contact L forward (near side-arm max back +1 lift, far arm forward)
//   f=5,7: mid-stride R forward (near side-arm forward, far arm peeks back)
//   f=6:   peak contact R forward (near side-arm max forward +1 lift, far arm back)
const WALK_POSES = [
  { bob: -1, legL: 0,  legR: 0,  armL: 0,  armR: 0,  legSwing: 0,  armSwing: 0,  farArm: 0,  armLift: 0,  farLift: 0  },
  { bob: 0,  legL: 1,  legR: -1, armL: -1, armR: 1,  legSwing: 2,  armSwing: -2, farArm: 2,  armLift: 0,  farLift: 0  },
  { bob: 0,  legL: 2,  legR: -1, armL: -2, armR: 2,  legSwing: 3,  armSwing: -3, farArm: 3,  armLift: -1, farLift: -1 },
  { bob: 0,  legL: 1,  legR: -1, armL: -1, armR: 1,  legSwing: 2,  armSwing: -2, farArm: 2,  armLift: 0,  farLift: 0  },
  { bob: -1, legL: 0,  legR: 0,  armL: 0,  armR: 0,  legSwing: 0,  armSwing: 0,  farArm: 0,  armLift: 0,  farLift: 0  },
  { bob: 0,  legL: -1, legR: 1,  armL: 1,  armR: -1, legSwing: -2, armSwing: 2,  farArm: -2, armLift: 0,  farLift: 0  },
  { bob: 0,  legL: -1, legR: 2,  armL: 2,  armR: -2, legSwing: -3, armSwing: 3,  farArm: -3, armLift: -1, farLift: -1 },
  { bob: 0,  legL: -1, legR: 1,  armL: 1,  armR: -1, legSwing: -2, armSwing: 2,  farArm: -2, armLift: 0,  farLift: 0  },
];

const ZERO_POSE = {
  bob: 0, legL: 0, legR: 0, armL: 0, armR: 0,
  legSwing: 0, armSwing: 0, farArm: 0, armLift: 0, farLift: 0,
};

function budgetPose(opt = {}) {
  const f = (((opt.frame || 0) % 8) + 8) % 8;
  return WALK_POSES[f];
}

// 40-frame local layout:
//   0..8 S, 9..17 N, 18..26 E, 27..35 W (mirrored E), 36 sitS, 37 sitN, 38 sitE, 39 sitW
function localFrameConfig(localIdx) {
  if (localIdx === 0) return { view: "S", bob: 0, sit: false, mirror: false };
  if (localIdx <= 8) return { view: "S", bob: budgetPose({ frame: localIdx - 1 }).bob, sit: false, mirror: false };
  if (localIdx === 9) return { view: "N", bob: 0, sit: false, mirror: false };
  if (localIdx <= 17) return { view: "N", bob: budgetPose({ frame: localIdx - 10 }).bob, sit: false, mirror: false };
  if (localIdx === 18) return { view: "E", bob: 0, sit: false, mirror: false };
  if (localIdx <= 26) return { view: "E", bob: budgetPose({ frame: localIdx - 19 }).bob, sit: false, mirror: false };
  if (localIdx === 27) return { view: "E", bob: 0, sit: false, mirror: true };
  if (localIdx <= 35) return { view: "E", bob: budgetPose({ frame: localIdx - 28 }).bob, sit: false, mirror: true };
  if (localIdx === 36) return { view: "S", bob: 0, sit: true, mirror: false };
  if (localIdx === 37) return { view: "N", bob: 0, sit: true, mirror: false };
  if (localIdx === 38) return { view: "E", bob: 0, sit: true, mirror: false };
  if (localIdx === 39) return { view: "E", bob: 0, sit: true, mirror: true };
  return null;
}

function poseOfLocal(localIdx) {
  if (localIdx >= 1 && localIdx <= 8) return budgetPose({ frame: localIdx - 1 });
  if (localIdx >= 10 && localIdx <= 17) return budgetPose({ frame: localIdx - 10 });
  if (localIdx >= 19 && localIdx <= 26) return budgetPose({ frame: localIdx - 19 });
  if (localIdx >= 28 && localIdx <= 35) return budgetPose({ frame: localIdx - 28 });
  return ZERO_POSE;
}

function withOpts(patch, fn) {
  const prev = { ...OPTS };
  Object.assign(OPTS, patch);
  try {
    return fn();
  } finally {
    Object.assign(OPTS, prev);
  }
}

// ---------------------------------------------------------------------------
// HAIR SHADING & 10 BESPOKE HAIR STYLES (S, N, E — W mirrored)
// ---------------------------------------------------------------------------
// Clean directional crown lighting (top-left light source) + curved anime/RPG
// sheen halo. Zero scattered noise pixels.
function shadeHairVolume(b, yoff, opts = {}) {
  const { cx = 15.5, topY = 4, sheenY = 7, sideMode = false } = opts;
  for (let y = 0; y < CH; y++) {
    const ry = y - yoff;
    for (let x = 0; x < CW; x++) {
      if (!isHairAt(b, x, y)) continue;
      // Check edges to locate undersides and right-side shadow nicely
      const aboveHair = isHairAt(b, x, y - 1);
      const belowHair = isHairAt(b, x, y + 1);
      const rightHair = isHairAt(b, x + 1, y);
      const leftHair = isHairAt(b, x - 1, y);

      let c = PAL.hMid;
      // Soft top-left volume lift
      if (ry <= topY + 2 && x <= cx + 2) c = PAL.hLit;
      else if (x < cx - 3 && ry <= 16) c = PAL.hLit;
      else if (x > cx + 4) c = PAL.hDark;

      // Subtle curved sheen halo across the upper crown (clean cluster band)
      const dx = x - (sideMode ? cx - 2 : cx - 1);
      const curveY = sheenY + Math.round((dx * dx) * 0.025);
      if (ry === curveY && x >= (sideMode ? 8 : 9) && x <= (sideMode ? 19 : 21)) {
        if (x >= (sideMode ? 10 : 11) && x <= (sideMode ? 15 : 16)) c = PAL.hGlint;
        else c = PAL.hHi;
      } else if (ry === curveY - 1 && x >= (sideMode ? 10 : 11) && x <= (sideMode ? 17 : 18)) {
        c = PAL.hHi;
      }

      // Bottom/right overhang ambient occlusion (only 1px deep, never pillow)
      if (!rightHair && x > cx + 1) c = PAL.hDark;
      if (!belowHair && ry >= 14) c = c === PAL.hLit ? PAL.hMid : PAL.hDark;
      if (!rightHair && !belowHair && x > cx + 2 && ry >= 14) c = PAL.hDeep;
      if (!aboveHair && ry <= topY + 1 && x <= cx + 1) c = PAL.hLit;
      if (!leftHair && x < cx - 5 && ry >= 8 && ry <= 15) c = PAL.hLit;

      b.px[y * CW + x] = P.col(c);
    }
  }
}

function drawScrunchie(b, x0, x1, y) {
  for (let x = x0; x <= x1; x++) {
    const c = x <= x0 + 1 ? PAL.tealHi : PAL.teal;
    p(b, x, y, c);
  }
}

// ---- Hair style helpers ----
function drawCurlyCloud(b, yoff, opts = {}) {
  // Lush, organic fluffy curl cloud (NOT a uniform grid / pinecone!).
  // Uses directional macro-lighting over the whole silhouette + soft varied C-curl accents.
  const { cx = 15.5, topY = 3, sideMode = false } = opts;
  shadeHairVolume(b, yoff, { cx, topY, sheenY: topY + 3, sideMode });
  // Organic staggered C-shaped curl tufts (varying sizes & offsets so it reads fluffy, never grid-like)
  const curls = sideMode
    ? [
        [10, 5, true], [15, 5, true], [19, 7, false],
        [7, 8, true], [12, 9, false], [16, 9, false],
        [5, 12, true], [9, 13, false], [12, 14, false],
        [6, 16, false], [10, 17, false], [7, 19, false],
      ]
    : [
        [11, 5, true], [16, 4, true], [20, 6, false],
        [8, 8, true], [13, 8, true], [18, 9, false], [23, 9, false],
        [7, 12, true], [24, 12, false],
        [7, 16, false], [24, 16, false],
      ];
  for (const [x, yy, lit] of curls) {
    const py = yy + yoff;
    // Soft crescent highlight on top-left of curl tuft, tiny shadow tuck below-right
    pHair(b, x, py, lit ? PAL.hHi : PAL.hLit);
    pHair(b, x + 1, py, lit ? PAL.hLit : PAL.hMid);
    pHair(b, x, py + 1, lit ? PAL.hLit : PAL.hMid);
    pHair(b, x + 1, py + 1, PAL.hDark);
    pHair(b, x + 2, py + 1, PAL.hDark);
  }
}

function drawCurlyBackCloud(b, yoff) {
  shadeHairVolume(b, yoff, { cx: 15.5, topY: 3, sheenY: 6 });
  // Soft irregular fluffy curls across back of head (macro lit top-left, shadowed bottom-right)
  const curls = [
    [11, 5, true], [16, 4, true], [21, 5, false],
    [8, 8, true], [13, 9, true], [19, 8, false], [23, 9, false],
    [7, 12, true], [12, 13, false], [17, 12, false], [22, 13, false],
    [8, 16, false], [14, 17, false], [20, 16, false], [24, 17, false],
    [10, 20, false], [16, 20, false], [21, 19, false],
  ];
  for (const [x, yy, lit] of curls) {
    const py = yy + yoff;
    pHair(b, x, py, lit ? PAL.hHi : PAL.hLit);
    pHair(b, x + 1, py, lit ? PAL.hLit : PAL.hMid);
    pHair(b, x + 1, py + 1, PAL.hDark);
    pHair(b, x + 2, py + 1, PAL.hDark);
  }
}

function drawLocStrand(b, x0, w, yTop, yBot, yoff, dim = false, phase = 0) {
  // Smooth cylindrical rope locs (NO polka-dot speckles): lit left edge, solid mid body,
  // dark groove on right, subtle spaced wrap highlights every 4 rows.
  for (let yy = yTop; yy <= yBot; yy++) {
    const rem = yBot - yy;
    const rw = rem === 0 ? Math.max(2, w - 1) : w;
    const wrap = ((yy - yTop + phase) % 4) === 1;
    for (let k = 0; k < rw; k++) {
      let c = PAL.hMid;
      if (k === 0) c = dim ? PAL.hMid : (wrap ? PAL.hHi : PAL.hLit);
      else if (k === rw - 1) c = PAL.hDark;
      else c = wrap && !dim ? PAL.hLit : PAL.hMid;
      if (rem === 0) c = PAL.hDark;
      p(b, x0 + k, yy + yoff, c);
    }
  }
}

// ---- Front hair base silhouettes + details ----
function drawHairFrontBase(b, bob) {
  const y = (v) => v + bob;
  const h = OPTS.hair;

  if (h === 4) {
    // Buzz cut: clean snug rounded skull cap (smooth curved top!)
    const rows = [
      [6, 13, 18], [7, 10, 21], [8, 9, 22], [9, 9, 22],
      [10, 9, 22], [11, 9, 22], [12, 9, 10], [12, 21, 22],
      [13, 9, 9], [13, 22, 22],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 2) {
    // Short crop: tidy tapered modern haircut
    const rows = [
      [5, 13, 18], [6, 10, 21], [7, 9, 22], [8, 8, 23],
      [9, 8, 23], [10, 8, 23], [11, 8, 23], [12, 8, 23],
      [13, 8, 9], [13, 22, 23], [14, 8, 9], [14, 22, 23],
      [15, 8, 9], [15, 22, 23],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 9) {
    // Regent: bold swept-up regal pompadour crest leaning up/right
    const rows = [
      [2, 12, 18], [3, 10, 21], [4, 9, 22], [5, 8, 23],
      [6, 8, 23], [7, 8, 23], [8, 8, 23], [9, 8, 23],
      [10, 8, 23], [11, 8, 23], [12, 8, 10], [12, 21, 23],
      [13, 8, 9], [13, 22, 23], [14, 8, 9], [14, 22, 23],
      [15, 8, 9], [15, 22, 23], [16, 9, 9], [16, 22, 22],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 7) {
    // Curly: voluminous rounded cloud of soft curls
    const rows = [
      [3, 12, 19], [4, 9, 22], [5, 7, 24], [6, 6, 25],
      [7, 6, 25], [8, 5, 26], [9, 5, 26], [10, 5, 26],
      [11, 5, 26], [12, 5, 26], [13, 5, 26], [14, 5, 26],
      [15, 5, 26], [16, 6, 25], [17, 6, 25], [18, 6, 10],
      [18, 21, 25], [19, 7, 10], [19, 21, 24],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 8) {
    // Dreadlocks: full braided crown + side hanging locs added after face
    const rows = [
      [4, 12, 19], [5, 10, 21], [6, 8, 23], [7, 7, 24],
      [8, 7, 24], [9, 7, 24], [10, 7, 24], [11, 7, 24],
      [12, 7, 24], [13, 7, 9], [13, 22, 24],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 10) {
    // Spiky: energetic swept-up anime spikes framing the crown
    const rows = [
      [2, 13, 14], [2, 18, 19],
      [3, 10, 11], [3, 13, 16], [3, 17, 20],
      [4, 9, 22], [5, 7, 24], [6, 7, 24],
      [7, 7, 24], [8, 7, 24], [9, 7, 24],
      [10, 7, 24], [11, 7, 24], [12, 8, 23],
      [13, 8, 9], [13, 22, 23], [14, 8, 9], [14, 22, 23],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 11) {
    // Side part: classic crisp tapered cut with smooth lifted side sweep
    const rows = [
      [4, 11, 19], [5, 9, 22], [6, 8, 23], [7, 8, 23],
      [8, 8, 23], [9, 8, 23], [10, 8, 23], [11, 8, 23],
      [12, 8, 10], [12, 21, 23], [13, 8, 9], [13, 22, 23],
      [14, 8, 9], [14, 22, 23], [15, 8, 9], [15, 22, 23],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 12) {
    // Twin tails: pulled-back crown + bouncy symmetric side pigtails added in details
    const rows = [
      [5, 12, 19], [6, 10, 21], [7, 8, 23], [8, 8, 23],
      [9, 8, 23], [10, 8, 23], [11, 8, 23], [12, 8, 23],
      [13, 8, 9], [13, 22, 23], [14, 8, 9], [14, 22, 23],
      [15, 8, 9], [15, 22, 23], [16, 8, 9], [16, 22, 23],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 13) {
    // Pixie cut: chic feathered short layered crop tucking neatly above ears
    const rows = [
      [4, 12, 19], [5, 10, 21], [6, 8, 23], [7, 7, 23],
      [8, 7, 23], [9, 7, 23], [10, 7, 23], [11, 7, 23],
      [12, 7, 10], [12, 21, 23], [13, 7, 9], [13, 22, 23],
      [14, 7, 8], [14, 22, 23], [15, 7, 8],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 14) {
    // Side braid: soft full crown with a woven plait draped over the right shoulder
    const rows = [
      [4, 12, 19], [5, 10, 21], [6, 8, 23], [7, 7, 24],
      [8, 7, 24], [9, 7, 24], [10, 7, 24], [11, 7, 24],
      [12, 7, 24], [13, 7, 9], [13, 22, 24], [14, 7, 9], [14, 22, 24],
      [15, 7, 9], [15, 22, 24], [16, 7, 9], [16, 22, 24],
      [17, 7, 9], [17, 22, 24],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 5 || h === 6) {
    // Pulled-back crown for High Ponytail (5) & Top Bun (6)
    const rows = [
      [5, 12, 19], [6, 10, 21], [7, 8, 23], [8, 8, 23],
      [9, 8, 23], [10, 8, 23], [11, 8, 23], [12, 8, 23],
      [13, 8, 9], [13, 22, 23], [14, 8, 9], [14, 22, 23],
      [15, 8, 9], [15, 22, 23], [16, 8, 9], [16, 22, 23],
      [17, 9, 9], [17, 22, 22],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  // Standard fuller crown for Tousled (0), Long waves (1), Bob (3)
  const rows = [
    [4, 13, 18], [5, 10, 21], [6, 9, 22], [7, 8, 23], [8, 7, 24],
    ...Array.from({ length: 10 }, (_, i) => [9 + i, 7, 24]),
    [19, 7, 10], [19, 21, 24],
  ];
  if (h === 0) {
    // Tousled: soft lively crown tuft & layered sides
    rows.push([3, 14, 16], [4, 11, 19], [19, 8, 10], [19, 21, 23]);
  } else if (h === 1) {
    // Long waves: flowing S-curved locks cascading gently past shoulders
    rows.push(
      [19, 6, 10], [19, 21, 25],
      [20, 6, 10], [20, 21, 25],
      [21, 5, 10], [21, 21, 26],
      [22, 5, 10], [22, 21, 26],
      [23, 6, 10], [23, 21, 25],
      [24, 7, 10], [24, 21, 24],
      [25, 8, 9],  [25, 22, 23]
    );
  } else if (h === 3) {
    // Bob: chic plump rounded bell tucking smoothly inward at the chin
    rows.push(
      [11, 6, 25], [12, 6, 25], [13, 6, 25], [14, 6, 25],
      [15, 6, 25], [16, 6, 25], [17, 6, 25], [18, 6, 25],
      [19, 6, 11], [19, 20, 25],
      [20, 7, 11], [20, 20, 24],
      [21, 8, 11], [21, 20, 23]
    );
  }
  for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
}

function drawHairFrontDetails(b, bob) {
  const y = (v) => v + bob;
  const h = OPTS.hair;

  if (h === 7) {
    // Curly: lush organic fluffy curl cloud
    drawCurlyCloud(b, bob, { topY: 3, sideMode: false });
    // Soft curly bangs peeking across forehead
    p(b, 10, y(11), PAL.hLit); p(b, 11, y(11), PAL.hHi); p(b, 12, y(11), PAL.hMid);
    p(b, 14, y(11), PAL.hLit); p(b, 15, y(11), PAL.hMid); p(b, 16, y(11), PAL.hDark);
    p(b, 18, y(11), PAL.hLit); p(b, 19, y(11), PAL.hMid); p(b, 20, y(11), PAL.hDark);
    p(b, 21, y(11), PAL.hDark);
    return;
  }

  if (h === 8) {
    // Dreadlocks: braided crown + clean hanging rope locs framing the face
    shadeHairVolume(b, bob, { topY: 4, sheenY: 7 });
    // Smooth vertical loc channels across crown
    for (const [lx, dim] of [[9, false], [12, false], [15, false], [18, true], [21, true]]) {
      for (let yy = 5; yy <= 10; yy++) {
        pHair(b, lx, y(yy), PAL.hDark);
        pHair(b, lx + 1, y(yy), dim ? PAL.hMid : PAL.hLit);
      }
    }
    drawLocStrand(b, 5, 3, 10, 24, bob, false, 0);
    drawLocStrand(b, 7, 2, 15, 22, bob, true, 2);
    drawLocStrand(b, 24, 3, 10, 25, bob, true, 1);
    drawLocStrand(b, 23, 2, 16, 22, bob, false, 3);
    p(b, 11, y(11), PAL.hLit); p(b, 12, y(11), PAL.hDark);
    p(b, 15, y(11), PAL.hLit); p(b, 16, y(11), PAL.hDark);
    p(b, 19, y(11), PAL.hMid); p(b, 20, y(11), PAL.hDark);
    return;
  }

  if (h === 9) {
    // Regent: sleek glossy diagonal-swept pompadour wave + crisp side part
    shadeHairVolume(b, bob, { topY: 2, sheenY: 5 });
    // Glossy elevated pompadour dome curving up-right
    hrow(b, y(3), 12, 19, PAL.hHi);
    hrow(b, y(3), 13, 16, PAL.hGlint);
    hrow(b, y(4), 10, 20, PAL.hLit);
    hrow(b, y(4), 12, 17, PAL.hHi);
    p(b, 13, y(4), PAL.hGlint); p(b, 14, y(4), PAL.hGlint);
    // Clean diagonal left side-part sweeping across crown
    p(b, 10, y(6), PAL.hDark); p(b, 11, y(7), PAL.hDark); p(b, 11, y(8), PAL.hDark);
    // Diagonal gleaming wave rising right
    hrow(b, y(6), 13, 19, PAL.hHi);
    p(b, 15, y(6), PAL.hGlint); p(b, 16, y(6), PAL.hGlint);
    hrow(b, y(7), 16, 21, PAL.hLit);
    p(b, 13, y(8), PAL.hDark); p(b, 14, y(8), PAL.hDark); p(b, 18, y(8), PAL.hDark);
    // Clean tapered swept hairline + sideburns
    hrow(b, y(9), 11, 21, PAL.hMid);
    hrow(b, y(9), 13, 17, PAL.hLit);
    hrow(b, y(10), 10, 21, PAL.hMid);
    hrow(b, y(11), 11, 20, PAL.hDark);
    vcol(b, 8, y(11), y(15), PAL.hLit);
    vcol(b, 23, y(11), y(15), PAL.hDark);
    p(b, 9, y(16), PAL.hDark); p(b, 22, y(16), PAL.hDark);
    return;
  }

  if (h === 10) {
    // Spiky: sculpted multi-peak anime spikes with glossy tips
    shadeHairVolume(b, bob, { topY: 3, sheenY: 6 });
    p(b, 13, y(2), PAL.hGlint); p(b, 14, y(2), PAL.hLit);
    p(b, 18, y(2), PAL.hLit); p(b, 19, y(2), PAL.hMid);
    p(b, 10, y(3), PAL.hHi); p(b, 11, y(3), PAL.hLit);
    p(b, 14, y(3), PAL.hHi); p(b, 15, y(3), PAL.hGlint);
    p(b, 18, y(3), PAL.hHi); p(b, 19, y(3), PAL.hDark);
    p(b, 7, y(5), PAL.hLit); p(b, 6, y(6), PAL.hLit); p(b, 24, y(5), PAL.hDark); p(b, 25, y(6), PAL.hDark);
    // Sharp dynamic spiked bangs
    hrow(b, y(10), 8, 23, PAL.hMid);
    p(b, 9, y(11), PAL.hLit); p(b, 10, y(11), PAL.hHi); p(b, 11, y(11), PAL.hDark);
    p(b, 14, y(11), PAL.hLit); p(b, 15, y(11), PAL.hGlint); p(b, 16, y(11), PAL.hMid); p(b, 17, y(11), PAL.hDark);
    p(b, 20, y(11), PAL.hLit); p(b, 21, y(11), PAL.hDark);
    p(b, 10, y(12), PAL.hMid); p(b, 15, y(12), PAL.hLit); p(b, 16, y(12), PAL.hDark); p(b, 21, y(12), PAL.hDark);
    p(b, 15, y(13), PAL.hDark);
    return;
  }

  if (h === 11) {
    // Side part: executive swept fringe with a crisp diagonal left part
    shadeHairVolume(b, bob, { topY: 4, sheenY: 6 });
    p(b, 11, y(5), PAL.hDark); p(b, 11, y(6), PAL.hDark); p(b, 10, y(7), PAL.hDark);
    hrow(b, y(5), 13, 19, PAL.hHi);
    hrow(b, y(5), 14, 17, PAL.hGlint);
    hrow(b, y(6), 14, 21, PAL.hLit);
    hrow(b, y(7), 16, 22, PAL.hLit);
    // Sweeping angled hairline leaving forehead neat & open
    hrow(b, y(10), 10, 22, PAL.hMid);
    hrow(b, y(10), 12, 17, PAL.hLit);
    p(b, 18, y(11), PAL.hMid); p(b, 19, y(11), PAL.hLit); p(b, 20, y(11), PAL.hMid); p(b, 21, y(11), PAL.hDark);
    p(b, 9, y(11), PAL.hLit); p(b, 10, y(11), PAL.hDark);
    vcol(b, 8, y(11), y(15), PAL.hLit);
    vcol(b, 23, y(11), y(15), PAL.hDark);
    return;
  }

  if (h === 12) {
    // Twin tails: wispy parted bangs + symmetric teal scrunchies + bouncy twin pigtails
    shadeHairVolume(b, bob, { topY: 5, sheenY: 7 });
    hrow(b, y(11), 9, 22, PAL.hMid);
    p(b, 11, y(11), PAL.hLit); p(b, 15, y(11), PAL.hDark); p(b, 19, y(11), PAL.hDark);
    p(b, 10, y(12), PAL.hLit); p(b, 11, y(12), PAL.hDark);
    p(b, 20, y(12), PAL.hMid); p(b, 21, y(12), PAL.hDark);
    // Scrunchies at temples
    drawScrunchie(b, 6, 7, y(10));
    drawScrunchie(b, 24, 25, y(10));
    // Left bouncy pigtail
    const tailL = [
      [11, 4, 6], [12, 3, 6], [13, 3, 6], [14, 2, 6],
      [15, 2, 6], [16, 2, 6], [17, 3, 6], [18, 3, 6],
      [19, 3, 5], [20, 4, 5], [21, 4, 4],
    ];
    for (const [yy, xl, xr] of tailL) {
      for (let x = xl; x <= xr; x++) {
        p(b, x, y(yy), x === xl ? (yy <= 15 ? PAL.hHi : PAL.hLit) : (x === xr ? PAL.hDark : PAL.hMid));
      }
    }
    p(b, 4, y(13), PAL.hGlint);
    // Right bouncy pigtail
    const tailR = [
      [11, 25, 27], [12, 25, 28], [13, 25, 28], [14, 25, 29],
      [15, 25, 29], [16, 25, 29], [17, 25, 28], [18, 25, 28],
      [19, 26, 28], [20, 26, 27], [21, 27, 27],
    ];
    for (const [yy, xl, xr] of tailR) {
      for (let x = xl; x <= xr; x++) {
        p(b, x, y(yy), x === xl ? PAL.hLit : (x === xr ? PAL.hDark : PAL.hMid));
      }
    }
    p(b, 26, y(13), PAL.hHi);
    return;
  }

  if (h === 13) {
    // Pixie cut: asymmetric feathered fringe + sleek swept crown + light nape
    shadeHairVolume(b, bob, { topY: 4, sheenY: 6 });
    hrow(b, y(10), 9, 22, PAL.hMid);
    hrow(b, y(11), 9, 17, PAL.hLit);
    p(b, 12, y(11), PAL.hHi); p(b, 13, y(11), PAL.hGlint); p(b, 17, y(11), PAL.hMid);
    p(b, 19, y(11), PAL.hMid); p(b, 20, y(11), PAL.hDark);
    p(b, 10, y(12), PAL.hHi); p(b, 11, y(12), PAL.hLit); p(b, 12, y(12), PAL.hDark);
    p(b, 15, y(12), PAL.hLit); p(b, 16, y(12), PAL.hDark);
    p(b, 7, y(13), PAL.hLit); p(b, 7, y(14), PAL.hMid); p(b, 7, y(15), PAL.hDark);
    return;
  }

  if (h === 14) {
    // Side braid: soft center-parted bangs + diagonal woven braid resting on right shoulder
    shadeHairVolume(b, bob, { topY: 4, sheenY: 7 });
    hrow(b, y(11), 9, 22, PAL.hMid);
    p(b, 11, y(11), PAL.hLit); p(b, 15, y(11), PAL.hDark); p(b, 19, y(11), PAL.hDark);
    p(b, 10, y(12), PAL.hLit); p(b, 11, y(12), PAL.hDark);
    p(b, 20, y(12), PAL.hMid); p(b, 21, y(12), PAL.hDark);
    // Woven chevron braid links cascading forward-right (rows 17..24)
    for (let yy = 17; yy <= 24; yy++) {
      const bx = 21 + (yy >= 21 ? 1 : 0);
      const odd = (yy & 1) === 1;
      p(b, bx, y(yy), odd ? PAL.hHi : PAL.hLit);
      p(b, bx + 1, y(yy), odd ? PAL.hMid : PAL.hDark);
      p(b, bx + 2, y(yy), odd ? PAL.hDark : PAL.hMid);
    }
    // Cute teal hair tie + tapered tassel tip
    drawScrunchie(b, 22, 24, y(24));
    p(b, 22, y(25), PAL.hLit); p(b, 23, y(25), PAL.hMid); p(b, 24, y(25), PAL.hDark);
    p(b, 23, y(26), PAL.hDark);
    return;
  }

  // Clean general volume shading for styles 0, 1, 2, 3, 4, 5, 6
  const topY = h === 4 ? 6 : h === 2 ? 5 : 4;
  const sheenY = h === 4 ? 8 : h === 2 ? 7 : 7;
  shadeHairVolume(b, bob, { topY, sheenY });

  if (h === 4) {
    // Buzz fade: subtle lighter top, soft tapered dark temples
    hrow(b, y(7), 12, 19, PAL.hLit);
    hrow(b, y(8), 11, 18, PAL.hHi);
    p(b, 13, y(8), PAL.hGlint); p(b, 14, y(8), PAL.hGlint);
    hrow(b, y(10), 10, 21, PAL.hMid);
    hrow(b, y(11), 11, 20, PAL.hDark); // clean crisp hairline
    vcol(b, 9, y(10), y(13), PAL.hDark);
    vcol(b, 22, y(10), y(13), PAL.hDark);
    return;
  }

  // Bangs & style-specific silhouette polish
  if (h === 0) {
    // Tousled: 3 clean parted wispy bangs + lively crown tufts
    p(b, 14, y(3), PAL.hHi); p(b, 15, y(3), PAL.hLit); p(b, 16, y(3), PAL.hMid);
    // Textured bangs over forehead (rows 11..13)
    hrow(b, y(11), 9, 22, PAL.hMid);
    p(b, 10, y(11), PAL.hLit); p(b, 13, y(11), PAL.hDark);
    p(b, 17, y(11), PAL.hDark); p(b, 20, y(11), PAL.hDark);
    p(b, 10, y(12), PAL.hMid); p(b, 11, y(12), PAL.hDark);
    p(b, 14, y(12), PAL.hLit); p(b, 15, y(12), PAL.hMid); p(b, 16, y(12), PAL.hDark);
    p(b, 20, y(12), PAL.hMid); p(b, 21, y(12), PAL.hDark);
    p(b, 15, y(13), PAL.hDark);
  } else if (h === 1) {
    // Long waves: soft parted bangs + glossy S-waves over shoulders
    hrow(b, y(11), 9, 22, PAL.hMid);
    p(b, 11, y(11), PAL.hLit); p(b, 14, y(11), PAL.hDark); p(b, 18, y(11), PAL.hDark);
    p(b, 10, y(12), PAL.hLit); p(b, 11, y(12), PAL.hMid); p(b, 12, y(12), PAL.hDark);
    p(b, 19, y(12), PAL.hLit); p(b, 20, y(12), PAL.hMid); p(b, 21, y(12), PAL.hDark);
    // Glossy wave highlights on long side locks
    p(b, 7, y(18), PAL.hLit); p(b, 6, y(20), PAL.hLit); p(b, 7, y(20), PAL.hHi);
    p(b, 6, y(21), PAL.hHi); p(b, 7, y(21), PAL.hLit); p(b, 6, y(22), PAL.hLit);
    p(b, 7, y(23), PAL.hMid); p(b, 8, y(24), PAL.hDark); p(b, 9, y(22), PAL.hDark);
    p(b, 24, y(20), PAL.hLit); p(b, 25, y(21), PAL.hMid); p(b, 24, y(22), PAL.hLit);
    p(b, 23, y(23), PAL.hMid); p(b, 22, y(24), PAL.hDark); p(b, 25, y(22), PAL.hDark);
  } else if (h === 2) {
    // Short crop: tidy feathery textured fringe showing clean forehead
    hrow(b, y(10), 10, 21, PAL.hMid);
    hrow(b, y(11), 9, 15, PAL.hLit);
    hrow(b, y(11), 16, 21, PAL.hMid);
    p(b, 12, y(11), PAL.hHi); p(b, 14, y(11), PAL.hDark); p(b, 19, y(11), PAL.hDark);
    p(b, 10, y(12), PAL.hMid); p(b, 13, y(12), PAL.hLit); p(b, 17, y(12), PAL.hMid); p(b, 21, y(12), PAL.hDark);
  } else if (h === 3) {
    // Bob: sleek straight bangs + silky curved inward cheek tips
    hrow(b, y(11), 8, 23, PAL.hMid);
    hrow(b, y(11), 10, 14, PAL.hLit);
    p(b, 12, y(11), PAL.hHi); p(b, 15, y(11), PAL.hDark); p(b, 19, y(11), PAL.hDark);
    p(b, 10, y(12), PAL.hMid); p(b, 11, y(12), PAL.hDark);
    p(b, 20, y(12), PAL.hMid); p(b, 21, y(12), PAL.hDark);
    // Smooth curve highlight along rounded bob cheeks
    vcol(b, 7, y(13), y(18), PAL.hLit);
    p(b, 7, y(14), PAL.hHi); p(b, 7, y(15), PAL.hHi);
    p(b, 8, y(19), PAL.hHi); p(b, 9, y(20), PAL.hLit); p(b, 10, y(21), PAL.hDark);
    p(b, 23, y(19), PAL.hMid); p(b, 22, y(20), PAL.hDark); p(b, 21, y(21), PAL.hDark);
  } else if (h === 5) {
    // High ponytail: soft wispy front bangs + bouncy curved tail peeking right
    hrow(b, y(11), 9, 22, PAL.hMid);
    p(b, 11, y(11), PAL.hLit); p(b, 15, y(11), PAL.hDark); p(b, 19, y(11), PAL.hDark);
    p(b, 10, y(12), PAL.hLit); p(b, 11, y(12), PAL.hDark);
    p(b, 20, y(12), PAL.hMid); p(b, 21, y(12), PAL.hDark);
    // Cute scrunchie tucked neatly at upper-right crown + swooping curved tail
    p(b, 23, y(10), PAL.tealHi); p(b, 24, y(10), PAL.teal);
    const tail = [
      [11, 24, 26], [12, 24, 27], [13, 25, 28], [14, 25, 28],
      [15, 26, 29], [16, 26, 29], [17, 26, 28], [18, 25, 28],
      [19, 25, 27], [20, 26, 27], [21, 26, 26],
    ];
    for (const [yy, xl, xr] of tail) {
      for (let x = xl; x <= xr; x++) {
        let c = PAL.hMid;
        if (x === xl) c = yy <= 15 ? PAL.hHi : PAL.hLit;
        else if (x === xr) c = PAL.hDark;
        p(b, x, y(yy), c);
      }
    }
    p(b, 25, y(13), PAL.hGlint); p(b, 26, y(14), PAL.hHi);
  } else if (h === 6) {
    // Top bun: sleek pulled-back hair + plump round swirled crown bun + scrunchie
    hrow(b, y(11), 9, 22, PAL.hMid);
    p(b, 11, y(11), PAL.hLit); p(b, 15, y(11), PAL.hDark); p(b, 19, y(11), PAL.hDark);
    p(b, 10, y(12), PAL.hLit); p(b, 11, y(12), PAL.hDark);
    p(b, 20, y(12), PAL.hMid); p(b, 21, y(12), PAL.hDark);
    // Swirled top bun (rows 2..5)
    hrow(b, y(2), 14, 17, PAL.hLit);
    p(b, 14, y(2), PAL.hHi); p(b, 15, y(2), PAL.hGlint);
    hrow(b, y(3), 12, 19, PAL.hMid);
    hrow(b, y(3), 13, 16, PAL.hHi); p(b, 14, y(3), PAL.hGlint); p(b, 19, y(3), PAL.hDark);
    hrow(b, y(4), 12, 19, PAL.hMid);
    hrow(b, y(4), 12, 14, PAL.hLit); p(b, 16, y(4), PAL.hDark); p(b, 18, y(4), PAL.hDark); p(b, 19, y(4), PAL.hDark);
    drawScrunchie(b, 13, 18, y(5));
  }
}

// ---- Back hair (N) ----
function drawHeadBack(b, yoff = 0) {
  const y = (v) => v + yoff;
  const h = OPTS.hair;

  if (h === 4) {
    // Buzz cut back: tight smooth round skull + tapered fade + cute ears peeking!
    const rows = [
      [6, 13, 18], [7, 10, 21], [8, 9, 22], ...Array.from({ length: 8 }, (_, i) => [9 + i, 9, 22]),
      [17, 10, 21], [18, 11, 20],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    shadeHairVolume(b, yoff, { topY: 6, sheenY: 8 });
    // Tapered fade at nape
    hrow(b, y(16), 10, 21, PAL.hDark);
    hrow(b, y(17), 10, 21, PAL.hDark);
    hrow(b, y(18), 11, 20, PAL.hDeep);
    // Subtle neck skin + cute ears
    hrow(b, y(19), 13, 18, PAL.skShade2);
    p(b, 8, y(15), PAL.skin); p(b, 8, y(16), PAL.skShade);
    p(b, 23, y(15), PAL.skin); p(b, 23, y(16), PAL.skShade);
    return;
  }

  if (h === 2) {
    // Short crop back: clean tapered neckline
    const rows = [
      [5, 13, 18], [6, 10, 21], [7, 9, 22], ...Array.from({ length: 11 }, (_, i) => [8 + i, 8, 23]),
      [19, 10, 21],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    shadeHairVolume(b, yoff, { topY: 5, sheenY: 7 });
    // Clean tapered nape layers
    hrow(b, y(18), 9, 22, PAL.hDark);
    p(b, 11, y(18), PAL.hMid); p(b, 15, y(18), PAL.hMid); p(b, 19, y(18), PAL.hMid);
    hrow(b, y(19), 11, 20, PAL.hDark);
    p(b, 13, y(19), PAL.hDeep); p(b, 18, y(19), PAL.hDeep);
    return;
  }

  if (h === 9) {
    // Regent back: sleek combed-back crown tapering smoothly to a crisp ducktail nape
    const rows = [
      [2, 12, 18], [3, 10, 21], [4, 9, 22], [5, 8, 23],
      ...Array.from({ length: 11 }, (_, i) => [6 + i, 8, 23]),
      [17, 9, 22], [18, 10, 21], [19, 12, 19],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    shadeHairVolume(b, yoff, { topY: 2, sheenY: 5 });
    // Subtle sleek center ducktail taper (single clean seam at lower nape)
    vcol(b, 15, y(11), y(18), PAL.hDark);
    pHair(b, 12, y(11), PAL.hLit); pHair(b, 13, y(13), PAL.hLit); pHair(b, 14, y(15), PAL.hLit);
    pHair(b, 19, y(11), PAL.hDark); pHair(b, 18, y(13), PAL.hDark);
    hrow(b, y(19), 12, 19, PAL.hDark);
    return;
  }

  if (h === 7) {
    // Curly back: full joyful fluffy cloud (organic clusters, zero pinecone grid!)
    const rows = [
      [3, 12, 19], [4, 9, 22], [5, 7, 24], [6, 6, 25],
      ...Array.from({ length: 14 }, (_, i) => [7 + i, 5, 26]),
      [21, 6, 25], [22, 8, 23],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    drawCurlyBackCloud(b, yoff);
    return;
  }

  if (h === 8) {
    // Dreadlocks back: crown + 6 crisp cascading rope locs
    const rows = [
      [4, 12, 19], [5, 10, 21], [6, 8, 23], [7, 7, 24],
      [8, 7, 24], [9, 7, 24], [10, 7, 24], [11, 7, 24], [12, 7, 24],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    shadeHairVolume(b, yoff, { topY: 4, sheenY: 7 });
    drawLocStrand(b, 6, 3, 10, 24, yoff, false, 0);
    drawLocStrand(b, 9, 3, 9, 27, yoff, true, 1);
    drawLocStrand(b, 12, 3, 10, 25, yoff, false, 2);
    drawLocStrand(b, 15, 3, 9, 27, yoff, true, 0);
    drawLocStrand(b, 18, 3, 10, 26, yoff, false, 1);
    drawLocStrand(b, 21, 3, 10, 24, yoff, true, 2);
    drawLocStrand(b, 24, 2, 12, 22, yoff, true, 0);
    return;
  }

  if (h === 10) {
    // Spiky back: crisp crown spikes + layered tapered nape
    const rows = [
      [2, 13, 14], [2, 18, 19],
      [3, 10, 11], [3, 13, 16], [3, 17, 20],
      [4, 9, 22], [5, 7, 24], ...Array.from({ length: 13 }, (_, i) => [6 + i, 7, 24]),
      [19, 9, 22], [20, 11, 20],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    shadeHairVolume(b, yoff, { topY: 3, sheenY: 6 });
    p(b, 13, y(2), PAL.hGlint); p(b, 18, y(2), PAL.hLit);
    p(b, 10, y(3), PAL.hHi); p(b, 15, y(3), PAL.hGlint);
    vcol(b, 11, y(14), y(19), PAL.hDark);
    vcol(b, 16, y(13), y(19), PAL.hDark);
    vcol(b, 20, y(14), y(19), PAL.hDark);
    hrow(b, y(20), 11, 20, PAL.hDark);
    return;
  }

  if (h === 11) {
    // Side part back: neat gentleman's tapered back
    const rows = [
      [4, 11, 19], [5, 9, 22], [6, 8, 23], ...Array.from({ length: 12 }, (_, i) => [7 + i, 8, 23]),
      [19, 10, 21],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    shadeHairVolume(b, yoff, { topY: 4, sheenY: 6 });
    hrow(b, y(18), 9, 22, PAL.hDark);
    hrow(b, y(19), 10, 21, PAL.hDeep);
    p(b, 11, y(17), PAL.hLit); p(b, 15, y(17), PAL.hMid);
    return;
  }

  if (h === 12) {
    // Twin tails back: center part + teal scrunchies + symmetric swinging pigtails
    const rows = [
      [5, 12, 19], [6, 10, 21], [7, 8, 23], ...Array.from({ length: 10 }, (_, i) => [8 + i, 8, 23]),
      [18, 9, 22], [19, 11, 20],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    shadeHairVolume(b, yoff, { topY: 5, sheenY: 7 });
    vcol(b, 15, y(6), y(18), PAL.hDark);
    hrow(b, y(18), 10, 21, PAL.hDark);
    hrow(b, y(19), 11, 20, PAL.hDark);
    drawScrunchie(b, 6, 7, y(10));
    drawScrunchie(b, 24, 25, y(10));
    const tailL = [
      [11, 4, 6], [12, 3, 6], [13, 3, 6], [14, 2, 6],
      [15, 2, 6], [16, 2, 6], [17, 3, 6], [18, 3, 6],
      [19, 3, 5], [20, 4, 5], [21, 4, 4],
    ];
    for (const [yy, xl, xr] of tailL) {
      for (let x = xl; x <= xr; x++) {
        p(b, x, y(yy), x === xl ? (yy <= 15 ? PAL.hHi : PAL.hLit) : (x === xr ? PAL.hDark : PAL.hMid));
      }
    }
    const tailR = [
      [11, 25, 27], [12, 25, 28], [13, 25, 28], [14, 25, 29],
      [15, 25, 29], [16, 25, 29], [17, 25, 28], [18, 25, 28],
      [19, 26, 28], [20, 26, 27], [21, 27, 27],
    ];
    for (const [yy, xl, xr] of tailR) {
      for (let x = xl; x <= xr; x++) {
        p(b, x, y(yy), x === xl ? PAL.hLit : (x === xr ? PAL.hDark : PAL.hMid));
      }
    }
    return;
  }

  if (h === 13) {
    // Pixie back: feathered crown tapering snugly into cute short nape
    const rows = [
      [4, 12, 19], [5, 10, 21], [6, 8, 23], ...Array.from({ length: 11 }, (_, i) => [7 + i, 8, 23]),
      [18, 9, 22], [19, 12, 19],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    shadeHairVolume(b, yoff, { topY: 4, sheenY: 6 });
    p(b, 10, y(17), PAL.hLit); p(b, 14, y(17), PAL.hDark); p(b, 19, y(17), PAL.hDark);
    hrow(b, y(18), 10, 21, PAL.hDark);
    hrow(b, y(19), 12, 19, PAL.hDeep);
    p(b, 7, y(15), PAL.skin); p(b, 24, y(15), PAL.skShade);
    return;
  }

  if (h === 14) {
    // Side braid back: smooth crown + thick braided plait curving right
    const rows = [
      [4, 12, 19], [5, 10, 21], [6, 8, 23], [7, 7, 24],
      ...Array.from({ length: 11 }, (_, i) => [8 + i, 7, 24]),
      [19, 9, 22],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    shadeHairVolume(b, yoff, { topY: 4, sheenY: 7 });
    hrow(b, y(19), 9, 22, PAL.hDark);
    for (let yy = 16; yy <= 25; yy++) {
      const bx = 18 + (yy >= 20 ? 1 : 0);
      const odd = (yy & 1) === 1;
      p(b, bx, y(yy), odd ? PAL.hHi : PAL.hLit);
      p(b, bx + 1, y(yy), odd ? PAL.hMid : PAL.hDark);
      p(b, bx + 2, y(yy), odd ? PAL.hDark : PAL.hMid);
    }
    drawScrunchie(b, 19, 21, y(25));
    p(b, 19, y(26), PAL.hLit); p(b, 20, y(26), PAL.hMid); p(b, 21, y(26), PAL.hDark);
    p(b, 20, y(27), PAL.hDark);
    return;
  }

  if (h === 5) {
    // High ponytail back: sleek pulled-up back + scrunchie + lush cascading tail
    const rows = [
      [5, 12, 19], [6, 10, 21], [7, 8, 23], ...Array.from({ length: 10 }, (_, i) => [8 + i, 8, 23]),
      [18, 9, 22], [19, 11, 20],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    shadeHairVolume(b, yoff, { topY: 5, sheenY: 7 });
    // Pulled-up back nape shadow
    hrow(b, y(18), 10, 21, PAL.hDark);
    hrow(b, y(19), 11, 20, PAL.hDark);
    // Scrunchie + cascading center ponytail
    drawScrunchie(b, 13, 18, y(11));
    const tail = [
      [12, 13, 18], [13, 12, 19], [14, 12, 19], [15, 12, 19],
      [16, 12, 19], [17, 13, 19], [18, 13, 19], [19, 13, 18],
      [20, 14, 18], [21, 14, 18], [22, 14, 18], [23, 15, 18],
      [24, 15, 17], [25, 16, 17],
    ];
    for (const [yy, xl, xr] of tail) {
      for (let x = xl; x <= xr; x++) {
        let c = PAL.hMid;
        if (x <= xl + 1) c = yy <= 17 ? PAL.hHi : PAL.hLit;
        else if (x === xr) c = PAL.hDark;
        p(b, x, y(yy), c);
      }
    }
    p(b, 13, y(14), PAL.hGlint); p(b, 14, y(14), PAL.hGlint);
    p(b, 15, y(17), PAL.hDark); p(b, 16, y(20), PAL.hDark);
    return;
  }

  if (h === 6) {
    // Top bun back: sleek up-do + plump bun at crown + scrunchie
    const rows = [
      [5, 12, 19], [6, 10, 21], [7, 8, 23], ...Array.from({ length: 10 }, (_, i) => [8 + i, 8, 23]),
      [18, 9, 22], [19, 11, 20],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    shadeHairVolume(b, yoff, { topY: 5, sheenY: 7 });
    hrow(b, y(18), 10, 21, PAL.hDark);
    hrow(b, y(19), 11, 20, PAL.hDark);
    // Bun on crown
    hrow(b, y(2), 14, 17, PAL.hLit);
    p(b, 14, y(2), PAL.hHi); p(b, 15, y(2), PAL.hGlint);
    hrow(b, y(3), 12, 19, PAL.hMid);
    hrow(b, y(3), 13, 16, PAL.hHi); p(b, 14, y(3), PAL.hGlint); p(b, 19, y(3), PAL.hDark);
    hrow(b, y(4), 12, 19, PAL.hMid);
    hrow(b, y(4), 12, 14, PAL.hLit); p(b, 16, y(4), PAL.hDark); p(b, 18, y(4), PAL.hDark); p(b, 19, y(4), PAL.hDark);
    drawScrunchie(b, 13, 18, y(5));
    return;
  }

  // Tousled (0), Long waves (1), Bob (3)
  const rows = [
    [4, 13, 18], [5, 10, 21], [6, 9, 22], [7, 8, 23],
    ...Array.from({ length: 12 }, (_, i) => [8 + i, 7, 24]),
  ];
  if (h === 0) {
    rows.push([3, 14, 16], [20, 8, 11], [20, 13, 18], [20, 20, 23]);
  } else if (h === 1) {
    rows.push(
      [20, 6, 25], [21, 6, 25], [22, 6, 25], [23, 7, 24],
      [24, 7, 24], [25, 8, 23], [26, 9, 22], [27, 10, 21]
    );
  } else if (h === 3) {
    rows.push(
      [11, 6, 25], [12, 6, 25], [13, 6, 25], [14, 6, 25],
      [15, 6, 25], [16, 6, 25], [17, 6, 25], [18, 6, 25],
      [19, 6, 25], [20, 7, 24], [21, 8, 23]
    );
  }
  for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
  shadeHairVolume(b, yoff, { topY: 4, sheenY: 7 });

  if (h === 0) {
    // Clean layered tousled locks with soft tapered tips (no flat helmet hem!)
    vcol(b, 11, y(14), y(19), PAL.hDark);
    vcol(b, 16, y(13), y(19), PAL.hDark);
    vcol(b, 20, y(14), y(19), PAL.hDark);
    p(b, 10, y(15), PAL.hLit); p(b, 15, y(15), PAL.hLit); p(b, 19, y(15), PAL.hLit);
    p(b, 9, y(20), PAL.hDark); p(b, 14, y(20), PAL.hMid); p(b, 15, y(20), PAL.hDark); p(b, 21, y(20), PAL.hDark);
  } else if (h === 1) {
    // Silky flowing wavy curtain down the back (broad glossy horizontal wave bands, zero zigzag noise!)
    hrow(b, y(16), 8, 21, PAL.hLit);
    hrow(b, y(16), 10, 16, PAL.hHi);
    hrow(b, y(21), 8, 22, PAL.hLit);
    hrow(b, y(21), 10, 15, PAL.hHi);
    p(b, 12, y(21), PAL.hGlint); p(b, 13, y(21), PAL.hGlint);
    // Clean subtle vertical flow channels separating 3 flowing waves
    vcol(b, 12, y(17), y(26), PAL.hDark);
    vcol(b, 19, y(17), y(26), PAL.hDark);
    pHair(b, 11, y(23), PAL.hLit); pHair(b, 16, y(23), PAL.hLit);
    hrow(b, y(26), 9, 22, PAL.hDark);
    hrow(b, y(27), 10, 21, PAL.hDark);
  } else if (h === 3) {
    // Silky smooth bob with gentle lower sheen & rounded inward hem
    hrow(b, y(16), 9, 20, PAL.hLit);
    hrow(b, y(16), 11, 15, PAL.hHi);
    hrow(b, y(20), 8, 23, PAL.hDark);
    hrow(b, y(21), 8, 23, PAL.hDark);
    p(b, 9, y(20), PAL.hMid); p(b, 14, y(20), PAL.hMid); p(b, 19, y(20), PAL.hMid);
  }
}

// ---- Front face & head ----
function drawEyesFront(b, bob, expr) {
  const y = (v) => v + bob;
  const fem = isFem();

  const drawOpenEye = (ex, isLeft) => {
    const e = OPTS.eyes;
    if (fem) {
      if (e === 4) {
        // Surprised: wide tall round eyes with bright double catchlight
        hrow(b, y(13), ex + 1, ex + 2, PAL.eyeDark);
        p(b, ex, y(14), PAL.eyeDark); p(b, ex + 1, y(14), PAL.glint); p(b, ex + 2, y(14), PAL.irisDark); p(b, ex + 3, y(14), PAL.eyeDark);
        p(b, ex, y(15), PAL.eyeDark); p(b, ex + 1, y(15), PAL.irisHi); p(b, ex + 2, y(15), PAL.glint); p(b, ex + 3, y(15), PAL.eyeDark);
        p(b, ex + 1, y(16), PAL.irisHi); p(b, ex + 2, y(16), PAL.iris);
        p(b, ex + 1, y(12), PAL.hDark); p(b, ex + 2, y(12), PAL.hDark);
      } else if (e === 5) {
        // Determined: angled focused brows dipping sharply inward + crisp gaze
        const outer = isLeft ? ex : ex + 3;
        const inner = isLeft ? ex + 3 : ex;
        p(b, outer, y(13), PAL.hDark);
        p(b, isLeft ? ex + 1 : ex + 2, y(13), PAL.eyeDark);
        p(b, isLeft ? ex + 2 : ex + 1, y(14), PAL.eyeDark);
        p(b, inner, y(14), PAL.eyeDark);
        p(b, outer, y(14), PAL.eyeDark);
        p(b, ex, y(15), PAL.skin); p(b, ex + 3, y(15), PAL.skin);
        p(b, ex + 1, y(15), PAL.glint); p(b, ex + 2, y(15), PAL.irisDark);
        p(b, ex + 1, y(16), PAL.irisHi); p(b, ex + 2, y(16), PAL.iris);
      } else if (e === 6) {
        // Starry: dazzling glossy eyes with big bright cross sparkle
        hrow(b, y(13), ex, ex + 3, PAL.eyeDark);
        p(b, isLeft ? ex - 1 : ex + 4, y(13), PAL.eyeDark);
        p(b, ex, y(14), PAL.eyeDark); p(b, ex + 1, y(14), PAL.glint); p(b, ex + 2, y(14), PAL.glint); p(b, ex + 3, y(14), PAL.eyeDark);
        p(b, ex, y(15), PAL.eyeDark); p(b, ex + 1, y(15), PAL.irisHi); p(b, ex + 2, y(15), PAL.irisHi); p(b, ex + 3, y(15), PAL.eyeDark);
        p(b, ex + 1, y(16), PAL.glint); p(b, ex + 2, y(16), PAL.iris);
      } else if (e === 7) {
        // Smug: half-lidded confident gaze with cheeky raised outer brow
        const outer = isLeft ? ex : ex + 3;
        p(b, outer, y(13), PAL.hDark);
        hrow(b, y(14), ex, ex + 3, PAL.eyeDark);
        p(b, isLeft ? ex - 1 : ex + 4, y(14), PAL.eyeDark);
        p(b, ex, y(15), PAL.eyeDark); p(b, ex + 1, y(15), PAL.irisDark); p(b, ex + 2, y(15), PAL.glint); p(b, ex + 3, y(15), PAL.eyeDark);
        p(b, ex + 1, y(16), PAL.irisHi); p(b, ex + 2, y(16), PAL.irisDark);
      } else if (e === 8) {
        // Shy: sweet side-glancing gaze shifted softly toward outer side
        hrow(b, y(13), ex, ex + 3, PAL.eyeDark);
        p(b, ex, y(14), PAL.skin); p(b, ex + 3, y(14), PAL.skin);
        const gx = isLeft ? ex : ex + 1;
        p(b, gx, y(14), PAL.eyeDark); p(b, gx + 1, y(14), PAL.glint); p(b, gx + 2, y(14), PAL.irisDark);
        p(b, gx, y(15), PAL.eyeDark); p(b, gx + 1, y(15), PAL.irisHi); p(b, gx + 2, y(15), PAL.iris);
        p(b, gx + 1, y(16), PAL.glint); p(b, ex + 2, y(16), PAL.iris);
      } else if (e === 1) {
        hrow(b, y(14), ex, ex + 3, PAL.eyeDark);
        p(b, isLeft ? ex - 1 : ex + 4, y(14), PAL.eyeDark);
        p(b, ex, y(15), PAL.eyeDark); p(b, ex + 1, y(15), PAL.glint);
        p(b, ex + 2, y(15), PAL.irisDark); p(b, ex + 3, y(15), PAL.eyeDark);
        p(b, ex + 1, y(16), PAL.irisHi); p(b, ex + 2, y(16), PAL.iris);
      } else {
        hrow(b, y(13), ex, ex + 3, PAL.eyeDark);
        p(b, isLeft ? ex - 1 : ex + 4, y(13), PAL.eyeDark); // winged outer eyelash!
        p(b, ex, y(14), PAL.eyeDark); p(b, ex + 1, y(14), PAL.glint);
        p(b, ex + 2, y(14), PAL.irisDark); p(b, ex + 3, y(14), PAL.eyeDark);
        p(b, ex, y(15), PAL.eyeDark); p(b, ex + 1, y(15), PAL.irisHi);
        p(b, ex + 2, y(15), PAL.iris); p(b, ex + 3, y(15), PAL.eyeDark);
        p(b, ex + 1, y(16), PAL.irisHi); p(b, ex + 2, y(16), PAL.irisDark);
      }
    } else {
      // Handsome soulful masculine 3x3 eyes (compact, warm pupil, zero staring robot box!)
      const mx = isLeft ? ex + 1 : ex;
      if (e === 4) {
        // Surprised: tall wide-open alert eyes with bright double catchlight
        hrow(b, y(13), mx, mx + 2, PAL.eyeDark);
        p(b, mx, y(14), PAL.glint); p(b, mx + 1, y(14), PAL.glint); p(b, mx + 2, y(14), PAL.eyeDark);
        p(b, mx, y(15), PAL.glint); p(b, mx + 1, y(15), PAL.irisDark); p(b, mx + 2, y(15), PAL.eyeDark);
        p(b, mx, y(16), PAL.irisHi); p(b, mx + 1, y(16), PAL.iris); p(b, mx + 2, y(16), PAL.irisDark);
      } else if (e === 5) {
        // Determined: angled brow dipping toward center
        p(b, isLeft ? mx : mx + 2, y(13), PAL.hDeep);
        p(b, mx + 1, y(13), PAL.hDark);
        p(b, isLeft ? mx + 2 : mx, y(14), PAL.hDeep);
        hrow(b, y(14), isLeft ? mx : mx + 1, isLeft ? mx + 1 : mx + 2, PAL.eyeDark);
        p(b, mx, y(15), PAL.glint); p(b, mx + 1, y(15), PAL.irisDark); p(b, mx + 2, y(15), PAL.eyeDark);
        p(b, mx, y(16), PAL.iris); p(b, mx + 1, y(16), PAL.irisHi); p(b, mx + 2, y(16), PAL.irisDark);
      } else if (e === 6) {
        // Starry: bright double-glint sparkling eyes
        hrow(b, y(14), mx, mx + 2, PAL.eyeDark);
        p(b, mx, y(15), PAL.glint); p(b, mx + 1, y(15), PAL.glint); p(b, mx + 2, y(15), PAL.eyeDark);
        p(b, mx, y(16), PAL.irisHi); p(b, mx + 1, y(16), PAL.glint); p(b, mx + 2, y(16), PAL.iris);
      } else if (e === 7) {
        // Smug: flat heavy half-lids with cheeky asymmetric raised brow
        if (!isLeft) hrow(b, y(13), mx + 1, mx + 2, PAL.hDeep);
        else hrow(b, y(13), mx, mx + 2, PAL.hDark);
        hrow(b, y(15), mx, mx + 2, PAL.eyeDark);
        p(b, mx, y(16), PAL.irisDark); p(b, mx + 1, y(16), PAL.glint); p(b, mx + 2, y(16), PAL.iris);
      } else if (e === 8) {
        // Shy: soft side-glancing eyes
        hrow(b, y(14), mx, mx + 2, PAL.eyeDark);
        const sx = isLeft ? mx : mx + 1;
        p(b, sx, y(15), PAL.irisDark); p(b, sx + 1, y(15), PAL.glint);
        p(b, mx + (isLeft ? 2 : 0), y(15), PAL.skin);
        p(b, mx, y(16), PAL.iris); p(b, mx + 1, y(16), PAL.irisHi); p(b, mx + 2, y(16), PAL.irisDark);
      } else if (e === 1) {
        hrow(b, y(15), mx, mx + 2, PAL.eyeDark);
        p(b, mx, y(16), PAL.glint); p(b, mx + 1, y(16), PAL.irisDark); p(b, mx + 2, y(16), PAL.iris);
      } else {
        hrow(b, y(14), mx, mx + 2, PAL.eyeDark);
        p(b, mx, y(15), PAL.glint); p(b, mx + 1, y(15), PAL.irisDark); p(b, mx + 2, y(15), PAL.eyeDark);
        p(b, mx, y(16), PAL.iris); p(b, mx + 1, y(16), PAL.irisHi); p(b, mx + 2, y(16), PAL.irisDark);
      }
    }
  };

  const drawArc = (ex, isLeft) => {
    const ay = fem ? 14 : 15;
    p(b, ex + 1, y(ay), PAL.eyeDark); p(b, ex + 2, y(ay), PAL.eyeDark);
    p(b, ex, y(ay + 1), PAL.eyeDark); p(b, ex + 3, y(ay + 1), PAL.eyeDark);
    if (fem) p(b, isLeft ? ex - 1 : ex + 4, y(ay), PAL.eyeDark);
  };

  if (expr === "closed") {
    hrow(b, y(15), 10, 13, PAL.eyeDark);
    hrow(b, y(15), 18, 21, PAL.eyeDark);
    return;
  }
  if (OPTS.eyes === 2) {
    drawOpenEye(10, true);
    drawArc(18, false);
  } else if (OPTS.eyes === 3) {
    drawArc(10, true);
    drawArc(18, false);
  } else {
    drawOpenEye(10, true);
    drawOpenEye(18, false);
  }
}

function drawHeadFront(b, bob = 0, expr) {
  const y = (v) => v + bob;
  const fem = isFem();

  // 1. Hair base silhouette
  drawHairFrontBase(b, bob);

  // 2. Cute ears for short/buzz/tied hair styles
  if (OPTS.hair === 4 || OPTS.hair === 2 || OPTS.hair === 9 || OPTS.hair === 10 || OPTS.hair === 11 || OPTS.hair === 13) {
    p(b, 8, y(15), PAL.skin); p(b, 8, y(16), PAL.skShade);
    p(b, 23, y(15), PAL.skin); p(b, 23, y(16), PAL.skShade);
  }

  // 3. Gender-distinct face shape
  const faceRows = fem
    ? [
        [11, 12, 19], [12, 10, 21], [13, 9, 22], [14, 9, 22],
        [15, 9, 22], [16, 9, 22], [17, 10, 21], [18, 11, 20], [19, 13, 18],
      ]
    : [
        [11, 11, 20], [12, 10, 21], [13, 9, 22], [14, 9, 22],
        [15, 9, 22], [16, 9, 22], [17, 9, 22], [18, 10, 21], [19, 11, 20],
      ];
  for (const [yy, x0, x1] of faceRows) hrow(b, y(yy), x0, x1, PAL.skin);

  // Directional face shading (top-left light)
  hrow(b, y(12), 13, 17, PAL.skinLit);
  hrow(b, y(13), 14, 17, PAL.skinLit);
  hrow(b, y(15), 14, 16, PAL.skinLit);
  vcol(b, 9, y(14), y(16), PAL.skinLit);
  vcol(b, 22, y(13), y(17), PAL.skShade2);
  if (fem) {
    hrow(b, y(18), 11, 20, PAL.skShade2);
    hrow(b, y(19), 13, 18, PAL.skShade);
    p(b, 14, y(18), PAL.skin); p(b, 15, y(18), PAL.skin); p(b, 16, y(18), PAL.skin); p(b, 17, y(18), PAL.skin);
  } else {
    // Stronger clean chin/jaw shading
    p(b, 9, y(17), PAL.skShade2); p(b, 22, y(17), PAL.skShade);
    p(b, 10, y(18), PAL.skShade2); p(b, 21, y(18), PAL.skShade);
    hrow(b, y(19), 11, 20, PAL.skShade2);
    p(b, 11, y(19), PAL.skShade); p(b, 20, y(19), PAL.skShade);
  }

  // 4. Eyes + brows + cheeks + mouth
  drawEyesFront(b, bob, expr);

  if (fem) {
    // Cute rosy cheek blush + dainty rose mouth
    hrow(b, y(17), 10, 11, PAL.blush);
    hrow(b, y(17), 20, 21, PAL.blush);
    p(b, 15, y(18), PAL.mouth);
    p(b, 16, y(18), PAL.blush);
  } else {
    // Confident friendly eyebrows clearly visible at y=13 right above the 3x3 eyes!
    // Surprised (4), Determined (5), and Smug (7) draw their own custom brow positions.
    if (OPTS.eyes !== 4 && OPTS.eyes !== 5 && OPTS.eyes !== 7) {
      hrow(b, y(13), 11, 13, PAL.hDark);
      hrow(b, y(13), 18, 20, PAL.hDark);
      p(b, 12, y(13), PAL.hDeep); p(b, 19, y(13), PAL.hDeep);
    }
    hrow(b, y(18), 15, 16, PAL.mouth);
  }

  // 5. Hair shading, bangs & style accents on top of forehead
  drawHairFrontDetails(b, bob);
}

// ---- Side head (E facing RIGHT; W is exact mirror) — CUTE COMPACT CHIBI PROFILE! ----
function drawHairSideBase(b, yoff) {
  const y = (v) => v + yoff;
  const h = OPTS.hair;

  if (h === 4) {
    // Buzz cut side: snug rounded cranium
    const rows = [
      [6, 11, 18], [7, 9, 20], [8, 8, 21], [9, 7, 22],
      [10, 7, 22], [11, 7, 16], [12, 7, 15], [13, 7, 14],
      [14, 7, 13], [15, 7, 12], [16, 8, 12], [17, 9, 12],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 2) {
    // Short crop side: clean tidy silhouette
    const rows = [
      [5, 11, 18], [6, 9, 20], [7, 8, 21], [8, 7, 22],
      [9, 7, 22], [10, 7, 22], [11, 7, 22],
      [12, 7, 15], [13, 7, 14], [14, 7, 13], [15, 7, 13],
      [16, 7, 12], [17, 8, 12], [18, 9, 12],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 9) {
    // Regent side: iconic sleek pompadour crest sweeping up and forward!
    const rows = [
      [2, 14, 21], [3, 11, 23], [4, 9, 24], [5, 8, 24],
      [6, 7, 23], [7, 7, 22], [8, 7, 22], [9, 7, 21],
      [10, 7, 19], [11, 7, 16], [12, 7, 14], [13, 7, 13],
      [14, 7, 13], [15, 7, 12], [16, 8, 12], [17, 9, 12], [18, 10, 12],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 7) {
    // Curly side: full soft cloud framing back & top of head
    const rows = [
      [3, 10, 19], [4, 8, 21], [5, 6, 22], [6, 5, 22],
      [7, 4, 22], [8, 4, 22], [9, 3, 22], [10, 3, 22],
      [11, 3, 17], [12, 3, 15], [13, 3, 14], [14, 3, 14],
      [15, 3, 14], [16, 3, 14], [17, 4, 13], [18, 4, 13],
      [19, 5, 12], [20, 6, 11], [21, 7, 11],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 8) {
    // Dreadlocks side: crown + sweeping rear locs
    const rows = [
      [4, 10, 18], [5, 8, 20], [6, 7, 21], [7, 6, 22],
      [8, 6, 22], [9, 6, 22], [10, 6, 22], [11, 6, 18],
      [12, 6, 15], [13, 6, 14],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 10) {
    // Spiky side: energetic back-to-front crown spikes
    const rows = [
      [2, 11, 13], [2, 16, 18],
      [3, 9, 14], [3, 15, 20],
      [4, 7, 22], [5, 6, 22], [6, 5, 22], [7, 5, 22],
      [8, 6, 22], [9, 6, 22], [10, 6, 22], [11, 7, 17],
      [12, 7, 15], [13, 7, 14], [14, 7, 13], [15, 7, 13],
      [16, 8, 12], [17, 9, 12],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 11) {
    // Side part side: crisp classic tapered profile with slight front lift
    const rows = [
      [4, 11, 19], [5, 9, 21], [6, 7, 22], [7, 7, 22],
      [8, 7, 22], [9, 7, 22], [10, 7, 21], [11, 7, 17],
      [12, 7, 15], [13, 7, 14], [14, 7, 13], [15, 7, 13],
      [16, 7, 12], [17, 8, 12], [18, 9, 12],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 12 || h === 13) {
    // Twin tails (12) pulled-back crown / Pixie cut (13) sleek feathered side
    const rows = h === 13
      ? [
          [4, 11, 18], [5, 9, 20], [6, 7, 21], [7, 7, 22],
          [8, 7, 22], [9, 7, 22], [10, 7, 22], [11, 7, 18],
          [12, 7, 15], [13, 7, 14], [14, 7, 13], [15, 7, 12],
          [16, 8, 12], [17, 9, 12],
        ]
      : [
          [5, 11, 18], [6, 9, 20], [7, 7, 21], [8, 7, 22],
          [9, 7, 22], [10, 7, 22], [11, 7, 17], [12, 7, 15],
          [13, 7, 14], [14, 7, 13], [15, 7, 13], [16, 7, 13],
          [17, 8, 12], [18, 9, 12],
        ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 14) {
    // Side braid side: soft full head + sweeping plait hanging behind shoulder
    const rows = [
      [4, 11, 18], [5, 9, 20], [6, 7, 21], [7, 7, 22],
      [8, 6, 22], [9, 6, 22], [10, 6, 22], [11, 6, 17],
      [12, 6, 15], [13, 6, 14], [14, 6, 14], [15, 6, 14],
      [16, 6, 13], [17, 7, 13], [18, 7, 12],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  if (h === 5 || h === 6) {
    // Pulled-back crown for High ponytail & Top bun
    const rows = [
      [5, 11, 18], [6, 9, 20], [7, 7, 21], [8, 7, 22],
      [9, 7, 22], [10, 7, 22], [11, 7, 17], [12, 7, 15],
      [13, 7, 14], [14, 7, 13], [15, 7, 13], [16, 7, 13],
      [17, 8, 12], [18, 9, 12],
    ];
    for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
    return;
  }

  // Tousled (0), Long waves (1), Bob (3)
  const rows = [
    [4, 11, 18], [5, 9, 20], [6, 8, 21], [7, 7, 22], [8, 6, 22],
    [9, 6, 22], [10, 6, 22], [11, 6, 18], [12, 6, 16], [13, 6, 15],
    [14, 6, 14], [15, 6, 14], [16, 6, 14], [17, 6, 14],
    [18, 6, 13], [19, 7, 12],
  ];
  if (h === 0) {
    rows.push([3, 12, 16], [20, 8, 11]);
  } else if (h === 1) {
    rows.push(
      [20, 6, 12], [21, 5, 12], [22, 5, 12], [23, 5, 12],
      [24, 6, 12], [25, 6, 11], [26, 7, 11], [27, 8, 10]
    );
  } else if (h === 3) {
    rows.push(
      [11, 5, 18], [12, 5, 16], [13, 5, 15], [14, 5, 15],
      [15, 5, 15], [16, 5, 15], [17, 5, 15], [18, 5, 15],
      [19, 5, 14], [20, 6, 14], [21, 7, 13]
    );
  }
  for (const [yy, x0, x1] of rows) hrow(b, y(yy), x0, x1, PAL.hMid);
}

function drawHeadSide(b, yoff = 0, expr) {
  const y = (v) => v + yoff;
  const fem = isFem();
  const h = OPTS.hair;

  // 1. Hair base silhouette (kept strictly clear of the front face!)
  drawHairSideBase(b, yoff);

  // 2. Super-cute rounded chibi side-profile face (NO sharp beak/pointy nose!)
  // Smooth forehead at x=21 curves gently into a soft 2-row chibi cheek at x=22 (rows 15..16)
  // and tucks cleanly back at chin (zero 1px Pinocchio spike!).
  const faceRows = fem
    ? [
        [11, 16, 20], [12, 15, 21], [13, 14, 21], [14, 14, 21],
        [15, 14, 22], [16, 14, 22], // soft rounded cute chibi cheek & button nose curve!
        [17, 15, 21], [18, 16, 20], [19, 17, 19],
      ]
    : [
        [11, 16, 20], [12, 15, 21], [13, 14, 21], [14, 14, 21],
        [15, 14, 22], [16, 14, 22], // clean cute rounded chibi cheek!
        [17, 14, 21], [18, 15, 21], [19, 16, 20],
      ];
  for (const [yy, x0, x1] of faceRows) hrow(b, y(yy), x0, x1, PAL.skin);

  // Clean skin modeling
  hrow(b, y(12), 17, 20, PAL.skinLit);
  p(b, 21, y(13), PAL.skinLit);
  p(b, 21, y(14), PAL.skinLit);
  p(b, 22, y(15), PAL.skinLit); // soft round nose/cheek catchlight
  p(b, 22, y(16), PAL.skin);
  vcol(b, 14, y(13), y(16), PAL.skShade2);
  if (fem) {
    hrow(b, y(18), 16, 20, PAL.skShade2);
    hrow(b, y(19), 17, 19, PAL.skShade);
  } else {
    hrow(b, y(18), 15, 21, PAL.skShade2);
    p(b, 15, y(18), PAL.skShade);
    hrow(b, y(19), 16, 20, PAL.skShade);
  }

  // Cute tiny ear peek for short/buzz/tied hair
  if (h === 2 || h === 4 || h === 5 || h === 6 || h === 9 || h === 10 || h === 11 || h === 12 || h === 13) {
    p(b, 13, y(15), PAL.skin); p(b, 14, y(15), PAL.skinLit);
    p(b, 13, y(16), PAL.skShade2); p(b, 14, y(16), PAL.skShade);
  }

  // 3. Cute expressive side-profile eye (inset cleanly at x=18..20 inside the x=21..22 cheek!)
  if (expr === "closed") {
    hrow(b, y(15), 18, 20, PAL.eyeDark);
  } else if (OPTS.eyes === 3) {
    const ay = fem ? 14 : 15;
    p(b, 18, y(ay), PAL.eyeDark); p(b, 19, y(ay), PAL.eyeDark);
    p(b, 17, y(ay + 1), PAL.eyeDark); p(b, 20, y(ay + 1), PAL.eyeDark);
    if (fem) p(b, 17, y(ay), PAL.eyeDark);
  } else if (fem) {
    // Sparkling feminine side eye with soulful dark pupil + cute outer lash flick
    if (OPTS.eyes === 4) {
      hrow(b, y(12), 18, 20, PAL.hDark);
      hrow(b, y(13), 18, 20, PAL.eyeDark);
      p(b, 18, y(14), PAL.eyeDark); p(b, 19, y(14), PAL.glint); p(b, 20, y(14), PAL.irisDark);
      p(b, 18, y(15), PAL.eyeDark); p(b, 19, y(15), PAL.irisHi); p(b, 20, y(15), PAL.glint);
      p(b, 19, y(16), PAL.irisHi); p(b, 20, y(16), PAL.iris);
    } else if (OPTS.eyes === 5) {
      p(b, 17, y(12), PAL.hDark); p(b, 18, y(13), PAL.hDark); p(b, 19, y(13), PAL.eyeDark); p(b, 20, y(13), PAL.eyeDark);
      hrow(b, y(14), 18, 20, PAL.eyeDark);
      p(b, 18, y(15), PAL.eyeDark); p(b, 19, y(15), PAL.irisDark); p(b, 20, y(15), PAL.glint);
      p(b, 19, y(16), PAL.irisHi); p(b, 20, y(16), PAL.iris);
    } else if (OPTS.eyes === 6) {
      hrow(b, y(13), 18, 20, PAL.eyeDark); p(b, 17, y(13), PAL.eyeDark);
      p(b, 18, y(14), PAL.eyeDark); p(b, 19, y(14), PAL.glint); p(b, 20, y(14), PAL.glint);
      p(b, 18, y(15), PAL.eyeDark); p(b, 19, y(15), PAL.irisHi); p(b, 20, y(15), PAL.iris);
      p(b, 19, y(16), PAL.glint); p(b, 20, y(16), PAL.irisDark);
    } else if (OPTS.eyes === 7) {
      p(b, 17, y(13), PAL.hDark);
      hrow(b, y(14), 17, 20, PAL.eyeDark);
      p(b, 18, y(15), PAL.eyeDark); p(b, 19, y(15), PAL.irisDark); p(b, 20, y(15), PAL.glint);
      p(b, 19, y(16), PAL.irisHi); p(b, 20, y(16), PAL.irisDark);
    } else if (OPTS.eyes === 8) {
      hrow(b, y(13), 18, 20, PAL.eyeDark); p(b, 17, y(13), PAL.eyeDark);
      p(b, 18, y(14), PAL.eyeDark); p(b, 19, y(14), PAL.glint); p(b, 20, y(14), PAL.skin);
      p(b, 18, y(15), PAL.irisHi); p(b, 19, y(15), PAL.iris); p(b, 20, y(15), PAL.irisDark);
      p(b, 19, y(16), PAL.glint);
    } else if (OPTS.eyes === 1) {
      hrow(b, y(14), 17, 20, PAL.eyeDark);
      p(b, 18, y(15), PAL.eyeDark); p(b, 19, y(15), PAL.irisDark); p(b, 20, y(15), PAL.glint);
      p(b, 19, y(16), PAL.irisHi); p(b, 20, y(16), PAL.iris);
    } else {
      hrow(b, y(13), 18, 20, PAL.eyeDark);
      p(b, 17, y(13), PAL.eyeDark); // cute outer lash flick!
      p(b, 18, y(14), PAL.eyeDark); p(b, 19, y(14), PAL.irisDark); p(b, 20, y(14), PAL.glint);
      p(b, 18, y(15), PAL.eyeDark); p(b, 19, y(15), PAL.irisHi); p(b, 20, y(15), PAL.iris);
      p(b, 19, y(16), PAL.irisHi); p(b, 20, y(16), PAL.irisDark);
      if (OPTS.eyes === 2) p(b, 17, y(14), PAL.eyeDark);
    }
  } else {
    // Handsome masculine side eye + crisp brow clearly visible at y=13!
    if (OPTS.eyes === 4) {
      hrow(b, y(13), 18, 20, PAL.eyeDark);
      p(b, 18, y(14), PAL.eyeDark); p(b, 19, y(14), PAL.glint); p(b, 20, y(14), PAL.glint);
      p(b, 18, y(15), PAL.eyeDark); p(b, 19, y(15), PAL.irisDark); p(b, 20, y(15), PAL.glint);
      p(b, 18, y(16), PAL.irisHi); p(b, 19, y(16), PAL.iris); p(b, 20, y(16), PAL.irisDark);
    } else if (OPTS.eyes === 5) {
      p(b, 18, y(13), PAL.hDeep); p(b, 19, y(13), PAL.hDark); p(b, 20, y(14), PAL.hDeep);
      hrow(b, y(14), 18, 19, PAL.eyeDark);
      p(b, 18, y(15), PAL.eyeDark); p(b, 19, y(15), PAL.irisDark); p(b, 20, y(15), PAL.glint);
      p(b, 18, y(16), PAL.iris); p(b, 19, y(16), PAL.irisHi); p(b, 20, y(16), PAL.irisDark);
    } else if (OPTS.eyes === 6) {
      hrow(b, y(13), 18, 20, PAL.hDark); p(b, 19, y(13), PAL.hDeep);
      hrow(b, y(14), 18, 20, PAL.eyeDark);
      p(b, 18, y(15), PAL.glint); p(b, 19, y(15), PAL.glint); p(b, 20, y(15), PAL.eyeDark);
      p(b, 18, y(16), PAL.irisHi); p(b, 19, y(16), PAL.glint); p(b, 20, y(16), PAL.iris);
    } else if (OPTS.eyes === 7) {
      hrow(b, y(13), 18, 20, PAL.hDark);
      hrow(b, y(15), 18, 20, PAL.eyeDark);
      p(b, 18, y(16), PAL.irisDark); p(b, 19, y(16), PAL.glint); p(b, 20, y(16), PAL.iris);
    } else if (OPTS.eyes === 8) {
      hrow(b, y(13), 18, 20, PAL.hDark); p(b, 19, y(13), PAL.hDeep);
      hrow(b, y(14), 18, 20, PAL.eyeDark);
      p(b, 18, y(15), PAL.irisDark); p(b, 19, y(15), PAL.glint); p(b, 20, y(15), PAL.skin);
      p(b, 18, y(16), PAL.iris); p(b, 19, y(16), PAL.irisHi); p(b, 20, y(16), PAL.irisDark);
    } else {
      hrow(b, y(13), 18, 20, PAL.hDark);
      p(b, 19, y(13), PAL.hDeep);
      if (OPTS.eyes === 1) {
        hrow(b, y(15), 18, 20, PAL.eyeDark);
        p(b, 18, y(16), PAL.iris); p(b, 19, y(16), PAL.irisDark); p(b, 20, y(16), PAL.glint);
      } else {
        hrow(b, y(14), 18, 20, PAL.eyeDark);
        p(b, 18, y(15), PAL.eyeDark); p(b, 19, y(15), PAL.irisDark); p(b, 20, y(15), PAL.glint);
        p(b, 18, y(16), PAL.iris); p(b, 19, y(16), PAL.irisHi); p(b, 20, y(16), PAL.irisDark);
      }
    }
  }

  // Cheek blush & tiny cute mouth
  if (fem) {
    hrow(b, y(17), 17, 18, PAL.blush);
    p(b, 20, y(17), PAL.mouth);
  } else {
    p(b, 20, y(17), PAL.mouth);
    p(b, 19, y(17), PAL.skShade2);
  }

  // 4. Shade hair cleanly (strictly on hair pixels — NEVER touches face!)
  if (h === 7) {
    drawCurlyCloud(b, yoff, { cx: 14, topY: 3, sideMode: true });
    p(b, 16, y(11), PAL.hLit); p(b, 17, y(11), PAL.hMid); p(b, 18, y(11), PAL.hDark);
    p(b, 19, y(11), PAL.hMid); p(b, 20, y(11), PAL.hDark);
    return;
  }

  if (h === 8) {
    shadeHairVolume(b, yoff, { cx: 14, topY: 4, sheenY: 7, sideMode: true });
    drawLocStrand(b, 2, 3, 10, 24, yoff, false, 0);
    drawLocStrand(b, 5, 3, 8, 26, yoff, true, 1);
    drawLocStrand(b, 8, 3, 10, 24, yoff, false, 2);
    drawLocStrand(b, 11, 2, 12, 21, yoff, true, 0);
    // Front dread lock peeking at forehead
    p(b, 17, y(11), PAL.hLit); p(b, 18, y(11), PAL.hDark);
    p(b, 20, y(11), PAL.hMid); p(b, 21, y(11), PAL.hDark);
    return;
  }

  if (h === 9) {
    // Regent side: bold glossy sweeping pompadour wave!
    shadeHairVolume(b, yoff, { cx: 14, topY: 2, sheenY: 5, sideMode: true });
    hrow(b, y(3), 13, 21, PAL.hHi);
    hrow(b, y(3), 15, 19, PAL.hGlint);
    hrow(b, y(4), 10, 22, PAL.hLit);
    hrow(b, y(4), 13, 18, PAL.hHi);
    hrow(b, y(5), 11, 22, PAL.hMid);
    hrow(b, y(5), 15, 20, PAL.hHi);
    p(b, 22, y(5), PAL.hDark); p(b, 23, y(5), PAL.hDark);
    hrow(b, y(6), 14, 21, PAL.hDark); // sleek undercut shadow beneath pompadour crest
    // Swept-back comb streaks
    hrow(b, y(8), 9, 18, PAL.hLit);
    hrow(b, y(9), 8, 17, PAL.hDark);
    hrow(b, y(10), 8, 16, PAL.hLit);
    p(b, 14, y(13), PAL.hDark); // tidy sideburn
    return;
  }

  if (h === 10) {
    shadeHairVolume(b, yoff, { cx: 14, topY: 3, sheenY: 6, sideMode: true });
    p(b, 11, y(2), PAL.hHi); p(b, 12, y(2), PAL.hLit);
    p(b, 16, y(2), PAL.hGlint); p(b, 17, y(2), PAL.hLit);
    p(b, 5, y(6), PAL.hLit); p(b, 6, y(8), PAL.hDark);
    p(b, 17, y(11), PAL.hLit); p(b, 18, y(11), PAL.hHi); p(b, 20, y(11), PAL.hLit); p(b, 21, y(11), PAL.hDark);
    p(b, 14, y(13), PAL.hDark);
    return;
  }

  if (h === 11) {
    shadeHairVolume(b, yoff, { cx: 14, topY: 4, sheenY: 6, sideMode: true });
    hrow(b, y(5), 11, 19, PAL.hHi);
    hrow(b, y(6), 9, 20, PAL.hLit);
    hrow(b, y(8), 8, 18, PAL.hDark);
    p(b, 18, y(11), PAL.hLit); p(b, 19, y(11), PAL.hMid); p(b, 20, y(11), PAL.hDark);
    p(b, 14, y(13), PAL.hDark);
    return;
  }

  if (h === 12) {
    shadeHairVolume(b, yoff, { cx: 14, topY: 5, sheenY: 7, sideMode: true });
    drawScrunchie(b, 7, 9, y(10));
    const tail = [
      [11, 5, 8], [12, 4, 8], [13, 4, 8], [14, 3, 8],
      [15, 3, 8], [16, 4, 8], [17, 4, 8], [18, 4, 8],
      [19, 5, 8], [20, 5, 7], [21, 6, 7],
    ];
    for (const [yy, xl, xr] of tail) {
      for (let x = xl; x <= xr; x++) {
        p(b, x, y(yy), x <= xl + 1 ? (yy <= 16 ? PAL.hHi : PAL.hLit) : (x === xr ? PAL.hDark : PAL.hMid));
      }
    }
    p(b, 5, y(13), PAL.hGlint);
    p(b, 16, y(11), PAL.hLit); p(b, 18, y(11), PAL.hMid); p(b, 20, y(11), PAL.hDark);
    return;
  }

  if (h === 13) {
    shadeHairVolume(b, yoff, { cx: 14, topY: 4, sheenY: 6, sideMode: true });
    p(b, 16, y(11), PAL.hHi); p(b, 17, y(11), PAL.hLit); p(b, 19, y(11), PAL.hMid); p(b, 21, y(11), PAL.hDark);
    p(b, 14, y(13), PAL.hMid); p(b, 14, y(14), PAL.hDark);
    return;
  }

  if (h === 14) {
    shadeHairVolume(b, yoff, { cx: 14, topY: 4, sheenY: 7, sideMode: true });
    for (let yy = 17; yy <= 25; yy++) {
      const bx = 9 + (yy >= 21 ? 1 : 0);
      const odd = (yy & 1) === 1;
      p(b, bx, y(yy), odd ? PAL.hHi : PAL.hLit);
      p(b, bx + 1, y(yy), odd ? PAL.hMid : PAL.hDark);
      p(b, bx + 2, y(yy), odd ? PAL.hDark : PAL.hMid);
    }
    drawScrunchie(b, 10, 12, y(25));
    p(b, 10, y(26), PAL.hLit); p(b, 11, y(26), PAL.hMid); p(b, 12, y(26), PAL.hDark);
    p(b, 11, y(27), PAL.hDark);
    p(b, 16, y(11), PAL.hLit); p(b, 18, y(11), PAL.hMid); p(b, 20, y(11), PAL.hDark);
    return;
  }

  const topY = h === 4 ? 6 : h === 2 ? 5 : 4;
  const sheenY = h === 4 ? 8 : 7;
  shadeHairVolume(b, yoff, { cx: 14, topY, sheenY, sideMode: true });

  if (h === 4) {
    hrow(b, y(8), 11, 18, PAL.hHi);
    p(b, 13, y(8), PAL.hGlint); p(b, 14, y(8), PAL.hGlint);
    vcol(b, 12, y(12), y(16), PAL.hDark);
    return;
  }

  // Soft side-swept bangs framing the forehead (y=11..12, never past x=21!)
  if (h === 0 || h === 1 || h === 3 || h === 5 || h === 6) {
    p(b, 15, y(11), PAL.hLit); p(b, 16, y(11), PAL.hMid); p(b, 17, y(11), PAL.hDark);
    p(b, 19, y(11), PAL.hMid); p(b, 20, y(11), PAL.hLit); p(b, 21, y(11), PAL.hDark);
    p(b, 15, y(12), PAL.hDark); p(b, 20, y(12), PAL.hDark);
  }
  if (h === 0) {
    p(b, 12, y(3), PAL.hHi); p(b, 13, y(3), PAL.hGlint); p(b, 14, y(3), PAL.hLit);
    p(b, 14, y(14), PAL.hMid); p(b, 14, y(15), PAL.hDark);
  } else if (h === 1) {
    // Silky smooth flowing back waves behind shoulder (broad horizontal sheen, zero zigzag noise!)
    hrow(b, y(17), 6, 12, PAL.hLit);
    hrow(b, y(17), 7, 10, PAL.hHi);
    hrow(b, y(22), 5, 12, PAL.hLit);
    hrow(b, y(22), 6, 9, PAL.hHi);
    p(b, 7, y(22), PAL.hGlint);
    vcol(b, 9, y(18), y(26), PAL.hDark);
    p(b, 14, y(15), PAL.hLit); p(b, 14, y(16), PAL.hMid); p(b, 14, y(17), PAL.hDark);
  } else if (h === 2) {
    // Short crop neat fringe & sideburn
    p(b, 18, y(11), PAL.hLit); p(b, 19, y(11), PAL.hMid); p(b, 20, y(11), PAL.hMid); p(b, 21, y(11), PAL.hDark);
    p(b, 14, y(13), PAL.hDark);
  } else if (h === 3) {
    // Sleek bob cheek curve & sheen
    vcol(b, 6, y(12), y(19), PAL.hLit);
    p(b, 6, y(14), PAL.hHi); p(b, 6, y(15), PAL.hHi);
    hrow(b, y(20), 6, 14, PAL.hDark);
    hrow(b, y(21), 7, 13, PAL.hDark);
    p(b, 14, y(16), PAL.hMid); p(b, 14, y(18), PAL.hDark);
  } else if (h === 5) {
    // High ponytail arching gracefully from back-top crown
    p(b, 6, y(10), PAL.tealHi); p(b, 7, y(10), PAL.tealHi); p(b, 8, y(10), PAL.teal);
    p(b, 6, y(11), PAL.teal); p(b, 7, y(11), PAL.teal);
    const tail = [
      [11, 3, 6], [12, 2, 6], [13, 1, 6], [14, 1, 6],
      [15, 1, 6], [16, 2, 7], [17, 2, 7], [18, 2, 7],
      [19, 3, 7], [20, 3, 7], [21, 4, 7], [22, 4, 7],
      [23, 5, 7], [24, 5, 6],
    ];
    for (const [yy, xl, xr] of tail) {
      for (let x = xl; x <= xr; x++) {
        let c = PAL.hMid;
        if (x <= xl + 1) c = yy <= 16 ? PAL.hHi : PAL.hLit;
        else if (x === xr) c = PAL.hDark;
        p(b, x, y(yy), c);
      }
    }
    p(b, 2, y(13), PAL.hGlint); p(b, 3, y(14), PAL.hGlint);
  } else if (h === 6) {
    // Top bun perched neatly at upper-back crown + scrunchie
    hrow(b, y(2), 9, 13, PAL.hLit);
    p(b, 9, y(2), PAL.hHi); p(b, 10, y(2), PAL.hGlint);
    hrow(b, y(3), 7, 14, PAL.hMid);
    hrow(b, y(3), 8, 11, PAL.hHi); p(b, 9, y(3), PAL.hGlint); p(b, 14, y(3), PAL.hDark);
    hrow(b, y(4), 7, 14, PAL.hMid);
    hrow(b, y(4), 8, 10, PAL.hLit); p(b, 12, y(4), PAL.hDark); p(b, 14, y(4), PAL.hDark);
    hrow(b, y(5), 8, 14, PAL.hDark);
    drawScrunchie(b, 9, 13, y(6));
  }
}

// ---------------------------------------------------------------------------
// TOPS & NATURAL WALK/RUN ARMS (Gender-aware Masc vs Fem, 7 polished styles)
// ---------------------------------------------------------------------------
function drawTorsoBaseFront(b, yt, hemY, back = false) {
  const fem = isFem();
  if (fem) {
    // Slender tapered feminine silhouette: sloped shoulders, 8px nipped waist, soft hip flare
    hrow(b, yt - 1, 13, 18, PAL.hood);
    hrow(b, yt, 11, 20, PAL.hoodLit);
    hrow(b, yt + 1, 11, 20, PAL.hoodLit);
    hrow(b, yt + 2, 11, 20, PAL.hood);
    hrow(b, yt + 3, 11, 20, PAL.hood);
    // Waisted nip (12..19)
    for (let yy = yt + 4; yy <= yt + 6; yy++) hrow(b, yy, 12, 19, PAL.hood);
    // Soft hip flare toward hem (11..20)
    for (let yy = yt + 7; yy <= hemY; yy++) hrow(b, yy, 11, 20, PAL.hood);
    // Directional light/shade
    vcol(b, 11, yt + 1, yt + 3, PAL.hoodLit);
    vcol(b, 12, yt + 4, yt + 6, PAL.hoodLit);
    vcol(b, 11, yt + 7, hemY - 1, PAL.hoodLit);
    p(b, 12, yt, PAL.hoodHi); p(b, 13, yt, PAL.hoodHi);
    p(b, 12, yt + 1, PAL.hoodHi);
    vcol(b, 20, yt + 1, yt + 3, PAL.hoodDark);
    vcol(b, 19, yt + 4, yt + 6, PAL.hoodDark);
    vcol(b, 20, yt + 7, hemY, PAL.hoodDark);
    if (!back) {
      p(b, 13, yt + 3, PAL.hoodLit); p(b, 18, yt + 3, PAL.hoodDark); // subtle bust/waist contour
    }
  } else {
    // Sturdy relaxed masculine straight torso (11..20)
    hrow(b, yt - 1, 12, 19, PAL.hood);
    rectI(b, 11, yt, 20, hemY, PAL.hood);
    hrow(b, yt, 11, 20, PAL.hoodLit);
    hrow(b, yt + 1, 11, 19, PAL.hoodLit);
    vcol(b, 11, yt + 2, hemY - 1, PAL.hoodLit);
    p(b, 11, yt, PAL.hoodHi); p(b, 12, yt, PAL.hoodHi); p(b, 13, yt, PAL.hoodHi);
    p(b, 11, yt + 1, PAL.hoodHi);
    vcol(b, 20, yt, hemY, PAL.hoodDark);
    vcol(b, 19, yt + 5, hemY - 1, PAL.hoodDark);
  }
  // Clean ribbed/stitched hem
  hrow(b, hemY, 11, 20, PAL.hoodDark);
  for (let x = 12; x <= 19; x += 2) p(b, x, hemY, PAL.hood);
}

function drawTorsoBaseSide(b, yt, hemY) {
  const fem = isFem();
  if (fem) {
    // Trimmer waisted feminine side torso (x=12..19, nipped at waist)
    hrow(b, yt, 13, 18, PAL.hoodLit);
    hrow(b, yt + 1, 12, 19, PAL.hoodLit);
    hrow(b, yt + 2, 12, 19, PAL.hood);
    hrow(b, yt + 3, 12, 19, PAL.hood);
    hrow(b, yt + 4, 12, 18, PAL.hood);
    hrow(b, yt + 5, 12, 18, PAL.hood);
    hrow(b, yt + 6, 12, 18, PAL.hood);
    for (let yy = yt + 7; yy <= hemY - 1; yy++) hrow(b, yy, 11, 19, PAL.hood);
    vcol(b, 12, yt + 1, yt + 6, PAL.hoodLit);
    vcol(b, 11, yt + 7, hemY - 1, PAL.hoodLit);
    p(b, 13, yt + 1, PAL.hoodHi); p(b, 14, yt + 1, PAL.hoodHi);
    vcol(b, 19, yt + 1, yt + 3, PAL.hoodDark);
    vcol(b, 18, yt + 4, yt + 6, PAL.hoodDark);
    vcol(b, 19, yt + 7, hemY - 1, PAL.hoodDark);
    hrow(b, hemY, 11, 19, PAL.hoodDark);
    for (let x = 12; x <= 18; x += 2) p(b, x, hemY, PAL.hood);
  } else {
    // Sturdy masculine side torso (x=11..19)
    hrow(b, yt, 12, 18, PAL.hoodLit);
    hrow(b, yt + 1, 11, 19, PAL.hoodLit);
    rectI(b, 11, yt + 2, 19, hemY - 1, PAL.hood);
    vcol(b, 11, yt + 1, hemY - 2, PAL.hoodLit);
    p(b, 11, yt + 2, PAL.hoodHi); p(b, 12, yt + 1, PAL.hoodHi); p(b, 13, yt + 1, PAL.hoodHi);
    vcol(b, 19, yt + 1, hemY - 1, PAL.hoodDark);
    vcol(b, 18, yt + 5, hemY - 1, PAL.hoodDark);
    hrow(b, hemY, 11, 19, PAL.hoodDark);
    for (let x = 12; x <= 18; x += 2) p(b, x, hemY, PAL.hood);
  }
}

// ---- Natural Front/Back Arms (clean depth cue, symmetric mirrored hands!) ----
function drawArmFrontStyled(b, side, yt, armSwing, style, opts = {}) {
  const { back = false, sit = false, accentRows = null } = opts;
  const fem = isFem();
  const isL = side === "L";
  const w = fem ? 2 : 3;
  // In S view: positive armSwing = swinging FORWARD toward camera (lit, slightly lifted/prominent);
  // negative armSwing = swinging BACK behind hip (tucked 1px higher, darker shade).
  // In N view: invert depth sense so backward-swinging arm faces camera!
  const depth = back ? -armSwing : armSwing;
  const baseX = isL ? (fem ? 9 : 8) : (fem ? 21 : 21);
  const yTop = yt + (fem ? 1 : 0);
  const baseBot = sit ? 29 : (yt + 7);
  // Smooth 3/4 depth swing in S/N views (NO sideways elbow jut!):
  // forward-swinging arm stays prominent & brightly lit (slightly longer/closer at +1..+2),
  // backward-swinging arm recedes smoothly -1..-2px higher behind the hip in darker shade.
  const botOff = sit ? 0 : (depth >= 2 ? 1 : depth === 1 ? 0 : depth === -1 ? -1 : depth <= -2 ? -2 : 0);
  const sleeveBot = baseBot + botOff;
  const dim = depth <= -1;
  const litBoost = depth >= 1;

  // Kimono wide draped sleeves (style 5, fem) and Witch cloak (style 19)
  if (style === 5 || style === 19) {
    const kBot = sit ? 30 : (yt + 7 + (depth <= -1 ? -1 : depth >= 2 ? 1 : 0));
    for (let y = yTop; y <= kBot; y++) {
      const flare = y <= yTop + 1 ? 1 : 2;
      const xl = isL ? baseX - flare : baseX;
      const xr = isL ? baseX + 1 : baseX + 1 + flare;
      for (let x = xl; x <= xr; x++) {
        let c = dim ? PAL.hoodDark : PAL.hood;
        if (x === xl) c = dim ? PAL.hood : (litBoost ? PAL.hoodHi : PAL.hoodLit);
        else if (x === xr) c = PAL.hoodDark;
        if (y === kBot) {
          c =
            style === 19
              ? ((x & 1) === 0 ? PAL.cord : PAL.hoodDark)
              : (x === xl + 1 ? PAL.hoodHi : PAL.hoodDark);
        }
        p(b, x, y, c);
      }
    }
    const hx = baseX;
    const hy = kBot + 1;
    p(b, hx, hy, dim ? PAL.skShade2 : PAL.skinLit);
    p(b, hx + 1, hy, dim ? PAL.skShade : PAL.skin);
    return;
  }

  // Sleeve length by style
  const isShortSleeve = style === 1 || style === 6 || style === 8 || style === 15 || style === 20 || style === 22;
  const isCreamSleeve = style === 10 || style === 12;
  const isBadgeCuff = style === 17 || style === 21;
  const capEnd = isShortSleeve ? Math.min(sleeveBot - 1, yTop + 3) : sleeveBot;

  // Poncho (style 16): wide cozy draped cape over upper arms + forearms peeking below
  if (style === 16) {
    const pBot = sit ? 29 : (yt + 6 + (depth <= -1 ? -1 : depth >= 2 ? 1 : 0));
    for (let y = yTop; y <= pBot; y++) {
      const flare = y <= yTop + 2 ? 1 : 2;
      const xl = isL ? baseX - flare : baseX;
      const xr = isL ? baseX + 1 : baseX + 1 + flare;
      for (let x = xl; x <= xr; x++) {
        let c = dim ? PAL.hoodDark : PAL.hood;
        if (y === pBot - 1) c = (x & 1) === 0 ? PAL.badge : PAL.teal;
        else if (y === pBot) c = (x & 1) === 0 ? PAL.cord : PAL.hoodDark;
        else if (x === xl) c = dim ? PAL.hood : (litBoost ? PAL.hoodHi : PAL.hoodLit);
        else if (x === xr) c = PAL.hoodDark;
        p(b, x, y, c);
      }
    }
    const hx = baseX;
    const hy = pBot + 1;
    p(b, hx, hy, dim ? PAL.skShade2 : PAL.skinLit);
    p(b, hx + 1, hy, dim ? PAL.skShade : PAL.skin);
    return;
  }

  for (let y = yTop; y <= sleeveBot; y++) {
    const ax = baseX;
    const isSkin = style === 2 || (isShortSleeve && y > capEnd);
    const isPuff = style === 6 && fem && y > yTop && y <= capEnd;

    if (isSkin) {
      for (let k = 0; k < w; k++) {
        let c = dim ? PAL.skShade2 : PAL.skin;
        if (k === 0 && isL) c = dim ? PAL.skin : PAL.skinLit;
        else if (k === w - 1 && !isL) c = dim ? PAL.skShade : PAL.skShade2;
        else if (k === w - 1 && isL) c = PAL.skShade2;
        p(b, ax + k, y, c);
      }
    } else if (isCreamSleeve) {
      for (let k = 0; k < w; k++) {
        let c = dim ? PAL.lensHi : PAL.badge;
        if (k === w - 1 && !isL) c = PAL.lensHi;
        else if (k === w - 1 && isL) c = PAL.lensHi;
        if (y === sleeveBot) c = style === 12 ? PAL.teal : PAL.cord;
        p(b, ax + k, y, c);
      }
    } else {
      // Optional soft puff flare on feminine blouse short sleeve
      if (isPuff) {
        const px = isL ? ax - 1 : ax + w;
        p(b, px, y, isL ? PAL.hoodLit : PAL.hoodDark);
      }
      for (let k = 0; k < w; k++) {
        let c = dim ? PAL.hoodDark : PAL.hood;
        if (k === 0 && isL) c = dim ? PAL.hood : (litBoost ? PAL.hoodHi : PAL.hoodLit);
        else if (k === 0 && !isL) c = PAL.hoodDark;
        else if (k === w - 1 && !isL) c = dim ? PAL.hoodDark : (litBoost ? PAL.hoodLit : PAL.hoodDark);
        else if (k === w - 1 && isL) c = PAL.hoodDark;

        if (accentRows && accentRows.includes(y)) {
          c = k === (isL ? 0 : w - 1) ? PAL.hoodHi : PAL.hoodLit;
        }
        if (style === 14 && (y & 1) === 0 && k === 1) c = PAL.cord;
        if (style === 18 && y === yTop + 2) c = (k & 1) === 0 ? PAL.badge : PAL.hoodLit;
        // Cuff detailing
        if (y === capEnd && isShortSleeve) {
          c = style === 15 || style === 22 ? PAL.teal : (style === 20 ? PAL.badge : (k === 0 && isL ? PAL.hood : PAL.hoodDark));
        } else if (isBadgeCuff && y === sleeveBot) {
          c = k === (isL ? 0 : w - 1) ? PAL.badge : PAL.lensHi;
        } else if (style === 18 && y === sleeveBot) {
          c = PAL.teal;
        } else if (y === sleeveBot && (style === 0 || style === 3 || style === 4 || style === 7 || style === 9 || style === 11 || style === 13 || style === 14)) {
          c = (style === 4 && k === Math.floor(w / 2)) ? PAL.hoodHi : PAL.cord;
        }
        p(b, ax + k, y, c);
      }
    }
  }

  // Symmetric cute rounded chibi hand!
  const hx = baseX;
  const hy = sleeveBot + 1;
  if (fem) {
    p(b, hx, hy, dim ? PAL.skShade2 : (isL ? PAL.skinLit : PAL.skin));
    p(b, hx + 1, hy, dim ? PAL.skShade : (isL ? PAL.skin : PAL.skShade2));
    p(b, isL ? hx + 1 : hx, hy + 1, dim ? PAL.skShade : PAL.skin);
  } else {
    hrow(b, hy, hx, hx + 2, dim ? PAL.skShade2 : (isL ? PAL.skinLit : PAL.skin));
    p(b, isL ? hx + 2 : hx, hy, dim ? PAL.skShade : PAL.skShade2);
    // Mirrored rounded fingertip row
    if (isL) {
      p(b, hx + 1, hy + 1, dim ? PAL.skShade : PAL.skin);
      p(b, hx + 2, hy + 1, dim ? PAL.skShade : PAL.skShade2);
    } else {
      p(b, hx, hy + 1, dim ? PAL.skShade : PAL.skin);
      p(b, hx + 1, hy + 1, dim ? PAL.skShade : PAL.skShade2);
    }
  }
}

// ---- Natural Side Arms (pendulum swing + clear forward elbow arc + graceful far-arm peek!) ----
function drawFarArmSide(b, yt, style, farArm, farLift) {
  if (Math.abs(farArm) < 2) return;
  const fem = isFem();
  const isFwd = farArm > 0;
  const sy = yt + (isFwd ? 3 : 4);
  const hy = yt + 8 + farLift;
  const sx = isFwd ? 18 : (fem ? 12 : 11);
  const hx = isFwd
    ? (farArm >= 3 ? 21 : 20)
    : (farArm <= -3 ? 9 : 10);
  const nRows = Math.max(1, hy - sy);
  const isShort = style === 1 || style === 6 || style === 8 || style === 15 || style === 20 || style === 22;
  const isCream = style === 10 || style === 12;
  const sleeveEnd = style === 2 ? sy - 1 : isShort ? sy + 1 : hy - 1;
  for (let yr = sy; yr < hy; yr++) {
    const t = (yr - sy) / nRows;
    const cx = Math.round(sx + (hx - sx) * t);
    const bare = yr > sleeveEnd;
    p(b, cx, yr, bare ? PAL.skShade2 : (isCream ? PAL.lensHi : PAL.hoodDark));
    p(b, cx + 1, yr, bare ? PAL.skShade : (isCream ? PAL.lensHi : PAL.hoodDark));
  }
  // Clearly readable rounded far hand
  p(b, hx, hy, PAL.skin);
  p(b, hx + 1, hy, PAL.skShade2);
  p(b, hx, hy + 1, PAL.skShade);
}

function drawNearArmSide(b, yt, style, armSwing, armLift, sit = false) {
  const fem = isFem();
  const sx = fem ? 15 : 14;
  const sy = yt + 2;

  const isShort = style === 1 || style === 6 || style === 8 || style === 15 || style === 20 || style === 22;
  const isCream = style === 10 || style === 12;
  const isBadgeCuff = style === 17 || style === 21;

  if (sit) {
    // Seated side arm: relaxed upper arm drops cleanly down then forearm rests forward on lap!
    const elbowY = yt + 5;
    const handX = 18;
    const handY = yt + 7;
    const sleeveEnd = style === 2 ? sy - 1 : isShort ? sy + 2 : handY;
    for (let yr = sy; yr <= elbowY; yr++) {
      const bare = yr > sleeveEnd;
      if (style === 5 || style === 16 || style === 19) {
        hrow(b, yr, sx - 2, sx + 2, PAL.hood);
        p(b, sx - 2, yr, PAL.hoodLit); p(b, sx + 2, yr, PAL.hoodDark);
        if (style === 16 && yr === elbowY - 1) hrow(b, yr, sx - 2, sx + 2, PAL.teal);
        if ((style === 16 || style === 19) && yr === elbowY) {
          for (let x = sx - 2; x <= sx + 2; x++) {
            p(b, x, yr, style === 19 ? ((x & 1) === 0 ? PAL.cord : PAL.hoodDark) : ((x & 1) === 0 ? PAL.badge : PAL.hoodLit));
          }
        }
      } else if (bare) {
        p(b, sx, yr, style === 2 && yr === sy ? PAL.skin : PAL.skinLit);
        p(b, sx + 1, yr, style === 2 ? PAL.skShade2 : PAL.skin);
        if (!fem) p(b, sx + 2, yr, PAL.skShade2);
      } else if (isCream) {
        p(b, sx, yr, PAL.badge); p(b, sx + 1, yr, PAL.badge);
        if (!fem) p(b, sx + 2, yr, PAL.lensHi);
      } else {
        p(b, sx, yr, PAL.hoodLit); p(b, sx + 1, yr, PAL.hood);
        if (!fem) p(b, sx + 2, yr, PAL.hoodDark);
        if (style === 6 && fem && yr === sy + 1) { p(b, sx - 1, yr, PAL.hoodLit); p(b, sx + 2, yr, PAL.hoodDark); }
      }
    }
    const fSteps = [
      [sx + 1, elbowY + 1],
      [sx + 2, elbowY + 2],
    ];
    for (const [fx, fy] of fSteps) {
      const bare = fy > sleeveEnd;
      if (style === 5) {
        hrow(b, fy, fx - 2, fx + 1, PAL.hood);
        p(b, fx - 2, fy, PAL.hoodLit); p(b, fx + 1, fy, PAL.hoodDark);
      } else if (bare) {
        p(b, fx, fy, PAL.skinLit); p(b, fx + 1, fy, PAL.skin);
      } else if (isCream) {
        p(b, fx, fy, PAL.badge); p(b, fx + 1, fy, PAL.badge);
        if (!fem) p(b, fx + 2, fy, PAL.lensHi);
      } else {
        p(b, fx, fy, PAL.hoodLit); p(b, fx + 1, fy, PAL.hood);
        if (!fem) p(b, fx + 2, fy, PAL.hoodDark);
      }
    }
    p(b, handX, handY, PAL.skinLit); p(b, handX + 1, handY, PAL.skin);
    p(b, handX, handY + 1, PAL.skin); p(b, handX + 1, handY + 1, PAL.skShade2);
    return;
  }

  // Standing / walking pendulum arm:
  // On forward swing (+2/+3), forearm bends clearly forward PAST the chest front (x=19..20)
  // so the arm silhouette reads unmistakably alive during both walking and running!
  const hy = yt + 8 + armLift;
  const fwdReach = armSwing > 0 ? armSwing + (armSwing >= 3 ? 2 : 1) : armSwing;
  const hx = sx + fwdReach;
  const nRows = Math.max(1, hy - sy);
  const sleeveEnd = style === 2 ? sy - 1 : isShort ? sy + 2 : hy - 1;
  const w = fem ? 2 : 3;

  for (let yr = sy; yr < hy; yr++) {
    const t = (yr - sy) / nRows;
    // Natural elbow curve: shoulder stays grounded while lower arm swings smoothly forward!
    const curveT = armSwing > 0 ? Math.pow(t, 1.55) : Math.pow(t, 1.15);
    const cx = Math.round(sx + (hx - sx) * curveT);

    if (style === 5 || style === 16 || style === 19) {
      const wide = yr <= sy + 1 ? 2 : 3;
      for (let k = -wide + 1; k <= wide; k++) {
        let c = PAL.hood;
        if (k === -wide + 1) c = PAL.hoodLit;
        else if (k === wide) c = PAL.hoodDark;
        if (style === 16 && yr === hy - 2) c = (k & 1) === 0 ? PAL.badge : PAL.teal;
        else if (style === 19 && yr === hy - 1) c = (k & 1) === 0 ? PAL.cord : PAL.hoodDark;
        else if (yr === hy - 1) c = k === 0 ? PAL.hoodHi : PAL.hoodDark;
        p(b, cx + k, yr, c);
      }
      continue;
    }

    const bare = yr > sleeveEnd;
    if (bare) {
      p(b, cx, yr, PAL.skinLit);
      p(b, cx + 1, yr, PAL.skin);
      if (w === 3) p(b, cx + 2, yr, PAL.skShade2);
    } else if (isCream) {
      for (let k = 0; k < w; k++) {
        let c = k === w - 1 ? PAL.lensHi : PAL.badge;
        if (yr === hy - 1) c = style === 12 ? PAL.teal : PAL.cord;
        p(b, cx + k, yr, c);
      }
    } else {
      const isKnitStripe = style === 3 && (yr === yt + 4 || yr === yt + 5);
      const isCuff = yr === hy - 1 && (style === 0 || style === 3 || style === 4 || style === 7 || style === 9 || style === 11 || style === 13 || style === 14);
      const isShortHem = yr === sleeveEnd && isShort;
      if (style === 6 && fem && yr === sy + 1) {
        p(b, cx - 1, yr, PAL.hoodLit);
        p(b, cx + w, yr, PAL.hoodDark);
      }
      for (let k = 0; k < w; k++) {
        let c = k === 0 ? PAL.hoodLit : (k === w - 1 ? PAL.hoodDark : PAL.hood);
        if (isKnitStripe) c = k === 0 ? PAL.hoodHi : PAL.hoodLit;
        if (style === 14 && (yr & 1) === 0 && k === 1) c = PAL.cord;
        if (isShortHem) c = style === 15 || style === 22 ? PAL.teal : (style === 20 ? PAL.badge : (k === 0 ? PAL.hood : PAL.hoodDark));
        if (isBadgeCuff && yr === hy - 1) c = k === 0 ? PAL.badge : PAL.lensHi;
        else if (style === 18 && yr === hy - 1) c = PAL.teal;
        else if (isCuff) c = (style === 4 && k === 0) ? PAL.hoodHi : PAL.cord;
        p(b, cx + k, yr, c);
      }
    }
  }

  // Cute rounded hand at end of swinging arm
  p(b, hx, hy, PAL.skinLit);
  p(b, hx + 1, hy, PAL.skin);
  if (w === 3) p(b, hx + 2, hy, PAL.skShade2);
  p(b, hx, hy + 1, PAL.skin);
  p(b, hx + 1, hy + 1, PAL.skShade2);
}

// ---- Top Style Details (0 Hoodie, 1 Tee, 2 Tank, 3 Sweater, 4 Shirt, 5 Kimono, 6 Blouse) ----
function drawTopFrontDetails(b, style, yt, hemY) {
  const fem = isFem();
  if (style === 0) {
    // Cozy Hoodie: hood collar fold, crisp dual drawstrings, neat kangaroo pocket
    hrow(b, yt, 12, 19, PAL.hoodHi);
    hrow(b, yt, 14, 17, PAL.hoodDark); // cozy neck opening shadow
    // Center zip/seam
    vcol(b, 15, yt + 1, hemY - 1, PAL.hoodDark);
    // Clean drawstrings
    vcol(b, 14, yt + 1, yt + 3, PAL.cord); p(b, 14, yt + 3, PAL.hoodHi);
    vcol(b, 17, yt + 1, yt + 3, PAL.cord); p(b, 17, yt + 3, PAL.hoodHi);
    // Kangaroo pocket
    hrow(b, yt + 6, 13, 18, PAL.hoodDark);
    p(b, 13, yt + 7, PAL.hoodDark); p(b, 18, yt + 7, PAL.hoodDark);
    hrow(b, yt + 7, 14, 15, PAL.hoodLit);
  } else if (style === 1) {
    // T-shirt: clean crew neck (masc) or soft scoop neck (fem) + subtle chest pocket
    hrow(b, yt, 14, 17, PAL.skin);
    p(b, 13, yt, PAL.cord); p(b, 18, yt, PAL.cord);
    hrow(b, yt + 1, 15, 16, PAL.skin);
    p(b, 14, yt + 1, PAL.cord); p(b, 17, yt + 1, PAL.cord);
    if (fem) {
      // Slightly wider softer scoop neckline
      hrow(b, yt, 13, 18, PAL.skin);
      p(b, 12, yt, PAL.cord); p(b, 19, yt, PAL.cord);
      hrow(b, yt + 1, 14, 17, PAL.skin);
      p(b, 13, yt + 1, PAL.cord); p(b, 18, yt + 1, PAL.cord);
      hrow(b, yt + 2, 15, 16, PAL.cord);
    } else {
      // Crisp chest pocket on masc tee
      hrow(b, yt + 3, 17, 19, PAL.hoodLit);
      p(b, 17, yt + 4, PAL.hoodDark); p(b, 18, yt + 4, PAL.hoodDark); p(b, 19, yt + 4, PAL.hoodDark);
    }
  } else if (style === 2) {
    // Tank top: bare rounded shoulders, inward-set straps, clean U-scoop neckline
    // and curved armholes (no stray cord dots or choppy trim specks).
    hrow(b, hemY, 11, 20, PAL.hoodDark);
    if (fem) {
      // Bare rounded shoulders curving smoothly into bare upper arms
      hrow(b, yt - 1, 13, 18, PAL.skin);
      p(b, 13, yt - 1, PAL.skinLit); p(b, 18, yt - 1, PAL.skShade2);
      hrow(b, yt, 11, 20, PAL.skin);
      p(b, 11, yt, PAL.skinLit); p(b, 12, yt, PAL.skinLit);
      p(b, 19, yt, PAL.skShade2); p(b, 20, yt, PAL.skShade2);
      p(b, 11, yt + 1, PAL.skinLit); p(b, 12, yt + 1, PAL.skinLit);
      p(b, 19, yt + 1, PAL.skin); p(b, 20, yt + 1, PAL.skShade2);
      p(b, 11, yt + 2, PAL.skinLit); p(b, 20, yt + 2, PAL.skShade2);
      // Smooth rounded U-scoop neckline (soft connected binding)
      hrow(b, yt, 14, 17, PAL.skin);
      p(b, 14, yt, PAL.skinLit); p(b, 15, yt, PAL.skinLit);
      hrow(b, yt + 1, 14, 17, PAL.skin);
      p(b, 14, yt + 1, PAL.skinLit); p(b, 15, yt + 1, PAL.skinLit);
      hrow(b, yt + 2, 15, 16, PAL.skinLit);
      p(b, 16, yt + 2, PAL.skin);
      hrow(b, yt + 3, 14, 17, PAL.hoodLit);
      hrow(b, yt + 3, 15, 16, PAL.hoodDark);
      p(b, 14, yt + 2, PAL.hoodLit); p(b, 17, yt + 2, PAL.hood);
      // Fitted 1px straps rising smoothly from chest to shoulder ridge
      vcol(b, 13, yt - 1, yt + 2, PAL.hoodLit);
      p(b, 13, yt - 1, PAL.hoodHi);
      vcol(b, 18, yt - 1, yt + 2, PAL.hood);
      p(b, 18, yt + 2, PAL.hoodDark);
      // Subtle bodice contour + clean soft hem
      vcol(b, 12, yt + 3, yt + 6, PAL.hoodLit);
      vcol(b, 19, yt + 3, yt + 6, PAL.hoodDark);
      hrow(b, hemY - 1, 11, 20, PAL.hood);
      hrow(b, hemY - 1, 11, 13, PAL.hoodLit);
      p(b, 20, hemY - 1, PAL.hoodDark);
    } else {
      // Athletic masc tank: bare outer shoulders + sturdy 2px straps + crisp U-neck
      hrow(b, yt - 1, 11, 20, PAL.skin);
      p(b, 11, yt - 1, PAL.skinLit); p(b, 20, yt - 1, PAL.skShade2);
      p(b, 11, yt, PAL.skinLit); p(b, 20, yt, PAL.skShade2);
      p(b, 11, yt + 1, PAL.skinLit); p(b, 20, yt + 1, PAL.skShade2);
      // Smooth U-scoop neck opening
      hrow(b, yt - 1, 14, 17, PAL.skin);
      hrow(b, yt, 14, 17, PAL.skin);
      p(b, 14, yt, PAL.skinLit); p(b, 15, yt, PAL.skinLit);
      hrow(b, yt + 1, 14, 17, PAL.skin);
      p(b, 14, yt + 1, PAL.skinLit); p(b, 15, yt + 1, PAL.skinLit);
      hrow(b, yt + 2, 15, 16, PAL.skinLit);
      // Connected curved ribbed neckline binding
      p(b, 14, yt + 2, PAL.hoodLit); p(b, 17, yt + 2, PAL.hoodDark);
      hrow(b, yt + 3, 15, 16, PAL.hoodDark);
      // Sturdy 2px straps seated inside the rounded shoulders
      vcol(b, 12, yt - 1, yt + 1, PAL.hoodLit);
      vcol(b, 13, yt - 1, yt + 1, PAL.hood);
      p(b, 12, yt - 1, PAL.hoodHi);
      vcol(b, 18, yt - 1, yt + 1, PAL.hood);
      vcol(b, 19, yt - 1, yt + 1, PAL.hoodDark);
      // Curved armhole transition at yt+1..yt+2
      p(b, 11, yt + 2, PAL.hoodLit); p(b, 20, yt + 2, PAL.hoodDark);
      p(b, 12, yt + 2, PAL.hoodLit); p(b, 19, yt + 2, PAL.hoodDark);
      // Clean subtle chest highlight & smooth straight hem
      vcol(b, 12, yt + 3, yt + 6, PAL.hoodLit);
      hrow(b, hemY - 1, 11, 20, PAL.hood);
      hrow(b, hemY - 1, 11, 13, PAL.hoodLit);
      p(b, 20, hemY - 1, PAL.hoodDark);
    }
  } else if (style === 3) {
    // Sweater: chunky ribbed crew collar + crisp Nordic knit chest band!
    hrow(b, yt, 13, 18, PAL.cord);
    for (const x of [13, 15, 17]) p(b, x, yt, PAL.hoodHi);
    hrow(b, yt + 1, 14, 17, PAL.hoodDark);
    // Clean intentional Nordic horizontal stripe + chevron motif (rows yt+3..yt+5)
    hrow(b, yt + 3, 12, 19, PAL.hoodLit);
    for (let x = 12; x <= 19; x++) {
      p(b, x, yt + 4, (x % 2 === 0) ? PAL.hoodHi : PAL.cord);
      p(b, x, yt + 5, (x % 2 === 0) ? PAL.hoodLit : PAL.hoodHi);
    }
    hrow(b, yt + 6, 12, 19, PAL.hoodDark);
  } else if (style === 4) {
    // Button shirt: crisp pointed collar flaps with shadow line underneath, V neck, placket + pearl buttons
    hrow(b, yt, 15, 16, PAL.skin);
    hrow(b, yt, 12, 14, PAL.hoodHi); hrow(b, yt, 17, 19, PAL.hoodHi);
    p(b, 13, yt + 1, PAL.hoodHi); p(b, 14, yt + 1, PAL.hoodHi);
    p(b, 17, yt + 1, PAL.hoodHi); p(b, 18, yt + 1, PAL.hoodHi);
    p(b, 12, yt + 1, PAL.cord); p(b, 19, yt + 1, PAL.cord);
    p(b, 13, yt + 2, PAL.cord); p(b, 18, yt + 2, PAL.cord);
    vcol(b, 15, yt + 1, hemY - 1, PAL.cord);
    vcol(b, 16, yt + 1, hemY - 1, PAL.hoodLit);
    for (let y = yt + 2; y <= hemY - 2; y += 2) p(b, 15, y, PAL.hoodHi);
  } else if (style === 5) {
    // Kimono (fem-only): crisp white/bright crossover lapels + rich obi sash + obijime cord
    hrow(b, yt, 14, 17, PAL.skin);
    hrow(b, yt + 1, 15, 16, PAL.skin);
    // Left-over-right crossover collar (erishin)
    p(b, 12, yt, PAL.hoodHi); p(b, 13, yt, PAL.hoodHi);
    p(b, 13, yt + 1, PAL.hoodHi); p(b, 14, yt + 1, PAL.hoodHi);
    p(b, 14, yt + 2, PAL.hoodHi); p(b, 15, yt + 2, PAL.hoodHi); p(b, 16, yt + 2, PAL.hoodDark);
    p(b, 18, yt, PAL.hoodHi); p(b, 19, yt, PAL.hoodLit);
    p(b, 17, yt + 1, PAL.hoodHi); p(b, 18, yt + 1, PAL.hoodDark);
    p(b, 16, yt + 3, PAL.cord); p(b, 15, yt + 4, PAL.cord); p(b, 15, yt + 5, PAL.cord);
    // Rich obi sash (rows yt+6..yt+7)
    hrow(b, yt + 6, 11, 20, PAL.cord);
    hrow(b, yt + 7, 11, 20, PAL.cord);
    hrow(b, yt + 6, 12, 19, PAL.hoodDark);
    // Bright obijime cord + jewel clasp in center
    hrow(b, yt + 7, 12, 19, PAL.hoodLit);
    p(b, 15, yt + 7, PAL.tealHi); p(b, 16, yt + 7, PAL.teal);
    p(b, 15, yt + 6, PAL.hoodHi); p(b, 16, yt + 6, PAL.hoodHi);
    // Lower kimono wrap below obi
    hrow(b, yt + 8, 11, 20, PAL.hood);
    p(b, 14, yt + 8, PAL.cord); p(b, 15, yt + 8, PAL.hoodLit);
    p(b, 11, yt + 8, PAL.hoodLit); p(b, 20, yt + 8, PAL.hoodDark);
  } else if (style === 6) {
    // Blouse: fem = adorable Peter Pan collar + dainty bow + pleats; masc = crisp camp-collar dress shirt
    if (fem) {
      hrow(b, yt, 15, 16, PAL.skin);
      hrow(b, yt, 12, 14, PAL.hoodHi); hrow(b, yt, 17, 19, PAL.hoodHi);
      hrow(b, yt + 1, 13, 14, PAL.hoodHi); hrow(b, yt + 1, 17, 18, PAL.hoodHi);
      // Tiny ribbon bow at throat
      p(b, 14, yt + 2, PAL.cord); p(b, 17, yt + 2, PAL.cord);
      p(b, 15, yt + 2, PAL.hoodHi); p(b, 16, yt + 2, PAL.hoodHi);
      vcol(b, 15, yt + 3, hemY - 1, PAL.cord);
      for (let y = yt + 4; y <= hemY - 2; y += 2) p(b, 15, y, PAL.hoodHi);
      // Soft vertical pintucks
      vcol(b, 13, yt + 4, hemY - 2, PAL.hoodLit);
      vcol(b, 18, yt + 4, hemY - 2, PAL.hoodDark);
    } else {
      // Masculine relaxed camp-collar open blouse
      hrow(b, yt, 14, 17, PAL.skin);
      hrow(b, yt + 1, 15, 16, PAL.skin);
      p(b, 12, yt, PAL.hoodHi); p(b, 13, yt, PAL.hoodHi);
      p(b, 18, yt, PAL.hoodHi); p(b, 19, yt, PAL.hoodHi);
      p(b, 13, yt + 1, PAL.hoodHi); p(b, 14, yt + 1, PAL.cord);
      p(b, 17, yt + 1, PAL.cord); p(b, 18, yt + 1, PAL.hoodHi);
      vcol(b, 15, yt + 2, hemY - 1, PAL.cord);
      for (let y = yt + 3; y <= hemY - 2; y += 2) p(b, 15, y, PAL.hoodHi);
    }
  } else if (style === 7) {
    // Cardigan: open V-neck knit sweater over cream inner tee + buttons + patch pockets
    hrow(b, yt, 14, 17, PAL.skin);
    hrow(b, yt + 1, 14, 17, PAL.badge);
    vcol(b, 15, yt + 2, hemY - 1, PAL.badge);
    vcol(b, 16, yt + 2, hemY - 1, PAL.lensHi);
    // Ribbed cardigan placket + wooden buttons
    vcol(b, 14, yt + 1, hemY - 1, PAL.cord);
    vcol(b, 17, yt + 1, hemY - 1, PAL.cord);
    for (let y = yt + 3; y <= hemY - 2; y += 2) p(b, 17, y, PAL.hoodHi);
    // Twin lower patch pockets
    hrow(b, yt + 6, 12, 13, PAL.hoodDark); p(b, 12, yt + 7, PAL.hoodLit);
    hrow(b, yt + 6, 18, 19, PAL.hoodDark); p(b, 19, yt + 7, PAL.hoodDark);
  } else if (style === 8) {
    // Polo: crisp folded collar with cream trim + 2-button placket + teal chest badge
    hrow(b, yt, 14, 17, PAL.skin);
    hrow(b, yt, 12, 13, PAL.badge); hrow(b, yt, 18, 19, PAL.badge);
    p(b, 13, yt + 1, PAL.cord); p(b, 18, yt + 1, PAL.cord);
    vcol(b, 15, yt + 1, yt + 3, PAL.cord);
    p(b, 15, yt + 2, PAL.badge); p(b, 15, yt + 3, PAL.badge);
    p(b, 18, yt + 3, PAL.tealHi); p(b, 19, yt + 3, PAL.teal);
  } else if (style === 9) {
    // Blazer: tailored jacket lapels + crisp cream V shirt + teal pocket square + single button
    hrow(b, yt, 14, 17, PAL.skin);
    hrow(b, yt + 1, 15, 16, PAL.badge);
    hrow(b, yt + 2, 15, 16, PAL.badge);
    p(b, 15, yt + 3, PAL.lensHi); p(b, 16, yt + 3, PAL.badge);
    // Structured notched lapels
    p(b, 13, yt, PAL.hoodHi); p(b, 14, yt + 1, PAL.hoodHi); p(b, 14, yt + 2, PAL.hoodLit); p(b, 14, yt + 3, PAL.cord);
    p(b, 18, yt, PAL.hoodLit); p(b, 17, yt + 1, PAL.hoodLit); p(b, 17, yt + 2, PAL.hoodDark); p(b, 17, yt + 3, PAL.cord);
    // Single tailored center button + pocket square
    vcol(b, 15, yt + 4, hemY - 1, PAL.cord);
    p(b, 16, yt + 5, PAL.hoodHi);
    hrow(b, yt + 3, 18, 19, PAL.tealHi);
    hrow(b, yt + 4, 18, 19, PAL.hoodDark);
  } else if (style === 10) {
    // Vest: knit waistcoat worn over crisp cream collared shirt
    hrow(b, yt, 14, 17, PAL.skin);
    hrow(b, yt, 12, 13, PAL.badge); hrow(b, yt, 18, 19, PAL.badge);
    p(b, 14, yt + 1, PAL.badge); p(b, 15, yt + 1, PAL.badge); p(b, 16, yt + 1, PAL.badge); p(b, 17, yt + 1, PAL.lensHi);
    p(b, 15, yt + 2, PAL.badge); p(b, 16, yt + 2, PAL.lensHi);
    // Argyle diamond accent on vest front
    p(b, 15, yt + 4, PAL.hoodHi); p(b, 16, yt + 4, PAL.hoodHi);
    p(b, 14, yt + 5, PAL.cord); p(b, 15, yt + 5, PAL.badge); p(b, 16, yt + 5, PAL.tealHi); p(b, 17, yt + 5, PAL.cord);
    p(b, 15, yt + 6, PAL.hoodHi); p(b, 16, yt + 6, PAL.hoodDark);
  } else if (style === 11) {
    // Turtleneck: high folded ribbed neckband + clean vertical knit ribs
    hrow(b, yt - 1, 13, 18, PAL.hoodLit);
    hrow(b, yt, 13, 18, PAL.hoodHi);
    hrow(b, yt + 1, 13, 18, PAL.cord);
    for (const x of [13, 15, 17]) p(b, x, yt, PAL.hoodLit);
    for (const rx of [13, 15, 17, 19]) {
      vcol(b, rx, yt + 2, hemY - 1, rx === 19 ? PAL.hoodDark : PAL.hoodLit);
    }
  } else if (style === 12) {
    // Varsity jacket: snap placket, striped collar/hem, cream varsity patch
    hrow(b, yt, 13, 18, PAL.teal);
    hrow(b, yt, 14, 17, PAL.badge);
    vcol(b, 15, yt + 1, hemY - 1, PAL.cord);
    for (let y = yt + 2; y <= hemY - 2; y += 2) p(b, 16, y, PAL.badge);
    // Chest letter patch
    p(b, 12, yt + 3, PAL.badge); p(b, 13, yt + 3, PAL.badge);
    p(b, 12, yt + 4, PAL.badge); p(b, 13, yt + 4, PAL.teal);
    // Striped varsity waist rib
    hrow(b, hemY - 1, 11, 20, PAL.badge);
    hrow(b, hemY, 11, 20, PAL.teal);
  } else if (style === 13) {
    // Trench coat: storm collar, double-breasted buttons, belted waist + teal buckle
    hrow(b, yt, 13, 18, PAL.hoodHi);
    hrow(b, yt, 15, 16, PAL.skin);
    hrow(b, yt + 1, 14, 17, PAL.cord);
    // Double-breasted buttons
    for (const by of [yt + 2, yt + 4]) {
      p(b, 13, by, PAL.cord); p(b, 18, by, PAL.cord);
    }
    // Crisp waist belt + teal buckle
    hrow(b, yt + 6, 11, 20, PAL.cord);
    hrow(b, yt + 6, 15, 16, PAL.tealHi);
    // Coat split hem
    vcol(b, 15, yt + 7, hemY, PAL.cord);
    p(b, 11, hemY, PAL.hoodDark); p(b, 20, hemY, PAL.hoodDark);
  } else if (style === 14) {
    // Flannel: crisp collar + woven tartan check across torso + flap pocket
    hrow(b, yt, 14, 17, PAL.skin);
    p(b, 12, yt, PAL.hoodHi); p(b, 13, yt, PAL.hoodHi);
    p(b, 18, yt, PAL.hoodLit); p(b, 19, yt, PAL.hoodLit);
    for (let y = yt + 2; y <= hemY - 1; y++) {
      for (let x = 11; x <= 20; x++) {
        if ((y - yt) % 3 === 0 && (x - 11) % 3 === 0) p(b, x, y, PAL.cord);
        else if ((y - yt) % 3 === 0 || (x - 11) % 3 === 0) p(b, x, y, PAL.hoodDark);
        else if ((y + x) % 4 === 0) p(b, x, y, PAL.hoodLit);
      }
    }
    vcol(b, 15, yt + 1, hemY - 1, PAL.cord);
    p(b, 15, yt + 3, PAL.badge); p(b, 15, yt + 5, PAL.badge);
  } else if (style === 15) {
    // Jersey: sporty raglan stripe, cream torso band, teal collar & chest number
    hrow(b, yt, 13, 18, PAL.teal);
    hrow(b, yt, 14, 17, PAL.skin);
    hrow(b, yt + 3, 11, 20, PAL.badge);
    hrow(b, yt + 4, 11, 20, PAL.badge);
    p(b, 14, yt + 3, PAL.teal); p(b, 15, yt + 3, PAL.teal); p(b, 17, yt + 3, PAL.teal);
    p(b, 15, yt + 4, PAL.teal); p(b, 17, yt + 4, PAL.teal);
    hrow(b, hemY, 11, 20, PAL.teal);
  } else if (style === 16) {
    // Poncho: cozy V-neck woven shawl with cream/teal horizontal border + tasseled hem
    hrow(b, yt, 14, 17, PAL.skin);
    p(b, 13, yt, PAL.hoodHi); p(b, 18, yt, PAL.hoodHi);
    p(b, 14, yt + 1, PAL.hoodHi); p(b, 15, yt + 1, PAL.skin); p(b, 16, yt + 1, PAL.skin); p(b, 17, yt + 1, PAL.hoodHi);
    hrow(b, yt + 2, 15, 16, PAL.cord);
    // Decorative woven horizontal stripes
    hrow(b, yt + 5, 11, 20, PAL.teal);
    for (let x = 11; x <= 20; x++) {
      p(b, x, yt + 6, (x & 1) === 0 ? PAL.badge : PAL.hoodLit);
      p(b, x, yt + 7, PAL.cord);
    }
    // Fringed tassel hem
    for (let x = 11; x <= 20; x++) {
      p(b, x, hemY, (x & 1) === 0 ? PAL.badge : PAL.hoodDark);
    }
  } else if (style === 17) {
    // Santa coat: fluffy white collar, center placket, fur hem, buckled belt
    hrow(b, yt, 12, 19, PAL.badge);
    hrow(b, yt, 14, 17, PAL.skin);
    vcol(b, 15, yt + 1, hemY - 1, PAL.badge);
    vcol(b, 16, yt + 1, hemY - 1, PAL.lensHi);
    hrow(b, yt + 5, 11, 20, PAL.cord);
    hrow(b, yt + 5, 15, 16, PAL.tealHi);
    hrow(b, hemY - 1, 11, 20, PAL.badge);
    hrow(b, hemY, 11, 20, PAL.lensHi);
  } else if (style === 18) {
    // Holiday sweater: snow-scallop yoke, diamond ornament band, ribbed hem
    hrow(b, yt, 13, 18, PAL.badge);
    hrow(b, yt + 1, 14, 17, PAL.skin);
    for (let x = 11; x <= 20; x++) {
      p(b, x, yt + 2, (x & 1) === 0 ? PAL.badge : PAL.hoodLit);
      p(b, x, yt + 3, (x & 1) === 1 ? PAL.badge : PAL.hood);
    }
    hrow(b, yt + 5, 11, 20, PAL.teal);
    p(b, 13, yt + 5, PAL.badge); p(b, 16, yt + 5, PAL.hoodHi); p(b, 19, yt + 5, PAL.badge);
    hrow(b, hemY, 11, 20, PAL.teal);
  } else if (style === 19) {
    // Witch cloak: layered shoulder capelet, scalloped edge, teal throat clasp
    hrow(b, yt, 13, 18, PAL.cord);
    hrow(b, yt, 14, 17, PAL.skin);
    hrow(b, yt + 1, 11, 20, PAL.hoodDark);
    hrow(b, yt + 2, 11, 20, PAL.hoodDark);
    p(b, 15, yt + 1, PAL.tealHi); p(b, 16, yt + 1, PAL.badge);
    for (let x = 11; x <= 20; x++) {
      p(b, x, yt + 3, (x & 1) === 0 ? PAL.hoodDark : PAL.cord);
      p(b, x, hemY, (x & 1) === 0 ? PAL.cord : PAL.hoodDark);
    }
    vcol(b, 15, yt + 4, hemY - 1, PAL.cord);
  } else if (style === 20) {
    // Skeleton tee: crisp white sternum & ribcage graphic on torso
    hrow(b, yt, 14, 17, PAL.skin);
    hrow(b, yt, 13, 13, PAL.badge); p(b, 18, yt, PAL.badge);
    vcol(b, 15, yt + 1, hemY - 2, PAL.badge);
    vcol(b, 16, yt + 1, hemY - 2, PAL.lensHi);
    for (const ry of [yt + 2, yt + 4, yt + 6]) {
      hrow(b, ry, 13, 18, PAL.badge);
      p(b, 13, ry, PAL.lensHi); p(b, 18, ry, PAL.lensHi);
    }
    p(b, 14, hemY - 1, PAL.badge); p(b, 17, hemY - 1, PAL.badge);
  } else if (style === 21) {
    // Tang jacket: stand-up Mandarin collar, center silk frog clasps, cream hem
    hrow(b, yt - 1, 14, 17, PAL.hoodLit);
    hrow(b, yt, 13, 18, PAL.badge);
    hrow(b, yt, 15, 16, PAL.skin);
    vcol(b, 15, yt + 1, hemY - 1, PAL.cord);
    for (const by of [yt + 2, yt + 4, yt + 6]) {
      hrow(b, by, 14, 17, PAL.badge);
      p(b, 15, by, PAL.hoodHi);
    }
    hrow(b, hemY, 11, 20, PAL.badge);
  } else if (style === 22) {
    // Qipao (fem-only): fitted Mandarin collar, diagonal frog placket, teal trim
    hrow(b, yt - 1, 14, 17, PAL.tealHi);
    hrow(b, yt, 13, 18, PAL.teal);
    hrow(b, yt, 15, 16, PAL.skin);
    p(b, 14, yt + 1, PAL.badge); p(b, 15, yt + 1, PAL.badge); p(b, 16, yt + 1, PAL.teal);
    p(b, 16, yt + 2, PAL.badge); p(b, 17, yt + 2, PAL.teal);
    p(b, 18, yt + 3, PAL.badge); p(b, 18, yt + 4, PAL.teal);
    vcol(b, 18, yt + 5, hemY - 1, PAL.teal);
    p(b, 15, yt + 2, PAL.hoodHi); p(b, 17, yt + 3, PAL.hoodHi); p(b, 18, yt + 6, PAL.badge);
    hrow(b, hemY, 11, 20, PAL.teal);
  }
}

function drawTopBackDetails(b, style, yt, hemY) {
  const fem = isFem();
  if (style === 0) {
    // Compact cozy hood resting neatly across upper back
    hrow(b, yt + 1, 12, 19, PAL.hoodLit);
    hrow(b, yt + 2, 12, 19, PAL.hoodLit);
    hrow(b, yt + 3, 12, 19, PAL.hood);
    hrow(b, yt + 4, 13, 18, PAL.hood);
    hrow(b, yt + 5, 13, 18, PAL.hoodDark);
    p(b, 12, yt + 1, PAL.hoodHi); p(b, 13, yt + 1, PAL.hoodHi);
    p(b, 19, yt + 2, PAL.hoodDark); p(b, 19, yt + 3, PAL.hoodDark);
    vcol(b, 15, yt + 6, hemY - 1, PAL.hoodDark);
  } else if (style === 1) {
    hrow(b, yt, 14, 17, PAL.cord);
    hrow(b, yt + 1, 14, 17, PAL.hoodLit);
  } else if (style === 2) {
    // Tank top back: matching rounded bare shoulders + smooth curved U-back
    hrow(b, hemY, 11, 20, PAL.hoodDark);
    if (fem) {
      hrow(b, yt - 1, 13, 18, PAL.skin);
      hrow(b, yt, 11, 20, PAL.skin);
      p(b, 11, yt, PAL.skinLit); p(b, 12, yt, PAL.skinLit);
      p(b, 19, yt, PAL.skShade2); p(b, 20, yt, PAL.skShade2);
      p(b, 11, yt + 1, PAL.skinLit); p(b, 12, yt + 1, PAL.skinLit);
      p(b, 19, yt + 1, PAL.skin); p(b, 20, yt + 1, PAL.skShade2);
      p(b, 11, yt + 2, PAL.skinLit); p(b, 20, yt + 2, PAL.skShade2);
      hrow(b, yt, 14, 17, PAL.skin);
      hrow(b, yt + 1, 15, 16, PAL.skin);
      p(b, 14, yt + 1, PAL.hoodLit); p(b, 17, yt + 1, PAL.hood);
      hrow(b, yt + 2, 15, 16, PAL.hoodDark);
      vcol(b, 13, yt - 1, yt + 2, PAL.hoodLit);
      vcol(b, 18, yt - 1, yt + 2, PAL.hood);
      p(b, 18, yt + 2, PAL.hoodDark);
      hrow(b, hemY - 1, 11, 20, PAL.hood);
      hrow(b, hemY - 1, 11, 13, PAL.hoodLit);
      p(b, 20, hemY - 1, PAL.hoodDark);
    } else {
      hrow(b, yt - 1, 11, 20, PAL.skin);
      p(b, 11, yt - 1, PAL.skinLit); p(b, 20, yt - 1, PAL.skShade2);
      p(b, 11, yt, PAL.skinLit); p(b, 20, yt, PAL.skShade2);
      p(b, 11, yt + 1, PAL.skinLit); p(b, 20, yt + 1, PAL.skShade2);
      hrow(b, yt, 14, 17, PAL.skin);
      hrow(b, yt + 1, 15, 16, PAL.skin);
      p(b, 14, yt + 1, PAL.hoodLit); p(b, 17, yt + 1, PAL.hoodDark);
      hrow(b, yt + 2, 15, 16, PAL.hoodDark);
      vcol(b, 12, yt - 1, yt + 1, PAL.hoodLit);
      vcol(b, 13, yt - 1, yt + 1, PAL.hood);
      vcol(b, 18, yt - 1, yt + 1, PAL.hood);
      vcol(b, 19, yt - 1, yt + 1, PAL.hoodDark);
      p(b, 11, yt + 2, PAL.hoodLit); p(b, 20, yt + 2, PAL.hoodDark);
      hrow(b, hemY - 1, 11, 20, PAL.hood);
      hrow(b, hemY - 1, 11, 13, PAL.hoodLit);
      p(b, 20, hemY - 1, PAL.hoodDark);
    }
  } else if (style === 3) {
    hrow(b, yt, 13, 18, PAL.cord);
    for (const x of [13, 15, 17]) p(b, x, yt, PAL.hoodHi);
    hrow(b, yt + 3, 12, 19, PAL.hoodLit);
    for (let x = 12; x <= 19; x++) {
      p(b, x, yt + 4, (x % 2 === 0) ? PAL.hoodHi : PAL.cord);
      p(b, x, yt + 5, (x % 2 === 0) ? PAL.hoodLit : PAL.hoodHi);
    }
    hrow(b, yt + 6, 12, 19, PAL.hoodDark);
  } else if (style === 4) {
    hrow(b, yt, 13, 18, PAL.hoodHi);
    hrow(b, yt + 2, 11, 20, PAL.hoodDark); // tailored back yoke
    vcol(b, 15, yt + 3, hemY - 1, PAL.cord);
  } else if (style === 5) {
    // Kimono back collar + obi + sculptural butterfly obi bow!
    hrow(b, yt, 13, 18, PAL.hoodHi);
    hrow(b, yt + 1, 14, 17, PAL.cord);
    vcol(b, 15, yt + 2, yt + 4, PAL.hoodDark);
    // Obi sash
    hrow(b, yt + 6, 11, 20, PAL.cord);
    hrow(b, yt + 7, 11, 20, PAL.cord);
    // Sculptural obi bow loops (left 12..14, right 17..19, knot 15..16)
    hrow(b, yt + 4, 12, 14, PAL.hoodHi); hrow(b, yt + 4, 17, 19, PAL.hoodHi);
    hrow(b, yt + 5, 12, 14, PAL.hoodLit); hrow(b, yt + 5, 17, 19, PAL.hoodLit);
    p(b, 14, yt + 5, PAL.cord); p(b, 17, yt + 5, PAL.cord);
    hrow(b, yt + 5, 15, 16, PAL.tealHi);
    hrow(b, yt + 6, 15, 16, PAL.teal);
    // Ribbon tails
    p(b, 13, yt + 8, PAL.cord); p(b, 14, yt + 8, PAL.hoodHi);
    p(b, 17, yt + 8, PAL.hoodHi); p(b, 18, yt + 8, PAL.cord);
  } else if (style === 6) {
    hrow(b, yt, 13, 18, PAL.hoodHi);
    hrow(b, yt + 1, 14, 17, PAL.hoodLit);
    vcol(b, 15, yt + 2, hemY - 2, PAL.hoodDark);
  } else if (style === 7) {
    // Cardigan back
    hrow(b, yt, 13, 18, PAL.cord);
    hrow(b, yt + 1, 13, 18, PAL.hoodLit);
    vcol(b, 13, yt + 3, hemY - 2, PAL.hoodLit);
    vcol(b, 18, yt + 3, hemY - 2, PAL.hoodDark);
  } else if (style === 8) {
    // Polo back
    hrow(b, yt, 13, 18, PAL.badge);
    hrow(b, yt + 1, 13, 18, PAL.hoodDark);
  } else if (style === 9) {
    // Blazer back with center vent
    hrow(b, yt, 13, 18, PAL.hoodHi);
    hrow(b, yt + 2, 11, 20, PAL.hoodDark);
    vcol(b, 15, yt + 6, hemY, PAL.cord);
  } else if (style === 10) {
    // Vest back over cream collar
    hrow(b, yt, 13, 18, PAL.badge);
    hrow(b, yt + 1, 12, 19, PAL.hoodDark);
  } else if (style === 11) {
    // Turtleneck back
    hrow(b, yt - 1, 13, 18, PAL.hoodLit);
    hrow(b, yt, 13, 18, PAL.hoodHi);
    hrow(b, yt + 1, 13, 18, PAL.cord);
    for (const rx of [13, 15, 17, 19]) vcol(b, rx, yt + 2, hemY - 1, rx === 19 ? PAL.hoodDark : PAL.hoodLit);
  } else if (style === 12) {
    // Varsity back
    hrow(b, yt, 13, 18, PAL.teal);
    hrow(b, yt + 3, 13, 18, PAL.badge);
    hrow(b, yt + 4, 14, 17, PAL.badge);
    hrow(b, hemY - 1, 11, 20, PAL.badge);
    hrow(b, hemY, 11, 20, PAL.teal);
  } else if (style === 13) {
    // Trench back storm flap + waist belt
    hrow(b, yt, 13, 18, PAL.hoodHi);
    hrow(b, yt + 2, 11, 20, PAL.hoodDark);
    hrow(b, yt + 3, 12, 19, PAL.hoodLit);
    hrow(b, yt + 6, 11, 20, PAL.cord);
    vcol(b, 15, yt + 7, hemY, PAL.cord);
  } else if (style === 14) {
    // Flannel back plaid
    hrow(b, yt, 13, 18, PAL.hoodHi);
    for (let y = yt + 2; y <= hemY - 1; y++) {
      for (let x = 11; x <= 20; x++) {
        if ((y - yt) % 3 === 0 && (x - 11) % 3 === 0) p(b, x, y, PAL.cord);
        else if ((y - yt) % 3 === 0 || (x - 11) % 3 === 0) p(b, x, y, PAL.hoodDark);
        else if ((y + x) % 4 === 0) p(b, x, y, PAL.hoodLit);
      }
    }
  } else if (style === 15) {
    // Jersey back stripes
    hrow(b, yt, 13, 18, PAL.teal);
    hrow(b, yt + 3, 11, 20, PAL.badge);
    hrow(b, yt + 4, 11, 20, PAL.badge);
    hrow(b, hemY, 11, 20, PAL.teal);
  } else if (style === 16) {
    // Poncho back woven stripe + tassels
    hrow(b, yt, 13, 18, PAL.hoodHi);
    hrow(b, yt + 5, 11, 20, PAL.teal);
    for (let x = 11; x <= 20; x++) {
      p(b, x, yt + 6, (x & 1) === 0 ? PAL.badge : PAL.hoodLit);
      p(b, x, yt + 7, PAL.cord);
      p(b, x, hemY, (x & 1) === 0 ? PAL.badge : PAL.hoodDark);
    }
  } else if (style === 17) {
    hrow(b, yt, 12, 19, PAL.badge);
    hrow(b, yt + 5, 11, 20, PAL.cord);
    hrow(b, hemY - 1, 11, 20, PAL.badge);
    hrow(b, hemY, 11, 20, PAL.lensHi);
  } else if (style === 18) {
    hrow(b, yt, 13, 18, PAL.badge);
    for (let x = 11; x <= 20; x++) {
      p(b, x, yt + 2, (x & 1) === 0 ? PAL.badge : PAL.hoodLit);
      p(b, x, yt + 3, (x & 1) === 1 ? PAL.badge : PAL.hood);
    }
    hrow(b, yt + 5, 11, 20, PAL.teal);
    hrow(b, hemY, 11, 20, PAL.teal);
  } else if (style === 19) {
    hrow(b, yt, 13, 18, PAL.cord);
    hrow(b, yt + 1, 11, 20, PAL.hoodDark);
    hrow(b, yt + 2, 11, 20, PAL.hoodDark);
    for (let x = 11; x <= 20; x++) {
      p(b, x, yt + 3, (x & 1) === 0 ? PAL.hoodDark : PAL.cord);
      p(b, x, hemY, (x & 1) === 0 ? PAL.cord : PAL.hoodDark);
    }
  } else if (style === 20) {
    vcol(b, 15, yt + 1, hemY - 2, PAL.badge);
    vcol(b, 16, yt + 1, hemY - 2, PAL.lensHi);
    for (const ry of [yt + 2, yt + 4, yt + 6]) {
      p(b, 14, ry, PAL.badge); p(b, 17, ry, PAL.badge);
    }
  } else if (style === 21) {
    hrow(b, yt - 1, 14, 17, PAL.hoodLit);
    hrow(b, yt, 13, 18, PAL.badge);
    vcol(b, 15, yt + 1, hemY - 1, PAL.cord);
    hrow(b, hemY, 11, 20, PAL.badge);
  } else if (style === 22) {
    hrow(b, yt - 1, 14, 17, PAL.tealHi);
    hrow(b, yt, 13, 18, PAL.teal);
    vcol(b, 15, yt + 2, hemY - 1, PAL.cord);
    hrow(b, hemY, 11, 20, PAL.teal);
  }
}

function drawTopSideDetails(b, style, yt, hemY) {
  if (style === 0) {
    // Neat tucked hood behind neck (compact, NO awkward hump sticking out!)
    hrow(b, yt, 9, 13, PAL.hoodLit);
    hrow(b, yt + 1, 9, 12, PAL.hood);
    hrow(b, yt + 2, 10, 12, PAL.hoodDark);
    p(b, 9, yt, PAL.hoodHi);
    // Subtle front pocket line
    hrow(b, yt + 6, 16, 18, PAL.hoodDark);
  } else if (style === 1) {
    p(b, 16, yt, PAL.skin); p(b, 17, yt, PAL.skin); p(b, 18, yt, PAL.cord);
  } else if (style === 2) {
    // Tank top side: curved strap over the shoulder ridge, smooth bare front
    // collarbone cutout, subtle curved back/chest panels flanking the bare arm,
    // and clean straight hem.
    const fem = isFem();
    const xL = fem ? 12 : 11;
    // Bare front collarbone curving gently down to chest fabric
    hrow(b, yt, xL + 1, 18, PAL.skin);
    p(b, xL + 1, yt, PAL.skinLit);
    p(b, 18, yt, PAL.skShade2);
    hrow(b, yt + 1, 17, 19, PAL.skin);
    p(b, 19, yt + 1, PAL.skShade2);
    p(b, 17, yt + 2, PAL.hood); p(b, 18, yt + 2, PAL.hoodDark);
    // Tank strap smoothly connecting front & back over the shoulder top
    hrow(b, yt, 14, 16, PAL.hoodLit);
    p(b, 14, yt, PAL.hoodHi);
    hrow(b, yt + 1, 13, 16, PAL.hood);
    p(b, 13, yt + 1, PAL.hoodLit);
    p(b, 16, yt + 1, PAL.hoodDark);
    // Bare outer back-shoulder bevel + clean smooth hem
    p(b, xL, yt + 1, PAL.skinLit);
    hrow(b, hemY, xL, 19, PAL.hoodDark);
    hrow(b, hemY - 1, xL, 19, PAL.hood);
    p(b, xL, hemY - 1, PAL.hoodLit);
    p(b, 19, hemY - 1, PAL.hoodDark);
  } else if (style === 3) {
    hrow(b, yt, 14, 18, PAL.cord);
    hrow(b, yt + 3, 11, 18, PAL.hoodLit);
    for (let x = 11; x <= 18; x++) {
      p(b, x, yt + 4, (x % 2 === 0) ? PAL.hoodHi : PAL.cord);
      p(b, x, yt + 5, (x % 2 === 0) ? PAL.hoodLit : PAL.hoodHi);
    }
    hrow(b, yt + 6, 11, 18, PAL.hoodDark);
  } else if (style === 4) {
    p(b, 15, yt, PAL.hoodHi); p(b, 16, yt, PAL.hoodHi); p(b, 17, yt, PAL.skin);
    vcol(b, 18, yt + 2, hemY - 1, PAL.cord);
    for (let y = yt + 3; y <= hemY - 2; y += 2) p(b, 18, y, PAL.hoodHi);
  } else if (style === 5) {
    // Kimono side collar + obi + neat back bow bulge
    p(b, 16, yt, PAL.hoodHi); p(b, 17, yt, PAL.hoodHi); p(b, 18, yt, PAL.hoodLit);
    p(b, 17, yt + 1, PAL.hoodHi); p(b, 18, yt + 1, PAL.cord);
    hrow(b, yt + 6, 11, 19, PAL.cord);
    hrow(b, yt + 7, 11, 19, PAL.hoodLit);
    // Back obi bow silhouette at x=9..10
    p(b, 9, yt + 5, PAL.hoodHi); p(b, 10, yt + 5, PAL.hoodLit);
    p(b, 8, yt + 6, PAL.cord); p(b, 9, yt + 6, PAL.hoodHi); p(b, 10, yt + 6, PAL.cord);
    p(b, 8, yt + 7, PAL.cord); p(b, 9, yt + 7, PAL.hoodLit); p(b, 10, yt + 7, PAL.cord);
    p(b, 9, yt + 8, PAL.hoodDark); p(b, 10, yt + 8, PAL.cord);
  } else if (style === 6) {
    p(b, 16, yt, PAL.hoodHi); p(b, 17, yt, PAL.hoodHi); p(b, 18, yt, PAL.hoodLit);
    vcol(b, 18, yt + 2, hemY - 1, PAL.cord);
    for (let y = yt + 3; y <= hemY - 2; y += 2) p(b, 18, y, PAL.hoodHi);
  } else if (style === 7) {
    // Cardigan side
    p(b, 17, yt, PAL.badge); p(b, 18, yt, PAL.badge);
    vcol(b, 18, yt + 1, hemY - 1, PAL.cord);
    hrow(b, yt + 6, 15, 17, PAL.hoodDark);
  } else if (style === 8) {
    // Polo side
    p(b, 15, yt, PAL.badge); p(b, 16, yt, PAL.badge); p(b, 17, yt, PAL.skin);
  } else if (style === 9) {
    // Blazer side
    p(b, 16, yt, PAL.hoodHi); p(b, 17, yt, PAL.badge); p(b, 18, yt, PAL.badge);
    vcol(b, 18, yt + 2, hemY - 1, PAL.cord);
    p(b, 17, yt + 5, PAL.hoodHi);
  } else if (style === 10) {
    // Vest side
    p(b, 15, yt, PAL.badge); p(b, 16, yt, PAL.badge); p(b, 17, yt, PAL.badge);
    p(b, 16, yt + 5, PAL.badge); p(b, 17, yt + 5, PAL.tealHi);
  } else if (style === 11) {
    // Turtleneck side
    hrow(b, yt - 1, 13, 18, PAL.hoodLit);
    hrow(b, yt, 13, 18, PAL.hoodHi);
    hrow(b, yt + 1, 13, 18, PAL.cord);
  } else if (style === 12) {
    // Varsity side
    hrow(b, yt, 13, 18, PAL.teal);
    hrow(b, hemY - 1, 11, 19, PAL.badge);
    hrow(b, hemY, 11, 19, PAL.teal);
  } else if (style === 13) {
    // Trench side belt + storm collar
    hrow(b, yt, 13, 18, PAL.hoodHi);
    hrow(b, yt + 6, 11, 19, PAL.cord);
    p(b, 18, yt + 6, PAL.tealHi);
  } else if (style === 14) {
    // Flannel side plaid
    p(b, 16, yt, PAL.hoodHi); p(b, 17, yt, PAL.skin);
    for (let y = yt + 2; y <= hemY - 1; y++) {
      for (let x = 11; x <= 19; x++) {
        if ((y - yt) % 3 === 0 && (x - 11) % 3 === 0) p(b, x, y, PAL.cord);
        else if ((y - yt) % 3 === 0 || (x - 11) % 3 === 0) p(b, x, y, PAL.hoodDark);
      }
    }
  } else if (style === 15) {
    // Jersey side
    hrow(b, yt, 13, 18, PAL.teal);
    hrow(b, yt + 3, 11, 19, PAL.badge);
    hrow(b, yt + 4, 11, 19, PAL.badge);
    hrow(b, hemY, 11, 19, PAL.teal);
  } else if (style === 16) {
    // Poncho side
    hrow(b, yt + 5, 11, 19, PAL.teal);
    for (let x = 11; x <= 19; x++) {
      p(b, x, yt + 6, (x & 1) === 0 ? PAL.badge : PAL.hoodLit);
      p(b, x, hemY, (x & 1) === 0 ? PAL.badge : PAL.hoodDark);
    }
  } else if (style === 17) {
    hrow(b, yt, 12, 18, PAL.badge);
    hrow(b, yt + 5, 11, 19, PAL.cord);
    p(b, 18, yt + 5, PAL.tealHi);
    hrow(b, hemY - 1, 11, 19, PAL.badge);
    hrow(b, hemY, 11, 19, PAL.lensHi);
  } else if (style === 18) {
    hrow(b, yt, 13, 18, PAL.badge);
    for (let x = 11; x <= 19; x++) {
      p(b, x, yt + 2, (x & 1) === 0 ? PAL.badge : PAL.hoodLit);
    }
    hrow(b, yt + 5, 11, 19, PAL.teal);
    hrow(b, hemY, 11, 19, PAL.teal);
  } else if (style === 19) {
    hrow(b, yt, 12, 18, PAL.cord);
    hrow(b, yt + 1, 11, 19, PAL.hoodDark);
    hrow(b, yt + 2, 11, 19, PAL.hoodDark);
    p(b, 18, yt + 1, PAL.tealHi);
    for (let x = 11; x <= 19; x++) p(b, x, hemY, (x & 1) === 0 ? PAL.cord : PAL.hoodDark);
  } else if (style === 20) {
    for (const ry of [yt + 2, yt + 4, yt + 6]) {
      p(b, 16, ry, PAL.badge); p(b, 17, ry, PAL.badge);
    }
  } else if (style === 21) {
    hrow(b, yt - 1, 13, 18, PAL.hoodLit);
    hrow(b, yt, 12, 18, PAL.badge);
    p(b, 17, yt + 2, PAL.badge); p(b, 17, yt + 4, PAL.badge);
    hrow(b, hemY, 11, 19, PAL.badge);
  } else if (style === 22) {
    hrow(b, yt - 1, 13, 18, PAL.tealHi);
    hrow(b, yt, 12, 18, PAL.teal);
    p(b, 17, yt + 2, PAL.badge);
    hrow(b, hemY, 11, 19, PAL.teal);
  }
}

const NEW_TOP_BASE = { 23: 13, 24: 4, 25: 15, 26: 9, 27: 16, 28: 7 };

function drawNewTopDecor(b, style, cfg, yt, hemY) {
  const wide = cfg.view === "S" || cfg.view === "N";
  const xr = wide ? 20 : 19;
  if (style === 23) {
    // Rain slicker: glossy placket, bright metal snaps and reflective hem stripe.
    restyle(b, yt, hemY, 8, 23, (x, y) => {
      if (y === hemY) return "tealHi";
      if ((x + 0) === 15 && wide && (y === yt || y === hemY - 1)) return "hoodHi";
      if ((Flags(wide, y, yt, 2) && x === 15) || (!wide && x === 17 && (y - yt) % 2 === 0)) return "cord";
      if (y === yt + 1 && wide && x >= 12 && x <= 19) return "hoodHi";
      return null;
    });
    if (wide) {
      for (const dy of [2, 5, 7]) p(b, 15, yt + dy, PAL.glassHi);
    } else {
      for (const dy of [2, 5, 7]) p(b, 17, yt + dy, PAL.glassHi);
    }
    for (const [dx, dy] of [[0, 3], [3, 6], [-3, 4]]) p(b, wide ? 11 + dx : 13 + dx, yt + dy, PAL.tealHi);
    return;
  }
  if (style === 24) {
    // Hawaiian shirt: tropical floral clusters scattered across the garment.
    restyle(b, yt, hemY, 7, 24, (x, y) => {
      const k = (x * 2 + y * 3) % 11;
      if (k === 0) return "hatHi";
      if (k === 1 && ((x + y) % 2) === 0) return "tealHi";
      if (k === 5) return "irisHi";
      if (k === 6) return "teal";
      if (k === 8) return "badge";
      if (y === yt && ((wide && x >= 14 && x <= 17) || (!wide && x >= 16 && x <= 18))) return "skin";
      return null;
    });
    if (wide) {
      for (const [fx, fy, c] of [[12, 3, "hatHi"], [18, 5, "tealHi"], [14, 7, "irisHi"], [19, 2, "teal"]]) {
        p(b, fx, yt + fy, PAL[c === "teal" ? "tealHi" : c]);
      }
    } else {
      for (const [fx, fy] of [[14, 3], [18, 6]]) p(b, fx, yt + fy, PAL.hatHi);
    }
    return;
  }
  if (style === 25) {
    // Rugby jersey: bold contrasting hoops, crisp collar and chest crest.
    restyle(b, yt, hemY, 7, 24, (x, y) => {
      const row = y - yt;
      if (row === 0) return "hoodDark";
      if (row === 1) return "badge";
      if (row % 4 === 0) return "teal";
      if (row % 4 === 1) return "hoodHi";
      if (row === hemY - yt) return "hoodDark";
      return null;
    });
    if (wide) {
      const cx = cfg.view === "S" ? 15 : 15;
      p(b, cx, yt + 4, PAL.badge);
      p(b, cx + 1, yt + 4, PAL.badge);
      p(b, cx, yt + 5, PAL.badge);
      p(b, cx + 1, yt + 5, PAL.badge);
      p(b, cx - 1, yt + 6, PAL.badge);
      p(b, cx + 2, yt + 6, PAL.badge);
    } else {
      p(b, 16, yt + 5, PAL.badge);
      p(b, 17, yt + 5, PAL.badge);
    }
    return;
  }
  if (style === 26) {
    // Denim jacket: contrast topstitching, brass buttons and patch pockets.
    restyle(b, yt, hemY, 7, 24, (x, y) => {
      if (y === hemY || y === yt + 1) return "hoodDark";
      if (y > yt + 2 && y < hemY && ((wide && (x === 12 || x === 19)) || (!wide && x === 16))) return "glassHi";
      if (wide && y >= yt + 4 && y <= yt + 6 && (x === 11 || x === 20)) return "hoodHi";
      return null;
    });
    if (wide) {
      for (const by of [2, 4, 6]) p(b, 15, yt + by, PAL.glassHi);
      hrow(b, yt + 6, 11, 14, PAL.hoodDark);
      if (cfg.view === "S") hrow(b, yt + 6, 17, 20, PAL.hoodDark);
    } else {
      for (const by of [2, 4, 6]) p(b, 17, yt + by, PAL.glassHi);
      p(b, 17, yt + 6, PAL.hoodDark);
    }
    return;
  }
  if (style === 27) {
    // Quilted parka: diamond stitched baffles sturdy toggles.
    restyle(b, yt, hemY, 7, 24, (x, y) => {
      if (y === hemY) return "teal";
      if (y === yt) return "hoodHi";
      const a = (x + y) % 4;
      const d = (x - y + 400) % 4;
      if (a === 0) return "cord";
      if (d === 0) return "hoodDark";
      if (a === 2 && d === 2) return "hoodLit";
      return null;
    });
    for (const by of [2, 5, 8]) {
      if (by <= hemY - yt) {
        const bx = wide ? 15 : 17;
        p(b, bx, yt + by, PAL.badge);
        p(b, bx + (wide ? 1 : 0), yt + by, PAL.glassLit);
      }
    }
    return;
  }
  if (style === 28) {
    // Cropped cardigan: bright ribbed hem, patch pockets and novelty buttons.
    restyle(b, yt, hemY, 7, 24, (x, y) => {
      if (y === hemY || y === hemY - 1) return ((x + y) % 2 === 0 ? "hatHi" : "hat");
      if (y === yt) return "hoodHi";
      if (wide && y >= yt + 4 && y <= yt + 6 && (x <= 13 || x >= 18)) return "teal";
      if (!wide && x >= 13 && x <= 15 && y >= yt + 4 && y <= yt + 6) return "teal";
      return null;
    });
    const bx = wide ? 15 : 17;
    for (const by of [2, 4, 6]) p(b, bx, yt + by, PAL.glassHi);
    return;
  }
}

function Flags(wide, y, yt, step) {
  return wide && ((y - yt) % step === 0);
}

function topCell(style, localIdx, gender = "masc") {
  const cfg = localFrameConfig(localIdx);
  if (!cfg) return new P.Buf(CW, CH);
  const pose = poseOfLocal(localIdx);
  return withOpts({ top: style, gender }, () => {
    const b = new P.Buf(CW, CH);
    const yt = cfg.sit ? 24 : (20 + cfg.bob);
    const hemY = cfg.sit ? (cfg.view === "N" ? 31 : 32) : (yt + 9);
    const baseStyle = NEW_TOP_BASE[style] ?? style;
    const accent = baseStyle === 3 ? [yt + 4, yt + 5] : null;

    if (cfg.view === "S") {
      drawTorsoBaseFront(b, yt, hemY, false);
      drawTopFrontDetails(b, baseStyle, yt, hemY);
      drawArmFrontStyled(b, "L", yt, cfg.sit ? 0 : pose.armL, baseStyle, { back: false, sit: cfg.sit, accentRows: accent });
      drawArmFrontStyled(b, "R", yt, cfg.sit ? 0 : pose.armR, baseStyle, { back: false, sit: cfg.sit, accentRows: accent });
    } else if (cfg.view === "N") {
      drawTorsoBaseFront(b, yt, hemY, true);
      drawTopBackDetails(b, baseStyle, yt, hemY);
      drawArmFrontStyled(b, "L", yt, cfg.sit ? 0 : pose.armL, baseStyle, { back: true, sit: cfg.sit, accentRows: accent });
      drawArmFrontStyled(b, "R", yt, cfg.sit ? 0 : pose.armR, baseStyle, { back: true, sit: cfg.sit, accentRows: accent });
    } else {
      // E (or mirrored for W): far arm peeks behind/front of torso, then torso, then near arm!
      if (!cfg.sit) drawFarArmSide(b, yt, baseStyle, pose.farArm, pose.farLift);
      drawTorsoBaseSide(b, yt, hemY);
      drawTopSideDetails(b, baseStyle, yt, hemY);
      drawNearArmSide(b, yt, baseStyle, cfg.sit ? 0 : pose.armSwing, cfg.sit ? 0 : pose.armLift, cfg.sit);
    }
    if (baseStyle !== style) drawNewTopDecor(b, style, cfg, yt, hemY);
    return cfg.mirror ? mirrorBuf(b) : b;
  });
}

// ---------------------------------------------------------------------------
// BOTTOMS (4 polished styles × Masc/Fem × S/N/E/W stand/walk + sitS/sitN/sitE/sitW)
// ---------------------------------------------------------------------------
function drawPelvisFront(b, back) {
  const fem = isFem();
  const xl = fem ? 12 : 11;
  const xr = fem ? 19 : 20;
  hrow(b, 28, xl, xr, PAL.jeans);
  hrow(b, 29, xl, xr, PAL.jeans);
  p(b, xl, 28, PAL.jeansLit); p(b, xl, 29, PAL.jeansLit);
  p(b, xr, 28, PAL.jeansDark); p(b, xr, 29, PAL.jeansDark);
  if (back && (OPTS.bottom === 0 || OPTS.bottom === 5 || OPTS.bottom === 12)) {
    // Cute subtle denim/utility back pocket stitch
    p(b, xl + 1, 29, PAL.jeansDark); p(b, xr - 1, 29, PAL.jeansDark);
  } else {
    p(b, 15, 29, PAL.jeansDark); p(b, 16, 29, PAL.jeansDark);
  }
  if (OPTS.bottom === 6) {
    // Jogger cream waist drawstring
    p(b, 14, 28, PAL.badge); p(b, 17, 28, PAL.badge);
    p(b, 14, 29, PAL.badge); p(b, 17, 29, PAL.badge);
  } else if (OPTS.bottom === 12) {
    // Workwear overalls brass/cream belt loops
    p(b, xl + 1, 28, PAL.badge); p(b, xr - 1, 28, PAL.badge);
    hrow(b, 28, 15, 16, PAL.tealHi);
  }
}

function drawLegColFront(b, xl, w, off, isL, style) {
  const top = 30;
  const bot = 33 + off;
  const shortsHem = Math.min(31, Math.max(top, bot - 2));
  const bermudaHem = Math.min(32, Math.max(top + 1, bot - 1));
  const capriHem = Math.min(32, Math.max(top + 1, bot - 1));
  for (let y = top; y <= bot; y++) {
    const bare =
      (style === 2 && y > shortsHem) ||
      (style === 11 && y > bermudaHem) ||
      (style === 8 && y > capriHem) ||
      ((style === 4 || style === 7) && y === bot);
    if (bare) {
      for (let k = 0; k < w; k++) {
        let c = PAL.skin;
        if (k === 0 && isL) c = PAL.skinLit;
        else if (k === w - 1) c = PAL.skShade2;
        p(b, xl + k, y, c);
      }
      continue;
    }
    for (let k = 0; k < w; k++) {
      let c = PAL.jeans;
      if (k === 0) c = isL ? PAL.jeansLit : PAL.jeansDark;
      else if (k === w - 1) c = PAL.jeansDark;
      else if ((style === 1 || style === 11) && k === 1 && y < bot) c = PAL.jeansHi;
      else if (style === 0 && k === 1 && y === top + 1) c = isL ? PAL.jeansHi : PAL.jeansLit;
      else if (style === 12 && y === top + 2 && k === 1) c = PAL.badge; // knee patch rivet
      else if (style === 13 && k === 1) c = isL ? PAL.jeansLit : PAL.jeans;
      p(b, xl + k, y, c);
    }
    // Side stripes / utility pockets
    if (style === 6 && y < bot) {
      p(b, isL ? xl : xl + w - 1, y, PAL.badge);
    } else if (style === 13 && y < bot) {
      p(b, isL ? xl : xl + w - 1, y, PAL.tealHi);
    } else if (style === 14 && y < bot) {
      p(b, isL ? xl : xl + w - 1, y, PAL.badge);
    } else if (style === 5 && (y === top + 1 || y === top + 2)) {
      const px = isL ? xl - 1 : xl + w;
      p(b, px, y, y === top + 1 ? PAL.jeansLit : PAL.jeansDark);
    } else if (style === 7 && y >= top && y < bot) {
      const px = isL ? xl - 1 : xl + w;
      p(b, px, y, isL ? PAL.jeansLit : PAL.jeansDark);
    }
  }
  if (style === 2) {
    hrow(b, shortsHem, xl, xl + w - 1, PAL.jeansDark);
    p(b, xl, shortsHem, isL ? PAL.jeansLit : PAL.jeans);
  } else if (style === 11) {
    hrow(b, bermudaHem, xl, xl + w - 1, PAL.jeansDark);
    p(b, xl + 1, bermudaHem, PAL.jeansHi);
  } else if (style === 8) {
    hrow(b, capriHem, xl, xl + w - 1, PAL.jeansDark);
    p(b, xl, capriHem, PAL.jeansLit);
  } else if (style === 4 || style === 7) {
    hrow(b, bot - 1, xl, xl + w - 1, isL ? PAL.jeansLit : PAL.jeans);
    if (style === 7) p(b, isL ? xl - 1 : xl + w, bot - 1, PAL.jeansDark);
  } else if (style === 1) {
    hrow(b, bot - 1, xl, xl + w - 1, isL ? PAL.jeansLit : PAL.jeans);
    hrow(b, bot, xl, xl + w - 1, PAL.jeansDark);
  } else if (style === 6 || style === 14) {
    hrow(b, bot, xl, xl + w - 1, PAL.badge);
    if (style === 14) hrow(b, Math.max(top, bot - 1), xl, xl + w - 1, PAL.teal);
  } else if (style === 12) {
    hrow(b, bot, xl, xl + w - 1, PAL.jeansLit);
    p(b, xl + w - 1, bot, PAL.jeansDark);
  } else {
    hrow(b, bot, xl, xl + w - 1, PAL.jeansDark);
  }
}

function drawSkirtFront(b, pose, back, variant = 3) {
  const fem = isFem();
  const sway = pose.legL > 0 ? 1 : pose.legL < 0 ? -1 : 0;
  // Long skirt (9) flows gracefully to row 36; Costume skirt (15) to row 35; Skirt (3) & Plaid skirt (10) end at 34.
  const isLong = variant === 9;
  const isPlaid = variant === 10;
  const isCostume = variant === 15;
  const rows = isLong
    ? (fem
        ? [
            [28, 12, 19], [29, 11, 20], [30, 10, 21], [31, 10, 21],
            [32, 9, 22], [33, 9, 22], [34, 8, 23], [35, 8, 23], [36, 8, 23],
          ]
        : [
            [28, 11, 20], [29, 11, 20], [30, 10, 21], [31, 10, 21],
            [32, 9, 22], [33, 9, 22], [34, 8, 23], [35, 8, 23], [36, 8, 23],
          ])
    : isCostume
      ? (fem
          ? [
              [28, 12, 19], [29, 11, 20], [30, 10, 21], [31, 9, 22],
              [32, 8, 23], [33, 8, 23], [34, 7, 24], [35, 7, 24],
            ]
          : [
              [28, 11, 20], [29, 11, 20], [30, 10, 21], [31, 9, 22],
              [32, 8, 23], [33, 8, 23], [34, 7, 24], [35, 7, 24],
            ])
      : fem
        ? [
            [28, 12, 19], [29, 11, 20], [30, 10, 21],
            [31, 9, 22], [32, 9, 22], [33, 8, 23], [34, 8, 23],
          ]
        : [
            [28, 11, 20], [29, 11, 20], [30, 10, 21],
            [31, 9, 22], [32, 9, 22], [33, 8, 23], [34, 8, 23],
          ];
  const hemY = isLong ? 36 : isCostume ? 35 : 34;
  // Subtle bare knees/legs peeking right under shorter skirts during walk!
  if (!isLong) {
    const legLx = fem ? 12 : 11, legRx = fem ? 17 : 18;
    for (const [lx, off, isL] of [[legLx, pose.legL, true], [legRx, pose.legR, false]]) {
      const bot = 33 + off;
      if (bot >= 34) {
        for (let y = 34; y <= bot; y++) {
          p(b, lx, y, isL ? PAL.skinLit : PAL.skin);
          p(b, lx + 1, y, PAL.skin);
          p(b, lx + 2, y, PAL.skShade2);
        }
      }
    }
  }
  for (const [y, xl0, xr0] of rows) {
    const sh = y >= 32 ? sway : 0;
    const xl = xl0 + sh, xr = xr0 + sh;
    const isHem = y === hemY;
    for (let x = xl; x <= xr; x++) {
      const u = (x - xl) / Math.max(1, xr - xl);
      let c = PAL.jeans;
      if (u < 0.2) c = PAL.jeansLit;
      else if (u > 0.82) c = PAL.jeansDark;
      if (isPlaid && !isHem) {
        if (y === 31 || y === 33) c = (x & 1) === 0 ? PAL.teal : PAL.badge;
        else if ((x - xl) % 4 === 2) c = PAL.teal;
      }
      if (isCostume && y === 32) c = (x & 1) === 0 ? PAL.badge : PAL.jeansDark;
      if (isHem) c = isCostume ? ((x & 1) === 0 ? PAL.badge : PAL.teal) : PAL.jeansDark;
      p(b, x, y, c);
    }
    // Crisp vertical box pleats (3 clean folds)
    if (!isHem && y >= 30 && !isPlaid && !isCostume) {
      const pleat1 = Math.round(xl + (xr - xl) * 0.30);
      const pleat2 = Math.round(xl + (xr - xl) * 0.50);
      const pleat3 = Math.round(xl + (xr - xl) * 0.72);
      p(b, pleat1, y, PAL.jeansDark); p(b, pleat1 - 1, y, PAL.jeansLit);
      p(b, pleat2, y, PAL.jeansDark);
      p(b, pleat3, y, PAL.jeansDark); p(b, pleat3 - 1, y, back ? PAL.jeans : PAL.jeansLit);
    }
    if (isHem) {
      p(b, xl + 1, y, isPlaid ? PAL.badge : PAL.jeansLit);
      p(b, xl + 4, y, PAL.jeans);
      p(b, xr - 4, y, PAL.jeans);
    }
  }
  // Waistband
  hrow(b, 28, rows[0][1], rows[0][2], isCostume ? PAL.teal : PAL.jeansDark);
  if (isCostume) { p(b, 15, 28, PAL.tealHi); p(b, 16, 28, PAL.badge); }
  else p(b, rows[0][1], 28, PAL.jeansLit);
}

function drawLegsSide(b, legSwing, style) {
  const fem = isFem();
  // Clean hip block connecting torso to legs
  hrow(b, 28, fem ? 12 : 11, 18, PAL.jeans);
  hrow(b, 29, fem ? 12 : 11, 18, PAL.jeans);
  p(b, fem ? 12 : 11, 28, PAL.jeansLit); p(b, 18, 28, PAL.jeansDark);

  if (style === 3 || style === 9 || style === 10 || style === 15) {
    // Graceful A-line / long / plaid / costume side skirt with walk sway + subtle leg peek below
    const isLong = style === 9;
    const isPlaid = style === 10;
    const isCostume = style === 15;
    const hemY = isLong ? 36 : isCostume ? 35 : 34;
    const sway = legSwing > 0 ? 1 : legSwing < 0 ? -1 : 0;
    const rows = isLong
      ? [
          [28, 12, 18], [29, 11, 19], [30, 11, 20], [31, 10, 20],
          [32, 10, 21], [33, 9, 21], [34, 9, 21], [35, 9, 21], [36, 9, 21],
        ]
      : isCostume
        ? [
            [28, 12, 18], [29, 11, 19], [30, 10, 20], [31, 10, 21],
            [32, 9, 22], [33, 9, 22], [34, 8, 22], [35, 8, 22],
          ]
        : [
            [28, 12, 18], [29, 11, 19], [30, 11, 20],
            [31, 10, 20], [32, 10, 21], [33, 9, 21], [34, 9, 21],
          ];
    if (!isLong) {
      for (const [fx, near] of [[14 - legSwing, false], [15 + legSwing, true]]) {
        p(b, fx, 34, near ? PAL.skinLit : PAL.skShade2);
        p(b, fx + 1, 34, near ? PAL.skin : PAL.skShade);
      }
    }
    for (const [y, xl0, xr0] of rows) {
      const sh = y >= 32 ? sway : 0;
      const xl = xl0 + sh, xr = xr0 + sh;
      for (let x = xl; x <= xr; x++) {
        let c = PAL.jeans;
        if (x <= xl + 1) c = PAL.jeansLit;
        else if (x >= xr - 1) c = PAL.jeansDark;
        if (isPlaid && y < hemY) {
          if (y === 31 || y === 33) c = (x & 1) === 0 ? PAL.teal : PAL.badge;
          else if ((x - xl) % 4 === 2) c = PAL.teal;
        }
        if (isCostume && y === 28) c = PAL.teal;
        if (isCostume && y === 32) c = (x & 1) === 0 ? PAL.badge : PAL.jeansDark;
        if (y === hemY) c = isCostume ? ((x & 1) === 0 ? PAL.badge : PAL.teal) : ((x % 3 === 0) ? PAL.jeans : PAL.jeansDark);
        p(b, x, y, c);
      }
      if (y >= 30 && y < hemY && !isPlaid && !isCostume) {
        const px1 = Math.round(xl + (xr - xl) * 0.40);
        const px2 = Math.round(xl + (xr - xl) * 0.72);
        p(b, px1, y, PAL.jeansDark); p(b, px1 - 1, y, PAL.jeansLit);
        p(b, px2, y, PAL.jeansDark);
      }
    }
    return;
  }

  // Far leg then near leg (centered at 14..15 so stand is directly under torso!)
  const hipFar = 14, hipNear = 15;
  const w = fem ? 2 : 3;
  for (const [hipC, footC, near] of [[hipFar, hipFar - legSwing, false], [hipNear, hipNear + legSwing, true]]) {
    const top = 29, bot = 34;
    for (let yy = top; yy <= bot; yy++) {
      const t = (yy - top) / (bot - top);
      const cx = Math.round(hipC + (footC - hipC) * t) - Math.floor(w / 2);
      const isSkin =
        (style === 2 && yy >= 32) ||
        ((style === 8 || style === 11) && yy >= 33) ||
        ((style === 4 || style === 7) && yy === bot);
      for (let k = 0; k < w; k++) {
        let c;
        if (isSkin) {
          c = k === 0 ? (near ? PAL.skinLit : PAL.skShade2) : (k === w - 1 ? PAL.skShade : (near ? PAL.skin : PAL.skShade2));
        } else {
          c = k === 0 ? (near ? PAL.jeansLit : PAL.jeans) : (k === w - 1 ? PAL.jeansDark : (near ? PAL.jeans : PAL.jeansDark));
          if ((style === 1 || style === 11) && k === 1 && yy < bot && near) c = PAL.jeansHi;
          else if ((style === 6 || style === 14) && k === 1 && yy < bot && near) c = PAL.badge;
          else if (style === 13 && k === 1 && yy < bot && near) c = PAL.tealHi;
          else if (style === 12 && k === 1 && yy === 32 && near) c = PAL.badge;
        }
        p(b, cx + k, yy, c);
      }
      if (style === 5 && (yy === 31 || yy === 32) && near) {
        p(b, cx + w, yy, PAL.jeansDark);
      } else if (style === 7 && yy < bot) {
        p(b, cx - 1, yy, PAL.jeansLit);
      }
    }
    // Cuff line
    if (style === 2 || style === 8 || style === 11) {
      const hemRow = style === 2 ? 31 : 32;
      const th = (hemRow - top) / (bot - top);
      const cx = Math.round(hipC + (footC - hipC) * th) - Math.floor(w / 2);
      hrow(b, hemRow, cx, cx + w - 1, PAL.jeansDark);
    } else if (style === 6 || style === 14) {
      const fx = Math.round(footC) - Math.floor(w / 2);
      hrow(b, bot, fx, fx + w - 1, PAL.badge);
      if (style === 14) hrow(b, bot - 1, fx, fx + w - 1, PAL.teal);
    } else {
      const fx = Math.round(footC) - Math.floor(w / 2);
      hrow(b, bot, fx, fx + w - 1, style === 12 ? PAL.jeansLit : PAL.jeansDark);
    }
  }
}

// ---- Seated Bottoms: sitS (front), sitN (FIXED back!), sitE (TRUE side profile!), sitW (mirror) ----
function drawSeatedBottomFront(b, style) {
  const fem = isFem();
  const lx = fem ? 11 : 10, rx = fem ? 18 : 19; // neat forward-facing knees!
  if (style === 3 || style === 9 || style === 10 || style === 15) {
    // Pleated / long / plaid / costume skirt draping neatly over seated lap
    hrow(b, 32, 10, 21, style === 15 ? PAL.teal : PAL.jeans);
    hrow(b, 33, 9, 22, PAL.jeans);
    hrow(b, 34, 9, 22, PAL.jeans);
    hrow(b, 35, 9, 22, style === 15 ? PAL.badge : PAL.jeansDark);
    if (style === 9) hrow(b, 36, 9, 22, PAL.jeansDark);
    if (style === 15) {
      for (let x = 9; x <= 22; x += 2) p(b, x, 35, PAL.teal);
    }
    for (let y = 32; y <= 34; y++) {
      p(b, 9, y, PAL.jeansLit); p(b, 10, y, PAL.jeansLit);
      p(b, 21, y, PAL.jeansDark); p(b, 22, y, PAL.jeansDark);
      p(b, 13, y, style === 10 ? PAL.teal : PAL.jeansDark);
      p(b, 18, y, style === 10 ? PAL.teal : PAL.jeansDark);
      if (y === 33) {
        p(b, 12, y, style === 10 ? PAL.badge : PAL.jeansLit);
        p(b, 15, y, PAL.jeansLit);
        p(b, 17, y, style === 10 ? PAL.badge : PAL.jeansLit);
      }
    }
    p(b, 10, 35, PAL.jeansLit); p(b, 15, 35, PAL.jeans); p(b, 20, 35, PAL.jeans);
    return;
  }
  // Lap & forward-pointing thighs across cushion (rows 32..34)
  const xl = fem ? 10 : 9, xr = fem ? 21 : 22;
  hrow(b, 32, xl + 1, xr - 1, PAL.jeans);
  hrow(b, 33, xl, xr, PAL.jeans);
  hrow(b, 34, xl, xr, PAL.jeans);
  hrow(b, 33, xl, xl + 4, PAL.jeansLit);
  hrow(b, 34, xl, xl + 2, PAL.jeansLit);
  hrow(b, 34, xr - 2, xr, PAL.jeansDark);
  p(b, 15, 33, PAL.jeansDark); p(b, 16, 33, PAL.jeansDark);
  p(b, 15, 34, PAL.jeansDark); p(b, 16, 34, PAL.jeansDark);
  if (style === 1) {
    p(b, lx + 1, 33, PAL.jeansHi); p(b, rx + 1, 33, PAL.jeansHi);
    p(b, lx + 1, 34, PAL.jeansHi); p(b, rx + 1, 34, PAL.jeansHi);
  }
  // Bent knees / short shins (row 35)
  if (style === 2 || style === 8 || style === 11) {
    hrow(b, 34, lx, lx + 2, PAL.jeansDark); hrow(b, 34, rx, rx + 2, PAL.jeansDark);
    hrow(b, 35, lx, lx + 2, PAL.skin); hrow(b, 35, rx, rx + 2, PAL.skin);
    p(b, lx, 35, PAL.skinLit); p(b, rx + 2, 35, PAL.skShade2);
  } else {
    hrow(b, 35, lx, lx + 2, PAL.jeans); hrow(b, 35, rx, rx + 2, PAL.jeans);
    p(b, lx, 35, style === 6 || style === 14 ? PAL.badge : (style === 13 ? PAL.tealHi : PAL.jeansLit));
    p(b, rx + 2, 35, style === 6 || style === 14 ? PAL.badge : (style === 13 ? PAL.tealHi : PAL.jeansDark));
    if (style === 1) { p(b, lx + 1, 35, PAL.jeansHi); p(b, rx + 1, 35, PAL.jeansLit); }
  }
}

function drawSeatedBottomBack(b, style) {
  // FIXED sitN: Viewed from BEHIND while sitting facing NORTH (away from camera)!
  // With top hemY at 31 on sitN, rows 32..35 expose natural rounded seated
  // cheeks (grounded within body width — NO bloomer flare!), smooth upper
  // waistband, soft cheek domes honoring top-left light, and a gentle curved
  // lower cleft separating twin rounded under-cheek arcs.
  const fem = isFem();
  const xl = fem ? 11 : 10, xr = fem ? 20 : 21;

  if (style === 3 || style === 9 || style === 10 || style === 15) {
    // Pleated / long / plaid / costume skirt draped smoothly across seated hips & rounded cheeks
    hrow(b, 32, xl, xr, style === 15 ? PAL.teal : PAL.jeans);
    hrow(b, 33, xl, xr, PAL.jeans);
    hrow(b, 34, xl, xr, PAL.jeans);
    hrow(b, 35, xl, xr, style === 15 ? PAL.badge : PAL.jeansDark);
    if (style === 9) hrow(b, 36, xl, xr, PAL.jeansDark);
    for (let y = 32; y <= 34; y++) {
      p(b, xl, y, PAL.jeansLit);
      p(b, xr, y, PAL.jeansDark);
      p(b, 13, y, style === 10 ? PAL.teal : PAL.jeansDark);
      p(b, 18, y, style === 10 ? PAL.teal : PAL.jeansDark);
    }
    p(b, 11, 33, PAL.jeansHi); p(b, 12, 33, style === 10 ? PAL.badge : PAL.jeansLit);
    hrow(b, 33, 15, 16, PAL.jeansLit);
    hrow(b, 34, 15, 16, PAL.jeansLit);
    p(b, 14, 35, PAL.jeans); p(b, 17, 35, PAL.jeans);
    return;
  }

  // Row 32: smooth upper hip/waistband under shirt hem (no harsh vertical split!)
  hrow(b, 32, xl, xr, PAL.jeans);
  hrow(b, 32, xl, xl + 3, PAL.jeansLit);
  p(b, xr, 32, PAL.jeansDark);

  // Row 33: plump upper cheeks with directional top-left dome highlights
  hrow(b, 33, xl, xr, PAL.jeans);
  hrow(b, 33, xl, xl + 1, PAL.jeansLit);
  p(b, 12, 33, PAL.jeansHi); p(b, 13, 33, PAL.jeansLit); // left cheek dome
  p(b, 18, 33, PAL.jeansLit); p(b, 19, 33, PAL.jeans);   // right cheek dome
  p(b, xr, 33, PAL.jeansDark);
  // Soft shadow crease beginning halfway down the seat (keeps cheeks connected!)
  p(b, 15, 33, PAL.jeansDark);

  // Row 34: fullest rounded butt cheeks resting onto the seat cushion
  hrow(b, 34, xl, xr, PAL.jeans);
  p(b, xl, 34, PAL.jeansLit);
  p(b, 12, 34, PAL.jeansLit);
  p(b, 13, 34, style === 1 ? PAL.jeansHi : PAL.jeansLit);
  p(b, 18, 34, style === 1 ? PAL.jeansLit : PAL.jeans);
  p(b, xr, 34, PAL.jeansDark);
  // Crisp lower center butt cleft
  p(b, 15, 34, PAL.jeansDark); p(b, 16, 34, PAL.jeansDark);

  // Row 35: twin rounded under-cheek arcs (clean bottom contour!)
  if (style === 2 || style === 8 || style === 11) {
    // Shorts cuff curving neatly beneath each cheek + shadowed bare calves tucked under
    hrow(b, 34, xl, xr, PAL.jeansDark);
    p(b, 12, 34, PAL.jeans); p(b, 13, 34, PAL.jeans);
    p(b, 18, 34, PAL.jeans); p(b, 19, 34, PAL.jeans);
    p(b, 12, 35, PAL.skShade); p(b, 13, 35, PAL.skShade);
    p(b, 18, 35, PAL.skShade); p(b, 19, 35, PAL.skShade);
  } else {
    hrow(b, 35, xl + 1, 14, PAL.jeansDark);
    hrow(b, 35, 17, xr - 1, PAL.jeansDark);
    p(b, 12, 35, PAL.jeans); p(b, 13, 35, PAL.jeans);
    p(b, 18, 35, PAL.jeans);
    p(b, 15, 35, PAL.jeansDark); p(b, 16, 35, PAL.jeansDark);
  }

  if (style === 0) {
    // Minimal clean denim back-pocket shadow lines on lower outer cheek
    p(b, 12, 32, PAL.jeansDark); p(b, 19, 32, PAL.jeansDark);
  }
}

function drawSeatedBottomSide(b, style) {
  // TRUE SIDE-PROFILE SITTING (sitE — facing RIGHT / East; mirrored for sitW)!
  // Hip/butt rests on cushion at left (x=10..15), thighs extend HORIZONTALLY RIGHT
  // to knees at x=19..21, shins drop cleanly down at x=18..20!
  const fem = isFem();
  const hipL = fem ? 11 : 10;

  if (style === 3 || style === 9 || style === 10 || style === 15) {
    // Pleated / long / plaid / costume skirt draping over seated hip & forward toward right knee!
    hrow(b, 31, hipL, 19, style === 15 ? PAL.teal : PAL.jeans);
    hrow(b, 32, hipL, 20, PAL.jeans);
    hrow(b, 33, hipL, 21, PAL.jeans);
    hrow(b, 34, hipL + 1, 21, PAL.jeans);
    hrow(b, 35, hipL + 2, 20, style === 15 ? PAL.badge : PAL.jeansDark);
    if (style === 9) hrow(b, 36, hipL + 2, 20, PAL.jeansDark);
    hrow(b, 31, hipL, 17, PAL.jeansLit);
    hrow(b, 32, hipL, 18, PAL.jeansLit);
    p(b, 14, 33, style === 10 ? PAL.teal : PAL.jeansDark);
    p(b, 15, 34, style === 10 ? PAL.badge : PAL.jeansDark);
    p(b, 18, 33, style === 10 ? PAL.teal : PAL.jeansDark);
    p(b, 19, 34, PAL.jeansDark);
    p(b, 20, 32, PAL.jeansDark); p(b, 21, 33, PAL.jeansDark); p(b, 21, 34, PAL.jeansDark);
    if (style !== 9) {
      p(b, 19, 35, PAL.skinLit); p(b, 20, 35, PAL.skin); p(b, 21, 35, PAL.skShade2);
    }
    return;
  }

  // Horizontal thigh extending EAST from hipL (10/11) to knee (21)!
  hrow(b, 32, hipL, 20, PAL.jeansLit);
  hrow(b, 33, hipL, 21, PAL.jeans);
  hrow(b, 34, hipL + 1, 21, PAL.jeansDark);
  // Crisp highlight on top of forward-bent knee + underside bend crease
  p(b, 19, 33, PAL.jeansLit); p(b, 20, 33, PAL.jeansLit);
  if (style === 1) {
    hrow(b, 32, hipL + 2, 19, PAL.jeansHi);
  } else if (style === 0) {
    hrow(b, 32, hipL + 3, 17, PAL.jeansHi);
  }
  p(b, hipL, 33, PAL.jeansLit);
  p(b, 21, 33, PAL.jeansDark);

  if (style === 2 || style === 8 || style === 11) {
    // Shorts end cleanly at mid-thigh (x=17), revealing bare bent knee & shin going EAST/down!
    vcol(b, 17, 32, 34, PAL.jeansDark);
    hrow(b, 32, 18, 20, PAL.skinLit);
    hrow(b, 33, 18, 21, PAL.skin);
    hrow(b, 34, 18, 21, PAL.skin);
    p(b, 21, 34, PAL.skShade2);
    hrow(b, 35, 19, 21, PAL.skin);
    p(b, 19, 35, PAL.skinLit); p(b, 21, 35, PAL.skShade2);
  } else {
    // Vertical lower leg/shin dropping down on the right (x=19..21, row 35)
    hrow(b, 35, 19, 21, PAL.jeans);
    p(b, 19, 35, PAL.jeansLit);
    p(b, 21, 35, PAL.jeansDark);
    if (style === 1) p(b, 20, 35, PAL.jeansHi);
  }
}

const NEW_BOTTOM_BASE = { 16: 2, 17: 3, 18: 7, 19: 1 };

function drawNewBottomDecor(b, style, cfg) {
  if (style === 16) {
    // Board shorts: bold contrast waistband, side piping and twisted drawcord.
    restyle(b, 24, 40, 0, CW - 1, (x, y) => {
      if (y === 28) return "teal";
      if (y === 29) return "jeansLit";
      if (y === 31 && x % 3 === 0) return "badge";
      if (y === 34 && ((x + y) % 2 === 0)) return "jeansHi";
      return null;
    });
    p(b, 14, 30, PAL.badge); p(b, 17, 30, PAL.badge);
    p(b, 15, 31, PAL.badge); p(b, 16, 31, PAL.badge);
    return;
  }
  if (style === 17) {
    // Tulle skirt: layered sheer ruffles with satin waist ribbon and sparkles.
    restyle(b, 24, 40, 0, CW - 1, (x, y) => {
      if (y === 29) return "hatHi";
      if (y >= 31 && y <= 36) {
        if (y % 2 === 0) return (x + y) % 3 === 0 ? "jeansHi" : "badge";
        if (y === 34) return "jeansLit";
        if (y === 35) return "jeansHi";
      }
      if ((x * 3 + y * 5) % 17 === 0 && y >= 30) return "badge";
      return null;
    });
    p(b, 15, 29, PAL.badge); p(b, 16, 29, PAL.badge);
    p(b, 14, 30, PAL.hatHi); p(b, 17, 30, PAL.hatHi);
    return;
  }
  if (style === 18) {
    // Hakama: sharp box pleats, wide waist ties and a formal hem bar.
    restyle(b, 24, 40, 0, CW - 1, (x, y) => {
      if (y === 28 || y === 29) return "jeansDark";
      if (y >= 30) {
        if (x % 3 === 0) return "jeansDark";
        if (x % 3 === 1) return "jeansHi";
        if (y === 36) return "jeansDark";
      }
      return null;
    });
    p(b, 15, 31, PAL.badge); p(b, 16, 31, PAL.badge);
    p(b, 13, 32, PAL.hatHi); p(b, 18, 32, PAL.hatHi);
    return;
  }
  if (style === 19) {
    // Palazzo pants: fluid vertical stripes and a soft sash waist.
    restyle(b, 24, 40, 0, CW - 1, (x, y) => {
      if (y === 28) return "teal";
      if (y === 29) return "hatHi";
      if (y >= 30) {
        if (x % 4 === 0) return "jeansHi";
        if (x % 4 === 2) return "jeansDark";
        if (y === 34) return "irisHi";
      }
      return null;
    });
    p(b, 14, 30, PAL.teal); p(b, 17, 30, PAL.teal);
    return;
  }
}

function bottomCell(style, localIdx, gender = "masc") {
  const cfg = localFrameConfig(localIdx);
  if (!cfg) return new P.Buf(CW, CH);
  const pose = poseOfLocal(localIdx);
  const baseStyle = NEW_BOTTOM_BASE[style] ?? style;
  return withOpts({ bottom: baseStyle, gender }, () => {
    const b = new P.Buf(CW, CH);
    const fem = isFem();
    if (cfg.sit) {
      if (cfg.view === "S") drawSeatedBottomFront(b, baseStyle);
      else if (cfg.view === "N") drawSeatedBottomBack(b, baseStyle);
      else drawSeatedBottomSide(b, baseStyle);
    } else if (cfg.view === "S" || cfg.view === "N") {
      const back = cfg.view === "N";
      if ([3, 9, 10, 15, 17].includes(baseStyle)) {
        drawSkirtFront(b, pose, back, baseStyle);
      } else {
        drawPelvisFront(b, back);
        if (fem) {
          drawLegColFront(b, 12, 3, pose.legL, true, baseStyle);
          drawLegColFront(b, 17, 3, pose.legR, false, baseStyle);
        } else {
          drawLegColFront(b, 11, 3, pose.legL, true, baseStyle);
          drawLegColFront(b, 18, 3, pose.legR, false, baseStyle);
        }
      }
    } else {
      drawLegsSide(b, pose.legSwing, baseStyle);
    }
    if (baseStyle !== style) drawNewBottomDecor(b, style, cfg);
    return cfg.mirror ? mirrorBuf(b) : b;
  });
}

// ---------------------------------------------------------------------------
// SHOES (4 polished styles × Masc/Fem × S/N/E/W stand/walk + sitS/sitN/sitE/sitW)
// ---------------------------------------------------------------------------
const NEW_SHOE_BASE = { 12: 1, 13: 0, 14: 5, 15: 2 };

function decorateExpandedShoe(b, style) {
  const sole = P.col(PAL.sole);
  const soleShade = P.col(PAL.soleShade);
  const shoe = P.col(PAL.shoe);
  const shoeLit = P.col(PAL.shoeLit);
  const badge = P.col(PAL.badge);
  restyle(b, 0, CH - 1, 0, CW - 1, (x, y, px) => {
    if (style === 12) {
      // Platform boots: chunky dark outsole with brass hardware glints.
      if (px === sole || px === soleShade) return "ink";
      if (px === shoeLit && (x + y) % 3 === 0) return "glassHi";
      return null;
    }
    if (style === 13) {
      // Trail runners: grippy amber rubber with bright laces/accent overlays.
      if (px === sole || px === soleShade) return "iris";
      if (px === badge) return "hatHi";
      if (px === shoeLit && y % 2 === 0) return "irisHi";
      return null;
    }
    if (style === 14) {
      // Ballet flats: rosy ribbon bow replacing the buckle with soft sole.
      if (px === badge) return "hatHi";
      if (px === soleShade) return "hat";
      if (px === shoeLit && (x + y) % 4 === 0) return "hatHi";
      return null;
    }
    if (style === 15) {
      // Espadrilles: jute rope sole and woven canvas cross-hatch.
      if (px === sole || px === soleShade) return "iris";
      if (px === shoe && (x + y) % 4 === 0) return "badge";
      if (px === shoeLit && (x + y) % 4 === 0) return "irisHi";
      return null;
    }
    return null;
  });
}

function drawShoeFrontStyled(b, x0, w, sy, lit, style) {
  const baseStyle = NEW_SHOE_BASE[style];
  if (baseStyle !== undefined) {
    drawShoeFrontStyled(b, x0, w, sy, lit, baseStyle);
    decorateExpandedShoe(b, style);
    return;
  }
  const x1 = x0 + w - 1;
  if (style === 4) {
    // High-tops: tall ankle shaft with cream collar/laces + rubber toe cap + thick sole
    for (let y = sy - 3; y <= sy - 1; y++) {
      hrow(b, y, x0 + (w > 4 ? 1 : 0), x1, lit ? PAL.shoe : PAL.shoeDark);
      p(b, x0 + 1, y, y === sy - 3 ? PAL.badge : (y === sy - 2 ? PAL.badge : PAL.shoeLit));
      p(b, x1, y, PAL.shoeDark);
    }
    hrow(b, sy, x0, x1, lit ? PAL.shoeLit : PAL.shoe);
    p(b, x0 + 1, sy, PAL.badge);
    hrow(b, sy + 1, x0, x1, lit ? PAL.shoe : PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, PAL.badge);
    hrow(b, sy + 3, x0, x1, lit ? PAL.sole : PAL.soleShade);
    p(b, x0, sy + 3, PAL.badge);
    return;
  }
  if (style === 5) {
    // Mary Janes: open skin instep + glossy strap with tiny buckle + rounded flat
    hrow(b, sy, x0 + 1, x1 - 1, PAL.skin);
    hrow(b, sy + 1, x0, x1, lit ? PAL.shoeLit : PAL.shoe);
    p(b, x0 + 2, sy + 1, PAL.badge);
    hrow(b, sy + 2, x0, x1, PAL.shoeDark);
    p(b, x0 + 1, sy + 2, lit ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 3, x0, x1, PAL.soleShade);
    p(b, x0, sy + 3, PAL.shoeDark); p(b, x1, sy + 3, PAL.shoeDark);
    return;
  }
  if (style === 6) {
    // Heels: sleek slim glossy dress shoe with narrow toe + raised notched heel
    hrow(b, sy, x0 + 1, x1 - 1, PAL.skin);
    hrow(b, sy + 1, x0, x1, lit ? PAL.shoe : PAL.shoeDark);
    p(b, x0 + 1, sy + 1, PAL.shoeLit);
    hrow(b, sy + 2, x0, x1, PAL.shoeDark);
    p(b, x0 + 1, sy + 2, lit ? PAL.shoe : PAL.shoeDark);
    p(b, x0 + 1, sy + 3, PAL.shoeDark); p(b, x1 - 1, sy + 3, PAL.shoeDark);
    return;
  }
  if (style === 7) {
    // Slippers: plush rounded house slippers with fluffy cream cuff trim
    hrow(b, sy, x0, x1, PAL.badge);
    p(b, x1, sy, PAL.lensHi);
    hrow(b, sy + 1, x0, x1, lit ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 2, x0, x1, lit ? PAL.shoe : PAL.shoeDark);
    hrow(b, sy + 3, x0, x1, PAL.soleShade);
    return;
  }
  if (style === 9) {
    // Fur winter boots: cozy tall boot with fluffy cream fur cuff + chunky lug sole
    for (let y = sy - 3; y <= sy - 1; y++) {
      const fur = y === sy - 3 || y === sy - 2;
      hrow(b, y, x0 + (w > 4 ? 1 : 0), x1, fur ? PAL.badge : (lit ? PAL.shoe : PAL.shoeDark));
      if (fur) p(b, x1, y, PAL.lensHi);
    }
    hrow(b, sy, x0, x1, lit ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 1, x0, x1, lit ? PAL.shoe : PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, PAL.shoeDark);
    hrow(b, sy + 3, x0, x1, PAL.soleShade);
    return;
  }
  if (style === 10) {
    // Buckle boots: dark ankle boot with cream/brass strap buckle + chunky sole
    for (let y = sy - 3; y <= sy - 1; y++) {
      hrow(b, y, x0 + (w > 4 ? 1 : 0), x1, lit ? PAL.shoe : PAL.shoeDark);
      if (y === sy - 1) {
        hrow(b, y, x0 + (w > 4 ? 1 : 0), x1, PAL.ink);
        p(b, x0 + 2, y, PAL.badge);
      }
    }
    hrow(b, sy, x0, x1, lit ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 1, x0, x1, lit ? PAL.shoe : PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, PAL.shoeDark);
    hrow(b, sy + 3, x0, x1, PAL.ink);
    return;
  }
  if (style === 11) {
    // Embroidered flats: low silk slipper with cream trim and teal toe flower
    hrow(b, sy, x0 + 1, x1 - 1, PAL.skin);
    hrow(b, sy + 1, x0, x1, PAL.badge);
    hrow(b, sy + 2, x0, x1, lit ? PAL.shoeLit : PAL.shoe);
    p(b, x0 + Math.floor(w / 2), sy + 2, PAL.tealHi);
    hrow(b, sy + 3, x0, x1, PAL.soleShade);
    return;
  }
  if (style === 8) {
    // Chelsea boots: smooth ankle boot with dark elastic side gore + stacked lug sole
    for (let y = sy - 3; y <= sy - 1; y++) {
      hrow(b, y, x0 + (w > 4 ? 1 : 0), x1, lit ? PAL.shoe : PAL.shoeDark);
      p(b, x1, y, PAL.ink);
    }
    hrow(b, sy, x0, x1, lit ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 1, x0, x1, lit ? PAL.shoe : PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, PAL.shoeDark);
    hrow(b, sy + 3, x0, x1, PAL.ink);
    return;
  }
  if (style === 1) {
    // Lace-up boots: 3-row shaft (sy-3..sy-1) + chunky foot + lug sole
    for (let y = sy - 3; y <= sy - 1; y++) {
      hrow(b, y, x0 + (w > 4 ? 1 : 0), x1, PAL.shoeDark);
      p(b, x0 + 1, y, lit ? PAL.shoeLit : PAL.shoe);
      p(b, x0 + 2, y, y === sy - 2 ? PAL.soleShade : PAL.shoe);
    }
    hrow(b, sy, x0, x1, PAL.shoe);
    p(b, x0 + 1, sy, lit ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 1, x0, x1, PAL.shoeDark);
    p(b, x0 + 1, sy + 1, PAL.shoe); p(b, x0 + 2, sy + 1, lit ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 2, x0, x1, PAL.shoeDark);
    p(b, x0 + 1, sy + 2, PAL.shoe); p(b, x1 - 1, sy + 2, PAL.shoe);
    hrow(b, sy + 3, x0, x1, PAL.soleShade);
    p(b, x0, sy + 3, PAL.shoeDark); p(b, x1, sy + 3, PAL.shoeDark);
    return;
  }
  if (style === 2) {
    // Sleek loafers: glossy instep + penny strap + slim dark dress sole
    hrow(b, sy, x0 + 1, x1 - 1, lit ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 1, x0, x1, PAL.shoe);
    p(b, x0, sy + 1, PAL.shoeDark); p(b, x1, sy + 1, PAL.shoeDark);
    p(b, x0 + 1, sy + 1, lit ? PAL.shoeLit : PAL.shoe);
    p(b, x0 + 2, sy + 1, PAL.sole); // penny strap accent
    hrow(b, sy + 2, x0, x1, PAL.shoeDark);
    p(b, x0 + 1, sy + 2, PAL.shoe); p(b, x1 - 1, sy + 2, lit ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 3, x0, x1, PAL.soleShade);
    p(b, x0, sy + 3, PAL.shoeDark); p(b, x1, sy + 3, PAL.shoeDark);
    return;
  }
  if (style === 3) {
    // Open strappy sandals: bare skin + crisp straps + flat sole
    hrow(b, sy, x0, x1, PAL.skin);
    p(b, x0, sy, lit ? PAL.skinLit : PAL.skin);
    p(b, x1, sy, PAL.skShade2);
    hrow(b, sy + 1, x0, x1, lit ? PAL.shoe : PAL.shoeDark);
    p(b, x0 + 1, sy + 1, PAL.shoeLit);
    hrow(b, sy + 2, x0, x1, PAL.skin);
    p(b, x0, sy + 2, PAL.skinLit); p(b, x1, sy + 2, PAL.skShade2);
    p(b, x0 + 1, sy + 2, PAL.shoeDark);
    hrow(b, sy + 3, x0, x1, lit ? PAL.sole : PAL.soleShade);
    p(b, x0, sy + 3, PAL.shoeDark);
    return;
  }
  // Sneakers: clean sporty upper + crisp bright lace/toe highlight + white sole
  hrow(b, sy, x0, x1, lit ? PAL.shoeLit : PAL.shoe);
  p(b, x0 + 1, sy, lit ? PAL.badge : PAL.shoeLit);
  if (w >= 5) p(b, x0 + 2, sy, lit ? PAL.badge : PAL.shoeLit);
  hrow(b, sy + 1, x0, x1, PAL.shoe);
  p(b, x0, sy + 1, lit ? PAL.shoeLit : PAL.shoe); p(b, x1, sy + 1, PAL.shoeDark);
  hrow(b, sy + 2, x0, x1, PAL.shoeDark);
  p(b, x0 + 1, sy + 2, lit ? PAL.shoe : PAL.shoeDark);
  hrow(b, sy + 3, x0, x1, lit ? PAL.sole : PAL.soleShade);
  p(b, x0, sy + 3, lit ? PAL.badge : PAL.sole);
}

function drawShoeBackStyled(b, x0, w, sy, lit, style) {
  const baseStyle = NEW_SHOE_BASE[style];
  if (baseStyle !== undefined) {
    drawShoeBackStyled(b, x0, w, sy, lit, baseStyle);
    decorateExpandedShoe(b, style);
    return;
  }
  const x1 = x0 + w - 1;
  if (style === 4) {
    for (let y = sy - 3; y <= sy; y++) {
      hrow(b, y, x0 + (w > 4 ? 1 : 0), x1, lit ? PAL.shoe : PAL.shoeDark);
      if (y === sy - 3) hrow(b, y, x0 + (w > 4 ? 1 : 0), x1, PAL.badge);
    }
    hrow(b, sy + 1, x0, x1, lit ? PAL.shoe : PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, PAL.badge);
    hrow(b, sy + 3, x0, x1, lit ? PAL.sole : PAL.soleShade);
    return;
  }
  if (style === 5) {
    hrow(b, sy, x0 + 1, x1 - 1, PAL.skin);
    hrow(b, sy + 1, x0, x1, PAL.shoeDark);
    p(b, x0 + 1, sy + 1, lit ? PAL.shoe : PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, PAL.shoeDark);
    hrow(b, sy + 3, x0, x1, PAL.soleShade);
    return;
  }
  if (style === 6) {
    hrow(b, sy, x0 + 1, x1 - 1, PAL.skin);
    hrow(b, sy + 1, x0, x1, PAL.shoeDark);
    hrow(b, sy + 2, x0 + 1, x1 - 1, PAL.shoeDark);
    p(b, x0 + 1, sy + 3, PAL.shoeDark); p(b, x1 - 1, sy + 3, PAL.shoeDark);
    return;
  }
  if (style === 7) {
    hrow(b, sy, x0, x1, PAL.badge);
    hrow(b, sy + 1, x0, x1, lit ? PAL.shoe : PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, PAL.shoeDark);
    hrow(b, sy + 3, x0, x1, PAL.soleShade);
    return;
  }
  if (style === 9) {
    for (let y = sy - 3; y <= sy; y++) {
      hrow(b, y, x0 + (w > 4 ? 1 : 0), x1, y <= sy - 2 ? PAL.badge : (lit ? PAL.shoe : PAL.shoeDark));
    }
    hrow(b, sy + 1, x0, x1, PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, PAL.shoeDark);
    hrow(b, sy + 3, x0, x1, PAL.soleShade);
    return;
  }
  if (style === 10) {
    for (let y = sy - 3; y <= sy; y++) {
      hrow(b, y, x0 + (w > 4 ? 1 : 0), x1, y === sy - 1 ? PAL.ink : (lit ? PAL.shoe : PAL.shoeDark));
    }
    hrow(b, sy + 1, x0, x1, PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, PAL.shoeDark);
    hrow(b, sy + 3, x0, x1, PAL.ink);
    return;
  }
  if (style === 11) {
    hrow(b, sy, x0 + 1, x1 - 1, PAL.skin);
    hrow(b, sy + 1, x0, x1, PAL.badge);
    hrow(b, sy + 2, x0, x1, lit ? PAL.shoe : PAL.shoeDark);
    hrow(b, sy + 3, x0, x1, PAL.soleShade);
    return;
  }
  if (style === 8) {
    for (let y = sy - 3; y <= sy; y++) {
      hrow(b, y, x0 + (w > 4 ? 1 : 0), x1, lit ? PAL.shoe : PAL.shoeDark);
      p(b, x1, y, PAL.ink);
    }
    hrow(b, sy + 1, x0, x1, PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, PAL.shoeDark);
    hrow(b, sy + 3, x0, x1, PAL.ink);
    return;
  }
  if (style === 1) {
    for (let y = sy - 3; y <= sy; y++) {
      hrow(b, y, x0 + (w > 4 ? 1 : 0), x1, PAL.shoeDark);
      p(b, x0 + 1, y, y === sy - 2 ? PAL.shoeLit : PAL.shoe);
    }
    hrow(b, sy + 1, x0, x1, lit ? PAL.shoe : PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, PAL.shoeDark);
    hrow(b, sy + 3, x0, x1, PAL.soleShade);
    p(b, x0, sy + 3, PAL.shoeDark); p(b, x1, sy + 3, PAL.shoeDark);
    return;
  }
  if (style === 2) {
    hrow(b, sy, x0 + 1, x1 - 1, PAL.shoeDark);
    hrow(b, sy + 1, x0, x1, PAL.shoe);
    p(b, x0 + 1, sy + 1, lit ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 2, x0, x1, PAL.shoeDark);
    hrow(b, sy + 3, x0, x1, PAL.soleShade);
    p(b, x0, sy + 3, PAL.shoeDark); p(b, x1, sy + 3, PAL.shoeDark);
    return;
  }
  if (style === 3) {
    hrow(b, sy, x0, x1, PAL.skin);
    hrow(b, sy + 1, x0, x1, lit ? PAL.shoe : PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, PAL.skShade2);
    hrow(b, sy + 3, x0, x1, lit ? PAL.sole : PAL.soleShade);
    return;
  }
  // Sneaker heel counter (clean dark heel + sole, NO front laces)
  hrow(b, sy, x0 + 1, x1 - 1, lit ? PAL.shoe : PAL.shoeDark);
  hrow(b, sy + 1, x0, x1, PAL.shoe);
  p(b, x0 + 1, sy + 1, PAL.shoeLit);
  hrow(b, sy + 2, x0, x1, PAL.shoeDark);
  hrow(b, sy + 3, x0, x1, lit ? PAL.sole : PAL.soleShade);
}

function drawShoeSideStyled(b, legX, sy, near, style) {
  const baseStyle = NEW_SHOE_BASE[style];
  if (baseStyle !== undefined) {
    drawShoeSideStyled(b, legX, sy, near, baseStyle);
    decorateExpandedShoe(b, style);
    return;
  }
  // Facing RIGHT (+x toes)
  const fem = isFem();
  const x0 = legX - 1;
  const x1 = x0 + (fem ? 3 : 4);
  if (style === 4) {
    for (let y = sy - 3; y <= sy - 1; y++) {
      hrow(b, y, x0, x1 - 1, near ? PAL.shoe : PAL.shoeDark);
      p(b, x0 + 1, y, y === sy - 3 ? PAL.badge : (y === sy - 2 ? PAL.badge : PAL.shoeLit));
    }
    hrow(b, sy, x0, x1, near ? PAL.shoe : PAL.shoeDark);
    p(b, x1, sy, PAL.badge);
    hrow(b, sy + 1, x0, x1, PAL.badge);
    hrow(b, sy + 2, x0, x1, near ? PAL.sole : PAL.soleShade);
    return;
  }
  if (style === 5) {
    hrow(b, sy, x0, x0 + 2, PAL.skin);
    p(b, x0 + 1, sy, near ? PAL.shoeLit : PAL.shoe);
    p(b, x0 + 2, sy, PAL.badge);
    hrow(b, sy + 1, x0, x1, near ? PAL.shoe : PAL.shoeDark);
    p(b, x0 + 1, sy + 1, near ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 2, x0, x1, PAL.soleShade);
    return;
  }
  if (style === 6) {
    hrow(b, sy, x0, x0 + 1, near ? PAL.shoe : PAL.shoeDark);
    hrow(b, sy, x0 + 2, x1 - 1, PAL.skin);
    hrow(b, sy + 1, x0, x1, near ? PAL.shoe : PAL.shoeDark);
    p(b, x1, sy + 1, PAL.shoeLit);
    p(b, x0, sy + 2, PAL.shoeDark);
    hrow(b, sy + 2, x1 - 1, x1, PAL.shoeDark);
    return;
  }
  if (style === 7) {
    hrow(b, sy, x0, x1 - 1, PAL.badge);
    hrow(b, sy + 1, x0, x1, near ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 2, x0, x1, PAL.soleShade);
    return;
  }
  if (style === 9) {
    for (let y = sy - 3; y <= sy - 1; y++) {
      hrow(b, y, x0, x1 - 1, y <= sy - 2 ? PAL.badge : (near ? PAL.shoe : PAL.shoeDark));
    }
    hrow(b, sy, x0, x1, near ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 1, x0, x1, near ? PAL.shoe : PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, PAL.soleShade);
    return;
  }
  if (style === 10) {
    for (let y = sy - 3; y <= sy - 1; y++) {
      hrow(b, y, x0, x1 - 1, y === sy - 1 ? PAL.ink : (near ? PAL.shoe : PAL.shoeDark));
      if (y === sy - 1) p(b, x0 + 2, y, PAL.badge);
    }
    hrow(b, sy, x0, x1, near ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 1, x0, x1, near ? PAL.shoe : PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, PAL.ink);
    return;
  }
  if (style === 11) {
    hrow(b, sy, x0, x0 + 2, PAL.skin);
    hrow(b, sy + 1, x0, x1, near ? PAL.shoe : PAL.shoeDark);
    p(b, x0, sy + 1, PAL.badge);
    p(b, x1, sy + 1, PAL.tealHi);
    hrow(b, sy + 2, x0, x1, PAL.soleShade);
    return;
  }
  if (style === 8) {
    for (let y = sy - 3; y <= sy - 1; y++) {
      hrow(b, y, x0, x1 - 1, near ? PAL.shoe : PAL.shoeDark);
      p(b, x0 + 1, y, PAL.ink);
    }
    hrow(b, sy, x0, x1, near ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 1, x0, x1, near ? PAL.shoe : PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, PAL.ink);
    return;
  }
  if (style === 1) {
    for (let y = sy - 3; y <= sy - 1; y++) {
      hrow(b, y, x0, x1 - 1, PAL.shoeDark);
      p(b, x0 + 1, y, y === sy - 2 ? PAL.soleShade : (near ? PAL.shoeLit : PAL.shoe));
    }
    hrow(b, sy, x0, x1, PAL.shoe);
    p(b, x1, sy, PAL.shoeDark);
    hrow(b, sy + 1, x0, x1, PAL.shoeDark);
    p(b, x0 + 1, sy + 1, near ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 2, x0, x1, PAL.soleShade);
    p(b, x0, sy + 2, PAL.shoeDark); p(b, x1, sy + 2, PAL.shoeDark);
    return;
  }
  if (style === 2) {
    hrow(b, sy, x0, x0 + 2, near ? PAL.shoeLit : PAL.shoe);
    hrow(b, sy + 1, x0, x1, PAL.shoe);
    p(b, x0 + 2, sy + 1, PAL.sole);
    p(b, x1, sy + 1, PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, PAL.soleShade);
    p(b, x0, sy + 2, PAL.shoeDark); p(b, x1, sy + 2, PAL.shoeDark);
    return;
  }
  if (style === 3) {
    hrow(b, sy, x0, x1, PAL.skin);
    p(b, x0 + 1, sy, near ? PAL.shoe : PAL.shoeDark); p(b, x0 + 2, sy, PAL.shoeDark);
    hrow(b, sy + 1, x0, x1, PAL.skin);
    p(b, x0 + 1, sy + 1, near ? PAL.shoe : PAL.shoeDark);
    hrow(b, sy + 2, x0, x1, near ? PAL.sole : PAL.soleShade);
    return;
  }
  // Sneaker side profile pointing RIGHT (toes at x1)
  hrow(b, sy, x0, x1 - 1, near ? PAL.shoe : PAL.shoeDark);
  p(b, x0 + 1, sy, near ? PAL.shoeLit : PAL.shoe);
  hrow(b, sy + 1, x0, x1, PAL.shoeDark);
  p(b, x0 + 1, sy + 1, near ? PAL.shoe : PAL.shoeDark);
  p(b, x1, sy + 1, near ? PAL.sole : PAL.soleShade); // white toe cap facing right!
  hrow(b, sy + 2, x0, x1, near ? PAL.sole : PAL.soleShade);
}

// ---- Seated Shoes: sitS (front toes), sitN (FIXED rear heels!), sitE (pointing EAST!) ----
function drawSeatedShoesFront(b, style) {
  const baseStyle = NEW_SHOE_BASE[style];
  if (baseStyle !== undefined) {
    drawSeatedShoesFront(b, baseStyle);
    decorateExpandedShoe(b, style);
    return;
  }
  const fem = isFem();
  const pairs = fem ? [[10, 4, true], [18, 4, false]] : [[9, 4, true], [19, 4, false]];
  for (const [bx, w, lit] of pairs) {
    const x1 = bx + w - 1;
    if (style === 4) {
      hrow(b, 35, bx, x1, PAL.badge);
      hrow(b, 36, bx, x1, lit ? PAL.shoe : PAL.shoeDark);
      p(b, bx + 1, 36, PAL.badge);
      hrow(b, 37, bx, x1, lit ? PAL.sole : PAL.soleShade);
    } else if (style === 5) {
      hrow(b, 36, bx, x1, lit ? PAL.shoeLit : PAL.shoe);
      p(b, bx + 2, 36, PAL.badge);
      hrow(b, 37, bx, x1, PAL.soleShade);
    } else if (style === 6) {
      hrow(b, 36, bx, x1, lit ? PAL.shoe : PAL.shoeDark);
      p(b, bx + 1, 37, PAL.shoeDark); p(b, x1, 37, PAL.shoeDark);
    } else if (style === 7) {
      hrow(b, 35, bx, x1, PAL.badge);
      hrow(b, 36, bx, x1, lit ? PAL.shoeLit : PAL.shoe);
      hrow(b, 37, bx, x1, PAL.soleShade);
    } else if (style === 9) {
      hrow(b, 35, bx, x1, PAL.badge);
      hrow(b, 36, bx, x1, lit ? PAL.shoe : PAL.shoeDark);
      hrow(b, 37, bx, x1, PAL.soleShade);
    } else if (style === 10) {
      hrow(b, 35, bx, x1, PAL.ink); p(b, bx + 2, 35, PAL.badge);
      hrow(b, 36, bx, x1, lit ? PAL.shoe : PAL.shoeDark);
      hrow(b, 37, bx, x1, PAL.ink);
    } else if (style === 11) {
      hrow(b, 36, bx, x1, PAL.badge);
      hrow(b, 37, bx, x1, lit ? PAL.shoe : PAL.shoeDark);
      p(b, bx + 1, 37, PAL.tealHi);
    } else if (style === 8) {
      hrow(b, 35, bx, x1, lit ? PAL.shoe : PAL.shoeDark);
      p(b, x1, 35, PAL.ink);
      hrow(b, 36, bx, x1, lit ? PAL.shoe : PAL.shoeDark);
      hrow(b, 37, bx, x1, PAL.ink);
    } else if (style === 1) {
      hrow(b, 35, bx, x1, PAL.shoeDark);
      p(b, bx + 1, 35, lit ? PAL.shoeLit : PAL.shoe);
      hrow(b, 36, bx, x1, PAL.shoeDark);
      p(b, bx + 1, 36, PAL.shoe); p(b, bx + 2, 36, PAL.soleShade);
      hrow(b, 37, bx, x1, PAL.soleShade);
      p(b, bx, 37, PAL.shoeDark); p(b, x1, 37, PAL.shoeDark);
    } else if (style === 2) {
      hrow(b, 36, bx, x1, PAL.shoe);
      p(b, bx + 1, 36, PAL.shoeLit); p(b, bx + 2, 36, PAL.sole);
      hrow(b, 37, bx, x1, PAL.soleShade);
      p(b, bx, 37, PAL.shoeDark); p(b, x1, 37, PAL.shoeDark);
    } else if (style === 3) {
      hrow(b, 36, bx, x1, PAL.skin);
      p(b, bx + 1, 36, PAL.shoe); p(b, bx + 2, 36, PAL.shoeDark);
      hrow(b, 37, bx, x1, lit ? PAL.sole : PAL.soleShade);
    } else {
      hrow(b, 36, bx, x1, lit ? PAL.shoeLit : PAL.shoe);
      p(b, bx + 1, 36, PAL.badge);
      hrow(b, 37, bx, x1, lit ? PAL.sole : PAL.soleShade);
    }
  }
}

function drawSeatedShoesBack(b, style) {
  // sitN: legs and feet extend forward away from the camera, occluded behind
  // the seat and hips — leave the shoe layer empty so the seated back reads
  // cleanly as a rounded butt resting on the cushion with no stubby pegs.
  void b;
  void style;
}

function drawSeatedShoesSide(b, style) {
  const baseStyle = NEW_SHOE_BASE[style];
  if (baseStyle !== undefined) {
    drawSeatedShoesSide(b, baseStyle);
    decorateExpandedShoe(b, style);
    return;
  }
  // TRUE SIDE-PROFILE SEATED SHOES (sitE — pointing RIGHT / East! Mirrored for sitW!)
  // Heel sits cleanly under shin at x=19, toe extends distinctly EAST to x=22..23!
  const x0 = 19;
  const x1 = isFem() ? 22 : 23;
  if (style === 4) {
    hrow(b, 35, x0, x0 + 2, PAL.badge);
    hrow(b, 36, x0, x1, PAL.shoe);
    p(b, x1, 36, PAL.badge);
    hrow(b, 37, x0, x1, PAL.sole);
  } else if (style === 5) {
    hrow(b, 36, x0, x1, PAL.shoe);
    p(b, x0 + 2, 36, PAL.badge);
    hrow(b, 37, x0, x1, PAL.soleShade);
  } else if (style === 6) {
    hrow(b, 36, x0, x1, PAL.shoe);
    p(b, x1, 36, PAL.shoeLit);
    p(b, x0, 37, PAL.shoeDark); hrow(b, 37, x1 - 1, x1, PAL.shoeDark);
  } else if (style === 7) {
    hrow(b, 35, x0, x0 + 2, PAL.badge);
    hrow(b, 36, x0, x1, PAL.shoeLit);
    hrow(b, 37, x0, x1, PAL.soleShade);
  } else if (style === 9) {
    hrow(b, 35, x0, x0 + 2, PAL.badge);
    hrow(b, 36, x0, x1, PAL.shoeLit);
    hrow(b, 37, x0, x1, PAL.soleShade);
  } else if (style === 10) {
    hrow(b, 35, x0, x0 + 2, PAL.ink); p(b, x0 + 1, 35, PAL.badge);
    hrow(b, 36, x0, x1, PAL.shoeLit);
    hrow(b, 37, x0, x1, PAL.ink);
  } else if (style === 11) {
    hrow(b, 36, x0, x1, PAL.shoe);
    p(b, x0, 36, PAL.badge); p(b, x1, 36, PAL.tealHi);
    hrow(b, 37, x0, x1, PAL.soleShade);
  } else if (style === 8) {
    hrow(b, 35, x0, x0 + 2, PAL.shoe); p(b, x0 + 1, 35, PAL.ink);
    hrow(b, 36, x0, x1, PAL.shoeLit);
    hrow(b, 37, x0, x1, PAL.ink);
  } else if (style === 1) {
    hrow(b, 35, x0, x0 + 2, PAL.shoeDark);
    p(b, x0 + 1, 35, PAL.shoeLit);
    hrow(b, 36, x0, x1, PAL.shoeDark);
    p(b, x0 + 1, 36, PAL.shoe); p(b, x0 + 2, 36, PAL.soleShade); p(b, x1, 36, PAL.shoe);
    hrow(b, 37, x0, x1, PAL.soleShade);
    p(b, x0, 37, PAL.shoeDark); p(b, x1, 37, PAL.shoeDark);
  } else if (style === 2) {
    hrow(b, 36, x0, x1, PAL.shoe);
    p(b, x0 + 1, 36, PAL.shoeLit); p(b, x0 + 2, 36, PAL.sole); p(b, x1, 36, PAL.shoeDark);
    hrow(b, 37, x0, x1, PAL.soleShade);
    p(b, x0, 37, PAL.shoeDark); p(b, x1, 37, PAL.shoeDark);
  } else if (style === 3) {
    hrow(b, 36, x0, x1, PAL.skin);
    p(b, x0 + 1, 36, PAL.shoe); p(b, x0 + 2, 36, PAL.shoeDark);
    hrow(b, 37, x0, x1, PAL.sole);
    p(b, x0, 37, PAL.soleShade);
  } else {
    // Crisp sneaker pointing EAST (heel at 19, bright white toe cap at x1!)
    hrow(b, 36, x0, x1 - 1, PAL.shoe);
    p(b, x0 + 1, 36, PAL.shoeLit);
    p(b, x1, 36, PAL.sole);
    hrow(b, 37, x0, x1, PAL.sole);
    p(b, x0, 37, PAL.soleShade);
  }
}

function shoeCell(style, localIdx, gender = "masc") {
  const cfg = localFrameConfig(localIdx);
  if (!cfg) return new P.Buf(CW, CH);
  const pose = poseOfLocal(localIdx);
  return withOpts({ shoes: style, gender }, () => {
    const b = new P.Buf(CW, CH);
    const fem = isFem();
    if (cfg.sit) {
      if (cfg.view === "S") drawSeatedShoesFront(b, style);
      else if (cfg.view === "N") drawSeatedShoesBack(b, style);
      else drawSeatedShoesSide(b, style);
    } else if (cfg.view === "S" || cfg.view === "N") {
      const back = cfg.view === "N";
      const syL = 33 + pose.legL + 1;
      const syR = 33 + pose.legR + 1;
      const lx = fem ? 11 : 10, rx = fem ? 17 : 17;
      const w = fem ? 4 : 5;
      if (back) {
        drawShoeBackStyled(b, lx, w, syL, true, style);
        drawShoeBackStyled(b, rx, w, syR, false, style);
      } else {
        drawShoeFrontStyled(b, lx, w, syL, true, style);
        drawShoeFrontStyled(b, rx, w, syR, false, style);
      }
    } else {
      drawShoeSideStyled(b, Math.round(14 - pose.legSwing), 35, false, style);
      drawShoeSideStyled(b, Math.round(15 + pose.legSwing), 35, true, style);
    }
    return cfg.mirror ? mirrorBuf(b) : b;
  });
}

// ---------------------------------------------------------------------------
// ACCESSORIES: POLISHED GLASSES (1..3) & HATS (1..4) — ZERO X+YOFF BUG!
// ---------------------------------------------------------------------------
function drawGlassesFront(b, yoff, style) {
  const g = (x, yy, c) => p(b, x, yy + yoff, c);
  if (style === 12) {
    // Rimless: almost-invisible silver mounts, clear bridge and tiny nose pads.
    for (const bx of [9, 17]) {
      hrow(b, 13 + yoff, bx + 1, bx + 4, PAL.glassHi);
      g(bx + 1, 13, PAL.glassHi); g(bx + 4, 13, PAL.glass);
      g(bx, 14, PAL.glassHi); g(bx, 15, PAL.glass);
      g(bx + 5, 14, PAL.glass); g(bx + 5, 15, PAL.glass);
      hrow(b, 16 + yoff, bx + 1, bx + 4, PAL.glass);
      g(bx + 2, 14, PAL.glassHi); g(bx + 4, 15, PAL.glassHi);
    }
    g(15, 14, PAL.glassHi); g(16, 14, PAL.glassHi);
    g(15, 17, PAL.glassLit); g(16, 17, PAL.glassLit);
    return;
  }
  if (style === 13) {
    // Heart glasses: rosy heart-shaped frames with glossy dark lenses.
    const heart = ["0110110", "1111111", "1111111", "0111110", "0011100"];
    for (const bx of [6, 17]) {
      for (let ry = 0; ry < heart.length; ry++) {
        for (let rx = 0; rx < 7; rx++) {
          if (heart[ry][rx] !== "1") continue;
          const edge =
            ry === 0 || ry === heart.length - 1 ||
            heart[ry - 1]?.[rx] !== "1" || heart[ry + 1]?.[rx] !== "1" ||
            heart[ry][rx - 1] !== "1" || heart[ry][rx + 1] !== "1";
          const c = edge ? (ry <= 1 ? PAL.hatHi : PAL.hat) : (ry >= 3 ? PAL.lensDark : PAL.lens);
          g(bx + rx, 12 + ry, c);
        }
      }
      g(bx + 2, 14, PAL.lensHi); g(bx + 3, 14, PAL.lensHi);
    }
    g(13, 14, PAL.hatHi); g(16, 14, PAL.hatHi);
    g(7, 11, PAL.badge); g(22, 11, PAL.badge);
    return;
  }
  if (style === 14) {
    // Butterfly glasses: flared wing frames with lilac rim highlights.
    for (const [bx, isLeft] of [[8, true], [17, false]]) {
      const outer = isLeft ? bx - 2 : bx + 7;
      g(outer, 12, PAL.glassHi); g(isLeft ? outer + 1 : outer - 1, 12, PAL.glassLit);
      hrow(b, 13 + yoff, bx, bx + 5, PAL.glassDark);
      g(isLeft ? bx - 1 : bx + 6, 13, PAL.glassHi);
      g(isLeft ? bx - 2 : bx + 7, 12, PAL.glassHi);
      for (let ry = 14; ry <= 16; ry++) {
        g(bx, ry, PAL.glassDark); g(bx + 5, ry, PAL.glassDark);
        for (let rx = 1; rx <= 4; rx++) g(bx + rx, ry, ry === 16 ? PAL.lensDark : PAL.lens);
      }
      g(bx + 1, 14, PAL.lensHi); g(bx + 2, 14, PAL.lensHi);
      hrow(b, 17 + yoff, bx + 1, bx + 4, PAL.glassDark);
      g(isLeft ? bx - 1 : bx + 6, 15, PAL.glassHi);
    }
    g(15, 14, PAL.glassHi); g(16, 14, PAL.glassHi);
    g(6, 12, PAL.glassHi); g(25, 12, PAL.glassHi);
    return;
  }
  if (style === 15) {
    // Pince-nez: paired small round frames pinched onto the nose with chain.
    for (const cx of [12, 19]) {
      for (let ry = 12; ry <= 18; ry++) {
        for (let rx = 9; rx <= 22; rx++) {
          const d = Math.hypot(rx - cx, ry - 15);
          if (d > 2.4 && d <= 3.3) g(rx, ry, d > 3.0 ? PAL.glassLit : PAL.glassDark);
          else if (d <= 2.4 && Math.abs(rx - cx) <= 1 && ry === 15) g(rx, ry, PAL.lensHi);
        }
      }
    }
    g(15, 14, PAL.glassHi); g(16, 14, PAL.glassLit);
    g(15, 15, PAL.glassHi); g(16, 15, PAL.glassLit);
    g(23, 16, PAL.glassLit); g(24, 17, PAL.glass); g(23, 19, PAL.glassLit);
    g(22, 18, PAL.glass); g(22, 20, PAL.glassLit);
    return;
  }
  if (style === 4) {
    // Aviator: teardrop tinted lenses with double wire bridge
    hrow(b, 13 + yoff, 10, 21, PAL.glassLit);
    g(15, 13, PAL.glassHi); g(16, 13, PAL.glassHi);
    hrow(b, 14 + yoff, 15, 16, PAL.glass);
    for (const bx of [9, 17]) {
      hrow(b, 13 + yoff, bx + 1, bx + 4, PAL.glassLit);
      for (let yy = 14; yy <= 16; yy++) {
        g(bx, yy, PAL.glass); g(bx + 5, yy, PAL.glassDark);
        for (let x = bx + 1; x <= bx + 4; x++) {
          g(x, yy, yy === 16 ? PAL.lensDark : PAL.lens);
        }
      }
      g(bx + 1, 14, PAL.lensHi); g(bx + 2, 14, PAL.lensHi); g(bx + 1, 15, PAL.lensHi);
      hrow(b, 17 + yoff, bx + 1, bx + 3, PAL.glassDark);
      g(bx + 2, 17, PAL.lensDark); g(bx + 2, 18, PAL.glassDark);
    }
    g(8, 14, PAL.glassDark); g(23, 14, PAL.glassDark);
    return;
  }

  if (style === 5) {
    // Cat-eye: retro upswept winged outer corners with bold upper browline
    for (const [bx, isLeft] of [[9, true], [17, false]]) {
      hrow(b, 13 + yoff, bx, bx + 5, PAL.glassDark);
      p(b, bx + (isLeft ? 0 : 5), 12 + yoff, PAL.glassLit);
      p(b, bx + (isLeft ? -1 : 6), 12 + yoff, PAL.glassHi);
      p(b, bx + (isLeft ? 1 : 4), 13 + yoff, PAL.glassLit);
      hrow(b, 17 + yoff, bx + 1, bx + 4, PAL.glassDark);
      g(bx, 14, PAL.glassDark); g(bx, 15, PAL.glass); g(bx, 16, PAL.glassDark);
      g(bx + 5, 14, PAL.glassDark); g(bx + 5, 15, PAL.glass); g(bx + 5, 16, PAL.glassDark);
    }
    g(15, 14, PAL.glassDark); g(16, 14, PAL.glassDark);
    return;
  }

  if (style === 6) {
    // Half-rim (browline): bold dark upper bar + delicate thin lower wire
    for (const bx of [9, 17]) {
      hrow(b, 13 + yoff, bx, bx + 5, PAL.glassDark);
      hrow(b, 13 + yoff, bx + 1, bx + 3, PAL.glass);
      g(bx, 13, PAL.glassHi);
      g(bx, 14, PAL.glassDark); g(bx + 5, 14, PAL.glassDark);
      g(bx, 15, PAL.glassLit); g(bx + 5, 15, PAL.glass);
      g(bx + 1, 16, PAL.glass); g(bx + 4, 16, PAL.glass);
      hrow(b, 17 + yoff, bx + 1, bx + 4, PAL.glassLit);
    }
    g(15, 14, PAL.glassDark); g(16, 14, PAL.glassDark);
    g(8, 14, PAL.glassDark); g(23, 14, PAL.glassDark);
    return;
  }

  if (style === 7) {
    // Visor: futuristic single-piece wrap-around shield shades
    hrow(b, 13 + yoff, 8, 23, PAL.glassDark);
    hrow(b, 13 + yoff, 10, 14, PAL.glassHi);
    for (let yy = 14; yy <= 16; yy++) {
      g(8, yy, PAL.glassDark); g(23, yy, PAL.glassDark);
      for (let x = 9; x <= 22; x++) {
        g(x, yy, yy === 16 ? PAL.lensDark : PAL.lens);
      }
    }
    g(10, 14, PAL.lensHi); g(11, 14, PAL.lensHi); g(10, 15, PAL.lensHi);
    g(18, 14, PAL.lensHi); g(19, 14, PAL.lensHi);
    hrow(b, 17 + yoff, 9, 14, PAL.glassDark);
    hrow(b, 17 + yoff, 17, 22, PAL.glassDark);
    g(15, 16, PAL.glassLit); g(16, 16, PAL.glassLit);
    return;
  }

  if (style === 9) {
    // Snow goggles: chunky wrap winter goggles with wide tinted shield and strap
    hrow(b, 12 + yoff, 8, 23, PAL.glassLit);
    hrow(b, 12 + yoff, 10, 14, PAL.glassHi);
    hrow(b, 17 + yoff, 9, 14, PAL.glassDark);
    hrow(b, 17 + yoff, 17, 22, PAL.glassDark);
    for (let yy = 13; yy <= 16; yy++) {
      g(8, yy, PAL.glassDark); g(23, yy, PAL.glassDark);
      for (let x = 9; x <= 22; x++) {
        if ((x === 15 || x === 16) && yy >= 16) g(x, yy, PAL.glass);
        else g(x, yy, yy === 16 ? PAL.lensDark : PAL.lens);
      }
    }
    g(10, 13, PAL.lensHi); g(11, 13, PAL.lensHi); g(10, 14, PAL.lensHi);
    g(18, 13, PAL.lensHi); g(19, 13, PAL.lensHi);
    return;
  }
  if (style === 10) {
    // Spooky bat-wing half-mask across eyes with pointed outer corners
    hrow(b, 12 + yoff, 7, 13, PAL.glassDark); hrow(b, 12 + yoff, 18, 24, PAL.glassDark);
    p(b, 6, 11 + yoff, PAL.glassLit); p(b, 25, 11 + yoff, PAL.glassLit);
    hrow(b, 13 + yoff, 8, 23, PAL.glass);
    g(8, 14, PAL.glassDark); g(9, 14, PAL.glassLit); g(14, 14, PAL.glassDark);
    g(15, 14, PAL.glass); g(16, 14, PAL.glass); g(17, 14, PAL.glassDark);
    g(22, 14, PAL.glassLit); g(23, 14, PAL.glassDark);
    g(8, 15, PAL.glassDark); g(15, 15, PAL.glassDark); g(16, 15, PAL.glassDark); g(23, 15, PAL.glassDark);
    hrow(b, 16 + yoff, 9, 13, PAL.glassDark); hrow(b, 16 + yoff, 18, 22, PAL.glassDark);
    return;
  }
  if (style === 11) {
    // Festival shades: ornate round tinted lenses with bright rims and temple glints
    for (const bx of [9, 17]) {
      hrow(b, 13 + yoff, bx + 1, bx + 4, PAL.glassHi);
      hrow(b, 17 + yoff, bx + 1, bx + 4, PAL.glassLit);
      for (let yy = 14; yy <= 16; yy++) {
        g(bx, yy, PAL.glassLit); g(bx + 5, yy, PAL.glassDark);
        for (let x = bx + 1; x <= bx + 4; x++) g(x, yy, yy === 16 ? PAL.lensDark : PAL.lens);
      }
      g(bx + 1, 14, PAL.lensHi); g(bx + 2, 14, PAL.lensHi);
    }
    g(15, 14, PAL.glassHi); g(16, 14, PAL.glassHi);
    g(8, 14, PAL.glassHi); g(23, 14, PAL.glassHi);
    return;
  }
  if (style === 8) {
    // Monocle: charming single round frame on the right eye with dangling chain
    const bx = 17;
    hrow(b, 13 + yoff, bx + 1, bx + 4, PAL.glassLit);
    g(bx + 1, 13, PAL.glassHi); g(bx + 4, 13, PAL.glass);
    hrow(b, 17 + yoff, bx + 1, bx + 4, PAL.glass);
    g(bx, 14, PAL.glassLit); g(bx, 15, PAL.glass); g(bx, 16, PAL.glass);
    g(bx + 5, 14, PAL.glass); g(bx + 5, 15, PAL.glass); g(bx + 5, 16, PAL.glassDark);
    // Dangling chain along right cheek
    g(23, 15, PAL.glassLit); g(23, 17, PAL.glass); g(23, 19, PAL.glassLit);
    g(22, 16, PAL.glass); g(22, 18, PAL.glassLit);
    return;
  }

  if (style === 3) {
    // Cool sleek Shades: crisp dark frame + deep tinted lenses + diagonal specular shine!
    for (const bx of [9, 17]) {
      hrow(b, 13 + yoff, bx, bx + 5, PAL.glassDark);
      p(b, bx + 1, 13 + yoff, PAL.glassLit); p(b, bx + 2, 13 + yoff, PAL.glassHi);
      for (let yy = 14; yy <= 16; yy++) {
        g(bx, yy, PAL.glassDark); g(bx + 5, yy, PAL.glassDark);
        for (let x = bx + 1; x <= bx + 4; x++) {
          let c = (yy === 16 || x === bx + 4) ? PAL.lensDark : PAL.lens;
          g(x, yy, c);
        }
      }
      // Crisp diagonal reflection gleam across lens
      g(bx + 1, 14, PAL.lensHi); g(bx + 2, 14, PAL.lensHi); g(bx + 1, 15, PAL.lensHi);
      hrow(b, 17 + yoff, bx + 1, bx + 4, PAL.glassDark);
    }
    g(15, 14, PAL.glassDark); g(16, 14, PAL.glassDark);
    g(8, 14, PAL.glassDark); g(23, 14, PAL.glassDark);
    return;
  }

  if (style === 2) {
    // Bold stylish Square frames (crisp 90-degree corners, strong upper browline — clearly distinct from Round!)
    for (const bx of [9, 17]) {
      hrow(b, 13 + yoff, bx, bx + 5, PAL.glassDark);
      p(b, bx + 1, 13 + yoff, PAL.glass); p(b, bx + 2, 13 + yoff, PAL.glassLit);
      p(b, bx, 13 + yoff, PAL.glassHi);
      hrow(b, 17 + yoff, bx, bx + 5, PAL.glassDark);
      for (let yy = 14; yy <= 16; yy++) {
        g(bx, yy, PAL.glassDark); g(bx + 5, yy, PAL.glassDark);
      }
      g(bx, 14, PAL.glass);
    }
    hrow(b, 14 + yoff, 15, 16, PAL.glassDark);
    g(8, 14, PAL.glassDark); g(23, 14, PAL.glassDark);
    return;
  }

  // Style 1: Delicate Round wire frames (all 4 corners open O-O, bright slim rim!)
  for (const bx of [9, 17]) {
    hrow(b, 13 + yoff, bx + 1, bx + 4, PAL.glassLit);
    g(bx + 1, 13, PAL.glassHi); g(bx + 4, 13, PAL.glass);
    hrow(b, 17 + yoff, bx + 1, bx + 4, PAL.glass);
    g(bx + 4, 17, PAL.glassDark);
    g(bx, 14, PAL.glassLit); g(bx, 15, PAL.glass); g(bx, 16, PAL.glass);
    g(bx + 5, 14, PAL.glass); g(bx + 5, 15, PAL.glass); g(bx + 5, 16, PAL.glassDark);
  }
  g(15, 15, PAL.glass); g(16, 15, PAL.glass);
  g(8, 14, PAL.glassDark); g(23, 14, PAL.glassDark);
}

function drawGlassesSide(b, yoff, style) {
  // Aligned cleanly over the new cute rounded side-profile eye (x=17..21, y=13..17)!
  const g = (x, yy, c) => p(b, x, yy + yoff, c);
  if (style === 12) {
    hrow(b, 13 + yoff, 18, 21, PAL.glassHi);
    g(18, 14, PAL.glassHi); g(21, 14, PAL.glass);
    g(18, 16, PAL.glassHi); g(21, 16, PAL.glass);
    g(19, 14, PAL.glassHi); g(20, 16, PAL.glassHi);
    hrow(b, 17 + yoff, 18, 21, PAL.glass);
    g(16, 17, PAL.glassLit);
    return;
  }
  if (style === 13) {
    const heart = ["01110", "11111", "11111", "01110", "00100"];
    for (let ry = 0; ry < 5; ry++) {
      for (let rx = 0; rx < 5; rx++) {
        if (heart[ry][rx] !== "1") continue;
        const edge =
          ry === 0 || ry === 4 || heart[ry - 1]?.[rx] !== "1" ||
          heart[ry + 1]?.[rx] !== "1" || heart[ry][rx - 1] !== "1" || heart[ry][rx + 1] !== "1";
        g(17 + rx, 12 + ry, edge ? (ry <= 1 ? PAL.hatHi : PAL.hat) : (ry >= 3 ? PAL.lensDark : PAL.lens));
      }
    }
    g(19, 14, PAL.lensHi);
    hrow(b, 14 + yoff, 13, 16, PAL.hatHi);
    return;
  }
  if (style === 14) {
    hrow(b, 13 + yoff, 17, 21, PAL.glassDark);
    g(18, 13, PAL.glassHi); g(22, 11, PAL.glassHi); g(21, 12, PAL.glassLit);
    g(16, 12, PAL.glassHi); g(23, 12, PAL.glassHi);
    for (let ry = 14; ry <= 16; ry++) {
      g(17, ry, PAL.glassDark); g(21, ry, PAL.glassDark);
      for (let rx = 18; rx <= 20; rx++) g(rx, ry, ry === 16 ? PAL.lensDark : PAL.lens);
    }
    g(18, 14, PAL.lensHi); g(19, 14, PAL.lensHi);
    hrow(b, 17 + yoff, 18, 20, PAL.glassDark);
    hrow(b, 14 + yoff, 13, 16, PAL.glassLit);
    return;
  }
  if (style === 15) {
    const cx = 19;
    for (let ry = 12; ry <= 18; ry++) {
      for (let rx = 16; rx <= 22; rx++) {
        const d = Math.hypot(rx - cx, ry - 15);
        if (d > 2.2 && d <= 3.1) g(rx, ry, d > 2.8 ? PAL.glassLit : PAL.glassDark);
        else if (d <= 2.2 && ry === 15) g(rx, ry, PAL.lensHi);
      }
    }
    g(16, 14, PAL.glassLit); hrow(b, 14 + yoff, 13, 15, PAL.glassHi);
    g(15, 17, PAL.glassLit); g(14, 19, PAL.glass); g(13, 21, PAL.glassLit);
    return;
  }
  if (style === 4) {
    hrow(b, 13 + yoff, 17, 21, PAL.glassLit);
    g(18, 13, PAL.glassHi);
    for (let yy = 14; yy <= 16; yy++) {
      g(17, yy, PAL.glass); g(21, yy, PAL.glassDark);
      for (let x = 18; x <= 20; x++) g(x, yy, yy === 16 ? PAL.lensDark : PAL.lens);
    }
    g(18, 14, PAL.lensHi); g(19, 14, PAL.lensHi); g(18, 15, PAL.lensHi);
    hrow(b, 17 + yoff, 18, 20, PAL.glassDark);
    g(19, 18, PAL.glassDark);
    hrow(b, 14 + yoff, 13, 16, PAL.glassLit);
    return;
  }

  if (style === 5) {
    hrow(b, 13 + yoff, 17, 21, PAL.glassDark);
    g(16, 12, PAL.glassHi); g(17, 12, PAL.glassLit);
    hrow(b, 17 + yoff, 18, 20, PAL.glassDark);
    g(17, 14, PAL.glassDark); g(17, 15, PAL.glass); g(17, 16, PAL.glassDark);
    g(21, 14, PAL.glassDark); g(21, 15, PAL.glass);
    hrow(b, 14 + yoff, 13, 16, PAL.glassDark);
    return;
  }

  if (style === 6) {
    hrow(b, 13 + yoff, 17, 21, PAL.glassDark);
    g(18, 13, PAL.glassHi);
    g(17, 14, PAL.glassDark); g(21, 14, PAL.glassDark);
    g(17, 15, PAL.glassLit); g(21, 15, PAL.glass);
    hrow(b, 17 + yoff, 18, 20, PAL.glassLit);
    hrow(b, 14 + yoff, 13, 16, PAL.glassDark);
    return;
  }

  if (style === 7) {
    hrow(b, 13 + yoff, 16, 22, PAL.glassDark);
    g(17, 13, PAL.glassHi); g(18, 13, PAL.glassHi);
    for (let yy = 14; yy <= 16; yy++) {
      g(16, yy, PAL.glassDark); g(22, yy, PAL.glassDark);
      for (let x = 17; x <= 21; x++) g(x, yy, yy === 16 ? PAL.lensDark : PAL.lens);
    }
    g(18, 14, PAL.lensHi); g(19, 14, PAL.lensHi); g(18, 15, PAL.lensHi);
    hrow(b, 17 + yoff, 17, 21, PAL.glassDark);
    hrow(b, 14 + yoff, 13, 15, PAL.glassDark);
    return;
  }

  if (style === 9) {
    hrow(b, 12 + yoff, 15, 22, PAL.glassLit);
    hrow(b, 17 + yoff, 16, 21, PAL.glassDark);
    for (let yy = 13; yy <= 16; yy++) {
      g(15, yy, PAL.glassDark); g(22, yy, PAL.glassDark);
      for (let x = 16; x <= 21; x++) g(x, yy, yy === 16 ? PAL.lensDark : PAL.lens);
    }
    g(17, 13, PAL.lensHi); g(18, 13, PAL.lensHi);
    hrow(b, 14 + yoff, 8, 14, PAL.glassDark);
    return;
  }
  if (style === 10) {
    p(b, 15, 11 + yoff, PAL.glassLit);
    hrow(b, 12 + yoff, 16, 21, PAL.glassDark);
    hrow(b, 13 + yoff, 16, 22, PAL.glass);
    g(16, 14, PAL.glassDark); g(22, 14, PAL.glassDark);
    hrow(b, 16 + yoff, 17, 21, PAL.glassDark);
    hrow(b, 14 + yoff, 11, 15, PAL.glassDark);
    return;
  }
  if (style === 11) {
    hrow(b, 13 + yoff, 18, 20, PAL.glassHi);
    hrow(b, 17 + yoff, 18, 20, PAL.glassLit);
    for (let yy = 14; yy <= 16; yy++) {
      g(17, yy, PAL.glassLit); g(21, yy, PAL.glassDark);
      for (let x = 18; x <= 20; x++) g(x, yy, yy === 16 ? PAL.lensDark : PAL.lens);
    }
    g(18, 14, PAL.lensHi);
    hrow(b, 14 + yoff, 13, 16, PAL.glassHi);
    return;
  }
  if (style === 8) {
    hrow(b, 13 + yoff, 18, 20, PAL.glassLit);
    g(18, 13, PAL.glassHi);
    hrow(b, 17 + yoff, 18, 20, PAL.glass);
    g(17, 14, PAL.glassLit); g(17, 15, PAL.glass); g(17, 16, PAL.glass);
    g(21, 14, PAL.glass); g(21, 15, PAL.glass); g(21, 16, PAL.glassDark);
    g(16, 16, PAL.glassLit); g(15, 17, PAL.glass); g(15, 18, PAL.glassLit); g(14, 19, PAL.glass);
    return;
  }

  if (style === 3) {
    hrow(b, 13 + yoff, 17, 21, PAL.glassDark);
    g(18, 13, PAL.glassLit); g(19, 13, PAL.glassHi);
    for (let yy = 14; yy <= 16; yy++) {
      g(17, yy, PAL.glassDark); g(21, yy, PAL.glassDark);
      for (let x = 18; x <= 20; x++) g(x, yy, yy === 16 ? PAL.lensDark : PAL.lens);
    }
    g(18, 14, PAL.lensHi); g(19, 14, PAL.lensHi); g(18, 15, PAL.lensHi);
    hrow(b, 17 + yoff, 18, 20, PAL.glassDark);
    hrow(b, 14 + yoff, 13, 16, PAL.glassDark);
    g(14, 14, PAL.glass);
    return;
  }

  if (style === 2) {
    hrow(b, 13 + yoff, 17, 21, PAL.glassDark);
    g(18, 13, PAL.glassLit); g(19, 13, PAL.glassHi);
    hrow(b, 17 + yoff, 17, 21, PAL.glassDark);
    for (let yy = 14; yy <= 16; yy++) { g(17, yy, PAL.glassDark); g(21, yy, PAL.glassDark); }
    g(17, 14, PAL.glass);
    hrow(b, 14 + yoff, 13, 16, PAL.glassDark);
    return;
  }

  // Delicate Round side
  hrow(b, 13 + yoff, 18, 20, PAL.glassLit);
  g(18, 13, PAL.glassHi);
  hrow(b, 17 + yoff, 18, 20, PAL.glass);
  g(17, 14, PAL.glassLit); g(17, 15, PAL.glass); g(17, 16, PAL.glass);
  g(21, 14, PAL.glass); g(21, 15, PAL.glass); g(21, 16, PAL.glassDark);
  hrow(b, 14 + yoff, 13, 16, PAL.glass);
}

// ---- Hats (1 Cap, 2 Beanie, 3 Bucket, 4 Beret) — Clean silhouettes, NO yoff X-bug! ----
function drawCap(b, yoff, view) {
  const g = (x, yy, c) => p(b, x, yy + yoff, c);
  if (view === "E") {
    // Side cap: smooth round dome + iconic forward-projecting curved visor aligned to x=21 face!
    const rows = [
      [3, 12, 17], [4, 10, 19], [5, 8, 21],
      [6, 7, 21], [7, 7, 21], [8, 7, 21],
    ];
    g(14, 2, PAL.hatLit); g(15, 2, PAL.hatDark);
    for (const [yy, x0, x1] of rows) hrow(b, yy + yoff, x0, x1, PAL.hat);
    hrow(b, 4 + yoff, 11, 16, PAL.hatLit);
    hrow(b, 5 + yoff, 9, 14, PAL.hatLit);
    g(11, 4, PAL.hatHi); g(12, 4, PAL.hatHi); g(10, 5, PAL.hatHi);
    vcol(b, 14, 4 + yoff, 8 + yoff, PAL.hatDark);
    vcol(b, 21, 6 + yoff, 8 + yoff, PAL.hatDark);
    vcol(b, 7, 6 + yoff, 8 + yoff, PAL.hatLit);
    // Hatband + forward visor projecting cleanly over forehead (x=20..25)
    hrow(b, 9 + yoff, 7, 20, PAL.hatDark);
    hrow(b, 9 + yoff, 20, 25, PAL.hatLit);
    p(b, 21, 9 + yoff, PAL.hatHi); p(b, 22, 9 + yoff, PAL.hatHi);
    hrow(b, 10 + yoff, 18, 25, PAL.hatTrim);
    hrow(b, 10 + yoff, 22, 25, PAL.hatDark);
    return;
  }

  // Front (S) or Back (N) baseball cap
  const rows = [
    [3, 13, 18], [4, 10, 21], [5, 9, 22],
    [6, 8, 23], [7, 8, 23], [8, 8, 23],
  ];
  g(15, 2, PAL.hatLit); g(16, 2, PAL.hatDark);
  for (const [yy, x0, x1] of rows) hrow(b, yy + yoff, x0, x1, PAL.hat);
  hrow(b, 4 + yoff, 11, 16, PAL.hatLit);
  hrow(b, 5 + yoff, 10, 14, PAL.hatLit);
  g(12, 4, PAL.hatHi); g(13, 4, PAL.hatHi); g(11, 5, PAL.hatHi);
  vcol(b, 12, 5 + yoff, 8 + yoff, PAL.hatDark);
  vcol(b, 19, 5 + yoff, 8 + yoff, PAL.hatDark);
  vcol(b, 23, 6 + yoff, 8 + yoff, PAL.hatDark);
  if (view === "S") {
    // Curved front visor with bright top lip and tapered rounded edge
    hrow(b, 9 + yoff, 8, 23, PAL.hatLit);
    hrow(b, 9 + yoff, 10, 15, PAL.hatHi);
    p(b, 8, 9 + yoff, PAL.hatDark); p(b, 23, 9 + yoff, PAL.hatDark);
    hrow(b, 10 + yoff, 9, 22, PAL.hatDark);
    hrow(b, 10 + yoff, 11, 20, PAL.hatTrim);
  } else {
    hrow(b, 9 + yoff, 8, 23, PAL.hatDark);
    hrow(b, 9 + yoff, 13, 18, PAL.hatTrim);
    hrow(b, 10 + yoff, 13, 18, PAL.hatDark);
    p(b, 15, 9 + yoff, PAL.hatLit); p(b, 16, 9 + yoff, PAL.hatLit);
  }
}

function drawBeanie(b, yoff, view) {
  const g = (x, yy, c) => p(b, x, yy + yoff, c);
  const side = view === "E";
  const rows = side
    ? [[3, 11, 18], [4, 9, 20], [5, 7, 21], [6, 7, 22], [7, 7, 22], [8, 7, 22]]
    : [[3, 12, 19], [4, 10, 21], [5, 8, 23], [6, 8, 23], [7, 8, 23], [8, 8, 23]];
  // Cute knit pom-pom / gathered tip
  const pc = side ? 14 : 15;
  hrow(b, 2 + yoff, pc, pc + 1, PAL.hatHi);
  p(b, pc - 1, 2 + yoff, PAL.hatLit); p(b, pc + 2, 2 + yoff, PAL.hatDark);

  for (const [yy, x0, x1] of rows) hrow(b, yy + yoff, x0, x1, PAL.hat);
  // Soft directional knit dome
  hrow(b, 4 + yoff, side ? 10 : 11, side ? 15 : 16, PAL.hatLit);
  hrow(b, 5 + yoff, side ? 8 : 9, side ? 13 : 14, PAL.hatLit);
  g(side ? 11 : 12, 4, PAL.hatHi); g(side ? 12 : 13, 4, PAL.hatHi);
  // Gentle vertical knit rib accents (soft, not harsh black bars)
  const ribs = side ? [10, 14, 18] : [11, 15, 19];
  for (const rx of ribs) {
    p(b, rx, 6 + yoff, PAL.hatDark);
    p(b, rx, 7 + yoff, PAL.hatDark);
  }
  vcol(b, side ? 22 : 23, 6 + yoff, 8 + yoff, PAL.hatDark);

  // Plump folded ribbed cuff hugging brow cleanly (rows 9..11)
  const cl = side ? 6 : 7, cr = side ? 23 : 24;
  hrow(b, 9 + yoff, cl, cr, PAL.hatLit);
  hrow(b, 10 + yoff, cl, cr, PAL.hat);
  hrow(b, 11 + yoff, cl + 1, cr - 1, PAL.hatDark);
  hrow(b, 9 + yoff, cl, cl + 4, PAL.hatHi);
  for (let x = cl + 2; x <= cr - 2; x += 3) {
    p(b, x, 9 + yoff, PAL.hat);
    p(b, x, 10 + yoff, PAL.hatDark);
  }
  p(b, cr, 9 + yoff, PAL.hatDark); p(b, cr, 10 + yoff, PAL.hatDark);
}

function drawBucket(b, yoff, view) {
  const side = view === "E";
  // Flat-topped tapered bucket crown (distinct from Cap's round dome!)
  const rows = side
    ? [[3, 10, 19], [4, 9, 20], [5, 8, 21], [6, 8, 21], [7, 8, 21]]
    : [[3, 11, 20], [4, 10, 21], [5, 9, 22], [6, 9, 22], [7, 9, 22]];
  for (const [yy, x0, x1] of rows) hrow(b, yy + yoff, x0, x1, PAL.hat);
  // Crisp flat-top highlight + top-left volume
  hrow(b, 3 + yoff, side ? 11 : 12, side ? 17 : 18, PAL.hatHi);
  hrow(b, 4 + yoff, side ? 10 : 11, side ? 15 : 16, PAL.hatLit);
  vcol(b, side ? 9 : 10, 5 + yoff, 7 + yoff, PAL.hatLit);
  vcol(b, side ? 21 : 22, 5 + yoff, 7 + yoff, PAL.hatDark);

  // Crisp stitched hatband
  const bl = side ? 8 : 9, br = side ? 21 : 22;
  hrow(b, 8 + yoff, bl, br, PAL.hatTrim);
  hrow(b, 8 + yoff, bl, bl + 3, PAL.hatDark);

  // Smooth downward-sloping bell brim (zero noisy dots!)
  const fl = side ? 5 : 6, fr = side ? 24 : 25;
  hrow(b, 9 + yoff, fl + 1, fr - 1, PAL.hat);
  hrow(b, 9 + yoff, fl + 1, fl + 6, PAL.hatLit);
  p(b, fl + 2, 9 + yoff, PAL.hatHi); p(b, fl + 3, 9 + yoff, PAL.hatHi);
  p(b, fr - 1, 9 + yoff, PAL.hatDark);

  hrow(b, 10 + yoff, fl, fr, PAL.hat);
  hrow(b, 10 + yoff, fl, fl + 4, PAL.hatLit);
  hrow(b, 10 + yoff, fr - 3, fr, PAL.hatDark);
  // Soft brim edge curl
  hrow(b, 11 + yoff, fl, fr, PAL.hatDark);
  hrow(b, 11 + yoff, fl + 1, fl + 3, PAL.hat);
}

function drawBeret(b, yoff, view) {
  const side = view === "E";
  // Charming jaunty asymmetric French beret (slouched gently to one side!)
  const rows = side
    ? [
        [4, 10, 19], [5, 7, 21], [6, 6, 22], [7, 6, 22], [8, 7, 21],
      ]
    : [
        [3, 13, 20], [4, 10, 22], [5, 8, 24], [6, 7, 25], [7, 7, 25], [8, 8, 24],
      ];
  // Tiny jaunty stem at top
  p(b, side ? 14 : 16, 2 + yoff, PAL.hatDark);
  p(b, side ? 13 : 15, 3 + yoff, PAL.hat);

  for (const [yy, x0, x1] of rows) hrow(b, yy + yoff, x0, x1, PAL.hat);
  // Creamy smooth directional crescent shading
  if (side) {
    hrow(b, 4 + yoff, 11, 16, PAL.hatHi);
    hrow(b, 5 + yoff, 8, 15, PAL.hatLit);
    p(b, 9, 5 + yoff, PAL.hatHi); p(b, 10, 5 + yoff, PAL.hatHi);
    hrow(b, 6 + yoff, 7, 11, PAL.hatLit);
    hrow(b, 7 + yoff, 16, 22, PAL.hatDark);
    hrow(b, 8 + yoff, 8, 21, PAL.hatDark);
    hrow(b, 9 + yoff, 9, 20, PAL.hatTrim);
  } else {
    hrow(b, 4 + yoff, 11, 18, PAL.hatLit);
    hrow(b, 4 + yoff, 12, 16, PAL.hatHi);
    hrow(b, 5 + yoff, 9, 15, PAL.hatLit);
    p(b, 10, 5 + yoff, PAL.hatHi); p(b, 11, 5 + yoff, PAL.hatHi);
    hrow(b, 6 + yoff, 8, 11, PAL.hatLit);
    // Soft slouched drape fold on right side
    hrow(b, 6 + yoff, 21, 25, PAL.hatDark);
    hrow(b, 7 + yoff, 19, 25, PAL.hatDark);
    p(b, 20, 6 + yoff, PAL.hatLit); // subtle fold highlight
    hrow(b, 8 + yoff, 9, 23, PAL.hatDark);
    // Snug fitted beret rim band
    hrow(b, 9 + yoff, 9, 22, PAL.hatTrim);
    hrow(b, 9 + yoff, 10, 13, PAL.hatLit);
  }
}

function drawFedora(b, yoff, view) {
  const side = view === "E";
  const rows = side
    ? [[3, 11, 18], [4, 9, 20], [5, 8, 21], [6, 8, 21], [7, 8, 21]]
    : [[3, 11, 20], [4, 10, 21], [5, 9, 22], [6, 9, 22], [7, 9, 22]];
  for (const [yy, x0, x1] of rows) hrow(b, yy + yoff, x0, x1, PAL.hat);
  // Pinched crown dent at top center
  hrow(b, 3 + yoff, side ? 13 : 14, side ? 16 : 17, PAL.hatDark);
  hrow(b, 4 + yoff, side ? 10 : 11, side ? 14 : 15, PAL.hatLit);
  p(b, side ? 10 : 11, 3 + yoff, PAL.hatHi);
  // Contrast ribbon band
  hrow(b, 7 + yoff, side ? 8 : 9, side ? 21 : 22, PAL.hatTrim);
  hrow(b, 7 + yoff, side ? 9 : 10, side ? 13 : 14, PAL.hatDark);
  // Wide crisp flat brim
  const fl = side ? 5 : 6, fr = side ? 25 : 25;
  hrow(b, 8 + yoff, fl, fr, PAL.hat);
  hrow(b, 8 + yoff, fl, fl + 5, PAL.hatLit);
  p(b, fl + 1, 8 + yoff, PAL.hatHi);
  hrow(b, 9 + yoff, fl, fr, PAL.hatDark);
}

function drawSunHat(b, yoff, view) {
  const side = view === "E";
  const rows = side
    ? [[3, 11, 18], [4, 9, 20], [5, 8, 21], [6, 8, 21], [7, 8, 21]]
    : [[3, 12, 19], [4, 10, 21], [5, 9, 22], [6, 9, 22], [7, 9, 22]];
  for (const [yy, x0, x1] of rows) hrow(b, yy + yoff, x0, x1, PAL.hat);
  hrow(b, 4 + yoff, side ? 10 : 11, side ? 15 : 16, PAL.hatLit);
  hrow(b, 3 + yoff, side ? 12 : 13, side ? 15 : 16, PAL.hatHi);
  // Breezy teal ribbon band + little knot
  hrow(b, 7 + yoff, side ? 8 : 9, side ? 21 : 22, PAL.teal);
  p(b, side ? 11 : 20, 7 + yoff, PAL.tealHi);
  // Extra-wide floppy brim
  const fl = side ? 3 : 4, fr = side ? 26 : 27;
  hrow(b, 8 + yoff, fl + 1, fr - 1, PAL.hat);
  hrow(b, 8 + yoff, fl + 1, fl + 7, PAL.hatLit);
  hrow(b, 9 + yoff, fl, fr, PAL.hat);
  hrow(b, 9 + yoff, fl, fl + 5, PAL.hatLit);
  p(b, fl + 2, 9 + yoff, PAL.hatHi);
  hrow(b, 10 + yoff, fl, fl + 2, PAL.hatDark);
  hrow(b, 10 + yoff, fr - 2, fr, PAL.hatDark);
}

function drawCowboy(b, yoff, view) {
  const side = view === "E";
  // Tall pinched cowboy crown (rows 1..7)
  const rows = side
    ? [[2, 10, 14], [2, 16, 19], [3, 9, 20], [4, 8, 21], [5, 8, 21], [6, 8, 21], [7, 8, 21]]
    : [[2, 10, 14], [2, 17, 21], [3, 9, 22], [4, 9, 22], [5, 9, 22], [6, 9, 22], [7, 9, 22]];
  for (const [yy, x0, x1] of rows) hrow(b, yy + yoff, x0, x1, PAL.hat);
  hrow(b, 2 + yoff, side ? 11 : 11, side ? 13 : 13, PAL.hatHi);
  hrow(b, 3 + yoff, side ? 10 : 10, side ? 14 : 15, PAL.hatLit);
  hrow(b, 7 + yoff, side ? 8 : 9, side ? 21 : 22, PAL.hatTrim);
  // Upturned curved brim tips on left and right
  const fl = side ? 4 : 5, fr = side ? 25 : 26;
  hrow(b, 8 + yoff, fl + 1, fr - 1, PAL.hat);
  hrow(b, 8 + yoff, fl + 1, fl + 5, PAL.hatLit);
  hrow(b, 9 + yoff, fl + 2, fr - 2, PAL.hatDark);
  p(b, fl, 7 + yoff, PAL.hatLit); p(b, fl + 1, 7 + yoff, PAL.hat);
  p(b, fr, 7 + yoff, PAL.hatDark); p(b, fr - 1, 7 + yoff, PAL.hatDark);
  p(b, fl, 6 + yoff, PAL.hatHi); p(b, fr, 6 + yoff, PAL.hatDark);
}

function drawHeadphones(b, yoff, view) {
  const side = view === "E";
  if (side) {
    // Arched padded headband over side crown
    hrow(b, 3 + yoff, 12, 16, PAL.hat);
    hrow(b, 3 + yoff, 12, 14, PAL.hatHi);
    hrow(b, 4 + yoff, 10, 12, PAL.hatLit);
    hrow(b, 4 + yoff, 16, 17, PAL.hatDark);
    for (let yy = 5; yy <= 12; yy++) {
      p(b, 13, yy + yoff, PAL.hatDark);
      p(b, 14, yy + yoff, yy <= 8 ? PAL.hatLit : PAL.hat);
    }
    // Cushioned round ear cup over side ear
    hrow(b, 13 + yoff, 11, 15, PAL.hatTrim);
    hrow(b, 14 + yoff, 10, 16, PAL.hat);
    hrow(b, 15 + yoff, 10, 16, PAL.hat);
    hrow(b, 16 + yoff, 10, 16, PAL.hatDark);
    hrow(b, 17 + yoff, 11, 15, PAL.hatTrim);
    p(b, 12, 14 + yoff, PAL.hatHi); p(b, 13, 15 + yoff, PAL.tealHi);
    return;
  }
  // Front / Back arched studio headband
  hrow(b, 3 + yoff, 12, 19, PAL.hat);
  hrow(b, 3 + yoff, 12, 16, PAL.hatHi);
  hrow(b, 4 + yoff, 9, 12, PAL.hatLit);
  hrow(b, 4 + yoff, 19, 22, PAL.hatDark);
  for (let yy = 5; yy <= 12; yy++) {
    p(b, yy <= 7 ? 7 : 6, yy + yoff, PAL.hatLit);
    p(b, yy <= 7 ? 8 : 7, yy + yoff, PAL.hatDark);
    p(b, yy <= 7 ? 23 : 24, yy + yoff, PAL.hatDark);
    p(b, yy <= 7 ? 24 : 25, yy + yoff, PAL.hat);
  }
  // Twin cushioned over-ear cups flanking head
  for (const [xl, xr, lit] of [[5, 8, true], [23, 26, false]]) {
    hrow(b, 13 + yoff, xl + 1, xr, PAL.hatTrim);
    hrow(b, 14 + yoff, xl, xr, lit ? PAL.hat : PAL.hatDark);
    hrow(b, 15 + yoff, xl, xr, lit ? PAL.hat : PAL.hatDark);
    hrow(b, 16 + yoff, xl, xr, PAL.hatDark);
    hrow(b, 17 + yoff, xl + 1, xr, PAL.hatTrim);
    p(b, lit ? xl + 1 : xr - 1, 14 + yoff, lit ? PAL.hatHi : PAL.hatLit);
    p(b, lit ? xl + 1 : xr - 1, 15 + yoff, PAL.tealHi);
  }
}

function drawHeadband(b, yoff, view) {
  const side = view === "E";
  const xl = side ? 7 : 8, xr = side ? 21 : 23;
  // Sleek snug fabric sport/fashion headband hugging forehead
  hrow(b, 8 + yoff, xl, xr, PAL.hat);
  hrow(b, 8 + yoff, xl + 1, xl + 6, PAL.hatLit);
  p(b, xl + 2, 8 + yoff, PAL.hatHi); p(b, xl + 3, 8 + yoff, PAL.hatHi);
  hrow(b, 9 + yoff, xl, xr, PAL.hatDark);
  // Crisp centre stripe
  for (let x = xl + 3; x <= xr - 3; x += 4) p(b, x, 8 + yoff, PAL.badge);
  // Cute tied side knot & ribbon tails
  if (side) {
    p(b, 6, 8 + yoff, PAL.hatHi); p(b, 5, 9 + yoff, PAL.hat); p(b, 4, 10 + yoff, PAL.hatDark);
    p(b, 6, 10 + yoff, PAL.hatLit); p(b, 5, 11 + yoff, PAL.hatDark);
  } else if (view === "N") {
    p(b, 15, 8 + yoff, PAL.hatHi); p(b, 16, 8 + yoff, PAL.hatHi);
    p(b, 14, 10 + yoff, PAL.hat); p(b, 17, 10 + yoff, PAL.hatDark);
    p(b, 13, 11 + yoff, PAL.hatLit); p(b, 18, 11 + yoff, PAL.hatDark);
  } else {
    p(b, 23, 8 + yoff, PAL.hatHi); p(b, 24, 7 + yoff, PAL.hatLit); p(b, 24, 9 + yoff, PAL.hatDark);
  }
}

function drawSantaHat(b, yoff, view) {
  const side = view === "E";
  const rows = side
    ? [[1, 12, 15], [2, 11, 16], [3, 10, 17], [4, 9, 19], [5, 8, 20], [6, 7, 21], [7, 7, 21]]
    : [[1, 14, 18], [2, 12, 20], [3, 10, 22], [4, 9, 23], [5, 8, 23], [6, 8, 23], [7, 8, 23]];
  for (const [yy, x0, x1] of rows) hrow(b, yy + yoff, x0, x1, PAL.hat);
  hrow(b, 3 + yoff, side ? 11 : 11, side ? 14 : 15, PAL.hatLit);
  hrow(b, 4 + yoff, side ? 9 : 10, side ? 14 : 15, PAL.hatLit);
  p(b, side ? 11 : 12, 3 + yoff, PAL.hatHi);
  vcol(b, side ? 21 : 23, 5 + yoff, 7 + yoff, PAL.hatDark);
  // Drooping tail + fluffy cream pom-pom
  if (side) {
    hrow(b, 4 + yoff, 6, 8, PAL.hatDark); hrow(b, 5 + yoff, 5, 7, PAL.hat);
    hrow(b, 6 + yoff, 4, 5, PAL.badge); hrow(b, 7 + yoff, 4, 5, PAL.lensHi);
  } else {
    hrow(b, 3 + yoff, 23, 25, PAL.hatDark); hrow(b, 4 + yoff, 24, 26, PAL.hat);
    hrow(b, 5 + yoff, 25, 27, PAL.badge); hrow(b, 6 + yoff, 25, 27, PAL.lensHi);
  }
  // Fluffy white brim band
  const bl = side ? 6 : 7, br = side ? 22 : 24;
  hrow(b, 8 + yoff, bl, br, PAL.badge);
  hrow(b, 9 + yoff, bl, br, PAL.badge);
  hrow(b, 10 + yoff, bl + 1, br - 1, PAL.lensHi);
}

function drawAntlerHeadband(b, yoff, view) {
  const side = view === "E";
  const xl = side ? 7 : 8, xr = side ? 21 : 23;
  hrow(b, 8 + yoff, xl, xr, PAL.hat);
  hrow(b, 8 + yoff, xl + 1, xl + 5, PAL.hatLit);
  hrow(b, 9 + yoff, xl, xr, PAL.hatDark);
  // Branching antlers rising cleanly above crown
  const stems = side ? [13, 17] : [10, 21];
  for (let i = 0; i < stems.length; i++) {
    const sx = stems[i];
    const dir = side ? (i === 0 ? -1 : 1) : (i === 0 ? -1 : 1);
    for (let yy = 3; yy <= 7; yy++) p(b, sx, yy + yoff, PAL.hatTrim);
    p(b, sx + dir, 5 + yoff, PAL.hatLit);
    p(b, sx + dir, 4 + yoff, PAL.hatLit);
    p(b, sx - dir, 3 + yoff, PAL.hatLit);
    p(b, sx + dir * 2, 2 + yoff, PAL.hatHi);
    p(b, sx, 2 + yoff, PAL.hatHi);
    p(b, sx, 1 + yoff, PAL.hatDark);
  }
}

function drawWitchHat(b, yoff, view) {
  const side = view === "E";
  // Tall crooked spire rising to y=0
  hrow(b, 0 + yoff, side ? 12 : 17, side ? 14 : 19, PAL.hatDark);
  hrow(b, 1 + yoff, side ? 11 : 15, side ? 16 : 19, PAL.hat);
  hrow(b, 2 + yoff, side ? 11 : 13, side ? 17 : 19, PAL.hat);
  hrow(b, 3 + yoff, side ? 10 : 12, side ? 18 : 20, PAL.hat);
  hrow(b, 4 + yoff, side ? 9 : 11, side ? 19 : 21, PAL.hat);
  hrow(b, 5 + yoff, side ? 9 : 10, side ? 20 : 22, PAL.hat);
  hrow(b, 6 + yoff, side ? 8 : 9, side ? 21 : 22, PAL.hat);
  hrow(b, 3 + yoff, side ? 11 : 13, side ? 14 : 16, PAL.hatLit);
  p(b, side ? 12 : 14, 2 + yoff, PAL.hatHi);
  // Teal ribbon band + front buckle
  hrow(b, 7 + yoff, side ? 8 : 9, side ? 21 : 22, PAL.teal);
  if (view === "S") {
    hrow(b, 7 + yoff, 14, 17, PAL.badge);
    p(b, 15, 7 + yoff, PAL.tealHi);
  } else if (side) {
    p(b, 19, 7 + yoff, PAL.badge); p(b, 20, 7 + yoff, PAL.tealHi);
  }
  // Wide sweeping pointed brim
  const bl = side ? 3 : 4, br = side ? 26 : 27;
  hrow(b, 8 + yoff, bl + 1, br - 1, PAL.hat);
  hrow(b, 8 + yoff, bl + 2, bl + 8, PAL.hatLit);
  hrow(b, 9 + yoff, bl, br, PAL.hatDark);
  p(b, bl, 8 + yoff, PAL.hatLit); p(b, br, 8 + yoff, PAL.hatDark);
}

function drawPumpkinHood(b, yoff, view) {
  const side = view === "E";
  // Curved green stem
  p(b, side ? 15 : 16, 1 + yoff, PAL.tealHi);
  hrow(b, 2 + yoff, side ? 14 : 15, side ? 15 : 16, PAL.teal);
  // Plump ribbed pumpkin dome
  const rows = side
    ? [[3, 10, 19], [4, 8, 21], [5, 7, 22], [6, 6, 23], [7, 6, 23], [8, 6, 23], [9, 7, 22]]
    : [[3, 11, 20], [4, 9, 22], [5, 7, 24], [6, 6, 25], [7, 6, 25], [8, 6, 25], [9, 7, 24]];
  for (const [yy, x0, x1] of rows) hrow(b, yy + yoff, x0, x1, PAL.hat);
  hrow(b, 4 + yoff, side ? 10 : 11, side ? 15 : 16, PAL.hatLit);
  p(b, side ? 11 : 12, 4 + yoff, PAL.hatHi);
  // Vertical pumpkin rib grooves
  const ribs = side ? [11, 15, 19] : [11, 15, 16, 20];
  for (const rx of ribs) {
    for (let yy = 4; yy <= 9; yy++) p(b, rx, yy + yoff, PAL.hatDark);
  }
  hrow(b, 10 + yoff, side ? 7 : 8, side ? 22 : 23, PAL.hatTrim);
}

function drawMandarinCap(b, yoff, view) {
  const side = view === "E";
  // Top bead knot
  hrow(b, 2 + yoff, side ? 14 : 15, side ? 15 : 16, PAL.tealHi);
  p(b, side ? 14 : 15, 3 + yoff, PAL.badge); p(b, side ? 15 : 16, 3 + yoff, PAL.teal);
  // Classic rounded Lunar skullcap dome
  const rows = side
    ? [[4, 11, 18], [5, 9, 20], [6, 8, 21], [7, 7, 22], [8, 7, 22]]
    : [[4, 12, 19], [5, 10, 21], [6, 9, 22], [7, 8, 23], [8, 8, 23]];
  for (const [yy, x0, x1] of rows) hrow(b, yy + yoff, x0, x1, PAL.hat);
  hrow(b, 5 + yoff, side ? 10 : 11, side ? 14 : 15, PAL.hatLit);
  p(b, side ? 11 : 12, 5 + yoff, PAL.hatHi);
  for (const rx of side ? [12, 17] : [12, 19]) {
    for (let yy = 5; yy <= 8; yy++) p(b, rx, yy + yoff, PAL.hatDark);
  }
  // Crisp cream silk brim trim
  hrow(b, 9 + yoff, side ? 7 : 8, side ? 22 : 23, PAL.badge);
  hrow(b, 10 + yoff, side ? 8 : 9, side ? 21 : 22, PAL.lensHi);
}

function drawLionHood(b, yoff, view) {
  const side = view === "E";
  // Festive horn tuft at crown
  hrow(b, 1 + yoff, side ? 14 : 15, side ? 15 : 16, PAL.tealHi);
  hrow(b, 2 + yoff, side ? 13 : 14, side ? 16 : 17, PAL.badge);
  // Bold rounded lion-dance hood shell
  const rows = side
    ? [[3, 9, 20], [4, 7, 22], [5, 6, 22], [6, 6, 22], [7, 6, 22], [8, 6, 22], [9, 6, 22]]
    : [[3, 10, 21], [4, 8, 23], [5, 7, 24], [6, 7, 24], [7, 7, 24], [8, 7, 24], [9, 7, 24]];
  for (const [yy, x0, x1] of rows) hrow(b, yy + yoff, x0, x1, PAL.hat);
  hrow(b, 4 + yoff, side ? 9 : 10, side ? 15 : 16, PAL.hatLit);
  // Fluffy cream fur brow & cheek ruff
  hrow(b, 9 + yoff, side ? 6 : 7, side ? 22 : 24, PAL.badge);
  hrow(b, 10 + yoff, side ? 7 : 8, side ? 21 : 23, PAL.lensHi);
  if (view === "S") {
    // Expressive embroidered lion eyes across forehead
    hrow(b, 6 + yoff, 10, 12, PAL.badge); p(b, 11, 6 + yoff, PAL.ink);
    hrow(b, 6 + yoff, 19, 21, PAL.badge); p(b, 20, 6 + yoff, PAL.ink);
    p(b, 15, 5 + yoff, PAL.tealHi); p(b, 16, 5 + yoff, PAL.tealHi);
  } else if (side) {
    hrow(b, 6 + yoff, 17, 19, PAL.badge); p(b, 18, 6 + yoff, PAL.ink);
    p(b, 15, 5 + yoff, PAL.tealHi);
  }
}

function drawTopHat(b, yoff, view) {
  const side = view === "E";
  const xl = side ? 9 : 10, xr = side ? 22 : 21;
  hrow(b, 10 + yoff, xl - 2, xr + 2, PAL.ink);
  hrow(b, 9 + yoff, xl - 1, xr + 1, PAL.hat);
  hrow(b, 9 + yoff, xl - 1, xl + 4, PAL.hatHi);
  hrow(b, 8 + yoff, xl, xr, PAL.hatDark);
  for (let y = 1; y <= 7; y++) {
    const inset = y === 1 ? 3 : 1;
    hrow(b, y + yoff, xl + inset, xr - inset, PAL.hat);
  }
  hrow(b, 2 + yoff, xl + 2, xr - 4, PAL.hatLit);
  hrow(b, 1 + yoff, xl + 3, xr - 5, PAL.hatHi);
  hrow(b, 7 + yoff, xl + 1, xr - 1, PAL.teal);
  if (view === "S") {
    hrow(b, 7 + yoff, 14, 17, PAL.hatHi);
    p(b, 15, 7 + yoff, PAL.tealHi); p(b, 16, 7 + yoff, PAL.tealHi);
  } else if (side) {
    p(b, 20, 7 + yoff, PAL.hatHi); p(b, 21, 7 + yoff, PAL.tealHi);
  }
  hrow(b, 6 + yoff, xl + 1, xr - 1, PAL.hatDark);
}

function drawChefToque(b, yoff, view) {
  const side = view === "E";
  // Puffy pleated crown with flared top ridge.
  const puffs = side
    ? [[1, 11, 18], [2, 9, 21], [3, 8, 22], [4, 8, 22], [5, 9, 21], [6, 9, 21]]
    : [[1, 12, 19], [2, 10, 21], [3, 8, 23], [4, 8, 23], [5, 9, 23], [6, 9, 22]];
  for (const [yy, a, b2] of puffs) hrow(b, yy + yoff, a, b2, PAL.badge);
  hrow(b, 2 + yoff, side ? 10 : 11, side ? 16 : 17, PAL.glassHi);
  hrow(b, 3 + yoff, side ? 14 : 14, side ? 21 : 20, PAL.hatLit);
  for (const vx of side ? [11, 15, 19] : [11, 15, 19, 22]) vcol(b, vx, 2 + yoff, 6 + yoff, PAL.hatLit);
  hrow(b, 6 + yoff, side ? 9 : 9, side ? 22 : 22, PAL.glassHi);
  // Folded hat band
  hrow(b, 7 + yoff, side ? 9 : 9, side ? 22 : 22, PAL.hat);
  hrow(b, 8 + yoff, side ? 8 : 8, side ? 22 : 23, PAL.hatDark);
  hrow(b, 8 + yoff, side ? 9 : 9, side ? 12 : 12, PAL.hatHi);
}

function drawSailorCap(b, yoff, view) {
  const side = view === "E";
  const rows = side
    ? [[3, 11, 18], [4, 9, 20], [5, 8, 21], [6, 8, 21]]
    : [[3, 12, 19], [4, 10, 21], [5, 9, 22], [6, 9, 22]];
  for (const [yy, a, b2] of rows) hrow(b, yy + yoff, a, b2, PAL.badge);
  hrow(b, 4 + yoff, side ? 10 : 11, side ? 15 : 16, PAL.glassHi);
  hrow(b, 6 + yoff, side ? 8 : 9, side ? 21 : 22, PAL.teal);
  hrow(b, 7 + yoff, side ? 8 : 9, side ? 22 : 23, PAL.glassDark);
  hrow(b, 8 + yoff, side ? 8 : 9, side ? 23 : 23, PAL.ink);
  if (view === "S") {
    hrow(b, 6 + yoff, 14, 17, PAL.tealHi);
    p(b, 15, 5 + yoff, PAL.hatHi); p(b, 16, 5 + yoff, PAL.hatHi);
    p(b, 13, 9 + yoff, PAL.teal); p(b, 14, 10 + yoff, PAL.teal);
    p(b, 18, 9 + yoff, PAL.teal);
  } else if (side) {
    p(b, 20, 6 + yoff, PAL.tealHi);
    hrow(b, 8 + yoff, 6, 8, PAL.teal); hrow(b, 9 + yoff, 5, 7, PAL.teal);
  }
}

function drawSkiHelmet(b, yoff, view) {
  const side = view === "E";
  const rows = side
    ? [[2, 11, 18], [3, 9, 20], [4, 8, 21], [5, 7, 22], [6, 7, 22], [7, 7, 22], [8, 8, 22], [9, 9, 21]]
    : [[2, 12, 19], [3, 10, 21], [4, 8, 23], [5, 7, 24], [6, 7, 24], [7, 7, 24], [8, 8, 23], [9, 9, 22]];
  for (const [yy, a, b2] of rows) hrow(b, yy + yoff, a, b2, PAL.hat);
  hrow(b, 3 + yoff, side ? 10 : 11, side ? 16 : 17, PAL.hatHi);
  hrow(b, 4 + yoff, side ? 9 : 10, side ? 14 : 15, PAL.hatLit);
  hrow(b, 6 + yoff, side ? 7 : 7, side ? 22 : 24, PAL.hatDark);
  // Goggle strap wraps the helmet crown and reads clearly from every view.
  hrow(b, 6 + yoff, side ? 7 : 7, side ? 22 : 24, PAL.lensDark);
  hrow(b, 6 + yoff, side ? 9 : 10, side ? 12 : 14, PAL.lensHi);
  if (view === "S") {
    hrow(b, 8 + yoff, 10, 21, PAL.glassHi);
    hrow(b, 9 + yoff, 12, 19, PAL.glassHi);
    hrow(b, 9 + yoff, 14, 17, PAL.lens);
  } else if (side) {
    hrow(b, 5 + yoff, 6, 8, PAL.lensDark);
    hrow(b, 5 + yoff, 6, 7, PAL.lensHi);
  } else {
    hrow(b, 8 + yoff, 11, 20, PAL.hatDark);
  }
}

function drawFlowerCrown(b, yoff, view) {
  const side = view === "E";
  const xl = side ? 6 : 7, xr = side ? 23 : 24;
  hrow(b, 8 + yoff, xl, xr, PAL.hatTrim);
  hrow(b, 9 + yoff, xl + 1, xr - 1, PAL.hatDark);
  const flowers = side
    ? [[8, PAL.hatHi], [13, PAL.tealHi], [18, PAL.hatLit], [22, PAL.badge]]
    : [[8, PAL.hatHi], [12, PAL.tealHi], [16, PAL.hatLit], [21, PAL.badge], [24, PAL.hatHi]];
  for (const [fx, outer] of flowers) {
    hrow(b, 7 + yoff, fx - 1, fx + 1, outer);
    p(b, fx, 6 + yoff, outer); p(b, fx - 1, 8 + yoff, outer); p(b, fx + 1, 8 + yoff, outer);
    p(b, fx, 7 + yoff, PAL.irisHi); p(b, fx, 8 + yoff, PAL.hatDark);
    p(b, fx + 2, 8 + yoff, PAL.teal);
  }
  if (!side) {
    p(b, 15, 5 + yoff, PAL.badge); p(b, 16, 5 + yoff, PAL.glassHi);
  }
}

function drawBunnyEars(b, yoff, view) {
  const side = view === "E";
  const xl = side ? 7 : 8, xr = side ? 21 : 23;
  hrow(b, 8 + yoff, xl, xr, PAL.hat);
  hrow(b, 8 + yoff, xl + 1, xl + 5, PAL.hatHi);
  hrow(b, 9 + yoff, xl, xr, PAL.hatDark);
  if (side) {
    // Tall upright ears near the crown.
    hrow(b, 1 + yoff, 12, 14, PAL.hatHi);
    hrow(b, 2 + yoff, 11, 15, PAL.hat);
    hrow(b, 3 + yoff, 11, 15, PAL.hat);
    hrow(b, 4 + yoff, 11, 15, PAL.hatLit);
    hrow(b, 5 + yoff, 12, 14, PAL.hat);
    hrow(b, 6 + yoff, 12, 14, PAL.hat);
    p(b, 13, 3 + yoff, PAL.blush); p(b, 13, 4 + yoff, PAL.blush); p(b, 13, 5 + yoff, PAL.blush);
    hrow(b, 2 + yoff, 18, 20, PAL.hat);
    hrow(b, 3 + yoff, 18, 20, PAL.hatHi);
    hrow(b, 4 + yoff, 18, 20, PAL.hat);
    hrow(b, 5 + yoff, 18, 20, PAL.hatLit);
    hrow(b, 6 + yoff, 18, 20, PAL.hatDark);
    p(b, 19, 3 + yoff, PAL.blush);
  } else {
    for (const [cx, flip] of [[11, -1], [20, 1]]) {
      hrow(b, 1 + yoff, cx, cx + 1, PAL.hatHi);
      hrow(b, 2 + yoff, cx - 1, cx + 2, PAL.hat);
      hrow(b, 3 + yoff, cx - 1, cx + 2, PAL.hat);
      hrow(b, 4 + yoff, cx - 1, cx + 2, PAL.hatLit);
      hrow(b, 5 + yoff, cx, cx + 1, PAL.hat);
      hrow(b, 6 + yoff, cx, cx + 1, PAL.hat);
      hrow(b, 7 + yoff, cx, cx + 1, PAL.hatDark);
      p(b, cx + (flip > 0 ? 0 : 1), 3 + yoff, PAL.blush);
      p(b, cx + (flip > 0 ? 0 : 1), 4 + yoff, PAL.blush);
      p(b, cx + (flip > 0 ? 0 : 1), 5 + yoff, PAL.blush);
    }
  }
}

function accessoryCell(kind, style, localIdx) {
  const cfg = localFrameConfig(localIdx);
  const b = new P.Buf(CW, CH);
  if (!cfg) return b;
  const yoff = cfg.bob + (cfg.sit ? 4 : 0);
  if (kind === "glasses") {
    if (cfg.view === "S") drawGlassesFront(b, yoff, style);
    else if (cfg.view === "E") drawGlassesSide(b, yoff, style);
  } else if (kind === "hat") {
    if (style === 1) drawCap(b, yoff, cfg.view);
    else if (style === 2) drawBeanie(b, yoff, cfg.view);
    else if (style === 3) drawBucket(b, yoff, cfg.view);
    else if (style === 4) drawBeret(b, yoff, cfg.view);
    else if (style === 5) drawFedora(b, yoff, cfg.view);
    else if (style === 6) drawSunHat(b, yoff, cfg.view);
    else if (style === 7) drawCowboy(b, yoff, cfg.view);
    else if (style === 8) drawHeadphones(b, yoff, cfg.view);
    else if (style === 9) drawHeadband(b, yoff, cfg.view);
    else if (style === 10) drawSantaHat(b, yoff, cfg.view);
    else if (style === 11) drawAntlerHeadband(b, yoff, cfg.view);
    else if (style === 12) drawWitchHat(b, yoff, cfg.view);
    else if (style === 13) drawPumpkinHood(b, yoff, cfg.view);
    else if (style === 14) drawMandarinCap(b, yoff, cfg.view);
    else if (style === 15) drawLionHood(b, yoff, cfg.view);
    else if (style === 16) drawTopHat(b, yoff, cfg.view);
    else if (style === 17) drawChefToque(b, yoff, cfg.view);
    else if (style === 18) drawSailorCap(b, yoff, cfg.view);
    else if (style === 19) drawSkiHelmet(b, yoff, cfg.view);
    else if (style === 20) drawFlowerCrown(b, yoff, cfg.view);
    else if (style === 21) drawBunnyEars(b, yoff, cfg.view);
    outlineCell(b, PAL.ink);
  }
  return cfg.mirror ? mirrorBuf(b) : b;
}

// ---- Head layer entrypoint ----
function headCell(hair, eyes, localIdx, gender = "masc") {
  const cfg = localFrameConfig(localIdx);
  if (!cfg) return new P.Buf(CW, CH);
  return withOpts({ hair, eyes, gender }, () => {
    const b = new P.Buf(CW, CH);
    const yoff = cfg.sit ? 4 : cfg.bob;
    if (cfg.view === "S") drawHeadFront(b, yoff);
    else if (cfg.view === "N") drawHeadBack(b, yoff);
    else drawHeadSide(b, yoff);
    return cfg.mirror ? mirrorBuf(b) : b;
  });
}

// ---- Convenience whole-character composition helpers ----
function composeWhole(localIdx, opt = {}) {
  const g = opt.gender || OPTS.gender || "masc";
  const b = new P.Buf(CW, CH);
  const overlay = (src) => {
    for (let i = 0; i < src.px.length; i++) if (src.px[i] >>> 24) b.px[i] = src.px[i];
  };
  const bottom = bottomCell(OPTS.bottom, localIdx, g);
  const shoes = shoeCell(OPTS.shoes, localIdx, g);
  const top = topCell(OPTS.top, localIdx, g);
  const head = headCell(OPTS.hair, OPTS.eyes, localIdx, g);
  for (const layer of ([3, 9, 10, 15, 17].includes(OPTS.bottom) ? [shoes, bottom, top, head] : [bottom, shoes, top, head])) {
    overlay(layer);
  }
  outlineCell(b, PAL.ink);
  return b;
}

const frontFrame = (opt = {}) => composeWhole(0, opt);
const backFrame = (opt = {}) => composeWhole(9, opt);
const sideFrame = (opt = {}) => composeWhole(18, opt);
const sitFrontFrame = (opt = {}) => composeWhole(36, opt);
const sitBackFrame = (opt = {}) => composeWhole(37, opt);

module.exports = {
  P, PAL, OPTS, CW, CH, CX, SIT_CONTACT_ROW,
  frontFrame, backFrame, sideFrame, sitFrontFrame, sitBackFrame,
  budgetPose, mirrorBuf, outlineCell,
  drawHeadFront, drawHeadBack, drawHeadSide,
  accessoryCell, localFrameConfig, poseOfLocal,
  headCell, topCell, bottomCell, shoeCell,
};
