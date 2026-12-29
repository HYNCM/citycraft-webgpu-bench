import type {
  CounterSnapshot,
  ErrorCounts,
  MemorySnapshot,
  PhaseTiming,
  RawFrameSample,
} from '../data/schemas/types.js';
import { type ExtendedFrameStats, FrameTimingStore } from './frame-timing.js';

export type SamplerPhase = 'idle' | 'warmup' | 'sampling' | 'completed' | 'stopped';

export interface SamplerConfig {
  warmupSeconds: number;
  durationSeconds: number;
  repeats: number;
  checkpointIntervalSeconds?: number;
  sampleCapacity?: number;
}

export interface SoakCheckpoint {
  repeatIndex: number;
  minuteIndex: number;
  elapsedSeconds: number;
  frameStats: ExtendedFrameStats;
  estimatedGpuBytes: number;
  cpuTypedArrayBytes: number;
  jsHeapUsedBytes: number | null;
  activeBufferCount: number;
  activeTextureCount: number;
  errors: ErrorCounts;
}

export interface RepeatSampleResult {
  repeatIndex: number;
  durationSeconds: number;
  phaseTiming?: PhaseTiming;
  frameStats: ExtendedFrameStats;
  rawFrameSamples?: readonly RawFrameSample[];
  peakEstimatedGpuBytes: number;
  finalMemory: MemorySnapshot;
  totalBufferUploadBytes: number;
  bufferUploadBytesPerSecond: number;
  avgDrawCalls: number;
  avgTriangles: number;
  errors: ErrorCounts;
  checkpoints: readonly SoakCheckpoint[];
}

export interface SamplerFrameInput {
  nowMs: number;
  frameId?: number;
  frameTimeMs: number;
  cpuMainMs: number;
  cpuCommandEncodeMs?: number | null;
  cpuSubmitCallMs?: number | null;
  gpuFrameMs: number | null;
  isValid?: boolean;
  invalidReason?: string;
  pausedDurationMs?: number;
  counters: CounterSnapshot;
  memory: MemorySnapshot;
  errors: ErrorCounts;
}

function cloneMemorySnapshot(m: MemorySnapshot): MemorySnapshot {
  return { ...m };
}

function cloneErrorCounts(e: ErrorCounts): ErrorCounts {
  return { ...e };
}

const EMPTY_MEMORY: MemorySnapshot = {
  estimatedGpuBytes: 0,
  gpuBufferBytes: 0,
  gpuTextureBytes: 0,
  cpuTypedArrayBytes: 0,
  jsHeapUsedBytes: null,
  activeBufferCount: 0,
  activeTextureCount: 0,
  resourcesCreated: 0,
  resourcesDestroyed: 0,
  budgetLevel: 'ok',
};

const EMPTY_ERRORS: ErrorCounts = {
  deviceLost: 0,
  validationErrors: 0,
  shaderErrors: 0,
  allocationErrors: 0,
};

/**
 * Warmup -> Sampling -> Repeat state machine with 1-minute rolling checkpoints
 * for 30-minute soak tests.
 */
export class BenchmarkSampler {
  private readonly config: Required<SamplerConfig>;
  private readonly repeatStore: FrameTimingStore;
  private readonly checkpointStore: FrameTimingStore;

  private phase: SamplerPhase = 'idle';
  private currentRepeat = 0;
  private phaseStartMs = 0;
  private lastFrameNowMs = 0;
  private lastCheckpointMs = 0;
  private checkpointMinuteIndex = 0;
  private repeatPausedMs = 0;
  private repeatExcludedMs = 0;

  private repeatUploadBytes = 0;
  private repeatDrawCalls = 0;
  private repeatTriangles = 0;
  private repeatFrameCount = 0;
  private peakGpuBytes = 0;
  private lastMemory: MemorySnapshot = cloneMemorySnapshot(EMPTY_MEMORY);
  private lastErrors: ErrorCounts = cloneErrorCounts(EMPTY_ERRORS);

  private currentCheckpoints: SoakCheckpoint[] = [];
  private readonly completedRepeats: RepeatSampleResult[] = [];

  constructor(config: SamplerConfig) {
    this.config = {
      warmupSeconds: Math.max(0, config.warmupSeconds),
      durationSeconds: Math.max(0.001, config.durationSeconds),
      repeats: Math.max(1, Math.floor(config.repeats)),
      checkpointIntervalSeconds: config.checkpointIntervalSeconds ?? 60,
      sampleCapacity: config.sampleCapacity ?? 131072,
    };
    this.repeatStore = new FrameTimingStore(this.config.sampleCapacity);
    this.checkpointStore = new FrameTimingStore(Math.min(this.config.sampleCapacity, 16384));
  }

  start(nowMs: number): void {
    this.completedRepeats.length = 0;
    this.currentRepeat = 0;
    this.startRepeat(nowMs);
  }

  stop(): void {
    if (this.phase === 'completed' || this.phase === 'idle') {
      return;
    }
    if (this.phase === 'sampling' && (this.repeatStore.getSampleCount() > 0 || this.repeatStore.getRawSamples().length > 0)) {
      const endMs = this.lastFrameNowMs > this.phaseStartMs ? this.lastFrameNowMs : this.phaseStartMs;
      const actualSeconds = Math.max(0.001, (endMs - this.phaseStartMs) / 1000);
      this.finalizeCurrentRepeat(actualSeconds, endMs);
    }
    this.phase = 'stopped';
  }

  private startRepeat(nowMs: number): void {
    this.repeatStore.reset();
    this.checkpointStore.reset();
    this.currentCheckpoints = [];
    this.checkpointMinuteIndex = 0;
    this.repeatUploadBytes = 0;
    this.repeatDrawCalls = 0;
    this.repeatTriangles = 0;
    this.repeatFrameCount = 0;
    this.peakGpuBytes = 0;
    this.repeatPausedMs = 0;
    this.repeatExcludedMs = 0;
    this.phaseStartMs = nowMs;
    this.lastFrameNowMs = nowMs;
    this.lastCheckpointMs = nowMs;

    if (this.config.warmupSeconds > 0) {
      this.phase = 'warmup';
    } else {
      this.phase = 'sampling';
    }
  }

  getPhase(): SamplerPhase {
    return this.phase;
  }

  getCurrentRepeatIndex(): number {
    return this.currentRepeat;
  }

  getCompletedRepeats(): readonly RepeatSampleResult[] {
    return this.completedRepeats;
  }

  getLiveStats(): ExtendedFrameStats {
    return this.repeatStore.computeStats();
  }

  /**
   * Advance the state machine with one frame's measurements.
   * Zero per-frame allocations during steady-state warmup/sampling.
   */
  recordFrame(input: SamplerFrameInput): SamplerPhase {
    if (this.phase === 'idle' || this.phase === 'completed' || this.phase === 'stopped') {
      return this.phase;
    }

    this.lastFrameNowMs = input.nowMs;
    const elapsedSec = (input.nowMs - this.phaseStartMs) / 1000;

    if (this.phase === 'warmup') {
      if (elapsedSec >= this.config.warmupSeconds) {
        this.phase = 'sampling';
        this.phaseStartMs = input.nowMs;
        this.lastCheckpointMs = input.nowMs;
        this.repeatStore.reset();
        this.checkpointStore.reset();
      } else {
        return this.phase;
      }
    }

    if (typeof input.pausedDurationMs === 'number' && Number.isFinite(input.pausedDurationMs)) {
      this.repeatPausedMs = Math.max(this.repeatPausedMs, input.pausedDurationMs);
    }

    // Sampling phase
    this.repeatStore.record(input.frameTimeMs, input.cpuMainMs, input.gpuFrameMs, {
      frameId: input.frameId,
      timestampMs: input.nowMs,
      cpuCommandEncodeMs: input.cpuCommandEncodeMs ?? null,
      cpuSubmitCallMs: input.cpuSubmitCallMs ?? null,
      isValid: input.isValid,
      invalidReason: input.invalidReason,
    });
    this.checkpointStore.record(input.frameTimeMs, input.cpuMainMs, input.gpuFrameMs, {
      frameId: input.frameId,
      timestampMs: input.nowMs,
      isValid: input.isValid,
      invalidReason: input.invalidReason,
    });
    if (input.isValid === false || (input.isValid === undefined && input.frameTimeMs > 250)) {
      this.repeatExcludedMs += Math.max(0, input.frameTimeMs);
    }

    this.repeatUploadBytes += input.counters.bufferUploadBytes;
    this.repeatDrawCalls += input.counters.drawCalls;
    this.repeatTriangles += input.counters.triangles;
    this.repeatFrameCount++;

    if (input.memory.estimatedGpuBytes > this.peakGpuBytes) {
      this.peakGpuBytes = input.memory.estimatedGpuBytes;
    }
    this.lastMemory = input.memory;
    this.lastErrors = input.errors;

    const sinceCheckpointSec = (input.nowMs - this.lastCheckpointMs) / 1000;
    if (
      this.config.checkpointIntervalSeconds > 0 &&
      sinceCheckpointSec >= this.config.checkpointIntervalSeconds
    ) {
      this.checkpointMinuteIndex++;
      this.currentCheckpoints.push({
        repeatIndex: this.currentRepeat,
        minuteIndex: this.checkpointMinuteIndex,
        elapsedSeconds: (input.nowMs - this.phaseStartMs) / 1000,
        frameStats: this.checkpointStore.computeStats(),
        estimatedGpuBytes: input.memory.estimatedGpuBytes,
        cpuTypedArrayBytes: input.memory.cpuTypedArrayBytes,
        jsHeapUsedBytes: input.memory.jsHeapUsedBytes,
        activeBufferCount: input.memory.activeBufferCount,
        activeTextureCount: input.memory.activeTextureCount,
        errors: cloneErrorCounts(input.errors),
      });
      this.checkpointStore.reset();
      this.lastCheckpointMs = input.nowMs;
    }

    const samplingElapsedSec = (input.nowMs - this.phaseStartMs) / 1000;
    if (samplingElapsedSec >= this.config.durationSeconds) {
      this.finalizeCurrentRepeat(samplingElapsedSec, input.nowMs);
      this.currentRepeat++;
      if (this.currentRepeat >= this.config.repeats) {
        this.phase = 'completed';
      } else {
        this.startRepeat(input.nowMs);
      }
    }

    return this.phase;
  }

  private finalizeCurrentRepeat(actualDurationSeconds: number, endedAtMs: number): void {
    const safeDuration = Math.max(0.001, actualDurationSeconds);
    const frameCount = Math.max(1, this.repeatFrameCount);
    const frameStats = this.repeatStore.computeStats();
    const actualDurationMs = safeDuration * 1000;
    const phaseTiming: PhaseTiming = {
      startedAtMs: this.phaseStartMs,
      endedAtMs,
      configuredDurationMs: this.config.durationSeconds * 1000,
      actualDurationMs,
      activeSamplingDurationMs: Math.max(0, actualDurationMs - this.repeatExcludedMs),
      pausedDurationMs: this.repeatPausedMs,
      excludedDurationMs: this.repeatExcludedMs,
      sampleCount: frameStats.validSampleCount + frameStats.droppedSampleCount,
      validSampleCount: frameStats.validSampleCount,
      droppedSampleCount: frameStats.droppedSampleCount,
    };

    this.completedRepeats.push({
      repeatIndex: this.currentRepeat,
      durationSeconds: safeDuration,
      phaseTiming,
      frameStats,
      rawFrameSamples: this.repeatStore.getRawSamples().slice(),
      peakEstimatedGpuBytes: this.peakGpuBytes,
      finalMemory: cloneMemorySnapshot(this.lastMemory),
      totalBufferUploadBytes: this.repeatUploadBytes,
      bufferUploadBytesPerSecond: this.repeatUploadBytes / safeDuration,
      avgDrawCalls: this.repeatDrawCalls / frameCount,
      avgTriangles: this.repeatTriangles / frameCount,
      errors: cloneErrorCounts(this.lastErrors),
      checkpoints: this.currentCheckpoints.slice(),
    });
  }
}
