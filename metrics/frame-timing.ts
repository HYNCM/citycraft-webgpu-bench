import type { FrameStats, RawFrameSample } from '../data/schemas/types.js';

export const LONG_FRAME_THRESHOLD_MS = 33.3;
export const DEFAULT_SAMPLE_CAPACITY = 131072; // ~1 MB Float64Array, >36 min at 60 FPS
const MAX_RAW_SAMPLES = 2000;

export interface ExtendedFrameStats extends FrameStats {
  worst1PercentFps: number;
  validSampleCount: number;
  droppedSampleCount: number;
  cpuEncodeP95Ms: number;
  cpuSubmitP95Ms: number;
}

export interface RecordFrameExtra {
  frameId?: number;
  timestampMs?: number;
  cpuCommandEncodeMs?: number | null;
  cpuSubmitCallMs?: number | null;
  isValid?: boolean;
  invalidReason?: string;
}

function clampQuantileIndex(sortedLength: number, quantile: number): number {
  if (sortedLength <= 1) {
    return 0;
  }
  const idx = Math.ceil(quantile * sortedLength) - 1;
  return Math.max(0, Math.min(sortedLength - 1, idx));
}

function sortSliceInto(
  source: Float64Array,
  count: number,
  scratch: Float64Array,
): number {
  if (count <= 0) {
    return 0;
  }
  scratch.set(source.subarray(0, count));
  scratch.subarray(0, count).sort();
  return count;
}

/**
 * Preallocated TypedArray store for frame, CPU, and GPU timing samples.
 * Avoids per-frame allocations in the hot recording path.
 */
export class FrameTimingStore {
  readonly capacity: number;
  private readonly frameSamples: Float64Array;
  private readonly cpuSamples: Float64Array;
  private readonly encodeSamples: Float64Array;
  private readonly submitSamples: Float64Array;
  private readonly gpuSamples: Float64Array;
  private readonly scratchSort: Float64Array;
  private readonly rawSamples: RawFrameSample[] = [];

  private count = 0;
  private validCount = 0;
  private droppedCount = 0;
  private writeIndex = 0;
  private gpuCount = 0;
  private gpuWriteIndex = 0;
  private longFrameCount = 0;
  private gpuTimingAvailable = false;

  constructor(capacity = DEFAULT_SAMPLE_CAPACITY) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new Error(`FrameTimingStore capacity must be a positive integer, got ${capacity}`);
    }
    this.capacity = capacity;
    this.frameSamples = new Float64Array(capacity);
    this.cpuSamples = new Float64Array(capacity);
    this.encodeSamples = new Float64Array(capacity);
    this.submitSamples = new Float64Array(capacity);
    this.gpuSamples = new Float64Array(capacity);
    this.scratchSort = new Float64Array(capacity);
  }

  reset(): void {
    this.count = 0;
    this.validCount = 0;
    this.droppedCount = 0;
    this.writeIndex = 0;
    this.gpuCount = 0;
    this.gpuWriteIndex = 0;
    this.longFrameCount = 0;
    this.gpuTimingAvailable = false;
    this.rawSamples.length = 0;
  }

  setGpuTimingAvailable(available: boolean): void {
    this.gpuTimingAvailable = available;
  }

  getRawSamples(): readonly RawFrameSample[] {
    return this.rawSamples;
  }

  /**
   * Record a single frame's timing metrics. Zero TypedArray allocations.
   */
  record(
    frameTimeMs: number,
    cpuMainMs: number,
    gpuFrameMs: number | null,
    extra: RecordFrameExtra = {},
  ): void {
    const safeFrameMs = Number.isFinite(frameTimeMs) && frameTimeMs >= 0 ? frameTimeMs : 0;
    const safeCpuMs = Number.isFinite(cpuMainMs) && cpuMainMs >= 0 ? cpuMainMs : 0;
    const safeEncodeMs =
      extra.cpuCommandEncodeMs !== undefined &&
      extra.cpuCommandEncodeMs !== null &&
      Number.isFinite(extra.cpuCommandEncodeMs)
        ? Math.max(0, extra.cpuCommandEncodeMs)
        : 0;
    const safeSubmitMs =
      extra.cpuSubmitCallMs !== undefined &&
      extra.cpuSubmitCallMs !== null &&
      Number.isFinite(extra.cpuSubmitCallMs)
        ? Math.max(0, extra.cpuSubmitCallMs)
        : 0;

    const autoInvalid = safeFrameMs > 250;
    const isValid = extra.isValid ?? !autoInvalid;
    const invalidReason =
      extra.invalidReason ?? (autoInvalid ? 'background-throttled-or-stall' : undefined);

    if (this.rawSamples.length < MAX_RAW_SAMPLES) {
      this.rawSamples.push({
        frameId: extra.frameId ?? this.validCount + this.droppedCount,
        timestampMs: extra.timestampMs ?? 0,
        frameIntervalMs: safeFrameMs,
        cpuMainWorkMs: safeCpuMs,
        cpuCommandEncodeMs: extra.cpuCommandEncodeMs ?? null,
        cpuSubmitCallMs: extra.cpuSubmitCallMs ?? null,
        gpuPassDurationMs: gpuFrameMs,
        isValid,
        ...(invalidReason ? { invalidReason } : {}),
      });
    }

    if (!isValid) {
      this.droppedCount++;
      return;
    }

    this.validCount++;
    if (this.count === this.capacity) {
      // Ring overwrite: subtract evicted sample's long-frame contribution
      if (this.frameSamples[this.writeIndex] > LONG_FRAME_THRESHOLD_MS) {
        this.longFrameCount = Math.max(0, this.longFrameCount - 1);
      }
    } else {
      this.count++;
    }

    this.frameSamples[this.writeIndex] = safeFrameMs;
    this.cpuSamples[this.writeIndex] = safeCpuMs;
    this.encodeSamples[this.writeIndex] = safeEncodeMs;
    this.submitSamples[this.writeIndex] = safeSubmitMs;
    if (safeFrameMs > LONG_FRAME_THRESHOLD_MS) {
      this.longFrameCount++;
    }
    this.writeIndex = (this.writeIndex + 1) % this.capacity;

    if (gpuFrameMs !== null && Number.isFinite(gpuFrameMs) && gpuFrameMs >= 0) {
      this.gpuTimingAvailable = true;
      this.gpuSamples[this.gpuWriteIndex] = gpuFrameMs;
      this.gpuWriteIndex = (this.gpuWriteIndex + 1) % this.capacity;
      if (this.gpuCount < this.capacity) {
        this.gpuCount++;
      }
    }
  }

  getSampleCount(): number {
    return this.count;
  }

  getLatestFrameTimeMs(): number {
    if (this.count === 0) {
      return 0;
    }
    const lastIdx = (this.writeIndex - 1 + this.capacity) % this.capacity;
    return this.frameSamples[lastIdx];
  }

  /**
   * Compute full FrameStats + worst1PercentFps over all stored samples.
   */
  computeStats(): ExtendedFrameStats {
    const n = this.count;
    if (n === 0) {
      return {
        sampleCount: 0,
        fpsAvg: 0,
        frameTimeAvgMs: 0,
        frameTimeStdDevMs: 0,
        frameTimeP50Ms: 0,
        frameTimeP95Ms: 0,
        frameTimeP99Ms: 0,
        frameTimeMinMs: 0,
        frameTimeMaxMs: 0,
        worst1PercentAvgMs: 0,
        worst1PercentFps: 0,
        longFrameCount: 0,
        cpuMainAvgMs: 0,
        cpuMainP95Ms: 0,
        cpuEncodeP95Ms: 0,
        cpuSubmitP95Ms: 0,
        validSampleCount: this.validCount,
        droppedSampleCount: this.droppedCount,
        gpuFrameAvgMs: null,
        gpuFrameP95Ms: null,
        gpuTimingAvailable: this.gpuTimingAvailable,
      };
    }

    let frameSum = 0;
    let cpuSum = 0;
    for (let i = 0; i < n; i++) {
      frameSum += this.frameSamples[i];
      cpuSum += this.cpuSamples[i];
    }
    const frameAvg = frameSum / n;
    const cpuAvg = cpuSum / n;

    let sqDiffSum = 0;
    for (let i = 0; i < n; i++) {
      const diff = this.frameSamples[i] - frameAvg;
      sqDiffSum += diff * diff;
    }
    const stdDev = Math.sqrt(sqDiffSum / n);

    sortSliceInto(this.frameSamples, n, this.scratchSort);
    const p50 = this.scratchSort[clampQuantileIndex(n, 0.5)];
    const p95 = this.scratchSort[clampQuantileIndex(n, 0.95)];
    const p99 = this.scratchSort[clampQuantileIndex(n, 0.99)];
    const minMs = this.scratchSort[0];
    const maxMs = this.scratchSort[n - 1];

    const worstCount = Math.max(1, Math.ceil(n * 0.01));
    let worstSum = 0;
    for (let i = n - worstCount; i < n; i++) {
      worstSum += this.scratchSort[i];
    }
    const worst1PercentAvgMs = worstSum / worstCount;
    const worst1PercentFps = worst1PercentAvgMs > 0 ? 1000 / worst1PercentAvgMs : 0;

    sortSliceInto(this.cpuSamples, n, this.scratchSort);
    const cpuMainP95Ms = this.scratchSort[clampQuantileIndex(n, 0.95)];

    sortSliceInto(this.encodeSamples, n, this.scratchSort);
    const cpuEncodeP95Ms = this.scratchSort[clampQuantileIndex(n, 0.95)];

    sortSliceInto(this.submitSamples, n, this.scratchSort);
    const cpuSubmitP95Ms = this.scratchSort[clampQuantileIndex(n, 0.95)];

    let gpuFrameAvgMs: number | null = null;
    let gpuFrameP95Ms: number | null = null;
    if (this.gpuTimingAvailable && this.gpuCount > 0) {
      let gpuSum = 0;
      for (let i = 0; i < this.gpuCount; i++) {
        gpuSum += this.gpuSamples[i];
      }
      gpuFrameAvgMs = gpuSum / this.gpuCount;
      sortSliceInto(this.gpuSamples, this.gpuCount, this.scratchSort);
      gpuFrameP95Ms = this.scratchSort[clampQuantileIndex(this.gpuCount, 0.95)];
    }

    return {
      sampleCount: n,
      fpsAvg: frameAvg > 0 ? 1000 / frameAvg : 0,
      frameTimeAvgMs: frameAvg,
      frameTimeStdDevMs: stdDev,
      frameTimeP50Ms: p50,
      frameTimeP95Ms: p95,
      frameTimeP99Ms: p99,
      frameTimeMinMs: minMs,
      frameTimeMaxMs: maxMs,
      worst1PercentAvgMs,
      worst1PercentFps,
      longFrameCount: this.longFrameCount,
      cpuMainAvgMs: cpuAvg,
      cpuMainP95Ms,
      cpuEncodeP95Ms,
      cpuSubmitP95Ms,
      validSampleCount: this.validCount,
      droppedSampleCount: this.droppedCount,
      gpuFrameAvgMs,
      gpuFrameP95Ms,
      gpuTimingAvailable: this.gpuTimingAvailable,
    };
  }
}
