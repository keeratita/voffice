import { Component, inject } from "@angular/core";
import { TOAST_BRIDGE } from "../toast-bridge";

/** Angular standalone toast queue host. */
@Component({
  selector: "app-toasts",
  templateUrl: "./toasts.component.html",
})
export class ToastsComponent {
  readonly bridge = inject(TOAST_BRIDGE);
}
