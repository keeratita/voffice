"use strict";
const fs = require("fs");
const path = require("path");
const L = require("./hero_lib.js");
const P = L.P;

const CUSTOM = JSON.parse(fs.readFileSync(path.join(__dirname, "customization.json"), "utf8"));
const BASE_PAL = { ...L.PAL };
const rgbOf = (c) => [c & 255, (c >>> 8) & 255, (c >>> 16) & 255];

const topStyles = CUSTOM.topStyles || [{ id: "hoodie", name: "Hoodie" }];
const bottomStyles = CUSTOM.bottomStyles || [{ id: "jeans", name: "Jeans" }];
const styleAllowedForGender = (def, genderId) => !def || !def.genders || def.genders.includes(genderId);

// Shared 40-frame local layout (identical order for every layer set).
const LOCAL_FRAMES = 40;
const layout = {};
let frameCursor = 0;
for (const dir of ["S", "N", "E"]) {
  const stand = frameCursor++;
  const walk = [];
  for (let f = 0; f < 8; f++) walk.push(frameCursor++);
  layout[dir] = { stand, walk };
}
layout.W = { stand: frameCursor++, walk: Array.from({ length: 8 }, () => frameCursor++) };
layout.sitS = frameCursor++;
layout.sitN = frameCursor++;
layout.sitE = frameCursor++;
layout.sitW = frameCursor++;
if (frameCursor !== LOCAL_FRAMES) throw new Error("expected 40 local frames, got " + frameCursor);

// ---- composable layer sets ----
const allFrames = [];
const heads = [];
const headsByKey = new Map();
const tops = [];
const topsByKey = new Map();
const bottoms = [];
const bottomsByKey = new Map();
const shoes = [];
const shoesByKey = new Map();
const accessories = [];
const accessoryByKey = new Map();

function addSeries(makeCell) {
  const base = allFrames.length;
  const bufs = [];
  for (let li = 0; li < LOCAL_FRAMES; li++) {
    const b = makeCell(li);
    bufs.push(b);
    allFrames.push(b);
  }
  return { base, bufs };
}

for (const g of CUSTOM.genders) {
  for (const h of g.hairStyles) {
    for (let e = 0; e < CUSTOM.eyeStyles.length; e++) {
      const set = addSeries((li) => L.headCell(h, e, li, g.id));
      const item = { gender: g.id, hair: h, eyes: e, base: set.base };
      heads.push(item);
      headsByKey.set(`${g.id}-${h}-${e}`, set);
    }
  }
}
for (const g of CUSTOM.genders) {
  for (let st = 0; st < topStyles.length; st++) {
    if (!styleAllowedForGender(topStyles[st], g.id)) continue;
    const set = addSeries((li) => L.topCell(st, li, g.id));
    tops.push({ gender: g.id, style: st, id: topStyles[st].id, name: topStyles[st].name, base: set.base });
    topsByKey.set(`${g.id}-${st}`, set);
  }
}
for (const g of CUSTOM.genders) {
  for (let st = 0; st < bottomStyles.length; st++) {
    const set = addSeries((li) => L.bottomCell(st, li, g.id));
    bottoms.push({ gender: g.id, style: st, id: bottomStyles[st].id, name: bottomStyles[st].name, base: set.base });
    bottomsByKey.set(`${g.id}-${st}`, set);
  }
}
for (const g of CUSTOM.genders) {
  for (let st = 0; st < CUSTOM.shoeStyles.length; st++) {
    const set = addSeries((li) => L.shoeCell(st, li, g.id));
    shoes.push({ gender: g.id, style: st, id: CUSTOM.shoeStyles[st].id, name: CUSTOM.shoeStyles[st].name, base: set.base });
    shoesByKey.set(`${g.id}-${st}`, set);
  }
}
for (const [kind, styles] of [["glasses", CUSTOM.glassesStyles], ["hat", CUSTOM.hatStyles]]) {
  for (let st = 1; st < styles.length; st++) {
    const set = addSeries((li) => L.accessoryCell(kind, st, li));
    const item = { kind, style: st, name: styles[st].name, base: set.base };
    accessories.push(item);
    accessoryByKey.set(`${kind}-${st}`, set);
  }
}
L.OPTS.hair = 0; L.OPTS.shoes = 0; L.OPTS.eyes = 0; L.OPTS.top = 0; L.OPTS.bottom = 0;

const basePalette = {};
for (const [k, c] of Object.entries(BASE_PAL)) basePalette[k] = rgbOf(c);

const meta = {
  frameW: L.CW, frameH: L.CH, cols: 16,
  standAnchorRow: 41,
  sitContactRow: L.SIT_CONTACT_ROW,
  frames: layout,
  heads,
  tops,
  bottoms,
  shoes,
  accessories,
  basePalette,
  customization: CUSTOM,
  frameCount: allFrames.length,
};

const outDir = path.join(__dirname, "out");
fs.mkdirSync(outDir, { recursive: true });
let partialPx = 0;
const baseColors = new Set();
for (const buf of allFrames) for (let i = 0; i < buf.px.length; i++) {
  const c = buf.px[i], a = c >>> 24;
  if (a !== 0 && a !== 255) partialPx++;
  if (a) baseColors.add(c);
}
if (partialPx !== 0) throw new Error(`hero sheet has ${partialPx} partial-alpha pixels`);
if (baseColors.size > 256) throw new Error(`hero sheet exceeds 256 base colours: ${baseColors.size}`);
if (frameCursor !== LOCAL_FRAMES) throw new Error("local frame schema must stay 40 frames per layer set");
const sheet = P.pack(allFrames, { cols: meta.cols });
P.save(sheet, path.join(outDir, "hero_sheet.png"));
fs.writeFileSync(path.join(outDir, "hero_sheet.json"), JSON.stringify(meta, null, 2));

// ---------- preview helpers (same layering + runtime outline/recolor order) ----------
function recolorMapFor(look) {
  const map = new Map();
  for (const [gname, g] of Object.entries(CUSTOM.groups)) {
    const opt = g.palettes.find((p) => p.id === look[gname]);
    if (!opt) throw new Error("Unknown palette for " + gname + ": " + look[gname]);
    g.keys.forEach((k, i) => map.set(BASE_PAL[k], P.col(opt.ramp[i])));
  }
  return map;
}
function overlayInto(out, src) {
  for (let i = 0; i < src.px.length; i++) if (src.px[i] >>> 24) out.px[i] = src.px[i];
}
function lookFrame(look, localIdx, rmap) {
  const gender = look.gender || "masc";
  const keyHS = `${gender}-${look.hairStyle || 0}-${look.eyeStyle || 0}`;
  let hs = headsByKey.get(keyHS);
  if (!hs) {
    const fb = heads.find((h) => h.hair === (look.hairStyle || 0) && h.eyes === (look.eyeStyle || 0));
    hs = fb ? headsByKey.get(`${fb.gender}-${fb.hair}-${fb.eyes}`) : null;
  }
  const ts = topsByKey.get(`${gender}-${look.topStyle || 0}`) || topsByKey.get(`fem-${look.topStyle || 0}`);
  const bs = bottomsByKey.get(`${gender}-${look.bottomStyle || 0}`);
  const ss = shoesByKey.get(`${gender}-${look.shoeStyle || 0}`);
  if (!hs || !ts || !bs || !ss) throw new Error("Unknown layer combo in look: " + JSON.stringify(look));
  const out = new P.Buf(L.CW, L.CH);
  const isSkirt = [3, 9, 10, 15, 17].includes(look.bottomStyle || 0);
  for (const set of (isSkirt ? [ss, bs, ts, hs] : [bs, ss, ts, hs])) overlayInto(out, set.bufs[localIdx]);
  L.outlineCell(out, L.PAL.ink);
  if (look.glassesStyle > 0) {
    const gs = accessoryByKey.get(`glasses-${look.glassesStyle}`);
    if (gs) overlayInto(out, gs.bufs[localIdx]);
  }
  if (look.hatStyle > 0) {
    const hs2 = accessoryByKey.get(`hat-${look.hatStyle}`);
    if (hs2) overlayInto(out, hs2.bufs[localIdx]);
  }
  if (rmap) {
    for (let i = 0; i < out.px.length; i++) {
      const c = out.px[i];
      if (c >>> 24) out.px[i] = rmap.get(c) || c;
    }
  }
  return out;
}
const preset = (id) => CUSTOM.presets.find((p) => p.id === id);
const withLook = (base, patch) => ({ ...base, ...patch });
const sunny = preset("sunny");

const lightCheck = [[250, 239, 222], [242, 230, 212]];
const bgCol = [246, 238, 226], inkCol = [42, 51, 80];
const sunnyMap = recolorMapFor(sunny);

// core views of the default hero (all 8 poses incl. sitE / sitW)
P.save(P.sheet([
  { buf: lookFrame(sunny, layout.S.stand, sunnyMap), label: "S front", scale: 4 },
  { buf: lookFrame(sunny, layout.N.stand, sunnyMap), label: "N back", scale: 4 },
  { buf: lookFrame(sunny, layout.E.stand, sunnyMap), label: "E side", scale: 4 },
  { buf: lookFrame(sunny, layout.W.stand, sunnyMap), label: "W side", scale: 4 },
  { buf: lookFrame(sunny, layout.sitS, sunnyMap), label: "sit S", scale: 4 },
  { buf: lookFrame(sunny, layout.sitN, sunnyMap), label: "sit N", scale: 4 },
  { buf: lookFrame(sunny, layout.sitE, sunnyMap), label: "sit E", scale: 4 },
  { buf: lookFrame(sunny, layout.sitW, sunnyMap), label: "sit W", scale: 4 },
], { cols: 8, scale: 4, gap: 10, check: lightCheck, bg: bgCol, ink: inkCol, labelScale: 1 }),
  path.join(outDir, "preview_core.png"));

// cast lineup (front + sitS + sitN + sitE)
const castItems = [];
for (const [suffix, li] of [["front", layout.S.stand], ["sit S", layout.sitS], ["sit N", layout.sitN], ["sit E", layout.sitE]]) {
  for (const p of CUSTOM.presets) {
    const rm = recolorMapFor(p);
    castItems.push({ buf: lookFrame(p, li, rm), label: `${p.name} ${suffix}`, scale: 3 });
  }
}
P.save(P.sheet(castItems, { cols: 6, scale: 3, gap: 8, check: lightCheck, bg: bgCol, ink: inkCol, labelScale: 1 }),
  path.join(outDir, "preview_cast.png"));

// customization options: styles + palettes
const optItems = [];
const addOpt = (look, label) => optItems.push({ buf: lookFrame(look, layout.S.stand, recolorMapFor(look)), label });
for (let i = 0; i < CUSTOM.hairStyles.length; i++) {
  const gender = CUSTOM.genders.find((g) => g.hairStyles.includes(i));
  addOpt(withLook(sunny, { gender: gender.id, hairStyle: i }), "Hair style: " + CUSTOM.hairStyles[i].name);
}
for (let i = 0; i < topStyles.length; i++) {
  let topLook = withLook(sunny, { topStyle: i });
  const st = topStyles[i];
  if (st.genders && !st.genders.includes(topLook.gender)) {
    const gg = CUSTOM.genders.find((g) => g.id === st.genders[0]);
    if (gg) topLook = withLook(topLook, { gender: gg.id, hairStyle: gg.hairStyles[0] });
  }
  addOpt(topLook, "Top style: " + st.name);
}
for (let i = 0; i < bottomStyles.length; i++) addOpt(withLook(sunny, { bottomStyle: i }), "Bottom style: " + bottomStyles[i].name);
for (let i = 0; i < CUSTOM.eyeStyles.length; i++) addOpt(withLook(sunny, { eyeStyle: i }), "Eyes style: " + CUSTOM.eyeStyles[i].name);
for (let i = 0; i < CUSTOM.shoeStyles.length; i++) addOpt(withLook(sunny, { shoeStyle: i }), "Shoes style: " + CUSTOM.shoeStyles[i].name);
for (let i = 1; i < CUSTOM.glassesStyles.length; i++) addOpt(withLook(sunny, { glassesStyle: i }), "Glasses: " + CUSTOM.glassesStyles[i].name);
for (let i = 1; i < CUSTOM.hatStyles.length; i++) addOpt(withLook(sunny, { hatStyle: i }), "Hat: " + CUSTOM.hatStyles[i].name);
for (const [gname, title] of [["hair", "Hair colour"], ["top", "Top colour"], ["bottom", "Bottom colour"], ["shoes", "Shoe colour"], ["eyes", "Eye colour"], ["skin", "Skin tone"]]) {
  for (const pal of CUSTOM.groups[gname].palettes) addOpt(withLook(sunny, { [gname]: pal.id }), `${title}: ${pal.name}`);
}
for (const pal of CUSTOM.groups.glasses.palettes) addOpt(withLook(sunny, { glassesStyle: 1, glasses: pal.id }), `Glasses: ${pal.name}`);
for (const pal of CUSTOM.groups.hat.palettes) addOpt(withLook(sunny, { hatStyle: 1, hat: pal.id }), `Hat: ${pal.name}`);
P.save(P.sheet(optItems, { cols: 6, scale: 2, gap: 8, check: lightCheck, bg: bgCol, ink: inkCol, labelScale: 1 }),
  path.join(outDir, "preview_custom.png"));

// numbered walk sheet of default hero
const walkItems = [];
for (const dir of ["S", "N", "E"]) {
  layout[dir].walk.forEach((idx, f) => walkItems.push({ buf: lookFrame(sunny, idx, sunnyMap), label: `${dir}${f}` }));
}
P.save(P.sheet(walkItems, { cols: 8, scale: 4, gap: 6, check: lightCheck, bg: bgCol, ink: inkCol, labelScale: 1 }),
  path.join(outDir, "preview_walk.png"));

// animated GIFs (S front + E side, default hero)
const gifRate = 105;
fs.writeFileSync(path.join(outDir, "hero_walk_S.gif"),
  P.gif(layout.S.walk.map((i) => lookFrame(sunny, i, sunnyMap)), { delay: gifRate, scale: 4, loop: 0 }));
fs.writeFileSync(path.join(outDir, "hero_walk_E.gif"),
  P.gif(layout.E.walk.map((i) => lookFrame(sunny, i, sunnyMap)), { delay: gifRate, scale: 4, loop: 0 }));

console.log(`sheet ${sheet.w}x${sheet.h}, ${allFrames.length} frames (${heads.length} heads, ${tops.length} tops, ${bottoms.length} bottoms, ${shoes.length} shoes, ${accessories.length} accessory overlays), ${baseColors.size} base colours, 0 partial-alpha; previews in ${outDir}`);
