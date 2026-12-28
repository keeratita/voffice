import { TestBed } from "@angular/core/testing";
import { describe, expect, it } from "vitest";
import { WorldHostComponent } from "./world-host.component";

describe("WorldHostComponent (Angular Canvas2D mount + avatar tag layer)", () => {
  it("owns #world and exposes the .tags-layer container for scene-appended avatars", async () => {
    await TestBed.configureTestingModule({ imports: [WorldHostComponent] }).compileComponents();
    const fixture = TestBed.createComponent(WorldHostComponent);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const world = root.querySelector("#world") as HTMLElement;
    expect(world.classList.contains("world")).toBe(true);
    const tags = root.querySelector("#world .tags-layer") as HTMLElement;
    expect(tags).toBeTruthy();
    expect(tags.parentElement).toBe(world);
    // OfficeScene appends its own children into #world without Angular
    // owning the game canvas, overview layer, or scene-generated avatar tags.
    const marker = document.createElement("span");
    marker.textContent = "mounted";
    world.appendChild(marker);
    await fixture.whenStable();
    expect(world.lastElementChild).toBe(marker);
    TestBed.resetTestingModule();
  });
});
