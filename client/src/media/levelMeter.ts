// WebAudio level bank for the local mic meter and remote speaking indicators.
// One resumed AudioContext (zero-gain sink so nothing echoes) with a cached
// AnalyserNode per stream key; tolerates missing AudioContext in Node tests.

export const LEVEL_GAIN = 4;

/** Normalised 0..1 level from raw time-domain float samples (RMS × 4 lift). */
export function normalizedRms(samples: ArrayLike<number>): number {
  const n = samples.length;
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = samples[i] ?? 0;
    sum += v * v;
  }
  const rms = Math.sqrt(sum / n);
  if (!Number.isFinite(rms)) return 0;
  return Math.max(0, Math.min(1, rms * LEVEL_GAIN));
}

interface MeterEntry {
  stream: unknown;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  buf: Float32Array<ArrayBuffer>;
}

export class AudioLevelBank {
  private ctx: AudioContext | null = null;
  private sink: GainNode | null = null;
  private entries = new Map<string, MeterEntry>();
  private lastResumeAttemptMs = 0;

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    try {
      const Ctx = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
      if (!Ctx) return null;
      const ctx = new Ctx();
      void ctx.resume();
      const sink = ctx.createGain();
      sink.gain.value = 0;
      sink.connect(ctx.destination);
      this.ctx = ctx;
      this.sink = sink;
      return ctx;
    } catch {
      return null;
    }
  }

  level(key: string, stream: unknown, enabled = true): number {
    if (!stream || !enabled) return 0;
    try {
      const ctx = this.ensureContext();
      if (!ctx || !this.sink) return 0;
      if (ctx.state === "suspended") {
        const now = Date.now();
        if (now - this.lastResumeAttemptMs >= 1_000) {
          this.lastResumeAttemptMs = now;
          void ctx.resume();
        }
        return 0;
      }
      let entry = this.entries.get(key);
      if (entry && entry.stream !== stream) {
        this.forget(key);
        entry = undefined;
      }
      if (!entry) {
        const source = ctx.createMediaStreamSource(stream as MediaStream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        analyser.connect(this.sink);
        entry = {
          stream,
          source,
          analyser,
          buf: new Float32Array(analyser.fftSize),
        };
        this.entries.set(key, entry);
      }
      entry.analyser.getFloatTimeDomainData(entry.buf);
      return normalizedRms(entry.buf);
    } catch {
      return 0;
    }
  }

  forget(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    try {
      entry.source.disconnect();
    } catch {
      // already detached
    }
    try {
      entry.analyser.disconnect();
    } catch {
      // already detached
    }
    this.entries.delete(key);
  }

  close(): void {
    for (const key of [...this.entries.keys()]) this.forget(key);
    try {
      void this.ctx?.close();
    } catch {
      // already closed
    }
    this.ctx = null;
    this.sink = null;
  }
}
