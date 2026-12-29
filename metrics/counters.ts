import type { ICounterTracker } from '../core/contracts.js';
import type { CounterSnapshot } from '../data/schemas/types.js';

function createEmptyCounterSnapshot(): CounterSnapshot {
  return {
    drawCalls: 0,
    triangles: 0,
    vertices: 0,
    instancesSubmitted: 0,
    instancesVisible: 0,
    pipelineSwitches: 0,
    bindGroupSets: 0,
    commandBuffers: 0,
    computeDispatches: 0,
    bufferUploadBytes: 0,
    readbackBytes: 0,
    chunksLoaded: 0,
    chunksVisible: 0,
  };
}

function zeroSnapshot(target: CounterSnapshot): void {
  target.drawCalls = 0;
  target.triangles = 0;
  target.vertices = 0;
  target.instancesSubmitted = 0;
  target.instancesVisible = 0;
  target.pipelineSwitches = 0;
  target.bindGroupSets = 0;
  target.commandBuffers = 0;
  target.computeDispatches = 0;
  target.bufferUploadBytes = 0;
  target.readbackBytes = 0;
  target.chunksLoaded = 0;
  target.chunksVisible = 0;
}

/**
 * Per-frame counter tracker with zero-allocation reset and rolling windowed averages.
 */
export class CounterTracker implements ICounterTracker {
  private readonly current: CounterSnapshot = createEmptyCounterSnapshot();
  private readonly totals: CounterSnapshot = createEmptyCounterSnapshot();
  private readonly windowSize: number;

  // Ring buffers for windowed averages (preallocated, zero per-frame allocations)
  private readonly winDrawCalls: Float64Array;
  private readonly winTriangles: Float64Array;
  private readonly winInstancesSubmitted: Float64Array;
  private readonly winInstancesVisible: Float64Array;
  private readonly winPipelineSwitches: Float64Array;
  private readonly winBindGroupSets: Float64Array;
  private readonly winUploadBytes: Float64Array;
  private readonly winReadbackBytes: Float64Array;

  private winCount = 0;
  private winIndex = 0;
  private committedFrames = 0;
  private hasActiveFrame = false;

  constructor(windowSize = 60) {
    if (!Number.isInteger(windowSize) || windowSize <= 0) {
      throw new Error(`CounterTracker windowSize must be positive, got ${windowSize}`);
    }
    this.windowSize = windowSize;
    this.winDrawCalls = new Float64Array(windowSize);
    this.winTriangles = new Float64Array(windowSize);
    this.winInstancesSubmitted = new Float64Array(windowSize);
    this.winInstancesVisible = new Float64Array(windowSize);
    this.winPipelineSwitches = new Float64Array(windowSize);
    this.winBindGroupSets = new Float64Array(windowSize);
    this.winUploadBytes = new Float64Array(windowSize);
    this.winReadbackBytes = new Float64Array(windowSize);
  }

  resetAll(): void {
    zeroSnapshot(this.current);
    zeroSnapshot(this.totals);
    this.winCount = 0;
    this.winIndex = 0;
    this.committedFrames = 0;
    this.hasActiveFrame = false;
  }

  beginFrame(): void {
    if (this.hasActiveFrame) {
      this.commitCurrentFrame();
    }
    zeroSnapshot(this.current);
    this.hasActiveFrame = true;
  }

  /**
   * Finalize the active frame into windowed history and cumulative totals.
   * Safe to call explicitly at frame end (before reading averages) or automatically on next `beginFrame()`.
   */
  endFrame(): void {
    if (!this.hasActiveFrame) {
      return;
    }
    this.commitCurrentFrame();
    this.hasActiveFrame = false;
  }

  private commitCurrentFrame(): void {
    const c = this.current;
    this.totals.drawCalls += c.drawCalls;
    this.totals.triangles += c.triangles;
    this.totals.vertices += c.vertices;
    this.totals.instancesSubmitted += c.instancesSubmitted;
    this.totals.instancesVisible += c.instancesVisible;
    this.totals.pipelineSwitches += c.pipelineSwitches;
    this.totals.bindGroupSets += c.bindGroupSets;
    this.totals.commandBuffers += c.commandBuffers;
    this.totals.computeDispatches += c.computeDispatches;
    this.totals.bufferUploadBytes += c.bufferUploadBytes;
    this.totals.readbackBytes += c.readbackBytes;
    this.totals.chunksLoaded = c.chunksLoaded;
    this.totals.chunksVisible = c.chunksVisible;
    this.committedFrames++;

    const idx = this.winIndex;
    this.winDrawCalls[idx] = c.drawCalls;
    this.winTriangles[idx] = c.triangles;
    this.winInstancesSubmitted[idx] = c.instancesSubmitted;
    this.winInstancesVisible[idx] = c.instancesVisible;
    this.winPipelineSwitches[idx] = c.pipelineSwitches;
    this.winBindGroupSets[idx] = c.bindGroupSets;
    this.winUploadBytes[idx] = c.bufferUploadBytes;
    this.winReadbackBytes[idx] = c.readbackBytes;

    this.winIndex = (idx + 1) % this.windowSize;
    if (this.winCount < this.windowSize) {
      this.winCount++;
    }
  }

  recordDraw(triangleCount: number, instanceCount = 1, vertexCount = 0): void {
    this.current.drawCalls += 1;
    this.current.triangles += triangleCount * instanceCount;
    this.current.vertices += vertexCount * instanceCount;
    this.current.instancesSubmitted += instanceCount;
  }

  recordPipelineSwitch(): void {
    this.current.pipelineSwitches += 1;
  }

  recordBindGroupSet(): void {
    this.current.bindGroupSets += 1;
  }

  recordCommandBuffer(): void {
    this.current.commandBuffers += 1;
  }

  recordComputeDispatch(): void {
    this.current.computeDispatches += 1;
  }

  recordBufferUpload(bytes: number): void {
    if (bytes > 0) {
      this.current.bufferUploadBytes += bytes;
    }
  }

  recordReadback(bytes: number): void {
    if (bytes > 0) {
      this.current.readbackBytes += bytes;
    }
  }

  setSceneCounts(
    visibleInstances: number,
    chunksLoaded: number,
    chunksVisible: number,
  ): void {
    this.current.instancesVisible = visibleInstances;
    this.current.chunksLoaded = chunksLoaded;
    this.current.chunksVisible = chunksVisible;
  }

  getSnapshot(): CounterSnapshot {
    return { ...this.current };
  }

  getCumulativeTotals(): CounterSnapshot {
    return { ...this.totals };
  }

  getCommittedFrameCount(): number {
    return this.committedFrames;
  }

  getWindowedAverages(): CounterSnapshot {
    const out = createEmptyCounterSnapshot();
    const n = this.winCount;
    if (n === 0) {
      return out;
    }

    let draws = 0;
    let tris = 0;
    let instSub = 0;
    let instVis = 0;
    let pipes = 0;
    let bgs = 0;
    let uploads = 0;
    let readbacks = 0;

    for (let i = 0; i < n; i++) {
      draws += this.winDrawCalls[i];
      tris += this.winTriangles[i];
      instSub += this.winInstancesSubmitted[i];
      instVis += this.winInstancesVisible[i];
      pipes += this.winPipelineSwitches[i];
      bgs += this.winBindGroupSets[i];
      uploads += this.winUploadBytes[i];
      readbacks += this.winReadbackBytes[i];
    }

    out.drawCalls = draws / n;
    out.triangles = tris / n;
    out.instancesSubmitted = instSub / n;
    out.instancesVisible = instVis / n;
    out.pipelineSwitches = pipes / n;
    out.bindGroupSets = bgs / n;
    out.bufferUploadBytes = uploads / n;
    out.readbackBytes = readbacks / n;
    out.chunksLoaded = this.current.chunksLoaded;
    out.chunksVisible = this.current.chunksVisible;
    return out;
  }
}
