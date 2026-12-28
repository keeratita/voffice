import { Component } from "@angular/core";

/**
 * Angular world host: owns the `#world` Canvas2D mount point and the
 * `.tags-layer` container into which OfficeScene appends the live avatar tags
 * and connect rings. OfficeScene mounts its canvas + overview layer as children
 * of `#world` and keeps per-frame projection/positioning imperative.
 */
@Component({
  selector: "app-world-host",
  templateUrl: "./world-host.component.html",
})
export class WorldHostComponent {}
