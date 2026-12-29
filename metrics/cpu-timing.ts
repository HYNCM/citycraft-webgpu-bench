export interface CpuTimingSnapshot {
  mainThreadWorkMs: number;
  sceneBuildMs: number;
  dataGenMs: number;
  workerMs: number;
  encodeAndSubmitMs: number;
  windowAvgMainMs: number;
}

/**
 * Tracks main-thread CPU work, scene build, data generation, and worker timings
 * with zero per-frame allocations in the hot path.
 */
export class CpuTimer {
  private readonly windowSamples: Float64Array;
  private windowCount = 0;
  private windowIndex = 0;
  private windowSum = 0;

  private mainStartMs = 0;
  private encodeStartMs = 0;

  private lastMainMs = 0;
  private lastEncodeMs = 0;
  private sceneBuildMs = 0;
  private dataGenMs = 0;
  private workerMs = 0;

  constructor(windowSize = 60) {
    if (!Number.isInteger(windowSize) || windowSize <= 0) {
      throw new Error(`CpuTimer windowSize must be positive, got ${windowSize}`);
    }
    this.windowSamples = new Float64Array(windowSize);
  }

  reset(): void {
    this.windowCount = 0;
    this.windowIndex = 0;
    this.windowSum = 0;
    this.mainStartMs = 0;
    this.encodeStartMs = 0;
    this.lastMainMs = 0;
    this.lastEncodeMs = 0;
    this.sceneBuildMs = 0;
    this.dataGenMs = 0;
    this.workerMs = 0;
  }

  beginMainFrame(): void {
    this.mainStartMs = performance.now();
  }

  endMainFrame(): number {
    const elapsed = Math.max(0, performance.now() - this.mainStartMs);
    this.recordMainFrameMs(elapsed);
    return elapsed;
  }

  recordMainFrameMs(ms: number): void {
    const safe = Number.isFinite(ms) && ms >= 0 ? ms : 0;
    this.lastMainMs = safe;

    const cap = this.windowSamples.length;
    if (this.windowCount === cap) {
      this.windowSum -= this.windowSamples[this.windowIndex];
    } else {
      this.windowCount++;
    }
    this.windowSamples[this.windowIndex] = safe;
    this.windowSum += safe;
    this.windowIndex = (this.windowIndex + 1) % cap;
  }

  beginEncodeAndSubmit(): void {
    this.encodeStartMs = performance.now();
  }

  endEncodeAndSubmit(): number {
    const elapsed = Math.max(0, performance.now() - this.encodeStartMs);
    this.lastEncodeMs = elapsed;
    return elapsed;
  }

  recordSceneBuildMs(ms: number): void {
    if (Number.isFinite(ms) && ms >= 0) {
      this.sceneBuildMs = ms;
    }
  }

  recordDataGenMs(ms: number): void {
    if (Number.isFinite(ms) && ms >= 0) {
      this.dataGenMs = ms;
    }
  }

  recordWorkerMs(ms: number): void {
    if (Number.isFinite(ms) && ms >= 0) {
      this.workerMs = ms;
    }
  }

  getLastMainMs(): number {
    return this.lastMainMs;
  }

  getWindowAvgMainMs(): number {
    return this.windowCount > 0 ? this.windowSum / this.windowCount : 0;
  }

  getSnapshot(): CpuTimingSnapshot {
    return {
      mainThreadWorkMs: this.lastMainMs,
      sceneBuildMs: this.sceneBuildMs,
      dataGenMs: this.dataGenMs,
      workerMs: this.workerMs,
      encodeAndSubmitMs: this.lastEncodeMs,
      windowAvgMainMs: this.getWindowAvgMainMs(),
    };
  }
}
