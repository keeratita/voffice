export class WorldMasterError extends Error {}
export const MANIFEST_PATH: string;
export const RECIPES_DIR: string;
export const WORLD_DIR: string;
export function checkWorldMasters(opts?: { manifestPath?: string; recipesDir?: string; worldDir?: string }): {
  manifest: any;
  tokens: Record<string, unknown>;
  records: any[];
  failures: string[];
};
export function writeWorldMasters(opts?: { manifestPath?: string; recipesDir?: string }): {
  manifest: any;
  written: number;
};
export function exportCurrentMasters(opts?: { manifestPath?: string; recipesDir?: string }): { exported: number };
export function applyRemap(
  mappingArg: string,
  opts?: { manifestPath?: string; recipesDir?: string; write?: boolean }
): { remapped: number; updates: Array<{ output: string; changed: string[] }> };
export function runCli(
  argv: string[],
  io?: { log?: (line: string) => void; error?: (line: string) => void },
  paths?: { manifestPath?: string; recipesDir?: string }
): number;
export function encodeRecipe(meta: Record<string, unknown>, grid: any): any;
export function decodeRecipe(recipe: any): any;
