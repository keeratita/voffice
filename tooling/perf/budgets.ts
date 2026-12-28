// Client performance and bundle budgets. Byte budgets use binary KiB only in
// names where explicit; values are decimal bytes. Any raise requires a
// reviewed amendment.

export interface Client100Budgets {
  /** Minimum average rAF FPS measured over the steady-state sample. */
  minAverageFps: number;
  /** scene.update() p95 in milliseconds. */
  maxUpdateP95Ms: number;
  /** Steady-state JS heap growth, bytes per minute (positive slope). */
  maxHeapSlopeBytesPerMinute: number;
  /** Hot-path world allocations must not grow after warmup. */
  maxSteadyAllocations: number;
  avatars: number;
  /** Minimum frames in the steady-state sample. */
  minFrames: number;
}

export const CLIENT100_BUDGETS: Client100Budgets = {
  avatars: 100,
  minFrames: 180,
  minAverageFps: 55,
  maxUpdateP95Ms: 8,
  maxHeapSlopeBytesPerMinute: 2_000_000,
  maxSteadyAllocations: 0,
};

export interface BundleBudgets {
  /** Raw production Angular initial JS+CSS+HTML bytes (matches angular.json warning). */
  maxInitialRawBytes: number;
  /** Gzip production JS bundle bytes. */
  maxJsGzipBytes: number;
  /** Gzip production CSS bytes. */
  maxCssGzipBytes: number;
  /** Gzip production index.html bytes. */
  maxHtmlGzipBytes: number;
  /** Raw baked image payload bytes (from the baked delivery manifest). */
  maxBakedImageBytes: number;
  /** Raw baked metadata JSON bytes (counted separately from shipped images). */
  maxBakedMetaBytes: number;
}

export const BUNDLE_BUDGETS: BundleBudgets = {
  maxInitialRawBytes: 2.3 * 1024 * 1024,
  maxJsGzipBytes: 450 * 1024,
  maxCssGzipBytes: 32 * 1024,
  maxHtmlGzipBytes: 4 * 1024,
  maxBakedImageBytes: 210 * 1024,
  maxBakedMetaBytes: 180 * 1024,
};
