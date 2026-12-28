export class BakeError extends Error {}
export const BAKE_VERSION: number;
export const DELIVERY_CLASSES: string[];
export function bakeAll(opts?: Record<string, unknown>): any;
export function bakeArtifact(opts: Record<string, unknown>): any;
export function validateManifestForTest(manifest: any, family: string, dir: string): any;
export function mergeFamilyManifest(newManifest: any, outputDir: string): any;
export function writeAtomicIfChanged(file: string, data: string | Buffer | Uint8Array): { file: string; written: boolean };
export const __internals: {
  writeAtomicIfChanged(file: string, data: string | Buffer | Uint8Array): { file: string; written: boolean };
  writeRuntimeOutputs(results: any[], deliveryManifest: any, outputDir: string, opts: { write: boolean }): any[];
  writePreviews(previews: Map<string, Buffer>, previewDir: string, opts: { write: boolean }): any[];
  [key: string]: any;
};
