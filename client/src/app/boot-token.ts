import { InjectionToken } from "@angular/core";

/** Outcome of imperative boot; App routes both failure modes to the fallback dialog. */
export type BootResult = { ok: true } | { ok: false; detail: string; stage: string };

/** Preferred provider result; `void` remains accepted for legacy boot providers. */
export type BootProvider = () => Promise<BootResult | void>;

/** Bridge to the imperative Boot + native Canvas2D runtime. */
export const VOFFICE_BOOT = new InjectionToken<BootProvider>("VOFFICE_BOOT");
