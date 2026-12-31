import { describe, expect, test } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { decodePng } from "../../scripts/lib/png.mjs";
import { CHARACTER_CATALOG, CHARACTER_CATALOG_SHA256 } from "../src/map/character/catalog";
import {
  DELIVERY_CLASSES,
  deliveryManifest,
  validateDeliveryManifest,
  artifactsByClass,
  bootCriticalArtifacts,
  artifactById,
  deliveryQueue,
  type DeliveryManifest,
} from "../src/art/baked";

const BAKED_DIR = path.resolve(import.meta.dirname, "../src/assets/baked");

describe("baked delivery manifest contract", () => {
  test("manifest is valid, schema-pinned and all three delivery classes are represented", () => {
    expect(validateDeliveryManifest(deliveryManifest)).toEqual([]);
    expect(deliveryManifest.schema).toBe("voffice-delivery-manifest/1");
    expect(deliveryManifest.artifacts.length).toBe(21);
    expect(new Set(deliveryManifest.artifacts.map((a) => a.id)).size).toBe(21);
    expect(bootCriticalArtifacts().map((a) => a.id)).toEqual([
      "character.atlas",
      "hud.skeleton_frame_9slice",
      "world.floor.wood",
      "world.wall.panel",
    ]);
    expect(artifactsByClass("contextual-lazy").map((a) => a.id)).toEqual([
      "world.backdrop.rug_motifs",
      "world.board_variants",
      "world.fixture.menu_board",
      "world.fixture.presentation_screen",
      "world.fixture.wall_life",
      "world.fixture.whiteboard",
      "world.fixture.window",
      "world.floor.carpets",
      "world.floor.terrazzo",
      "world.prop.material_patterns",
    ]);
    expect(artifactsByClass("deferred-decorative").map((a) => a.id)).toEqual([
      "hud.button_frame_9slice",
      "hud.chip_frame_9slice",
      "hud.divider",
      "hud.icons.sheet",
      "hud.ornament.corner",
      "hud.panel_frame_9slice",
      "world.decals.signage",
    ]);
    for (const cls of DELIVERY_CLASSES) {
      expect(deliveryManifest.byClass[cls].length).toBeGreaterThan(0);
    }
  });

  test("critical-first loading helper orders boot-critical artifacts first and respects dependencies", () => {
    const queue = deliveryQueue();
    expect(queue.length).toBe(deliveryManifest.artifacts.length);
    expect(queue[0].id).toBe("character.atlas");
    expect(queue[0].deliveryClass).toBe("boot-critical");
    const boot = queue.filter((a) => a.deliveryClass === "boot-critical");
    expect(boot.map((a) => a.id)).toEqual([
      "character.atlas",
      "hud.skeleton_frame_9slice",
      "world.floor.wood",
      "world.wall.panel",
    ]);
    const index = new Map(queue.map((a, i) => [a.id, i]));
    for (const a of deliveryManifest.artifacts) {
      for (const dep of a.dependencies) {
        expect(index.get(dep)!).toBeLessThan(index.get(a.id)!);
      }
    }
    for (const a of bootCriticalArtifacts()) {
      expect(a.dependencies.every((d) => artifactById(d)?.deliveryClass === "boot-critical")).toBe(
        true
      );
    }
  });

  test("every runtime image/meta exists, matches hashes/bytes and passes hard-pixel gates", () => {
    for (const entry of deliveryManifest.artifacts) {
      const imagePath = path.join(BAKED_DIR, entry.image);
      const metaPath = path.join(BAKED_DIR, entry.meta);
      expect(fs.existsSync(imagePath), `missing ${entry.image}`).toBe(true);
      expect(fs.existsSync(metaPath), `missing ${entry.meta}`).toBe(true);
      const image = fs.readFileSync(imagePath);
      const metaBytes = fs.readFileSync(metaPath);
      expect(image.length).toBe(entry.bytes);
      expect(metaBytes.length).toBe(entry.metaBytes);
      expect(crypto.createHash("sha256").update(image).digest("hex")).toBe(entry.sha256);
      expect(crypto.createHash("sha256").update(metaBytes).digest("hex")).toBe(entry.metaSha256);

      const png = decodePng(image);
      expect(png.width).toBe(entry.width);
      expect(png.height).toBe(entry.height);
      let partial = 0;
      const colors = new Set<string>();
      for (let i = 0; i < png.data.length; i += 4) {
        const a = png.data[i + 3];
        if (a === 0) continue;
        if (a !== 255) partial++;
        else colors.add(`${png.data[i]},${png.data[i + 1]},${png.data[i + 2]}`);
      }
      expect(partial, `${entry.id} partial-alpha`).toBe(0);
      expect(colors.size, `${entry.id} colour cap`).toBeLessThanOrEqual(256);

      const meta = JSON.parse(metaBytes.toString("utf8"));
      expect(meta.schema).toBe("voffice-baked-art/1");
      expect(meta.artifact).toBe(entry.id);
      expect(meta.deliveryClass).toBe(entry.deliveryClass);
      expect(meta.width).toBe(entry.width);
      expect(meta.height).toBe(entry.height);
      expect(meta.supersample).toBe(entry.supersample);
      expect(meta.gate.hardAlpha).toBe(true);
      expect(meta.gate.partialAlpha).toBe(0);
    }
  });

  test("Character pack index satisfies the 40-frame gendered layer contract with a separate generated catalog", () => {
    const meta = JSON.parse(
      fs.readFileSync(path.join(BAKED_DIR, "character/character_sheet.json"), "utf8")
    );
    const catalogBytes = fs.readFileSync(
      path.resolve(import.meta.dirname, "../../art/hero/customization.json")
    );
    const catalog = JSON.parse(catalogBytes.toString("utf8"));
    expect(meta.kind).toBe("cell-atlas");
    expect(meta.frameW).toBe(32);
    expect(meta.frameH).toBe(46);
    expect(meta.cols).toBe(16);
    expect(meta.frameCount).toBe(12680);
    expect(meta.packedFrameCount).toBeGreaterThan(0);
    expect(meta.packedFrameCount).toBeLessThan(meta.frameCount);
    expect(meta.frameMap.length).toBe(12680);
    expect(meta.rows).toBe(Math.ceil(meta.packedFrameCount / 16));
    expect(meta.width).toBe(512);
    expect(meta.height).toBe(meta.rows * 46);
    expect(meta.componentCounts).toEqual({
      heads: 153,
      tops: 56,
      bottoms: 40,
      shoes: 32,
      accessories: 36,
      layerSets: 317,
      frameCount: 12680,
    });
    expect(meta.heads.length).toBe(153);
    expect(meta.tops.length).toBe(56);
    expect(meta.bottoms.length).toBe(40);
    expect(meta.shoes.length).toBe(32);
    expect(meta.accessories.length).toBe(36);
    expect(Object.keys(meta.frames)).toEqual(["S", "N", "E", "W", "sitS", "sitN", "sitE", "sitW"]);
    expect(meta.standAnchorRow).toBe(41);
    expect(meta.sitContactRow).toBe(34);
    expect(meta.basePalette).toEqual(meta.palette);
    expect("customization" in meta).toBe(false);
    expect(meta.catalogSha256).toBe(CHARACTER_CATALOG_SHA256);
    expect(CHARACTER_CATALOG_SHA256).toBe(
      crypto.createHash("sha256").update(catalogBytes).digest("hex")
    );
    expect(CHARACTER_CATALOG).toEqual(catalog);
    expect(catalog.hairStyles.map((h: { name: string }) => h.name)).toEqual([
      "Tousled",
      "Long waves",
      "Short crop",
      "Bob",
      "Buzz",
      "High ponytail",
      "Top bun",
      "Curly",
      "Dreadlocks",
      "Regent",
      "Spiky",
      "Side part",
      "Twin tails",
      "Pixie cut",
      "Side braid",
    ]);
    expect(catalog.topStyles.map((h: { name: string }) => h.name)).toEqual([
      "Hoodie",
      "T-shirt",
      "Tank top",
      "Sweater",
      "Button shirt",
      "Kimono",
      "Blouse",
      "Cardigan",
      "Polo",
      "Blazer",
      "Vest",
      "Turtleneck",
      "Varsity jacket",
      "Trench coat",
      "Flannel",
      "Jersey",
      "Poncho",
      "Santa coat",
      "Holiday sweater",
      "Witch cloak",
      "Skeleton tee",
      "Tang jacket",
      "Qipao",
      "Rain slicker",
      "Hawaiian shirt",
      "Rugby jersey",
      "Denim jacket",
      "Quilted parka",
      "Cropped cardigan",
    ]);
    expect(catalog.presets.map((p: { name: string }) => p.name)).toEqual([
      "Sunny",
      "Mint",
      "Sky",
      "Rose",
      "Indigo",
      "Sakura",
      "Winter",
      "Spooky",
      "Lunar",
    ]);
    expect(meta.gate.distinctColors).toBeLessThanOrEqual(256);
    expect(meta.gate.partialAlpha).toBe(0);
  });

  test("World masters satisfy family contracts (tiles, fixtures, decals, material inputs)", () => {
    const wood = JSON.parse(fs.readFileSync(path.join(BAKED_DIR, "world/floor_wood.json"), "utf8"));
    expect(wood.kind).toBe("tile");
    expect(wood.width).toBe(64);
    expect(wood.height).toBe(64);
    expect(wood.tile).toEqual({ size: 64, repeat: "xy", pattern: "staggered-16px-planks" });
    const carpet = JSON.parse(
      fs.readFileSync(path.join(BAKED_DIR, "world/floor_carpets.json"), "utf8")
    );
    expect(carpet.tiles.map((t: { id: string }) => t.id)).toEqual([
      "mint",
      "coral",
      "blue",
      "sage",
      "amber",
      "sand",
    ]);
    const wall = JSON.parse(fs.readFileSync(path.join(BAKED_DIR, "world/wall_panel.json"), "utf8"));
    expect(wall.tile).toEqual({ w: 64, h: 32, repeat: "x" });
    expect(wall.wallBands.face).toEqual([6, 25]);
    const sign = JSON.parse(
      fs.readFileSync(path.join(BAKED_DIR, "world/decals_signage.json"), "utf8")
    );
    expect(sign.cells.map((c: { id: string }) => c.id)).toEqual([
      "arrow_right",
      "arrow_left",
      "arrow_up",
      "arrow_down",
      "coffee_cup",
      "door_arch",
    ]);
    const mats = JSON.parse(
      fs.readFileSync(path.join(BAKED_DIR, "world/prop_material_patterns.json"), "utf8")
    );
    expect(mats.materials.map((m: { id: string }) => m.id)).toEqual([
      "wood",
      "fabric",
      "metal",
      "ceramic",
      "screen",
      "foliage",
    ]);
    expect(
      mats.materials.every(
        (m: Record<string, unknown>) =>
          typeof m.baseToken === "string" && String(m.usage).includes("no live HD")
      )
    ).toBe(true);
  });

  test("HUD chrome contracts honour the decorative-only boundary and DOM/CSS text ownership", () => {
    const panel = JSON.parse(
      fs.readFileSync(path.join(BAKED_DIR, "hud/panel_frame_9slice.json"), "utf8")
    );
    expect(panel.kind).toBe("nine-slice");
    expect(panel.slice).toEqual({ left: 8, right: 8, top: 8, bottom: 8 });
    expect(panel.owner).toMatch(/DOM\/CSS/);
    expect(panel.palette.paper).toEqual([247, 239, 223]);
    expect(panel.palette.brass).toEqual([201, 151, 62]);
    const chip = JSON.parse(
      fs.readFileSync(path.join(BAKED_DIR, "hud/chip_frame_9slice.json"), "utf8")
    );
    expect(chip.transparentCentre).toBe(true);
    expect(chip.slice).toEqual({ left: 6, right: 6, top: 6, bottom: 6 });
    const button = JSON.parse(
      fs.readFileSync(path.join(BAKED_DIR, "hud/button_frame_9slice.json"), "utf8")
    );
    expect(button.transparentCentre).toBe(true);
    const icons = JSON.parse(fs.readFileSync(path.join(BAKED_DIR, "hud/icons_sheet.json"), "utf8"));
    expect(icons.icons.map((i: { id: string }) => i.id)).toEqual([
      "mic",
      "share",
      "run_home",
      "customize",
      "account",
    ]);
    expect(icons.icons.every((i: { w: number; h: number }) => i.w === 24 && i.h === 24)).toBe(true);
    const skeleton = JSON.parse(
      fs.readFileSync(path.join(BAKED_DIR, "hud/skeleton_frame_9slice.json"), "utf8")
    );
    expect(skeleton.placeholder).toBe(true);
    const divider = JSON.parse(fs.readFileSync(path.join(BAKED_DIR, "hud/divider.json"), "utf8"));
    expect(divider.repeat).toBe("x");
    const ornament = JSON.parse(
      fs.readFileSync(path.join(BAKED_DIR, "hud/ornament_corner.json"), "utf8")
    );
    expect(ornament.orientation).toBe("top-left");
    for (const id of [
      "hud.panel_frame_9slice",
      "hud.chip_frame_9slice",
      "hud.button_frame_9slice",
      "hud.divider",
      "hud.ornament.corner",
      "hud.icons.sheet",
      "hud.skeleton_frame_9slice",
    ]) {
      expect(artifactById(id)).toBeDefined();
    }
  });

  test("runtime bundle contains only baked outputs - no HD masters", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of fs.readdirSync(dir)) {
        const p = path.join(dir, name);
        if (fs.statSync(p).isDirectory()) walk(p);
        else files.push(path.relative(BAKED_DIR, p));
      }
    };
    walk(BAKED_DIR);
    const allowed = new Set<string>(["manifest.json"]);
    for (const a of deliveryManifest.artifacts) {
      allowed.add(a.image);
      allowed.add(a.meta);
    }
    for (const f of files) {
      expect(allowed.has(f), `unexpected runtime file ${f}`).toBe(true);
      expect(f).not.toMatch(/@4x|master|pilot/i);
      expect(f).not.toMatch(/^art\/masters/);
    }
  });

  test("validator reports duplicate ids, unknown dependencies and invalid classes", () => {
    const base = JSON.parse(JSON.stringify(deliveryManifest)) as DeliveryManifest;
    const dup = JSON.parse(JSON.stringify(base)) as DeliveryManifest;
    dup.artifacts.push({ ...dup.artifacts[0] });
    expect(validateDeliveryManifest(dup).some((p) => p.includes("duplicate artifact id"))).toBe(
      true
    );
    const badDep = JSON.parse(JSON.stringify(base)) as DeliveryManifest;
    badDep.artifacts[0].dependencies = ["missing.artifact"];
    expect(validateDeliveryManifest(badDep).some((p) => p.includes("unknown dependency"))).toBe(
      true
    );
    const badClass = JSON.parse(JSON.stringify(base)) as DeliveryManifest;
    (badClass.artifacts[0] as { deliveryClass: string }).deliveryClass = "soon";
    expect(
      validateDeliveryManifest(badClass).some((p) => p.includes("invalid deliveryClass"))
    ).toBe(true);
  });
});
