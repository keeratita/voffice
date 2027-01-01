import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { MapDoc } from "./map/types";
import type { LayoutFixtures } from "./map/stack/layoutFixtures";
import { POD_DECOR_CATALOG } from "./contracts/pod-decor.generated";
import { PROP_CATALOG } from "./contracts/prop-catalog.generated";
import { LIMITS } from "./wire";
import {
  buildPodDecorSeats,
  buildPodDecorSolids,
  clonePodDecorDoc,
  computePodDecorCapacity,
  describePodDecorClearSummary,
  emptyPodDecorDoc,
  extractPodBaseProps,
  isPodDecorCustomized,
  podDecorCapacityBadge,
  podDecorCapacityBlockReason,
  podEditableBounds,
  validatePodDecor,
} from "./podDecor";
import { POT_GLAZES, VARIANT_FAMILY_OBJECTS, variantPoolForObject } from "./map/stack/decorCatalog";
import {
  POD_EXTRA_PLANT_SPECIES,
  resolvePodExtraGroundVolume,
  resolvePodExtraTabletopVolume,
} from "./map/stack/podDecorModels";
import {
  resolveSeasonalGroundVolume,
  resolveSeasonalTabletopVolume,
} from "./map/stack/podDecorSeasonalModels";
import { hasSeasonalWallArt } from "./map/stack/podDecorSeasonalWall";
import { WALL_ART_CELLS } from "./map/stack/worldAssets";
import { kitByObject } from "./map/stack/kit";

const ROOT = path.resolve(import.meta.dirname, "../..");
const MAP_DOC = JSON.parse(fs.readFileSync(path.join(ROOT, "maps/office.json"), "utf8")) as MapDoc;
const FIXTURES = JSON.parse(
  fs.readFileSync(path.join(ROOT, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;

describe("podDecor contract & geometry parity", () => {
  it("resolves every pod_decor_catalog object to a real kit model or wall art cell", () => {
    for (const [id, entry] of Object.entries(POD_DECOR_CATALOG.objects)) {
      const prop = PROP_CATALOG[id];
      expect(prop, `prop_catalog entry for ${id}`).toBeDefined();
      expect(prop.surface).toBe(entry.surface);
      if (entry.surface === "wall") {
        if (id === "whiteboard" || hasSeasonalWallArt(id)) continue;
        const found = WALL_ART_CELLS.some((c) => c.object === id);
        expect(found, `wall art cell for ${id}`).toBe(true);
      } else {
        const hasKit = !!kitByObject(id);
        const hasFamily = VARIANT_FAMILY_OBJECTS.includes(id);
        const extraVol =
          entry.surface === "tabletop"
            ? (resolveSeasonalTabletopVolume(id, entry.defaultVariant) ??
              resolvePodExtraTabletopVolume(id))
            : (resolveSeasonalGroundVolume(id, entry.defaultVariant) ??
              resolvePodExtraGroundVolume(id, entry.defaultVariant, entry.defaultAccent));
        expect(hasKit || hasFamily || !!extraVol, `kit/family/podDecor model for ${id}`).toBe(true);
        if (entry.variants && hasFamily) {
          const basePool = variantPoolForObject(id);
          expect(basePool, `variant pool for ${id}`).not.toBeNull();
          const expected =
            id === "plant_small" || id === "plant_large"
              ? [
                  ...basePool!,
                  ...POD_EXTRA_PLANT_SPECIES.flatMap((sp) => POT_GLAZES.map((gl) => `${sp}:${gl}`)),
                ]
              : basePool!;
          expect(entry.variants).toEqual(expected);
        }
      }
    }
  });

  it("extends editable floor bounds through the south behind-wall walkable strip when mapDoc is supplied", () => {
    const pod10 = MAP_DOC.rooms.find((r) => r.id === "pod10")!;
    const pod7 = MAP_DOC.rooms.find((r) => r.id === "pod7")!;
    const localOnly = podEditableBounds(pod10);
    expect(localOnly.northFace).toBe(40);
    expect(localOnly.floor).toEqual({ x: 8, y: 40, w: 136, h: 112 });

    const expanded10 = podEditableBounds(pod10, MAP_DOC);
    expect(expanded10.floor).toEqual({ x: 8, y: 40, w: 136, h: 152 });
    const rugInSouth = {
      ...emptyPodDecorDoc(),
      rug: { pattern: "border", theme: "coral", x: 16, y: 120, w: 64, h: 40 },
    };
    expect(
      validatePodDecor(rugInSouth, pod10, extractPodBaseProps(pod10, FIXTURES), [], [], MAP_DOC).ok
    ).toBe(true);
    expect(
      validatePodDecor(rugInSouth, pod10, extractPodBaseProps(pod10, FIXTURES)).ok
    ).toBe(false);

    const pastSouthWall = {
      ...emptyPodDecorDoc(),
      rug: { pattern: "border", theme: "coral", x: 16, y: 156, w: 64, h: 40 },
    };
    expect(
      validatePodDecor(pastSouthWall, pod10, extractPodBaseProps(pod10, FIXTURES), [], [], MAP_DOC)
        .ok
    ).toBe(false);

    // Shared upper pod (pod7 above pod10) extends behind pod10's north wall up to its 7px base slab.
    const expanded7 = podEditableBounds(pod7, MAP_DOC);
    expect(expanded7.floor).toEqual({ x: 8, y: 40, w: 136, h: 152 });
    const plantBehindShared = {
      ...emptyPodDecorDoc(),
      ground: [{ id: "sp1", object: "plant_small", x: 32, y: 175 }],
    };
    expect(
      validatePodDecor(plantBehindShared, pod7, extractPodBaseProps(pod7, FIXTURES), [], [], MAP_DOC)
        .ok
    ).toBe(true);
  });

  it("allows wall items across pod8 north door and still enforces north-wall fit", () => {
    const pod8 = MAP_DOC.rooms.find((r) => r.id === "pod8")!;
    const base = extractPodBaseProps(pod8, FIXTURES);
    // A 44×20 plaque spans the centered north doorway gap inside the wall band.
    const plaque = {
      ...emptyPodDecorDoc(),
      wall: [{ id: "wpl1", object: "wall_plaque", variant: "focus", x: 54, y: 2 }],
    };
    expect(validatePodDecor(plaque, pod8, base).ok).toBe(true);
    const clock = {
      ...emptyPodDecorDoc(),
      wall: [{ id: "ck1", object: "wall_clock", variant: "morning", x: 10, y: 2 }],
    };
    expect(validatePodDecor(clock, pod8, base).ok).toBe(true);
    const wbFits = {
      ...emptyPodDecorDoc(),
      wall: [{ id: "wb1", object: "whiteboard", variant: "plan", x: 10, y: 2 }],
    };
    expect(validatePodDecor(wbFits, pod8, base).ok).toBe(true);
    const tooLow = {
      ...emptyPodDecorDoc(),
      wall: [{ id: "wb2", object: "whiteboard", variant: "plan", x: 10, y: 12 }],
    };
    expect(validatePodDecor(tooLow, pod8, base).ok).toBe(false);
  });

  it("validates furniture, occupant overlap, and cushion-aligned dynamic seats", () => {
    const pod1 = MAP_DOC.rooms.find((r) => r.id === "pod1")!;
    const base = extractPodBaseProps(pod1, FIXTURES);
    const doc = {
      ...emptyPodDecorDoc(),
      floorTheme: "sage",
      hideBasePlant: true,
      ground: [
        { id: "lamp1", object: "floor_lamp", variant: "linen", x: 28, y: 148 },
        { id: "arm1", object: "armchair", accent: "amber", facing: "east" as const, x: 28, y: 112 },
      ],
    };
    expect(validatePodDecor(doc, pod1, base).ok).toBe(true);
    expect(buildPodDecorSolids(pod1, doc)).toHaveLength(1);
    const seats = buildPodDecorSeats("pod1", pod1, doc);
    expect(seats).toHaveLength(1);
    const seat = seats[0]!;
    expect(seat.id).toBe("pd_pod1_arm1-seat");
    // Cushion-surface anchor lifts sitY by -surface.z (13px) and derives sitZ = max(0, 13 - 12) = 1.
    expect(seat.sitY).toBeCloseTo(seat.sy - 13, 6);
    expect(seat.sitX).toBeCloseTo(seat.sx + 3.5, 6);
    expect(seat.sitZ).toBe(1);
    expect(seat.surfaceZ).toBe(13);
    expect(seat.hasBackrest).toBe(true);
    expect(seat.standX).toBeCloseTo(seat.sx + 32, 6);

    // Solid furniture may cover the doorway; auto-walk warp fallback covers
    // the resulting access edge case.
    const blockedDoor = {
      ...emptyPodDecorDoc(),
      ground: [{ id: "lamp2", object: "floor_lamp", x: 120, y: 84 }],
    };
    expect(validatePodDecor(blockedDoor, pod1, base).ok).toBe(true);

    // Solid placed on live participant rejected as occupied.
    const occupied = validatePodDecor(doc, pod1, base, [], [{ x: 148, y: 388 }]);
    expect(occupied.ok).toBe(false);
    expect(occupied.code).toBe("pod_decor_occupied");
  });

  it("extracts pod tabletop props and validates hiddenBaseProps", () => {
    const pod1 = MAP_DOC.rooms.find((r) => r.id === "pod1")!;
    const base = extractPodBaseProps(pod1, FIXTURES);
    expect(base.tabletop.some((p) => p.id === "pod1_desk_mug")).toBe(true);
    expect(
      validatePodDecor({ ...emptyPodDecorDoc(), hiddenBaseProps: ["pod1_desk_mug"] }, pod1, base).ok
    ).toBe(true);
    expect(
      validatePodDecor({ ...emptyPodDecorDoc(), hiddenBaseProps: ["pod2_desk_mug"] }, pod1, base).ok
    ).toBe(false);
    expect(
      validatePodDecor(
        { ...emptyPodDecorDoc(), hiddenBaseProps: ["pod1_desk_mug", "pod1_desk_mug"] },
        pod1,
        base
      ).ok
    ).toBe(false);
  });

  it("lets the base chair move by hiding the fixture chair and placing a ground chair", () => {
    const pod1 = MAP_DOC.rooms.find((r) => r.id === "pod1")!;
    const base = extractPodBaseProps(pod1, FIXTURES);
    const chairLocal = {
      x: base.chair!.x - pod1.x,
      y: base.chair!.y - pod1.y,
    };
    const overlapping = {
      ...emptyPodDecorDoc(),
      ground: [
        {
          id: "chair1",
          object: "chair",
          accent: "coral",
          facing: "north",
          x: chairLocal.x,
          y: chairLocal.y,
        },
      ],
    };
    expect(validatePodDecor(overlapping, pod1, base).ok).toBe(false);

    const moved = { ...overlapping, hideBaseChair: true };
    expect(validatePodDecor(moved, pod1, base).ok).toBe(true);
    expect(moved.hideBaseChair).toBe(true);
  });

  it("allows every ground decoration to rotate and rotates the base desk with tabletop-bound offsets", () => {
    for (const [id, entry] of Object.entries(POD_DECOR_CATALOG.objects)) {
      if (entry.surface === "ground") expect(entry.allowsFacing, `${id} rotatable`).toBe(true);
    }
    const pod6 = MAP_DOC.rooms.find((r) => r.id === "pod6")!;
    const base = extractPodBaseProps(pod6, FIXTURES);
    const rotated = {
      ...emptyPodDecorDoc(),
      baseDeskFacing: "west" as const,
      baseDeskPos: { x: 94, y: 76 },
    };
    expect(validatePodDecor(rotated, pod6, base).ok).toBe(true);
    expect(isPodDecorCustomized(rotated)).toBe(true);
    expect(describePodDecorClearSummary(rotated)).toContain("Rotated pod desk");
    expect(
      validatePodDecor({ ...emptyPodDecorDoc(), baseDeskFacing: "diagonal" as never }, pod6, base)
        .ok
    ).toBe(false);
    // Rotated desk support uses swapped width/depth: a wide monitor still fits
    // once its own footprint rotates with the desk.
    const withMonitor = {
      ...rotated,
      tabletop: [{ id: "t1", object: "monitor_wide", support: base.desk!.id, dx: 8, dy: 0 }],
    };
    expect(validatePodDecor(withMonitor, pod6, base).ok).toBe(true);
  });

  it("accepts whitelisted desk finish styles and clears them on default", () => {
    const pod6 = MAP_DOC.rooms.find((r) => r.id === "pod6")!;
    const base = extractPodBaseProps(pod6, FIXTURES);
    const styled = { ...emptyPodDecorDoc(), baseDeskStyle: "walnut" };
    expect(validatePodDecor(styled, pod6, base).ok).toBe(true);
    expect(isPodDecorCustomized(styled)).toBe(true);
    expect(describePodDecorClearSummary(styled)).toContain("Pod desk style");
    expect(clonePodDecorDoc(styled).baseDeskStyle).toBe("walnut");
    expect(
      validatePodDecor({ ...emptyPodDecorDoc(), baseDeskStyle: "unobtanium" }, pod6, base).ok
    ).toBe(false);
    expect(isPodDecorCustomized({ ...styled, baseDeskStyle: null })).toBe(false);
    expect(describePodDecorClearSummary({ ...styled, baseDeskStyle: null })).toEqual([]);
  });

  it("validates baseDeskPos inside pod floor and away from plant and chair", () => {
    const pod6 = MAP_DOC.rooms.find((r) => r.id === "pod6")!;
    const base = extractPodBaseProps(pod6, FIXTURES);
    const moved = { ...emptyPodDecorDoc(), baseDeskPos: { x: 64, y: 140 } };
    expect(validatePodDecor(moved, pod6, base).ok).toBe(true);
    expect(isPodDecorCustomized(moved)).toBe(true);
    expect(describePodDecorClearSummary(moved)).toContain("Moved pod desk");

    // A desk may sit over the east doorway approach without rejection.
    expect(
      validatePodDecor({ ...emptyPodDecorDoc(), baseDeskPos: { x: 100, y: 60 } }, pod6, base).ok
    ).toBe(true);
    // Overlapping pod6 chair rejected unless base chair is hidden.
    expect(
      validatePodDecor({ ...emptyPodDecorDoc(), baseDeskPos: { x: 64, y: 76 } }, pod6, base).ok
    ).toBe(false);
    expect(
      validatePodDecor(
        { ...emptyPodDecorDoc(), hideBaseChair: true, baseDeskPos: { x: 64, y: 76 } },
        pod6,
        base
      ).ok
    ).toBe(true);
    // Outside north wall rejected.
    expect(
      validatePodDecor({ ...emptyPodDecorDoc(), baseDeskPos: { x: 64, y: 40 } }, pod6, base).ok
    ).toBe(false);
  });

  it("reports single-source capacity block reasons and badges across surfaces", () => {
    const doc = emptyPodDecorDoc();
    doc.wall = Array.from({ length: LIMITS.podDecorMaxWall }, (_, i) => ({
      id: `w${i}`,
      object: "framed_print",
      x: 12 + i * 4,
      y: 8,
    }));
    doc.tabletop = Array.from({ length: LIMITS.podDecorMaxSideItems }, (_, i) => ({
      id: `t${i}`,
      object: "snow_globe",
      support: "side1",
      dx: i * 4,
      dy: 0,
    }));
    const cap = computePodDecorCapacity(doc, "desk1", [
      { id: "desk1", label: "Pod desk" },
      { id: "side1", label: "Side table" },
    ]);
    expect(podDecorCapacityBlockReason(cap, "wall")).toBe(
      `Wall limit reached (${LIMITS.podDecorMaxWall}/${LIMITS.podDecorMaxWall}) — remove a wall item to place another`
    );
    expect(podDecorCapacityBlockReason(cap, "wall", null, "add another")).toBe(
      `Wall limit reached (${LIMITS.podDecorMaxWall}/${LIMITS.podDecorMaxWall}) — remove a wall item to add another`
    );
    expect(podDecorCapacityBadge(cap, "wall")).toBe(
      `Wall ${LIMITS.podDecorMaxWall}/${LIMITS.podDecorMaxWall}`
    );
    expect(podDecorCapacityBlockReason(cap, "ground")).toBeNull();
    expect(podDecorCapacityBadge(cap, "ground")).toBeNull();
    expect(podDecorCapacityBlockReason(cap, "tabletop", "side1")).toBe(
      `Side table is full (${LIMITS.podDecorMaxSideItems}/${LIMITS.podDecorMaxSideItems}) — remove an item from it first`
    );
    expect(podDecorCapacityBadge(cap, "tabletop", "side1")).toBe(
      `Side table ${LIMITS.podDecorMaxSideItems}/${LIMITS.podDecorMaxSideItems}`
    );
    expect(podDecorCapacityBlockReason(cap, "tabletop", "desk1")).toBeNull();
  });
});
