// Automatic sliding doors at every room doorway:
//  - one palette-locked, hard-alpha double glass door per door fixture
//  - closed panels fill the painted wall opening; leaves slide into the jambs
//  - sensor state machine opens for any Character, holds, closes, reopens
//  - reduced motion snaps open/closed while preserving the sensor hold.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import type { MapDoc } from "../src/map/types";
import {
  DOOR_HOLD_MS,
  DOOR_SLIDE_STEP_MS,
  DOOR_SLIDE_STEPS,
  SOUTH_CUTAWAY_HEIGHT,
  SLIDING_DOOR_TOKENS,
  auditPixelBuffer,
  blitImage,
  buildSlidingDoorFrames,
  composeStackMap,
  createPixelBuffer,
  doorAnchors,
  doorContainsPoint,
  doorOccupied,
  initialDoorState,
  nextSlidingDoorState,
  packToken,
  slidingDoorFrame,
  type LayoutFixtures,
  type PixelBuffer,
  type SlidingDoorAnchor,
} from "../src/map/stack";
import { omittedSouthWallRooms } from "../src/map/stack/backdrop";
import { loadBakedWorldImagesForTest } from "./helpers/bakedWorld";

const ROOT = resolve(__dirname, "..", "..");
const DOC = JSON.parse(readFileSync(resolve(ROOT, "maps/office.json"), "utf8")) as MapDoc;
const FIXTURES = JSON.parse(
  readFileSync(resolve(ROOT, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;
const IMAGES = loadBakedWorldImagesForTest();
const ALLOWED = new Set(SLIDING_DOOR_TOKENS.map((token) => packToken(token)));

function signature(buf: PixelBuffer): string {
  return createHash("sha256")
    .update(Buffer.from(buf.data.buffer, buf.data.byteOffset, buf.data.byteLength))
    .digest("hex");
}

function opaqueCount(buf: PixelBuffer): number {
  let n = 0;
  for (const px of buf.data) if (px !== 0) n++;
  return n;
}

function opaqueInRect(buf: PixelBuffer, x0: number, y0: number, x1: number, y1: number): number {
  let n = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if ((buf.data[y * buf.width + x]! >>> 24) !== 0) n++;
    }
  }
  return n;
}

describe("sliding door anchors at every room", () => {
  const anchors = doorAnchors(DOC, FIXTURES);

  test("one anchor per room door, exactly matching the fixtures and painted wall cuts", () => {
    expect(anchors).toHaveLength(FIXTURES.doors.length);
    expect(anchors).toHaveLength(DOC.rooms.length);
    const roomIds = new Set(DOC.rooms.map((room) => room.id));
    expect(new Set(anchors.map((a) => a.roomId)).size).toBe(DOC.rooms.length);
    for (const anchor of anchors) {
      expect(roomIds.has(anchor.roomId)).toBe(true);
      const door = FIXTURES.doors.find((d) => d.id === anchor.id)!;
      const room = DOC.rooms.find((r) => r.id === door.roomId)!;
      expect(anchor.side).toBe(door.side);
      expect(anchor.width).toBe(door.width);
      expect(anchor.connecting).toBe(door.connecting);
      expect(anchor.thresholdX).toBe(door.threshold.x);
      expect(anchor.thresholdY).toBe(door.threshold.y);
      const wt = Math.round(DOC.wallThickness);
      if (door.side === "north" || door.side === "south") {
        expect(anchor.horizontal).toBe(true);
        expect(anchor.x).toBe(Math.round(door.gap.x0));
        expect(anchor.w).toBe(Math.round(door.gap.x1 - door.gap.x0));
        expect(anchor.h).toBeGreaterThanOrEqual(wt);
        if (door.side === "south") {
          const omit = omittedSouthWallRooms(DOC).has(room.id);
          expect(anchor.y).toBe(Math.round(room.y + room.h));
          expect(anchor.h).toBe(wt + (omit ? 0 : SOUTH_CUTAWAY_HEIGHT));
        } else {
          expect(anchor.y).toBe(Math.round(door.gap.y0));
          expect(anchor.y + anchor.h).toBeGreaterThan(room.y + wt);
        }
      } else {
        expect(anchor.horizontal).toBe(false);
        // E/W doors match the structural wall slab thickness (`wt`) exactly,
        // leaving the inward side-wall band cutout as open floor.
        expect(anchor.w).toBe(wt);
        expect(anchor.x).toBe(Math.round(door.gap.x0));
        expect(anchor.x + anchor.w).toBe(Math.round(door.gap.x1));
        expect(anchor.y).toBe(Math.round(door.gap.y0));
        expect(anchor.h).toBe(Math.round(door.gap.y1 - door.gap.y0));
      }
      // Anchors sit inside the map frame and never overlap the structural bars.
      expect(anchor.x).toBeGreaterThanOrEqual(0);
      expect(anchor.y).toBeGreaterThanOrEqual(0);
      expect(anchor.x + anchor.w).toBeLessThanOrEqual(DOC.size.w);
      expect(anchor.y + anchor.h).toBeLessThanOrEqual(DOC.size.h);
    }
    const sides = anchors.reduce<Record<string, number>>((acc, a) => {
      acc[a.side] = (acc[a.side] ?? 0) + 1;
      return acc;
    }, {});
    expect(sides).toEqual(FIXTURES.doorsBySide);
  });

  test("sensor rectangles cover both approaches and trigger for any Character", () => {
    for (const anchor of anchors) {
      expect(doorContainsPoint(anchor, anchor.thresholdX, anchor.thresholdY)).toBe(true);
      expect(
        doorContainsPoint(anchor, anchor.inside.x + anchor.inside.w / 2, anchor.inside.y + anchor.inside.h / 2)
      ).toBe(true);
      expect(
        doorContainsPoint(anchor, anchor.outside.x + anchor.outside.w / 2, anchor.outside.y + anchor.outside.h / 2)
      ).toBe(true);
      // Lateral sensor padding accepts someone brushing past the jamb, but
      // not a Character outside it.
      const padPoint = anchor.horizontal
        ? { x: anchor.outside.x - 4, y: anchor.outside.y + anchor.outside.h / 2 }
        : { x: anchor.outside.x + anchor.outside.w / 2, y: anchor.outside.y - 4 };
      expect(doorContainsPoint(anchor, padPoint.x, padPoint.y)).toBe(true);
      const farX = anchor.sensor.x - 4;
      const farY = anchor.sensor.y + anchor.sensor.h / 2;
      expect(doorContainsPoint(anchor, farX, farY)).toBe(false);
      expect(doorContainsPoint(anchor, anchor.sensor.x - 1, farY)).toBe(false);
      expect(doorContainsPoint(anchor, anchor.x + anchor.w / 2, anchor.sensor.y - 1)).toBe(false);
    }
    const door = anchors.find((a) => a.id === "large1.south")!;
    const inside = { x: door.inside.x + 20, y: door.inside.y + 20 };
    const outsider = { x: door.outside.x + 20, y: door.outside.y + 20 };
    const far = { x: 100, y: 100 };
    expect(doorOccupied(door, [])).toBe(false);
    expect(doorOccupied(door, [far])).toBe(false);
    expect(doorOccupied(door, [far, outsider])).toBe(true);
    expect(doorOccupied(door, [far, inside])).toBe(true);
    // A Character brushing near the outside edge triggers the same door.
    const justOutside = { x: door.outside.x + 20, y: door.outside.y + door.outside.h - 1 };
    expect(doorOccupied(door, [justOutside])).toBe(true);
  });
});

describe("sliding door art", () => {
  const anchors = doorAnchors(DOC, FIXTURES);
  const horizontal = anchors.find((a) => a.id === "meeting1.north")!;
  const vertical = anchors.find((a) => a.id === "pod1.east")!;

  test("closed frames fill the aperture hard-pixel palette locked; open frames clear it", () => {
    for (const anchor of anchors) {
      const frames = buildSlidingDoorFrames(anchor);
      expect(frames).toHaveLength(DOOR_SLIDE_STEPS + 1);
      let previous = Number.POSITIVE_INFINITY;
      for (let step = 0; step <= DOOR_SLIDE_STEPS; step++) {
        const frame = frames[step]!;
        expect(frame.width).toBe(anchor.w);
        expect(frame.height).toBe(anchor.h);
        const audit = auditPixelBuffer(frame);
        expect(audit.partialAlpha).toBe(0);
        const opaque = opaqueCount(frame);
        expect(opaque).toBeLessThanOrEqual(previous);
        previous = opaque;
        for (const px of frame.data) {
          if ((px >>> 24) === 0) continue;
          expect(ALLOWED.has(px >>> 0), `unexpected door colour ${px.toString(16)}`).toBe(true);
        }
      }
      expect(auditPixelBuffer(frames[0]!).opaque).toBe(anchor.w * anchor.h);
      expect(auditPixelBuffer(frames[0]!).transparent).toBe(0);
      expect(auditPixelBuffer(frames[DOOR_SLIDE_STEPS]!).opaque).toBe(0);
      expect(signature(frames[0]!)).toBe(signature(slidingDoorFrame(anchor, 0)));
    }
  });

  test("double leaves slide symmetrically from the centre seam in both orientations", () => {
    // Horizontal door: half-open leaves hug the left/right jambs and leave a
    // clear centre lane.
    const halfH = slidingDoorFrame(horizontal, 4);
    expect(halfH.width).toBe(72);
    expect(halfH.height).toBe(47);
    const midX0 = Math.floor(horizontal.w / 2) - 8;
    const midX1 = Math.floor(horizontal.w / 2) + 8;
    expect(opaqueInRect(halfH, midX0, 0, midX1, horizontal.h - 1)).toBe(0);
    expect(opaqueInRect(halfH, 0, 0, midX0 - 1, horizontal.h - 1)).toBeGreaterThan(0);
    expect(opaqueInRect(halfH, midX1 + 1, 0, horizontal.w - 1, horizontal.h - 1)).toBeGreaterThan(0);
    // Fully closed: seam and brass pulls are readable, and mid-open differs.
    const closedH = slidingDoorFrame(horizontal, 0);
    const midY = Math.floor(horizontal.h / 2);
    let handles = 0;
    for (let x = 0; x < horizontal.w; x++) {
      if ((closedH.data[midY * closedH.width + x]! >>> 0) === packToken("brassHi")) handles++;
    }
    expect(handles).toBeGreaterThanOrEqual(2);
    expect(signature(halfH)).not.toBe(signature(closedH));
    expect(signature(slidingDoorFrame(horizontal, 8))).not.toBe(signature(closedH));

    // Vertical side-wall door: matches the structural wall slab thickness
    // (`wt = 7`), mirrors room-facing brass trim between east and west, and
    // slides symmetrically along y.
    const wt = Math.round(DOC.wallThickness);
    const halfV = slidingDoorFrame(vertical, 4);
    expect(halfV.width).toBe(wt);
    expect(halfV.height).toBe(64);
    const closedV = slidingDoorFrame(vertical, 0);
    for (let y = 0; y < vertical.h; y++) {
      expect(closedV.data[y * closedV.width]! >>> 0).toBe(packToken("outline"));
      expect(closedV.data[y * closedV.width + (wt - 1)]! >>> 0).toBe(packToken("outline"));
    }
    // Seam rows stay clean outline mullions with no brass kickplate bleeding
    // across the horizontal meeting edge; both leaves carry brass pull handles,
    // and east/west mirror the brass inner trim vs walnut outer rail.
    const seamY = Math.floor(vertical.h / 2);
    expect(closedV.data[(seamY - 1) * closedV.width + 3]! >>> 0).toBe(packToken("outline"));
    expect(closedV.data[seamY * closedV.width + 3]! >>> 0).toBe(packToken("outline"));
    expect(closedV.data[8 * closedV.width + 1]! >>> 0).toBe(packToken("brass"));
    expect(closedV.data[8 * closedV.width + (wt - 2)]! >>> 0).toBe(packToken("woodFront"));
    let topGrip = 0;
    let botGrip = 0;
    for (let y = 0; y < vertical.h; y++) {
      if ((closedV.data[y * closedV.width + Math.floor(wt / 2)]! >>> 0) === packToken("brassHi")) {
        if (y < seamY) topGrip++;
        else botGrip++;
      }
    }
    expect(topGrip).toBeGreaterThanOrEqual(4);
    expect(botGrip).toBeGreaterThanOrEqual(4);
    const westDoor = anchors.find((a) => a.id === "pod7.west")!;
    const closedW = slidingDoorFrame(westDoor, 0);
    expect(closedW.width).toBe(wt);
    expect(closedW.data[8 * closedW.width + 1]! >>> 0).toBe(packToken("woodFront"));
    expect(closedW.data[8 * closedW.width + (wt - 2)]! >>> 0).toBe(packToken("brass"));
    const midY0 = Math.floor(vertical.h / 2) - 8;
    const midY1 = Math.floor(vertical.h / 2) + 8;
    expect(opaqueInRect(halfV, 0, midY0, vertical.w - 1, midY1)).toBe(0);
    expect(opaqueInRect(halfV, 0, 0, vertical.w - 1, midY0 - 1)).toBeGreaterThan(0);
    expect(opaqueInRect(halfV, 0, midY1 + 1, vertical.w - 1, vertical.h - 1)).toBeGreaterThan(0);
    expect(signature(slidingDoorFrame(vertical, 4))).not.toBe(
      signature(slidingDoorFrame(vertical, 0))
    );
  });

  test("deterministic frames are unchanged across builds", () => {
    const a = buildSlidingDoorFrames(horizontal);
    const b = buildSlidingDoorFrames(horizontal);
    expect(a.map(signature)).toEqual(b.map(signature));
  });

  test("compositing closed and half-open doors onto the map stays hard-alpha and <=256 colours", () => {
    const map = composeStackMap(DOC, FIXTURES, IMAGES);
    const base = map.render();
    for (const step of [0, 4]) {
      const out = createPixelBuffer(base.width, base.height, 0);
      out.data.set(base.data);
      for (const anchor of anchors) {
        const frame = slidingDoorFrame(anchor, step);
        expect(anchor.x).toBeGreaterThanOrEqual(0);
        expect(anchor.y).toBeGreaterThanOrEqual(0);
        expect(anchor.x + frame.width).toBeLessThanOrEqual(out.width);
        expect(anchor.y + frame.height).toBeLessThanOrEqual(out.height);
        blitImage(out, frame, anchor.x, anchor.y);
      }
      const audit = auditPixelBuffer(out);
      expect(audit.partialAlpha).toBe(0);
      expect(audit.transparent).toBe(0);
      expect(audit.distinctColors).toBeLessThanOrEqual(256);
    }
  });
});

describe("automatic door state machine", () => {
  test("opens for an approaching Character, holds, closes and can be stopped short", () => {
    let state = initialDoorState(0);
    // Nobody around: stays closed forever.
    state = nextSlidingDoorState(state, 1000, false, false);
    expect(state.phase).toBe("closed");
    expect(state.step).toBe(0);

    // Character enters the sensor at t=1000.
    state = nextSlidingDoorState(state, 1000, true, false);
    expect(state.phase).toBe("opening");
    expect(state.step).toBe(0);
    state = nextSlidingDoorState(state, 1000 + DOOR_SLIDE_STEP_MS - 1, true, false);
    expect(state.step).toBe(0);
    state = nextSlidingDoorState(state, 1000 + DOOR_SLIDE_STEP_MS, true, false);
    expect(state.step).toBe(1);
    state = nextSlidingDoorState(state, 1000 + DOOR_SLIDE_STEP_MS * 3, true, false);
    expect(state.step).toBe(3);
    state = nextSlidingDoorState(state, 1000 + DOOR_SLIDE_STEP_MS * DOOR_SLIDE_STEPS, true, false);
    expect(state.phase).toBe("open");
    expect(state.step).toBe(DOOR_SLIDE_STEPS);

    // Waiting inside the doorway keeps it fully open indefinitely.
    state = nextSlidingDoorState(state, 5000, true, false);
    expect(state.phase).toBe("open");
    expect(state.step).toBe(DOOR_SLIDE_STEPS);
    expect(state.lastOccupiedMs).toBe(5000);

    // Character leaves shortly after the last occupied sample; hold window
    // runs from that last sensed moment (450ms here) then closing starts.
    const leaveObserved = 5010;
    state = nextSlidingDoorState(state, leaveObserved, false, false);
    expect(state.phase).toBe("open");
    state = nextSlidingDoorState(state, 5000 + DOOR_HOLD_MS - 1, false, false);
    expect(state.phase).toBe("open");
    const closeStart = 5000 + DOOR_HOLD_MS;
    state = nextSlidingDoorState(state, closeStart, false, false);
    expect(state.phase).toBe("closing");
    expect(state.step).toBe(DOOR_SLIDE_STEPS);
    state = nextSlidingDoorState(state, closeStart + DOOR_SLIDE_STEP_MS, false, false);
    expect(state.step).toBe(DOOR_SLIDE_STEPS - 1);
    state = nextSlidingDoorState(state, closeStart + DOOR_SLIDE_STEP_MS * 4, false, false);
    expect(state.phase).toBe("closing");
    expect(state.step).toBe(DOOR_SLIDE_STEPS - 4);

    // A second Character arrives mid-close: it reverses from the current step.
    const reopenAt = closeStart + DOOR_SLIDE_STEP_MS * 4;
    state = nextSlidingDoorState(state, reopenAt, true, false);
    expect(state.phase).toBe("opening");
    expect(state.step).toBe(DOOR_SLIDE_STEPS - 4);
    expect(state.lastOccupiedMs).toBe(reopenAt);
    state = nextSlidingDoorState(
      state,
      reopenAt + DOOR_SLIDE_STEP_MS * 4,
      false,
      false
    );
    expect(state.phase).toBe("open");
    expect(state.step).toBe(DOOR_SLIDE_STEPS);
  });

  test("finishes closing to closed and ignores empty sensor idle ticks", () => {
    let state = nextSlidingDoorState(initialDoorState(0), 500, true, false);
    state = nextSlidingDoorState(state, 500 + 256, false, false);
    expect(state.phase).toBe("open");
    // The hold is measured from the completion of opening as well as the last
    // occupancy sample.
    const closeStart = 756 + DOOR_HOLD_MS;
    state = nextSlidingDoorState(state, closeStart, false, false);
    expect(state.phase).toBe("closing");
    const closedAt = closeStart + DOOR_SLIDE_STEP_MS * DOOR_SLIDE_STEPS;
    state = nextSlidingDoorState(state, closedAt - 1, false, false);
    expect(state.phase).toBe("closing");
    state = nextSlidingDoorState(state, closedAt, false, false);
    expect(state.phase).toBe("closed");
    expect(state.step).toBe(0);
    // Idle ticks leave the closed state untouched.
    const again = nextSlidingDoorState(state, closedAt + 9999, false, false);
    expect(again).toEqual(state);
  });

  test("reduced motion snaps open for a sensed Character and snaps shut after the hold", () => {
    let state = initialDoorState(0);
    state = nextSlidingDoorState(state, 100, false, true);
    expect(state.phase).toBe("closed");
    expect(state.step).toBe(0);
    state = nextSlidingDoorState(state, 100, true, true);
    expect(state.phase).toBe("open");
    expect(state.step).toBe(DOOR_SLIDE_STEPS);
    // No intermediate opening/closing frames are used.
    state = nextSlidingDoorState(state, 350, true, true);
    expect(state.phase).toBe("open");
    expect(state.step).toBe(DOOR_SLIDE_STEPS);
    state = nextSlidingDoorState(state, 400, false, true);
    expect(state.phase).toBe("open");
    state = nextSlidingDoorState(state, 350 + DOOR_HOLD_MS - 1, false, true);
    expect(state.phase).toBe("open");
    state = nextSlidingDoorState(state, 350 + DOOR_HOLD_MS, false, true);
    expect(state.phase).toBe("closed");
    expect(state.step).toBe(0);
  });

  test("door plane depth sorts at the threshold for Characters passing through", () => {
    const anchors = doorAnchors(DOC, FIXTURES);
    for (const anchor of anchors as SlidingDoorAnchor[]) {
      expect(anchor.depth).toBe(anchor.thresholdY);
      expect(anchor.depth).toBeGreaterThan(0);
    }
  });
});
