export interface CpuTimingSnapshot {
  mainThreadWorkMs: number;
  sceneBuildMs: number;
  dataGenMs: number;
  workerMs: number;
  commandEncodeMs: number;
  submitCallMs: number;
  encodeAndSubmitMs: number;
  longTaskCount: number;
  longTaskTotalMs: number;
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
  private commandEncodeStartMs = 0;
  private submitStartMs = 0;

  private lastMainMs = 0;
  private lastEncodeMs = 0;
  private lastCommandEncodeMs = 0;
  private lastSubmitCallMs = 0;
  private sceneBuildMs = 0;
  private dataGenMs = 0;
  private workerMs = 0;
  private longTaskCount = 0;
  private longTaskTotalMs = 0;
  private longTaskObserver: PerformanceObserver | null = null;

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
    this.commandEncodeStartMs = 0;
    this.submitStartMs = 0;
    this.lastMainMs = 0;
    this.lastEncodeMs = 0;
    this.lastCommandEncodeMs = 0;
    this.lastSubmitCallMs = 0;
    this.sceneBuildMs = 0;
    this.dataGenMs = 0;
    this.workerMs = 0;
    this.longTaskCount = 0;
    this.longTaskTotalMs = 0;
  }

  startLongTaskObserver(): void {
    if (this.longTaskObserver || typeof PerformanceObserver === 'undefined') return;
    try {
      const supported = (
        PerformanceObserver as unknown as { supportedEntryTypes?: readonly string[] }
      ).supportedEntryTypes;
      if (Array.isArray(supported) && !supported.includes('longtask')) return;
      this.longTaskObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          this.longTaskCount++;
          this.longTaskTotalMs += entry.duration;
        }
      });
      this.longTaskObserver.observe({ entryTypes: ['longtask'] });
    } catch {
      this.longTaskObserver = null;
    }
  }

  stopLongTaskObserver(): void {
    if (this.longTaskObserver) {
      try {
        this.longTaskObserver.disconnect();
      } catch {
        // ignore
      }
      this.longTaskObserver = null;
    }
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

  beginCommandEncode(): void {
    this.commandEncodeStartMs = performance.now();
  }

  endCommandEncode(): number {
    const elapsed = Math.max(0, performance.now() - this.commandEncodeStartMs);
    this.lastCommandEncodeMs = elapsed;
    return elapsed;
  }

  beginSubmitCall(): void {
    this.submitStartMs = performance.now();
  }

  endSubmitCall(): number {
    const elapsed = Math.max(0, performance.now() - this.submitStartMs);
    this.lastSubmitCallMs = elapsed;
    this.lastEncodeMs = elapsed;
    return elapsed;
  }

  beginEncodeAndSubmit(): void {
    this.beginSubmitCall();
  }

  endEncodeAndSubmit(): number {
    return this.endSubmitCall();
  }

  getLastCommandEncodeMs(): number {
    return this.lastCommandEncodeMs;
  }

  getLastSubmitCallMs(): number {
    return this.lastSubmitCallMs;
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
      commandEncodeMs: this.lastCommandEncodeMs,
      submitCallMs: this.lastSubmitCallMs,
      encodeAndSubmitMs: this.lastEncodeMs,
      longTaskCount: this.longTaskCount,
      longTaskTotalMs: this.longTaskTotalMs,
      windowAvgMainMs: this.getWindowAvgMainMs(),
    };
  }
}
