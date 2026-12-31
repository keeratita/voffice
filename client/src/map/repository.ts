// MapRepository — the single access point for map data (Repository
// pattern). Loads the map file once (fetch + parse + cache), then serves
// queries: the doc itself, rooms, a room by id, and the derived wall
// set. Live Map Editor updates fetch immutable versioned packages through
// this seam so a map source change (file → bundle → API) touches one class.

import type { LayoutFixtures } from "./stack/layoutFixtures";
import { deriveCollision, deriveWalls, validateRoomRules } from "./geometry";
import type { MapDoc, Room, Wall } from "./types";
import { MAP_ASSET_ERRORS } from "./mapMessages";

export interface MapPackageRefs {
  mapId: string;
  mapRev: number;
  mapRef: string;
  fixturesRef: string;
}

export interface MapPackage extends MapPackageRefs {
  doc: MapDoc;
  fixtures: LayoutFixtures;
}

export class MapRepository {
  private doc: MapDoc | null = null;
  private fixtures: LayoutFixtures | null = null;
  private rev: { mapId: string; mapRev: number } | null = null;
  private wallSet: Wall[] | null = null;
  private collisionSet: Wall[] | null = null;

  constructor(private url: string) {}

  private setDoc(doc: MapDoc, fixtures: LayoutFixtures | null = null): void {
    this.doc = doc;
    this.fixtures = fixtures;
    this.wallSet = deriveWalls(doc);
    this.collisionSet = deriveCollision(doc);
  }

  private async fetchJson<T>(url: string, label: string): Promise<T> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(MAP_ASSET_ERRORS.loadFailed(label, res.status, url));
    return (await res.json()) as T;
  }

  /** Fetch + parse + cache the map file. Rejects on transport or parse
   * failure; a second call returns the cached doc. */
  async load(): Promise<MapDoc> {
    if (this.doc) return this.doc;
    const res = await fetch(this.url);
    if (!res.ok) throw new Error(MAP_ASSET_ERRORS.loadFailed("map", res.status, this.url));
    const text = await res.text();
    const doc = JSON.parse(text) as MapDoc;
    this.setDoc(doc);
    return doc;
  }

  /** Fetch + validate an immutable versioned map/fixtures pair and
   * adopt it as the cached repository snapshot. */
  async loadPackage(refs: MapPackageRefs): Promise<MapPackage> {
    const [doc, fixtures] = await Promise.all([
      this.fetchJson<MapDoc>(refs.mapRef, MAP_ASSET_ERRORS.mapUpdateLabel),
      this.fetchJson<LayoutFixtures>(refs.fixturesRef, MAP_ASSET_ERRORS.mapFixturesUpdateLabel),
    ]);
    const profile = doc.schema === "voffice-map/3" || doc.profile === "custom" ? "custom" : "voffice-layout-v4";
    const problems = validateRoomRules(doc, profile);
    if (problems.length) throw new Error(MAP_ASSET_ERRORS.mapUpdateInvalid(problems));
    if (!doc?.size?.w || !doc?.size?.h || !Array.isArray(doc.rooms)) {
      throw new Error(MAP_ASSET_ERRORS.mapUpdateShapeInvalid);
    }
    if (
      !fixtures?.size ||
      fixtures.size.w !== doc.size.w ||
      fixtures.size.h !== doc.size.h ||
      !Array.isArray(fixtures.props) ||
      !Array.isArray(fixtures.seats)
    ) {
      throw new Error(MAP_ASSET_ERRORS.mapUpdateSizeMismatch);
    }
    this.setDoc(doc, fixtures);
    this.rev = { mapId: refs.mapId, mapRev: refs.mapRev };
    return { ...refs, doc, fixtures };
  }

  /** Adopt an already-validated package (boot sequence) as the cached row. */
  apply(doc: MapDoc, fixtures: LayoutFixtures | null = null, rev?: { mapId: string; mapRev: number }): void {
    this.setDoc(doc, fixtures);
    if (rev) this.rev = { ...rev };
  }

  /** The loaded doc, or null before load. */
  get(): MapDoc | null {
    return this.doc;
  }

  fixturesSnapshot(): LayoutFixtures | null {
    return this.fixtures;
  }

  revision(): { mapId: string; mapRev: number } | null {
    return this.rev;
  }

  rooms(): Room[] {
    return this.doc?.rooms ?? [];
  }

  roomById(id: string): Room | null {
    return this.doc?.rooms.find((r) => r.id === id) ?? null;
  }

  /** The derived structural wall set (cached with the doc). */
  walls(): Wall[] {
    if (!this.wallSet) {
      this.wallSet = this.doc ? deriveWalls(this.doc) : [];
    }
    return this.wallSet;
  }

  /** The authoritative collision rect set: walls + furniture SOLIDS. */
  collision(): Wall[] {
    if (!this.collisionSet) {
      this.collisionSet = this.doc ? deriveCollision(this.doc) : [];
    }
    return this.collisionSet;
  }
}
