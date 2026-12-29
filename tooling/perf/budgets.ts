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

// Locked budgets for the 30–40 CCU walk/talk/share-signalling probe
// (tooling/perf/soak40.ts). The server tick histogram buckets are the same
// microseconds scale as the 100-CCU soak; egress is the measured worst case
// for 40 pose-batch-capable walkers clustered in one Region plus ~30%
// headroom. A regression to per-mover full presence exceeds this budget.
export interface Soak40Budgets {
  clients: number;
  maxTickP95Us: number;
  maxTickP99Us: number;
  minTicksPerSecond: number;
  maxRssMb: number;
  maxRssGrowthMb: number;
  maxEgressBytesPerSecond: number;
  maxMovesRejected: number;
  maxRateLimited: number;
  maxErrorFrames: number;
  maxOutboxFramesDropped: number;
  maxOutboxResyncs: number;
  maxWsWriteErrors: number;
  maxWsInflateErrorsIn: number;
  maxWsReplaced: number;
}

export const SOAK40_BUDGETS: Soak40Budgets = {
  clients: 40,
  maxTickP95Us: 2000,
  maxTickP99Us: 5000,
  minTicksPerSecond: 10,
  maxRssMb: 180,
  maxRssGrowthMb: 20,
  maxEgressBytesPerSecond: 1_750_000,
  maxMovesRejected: 0,
  maxRateLimited: 0,
  maxErrorFrames: 0,
  maxOutboxFramesDropped: 0,
  maxOutboxResyncs: 0,
  maxWsWriteErrors: 0,
  maxWsInflateErrorsIn: 0,
  maxWsReplaced: 0,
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
