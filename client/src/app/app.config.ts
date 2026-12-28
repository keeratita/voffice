import { provideHttpClient } from "@angular/common/http";
import {
  type ApplicationConfig,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
} from "@angular/core";
import { bootVOfficeWithResult } from "../main";
import { VOFFICE_BOOT } from "./boot-token";

/**
 * Angular shell providers. Every signal bridge token is `providedIn: "root"`
 * and its factory returns the exported singleton bound to the imperative
 * runtime; only non-default tokens (such as VOFFICE_BOOT) are listed here.
 */
export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZonelessChangeDetection(),
    provideHttpClient(),
    { provide: VOFFICE_BOOT, useValue: bootVOfficeWithResult },
  ],
};
