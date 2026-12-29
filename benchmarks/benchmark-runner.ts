import type {
  BenchmarkScenario,
  IBindGroupCache,
  IGpuBufferPool,
  IGpuContext,
  IGpuErrorMonitor,
  IGpuResourceRegistry,
  IGpuTimer,
  IPipelineCache,
  ScenarioFrameContext,
  ScenarioInitContext,
  ScenarioWorkloadStats,
} from '../core/contracts.js';
import type {
  BenchmarkReportV1,
  MetricsSnapshot,
  ScenarioRunConfig,
} from '../data/schemas/types.js';
import { CounterTracker } from '../metrics/counters.js';
import { CpuTimer } from '../metrics/cpu-timing.js';
import { createGpuTimer } from '../metrics/gpu-timing.js';
import {
  buildMemorySnapshot,
  resolveBudgetProfile,
} from '../metrics/memory-estimator.js';
import { buildBenchmarkReportV1 } from '../metrics/report.js';
import {
  BenchmarkSampler,
  type RepeatSampleResult,
  type SamplerPhase,
} from '../metrics/sampler.js';
import {
  type IScenarioRegistry,
  scenarioRegistry,
} from '../scenarios/scenario-registry.js';

export interface BenchmarkRunnerDeps {
  gpu: IGpuContext;
  resources: IGpuResourceRegistry;
  bufferPool: IGpuBufferPool;
  pipelines: IPipelineCache;
  bindGroups: IBindGroupCache;
  errors: IGpuErrorMonitor;
  registry?: IScenarioRegistry;
}

export interface BenchmarkRunnerCallbacks {
  onMetrics?: (snapshot: MetricsSnapshot, phase: SamplerPhase, repeatIndex: number) => void;
  onRepeatComplete?: (report: BenchmarkReportV1, repeatResult: RepeatSampleResult) => void;
  onPhaseChange?: (phase: SamplerPhase, repeatIndex: number) => void;
  signal?: AbortSignal;
  isPaused?: () => boolean;
  onLog?: (msg: string, level?: 'INFO' | 'PASS' | 'WARN' | 'ERROR') => void;
}

export interface BenchmarkRunOutput {
  reports: BenchmarkReportV1[];
  repeats: readonly RepeatSampleResult[];
  aborted: boolean;
}

function createRunId(config: ScenarioRunConfig, repeatIndex: number): string {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  return `${config.scenarioId}-${config.profile}-r${repeatIndex + 1}-${ts}`;
}

/**
 * Orchestrates scenario lifecycle: init -> warmup -> sampling -> repeats -> dispose.
 */
export class BenchmarkRunner {
  private readonly deps: BenchmarkRunnerDeps;
  private running = false;
  private stopRequested = false;

  constructor(deps: BenchmarkRunnerDeps) {
    this.deps = deps;
  }

  isRunning(): boolean {
    return this.running;
  }

  requestStop(): void {
    this.stopRequested = true;
  }

  async run(
    config: ScenarioRunConfig,
    callbacks: BenchmarkRunnerCallbacks = {},
  ): Promise<BenchmarkRunOutput> {
    if (this.running) {
      throw new Error('BenchmarkRunner is already executing a run.');
    }

    this.running = true;
    this.stopRequested = false;

    const registry = this.deps.registry ?? scenarioRegistry;
    const scenario: BenchmarkScenario = registry.create(config.scenarioId);
    const gpuTimer: IGpuTimer = createGpuTimer(this.deps.gpu.device);
    const counters = new CounterTracker(60);
    const cpuTimer = new CpuTimer(60);
    const budgetProfile = resolveBudgetProfile(this.deps.gpu.deviceReport.platform);

    const sampler = new BenchmarkSampler({
      warmupSeconds: config.warmupSeconds,
      durationSeconds: config.durationSeconds,
      repeats: config.repeats,
      checkpointIntervalSeconds: 60,
    });

    const reports: BenchmarkReportV1[] = [];
    let completedCount = 0;

    const onAbort = () => {
      this.stopRequested = true;
    };
    if (callbacks.signal) {
      if (callbacks.signal.aborted) {
        this.stopRequested = true;
      } else {
        callbacks.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    try {
      if (this.stopRequested || callbacks.signal?.aborted) {
        this.stopRequested = true;
        return {
          reports,
          repeats: sampler.getCompletedRepeats(),
          aborted: true,
        };
      }

      this.deps.gpu.resize(config.resolution[0], config.resolution[1]);
      this.deps.errors.reset();

      callbacks.onLog?.(`Initializing ${config.scenarioId} (${config.profile})`, 'INFO');
      const initStart = performance.now();
      const initCtx: ScenarioInitContext = {
        gpu: this.deps.gpu,
        resources: this.deps.resources,
        bufferPool: this.deps.bufferPool,
        pipelines: this.deps.pipelines,
        bindGroups: this.deps.bindGroups,
        errors: this.deps.errors,
        gpuTimer,
        counters,
        config,
      };
      await scenario.init(initCtx);
      cpuTimer.recordSceneBuildMs(performance.now() - initStart);

      if (this.stopRequested || callbacks.signal?.aborted) {
        this.stopRequested = true;
        return {
          reports,
          repeats: sampler.getCompletedRepeats(),
          aborted: true,
        };
      }

      const startMs = performance.now();
      sampler.start(startMs);
      cpuTimer.startLongTaskObserver();

      let prevPhase: SamplerPhase = sampler.getPhase();
      callbacks.onPhaseChange?.(prevPhase, 0);

      let frameIndex = 0;
      let pausedTotalMs = 0;
      let prevEffectiveNowMs = startMs;

      while (!this.stopRequested && !callbacks.signal?.aborted) {
        const phase = sampler.getPhase();
        if (phase === 'completed' || phase === 'stopped') {
          break;
        }

        if (this.deps.errors.isDeviceLost()) {
          this.stopRequested = true;
          callbacks.onLog?.(`Device lost during ${config.scenarioId}`, 'ERROR');
          break;
        }

        if (callbacks.isPaused?.()) {
          const pauseStartMs = performance.now();
          callbacks.onLog?.(`Paused ${config.scenarioId}`, 'INFO');
          while (callbacks.isPaused?.() && !this.stopRequested && !callbacks.signal?.aborted) {
            await this.pauseWaitTick();
          }
          const pauseEndMs = performance.now();
          pausedTotalMs += Math.max(0, pauseEndMs - pauseStartMs);
          if (this.stopRequested || callbacks.signal?.aborted) {
            this.stopRequested = true;
            break;
          }
          callbacks.onLog?.(`Resumed ${config.scenarioId}`, 'INFO');
          prevEffectiveNowMs = Math.max(startMs, pauseEndMs - pausedTotalMs);
        }

        const rawNowMs = await this.nextFrameTimestamp();
        if (this.stopRequested || callbacks.signal?.aborted) {
          this.stopRequested = true;
          break;
        }

        const effectiveNowMs = Math.max(prevEffectiveNowMs, rawNowMs - pausedTotalMs);
        const frameTimeMs =
          frameIndex === 0 ? 16.6667 : Math.max(0.001, effectiveNowMs - prevEffectiveNowMs);
        prevEffectiveNowMs = effectiveNowMs;

        cpuTimer.beginMainFrame();
        counters.beginFrame();

        const encoder = this.deps.gpu.device.createCommandEncoder({
          label: `bench-frame-${frameIndex}`,
        });
        gpuTimer.beginFrame(encoder);

        const colorTexture = this.deps.gpu.getCurrentTexture();
        const colorView = colorTexture.createView();

        const frameCtx: ScenarioFrameContext = {
          frameIndex,
          timeSeconds: (effectiveNowMs - startMs) / 1000,
          deltaSeconds: frameTimeMs / 1000,
          width: config.resolution[0],
          height: config.resolution[1],
          encoder,
          colorView,
          gpu: this.deps.gpu,
          counters,
          gpuTimer,
        };

        cpuTimer.beginCommandEncode();
        scenario.update(frameCtx);
        scenario.render(frameCtx);
        const commandEncodeMs = cpuTimer.endCommandEncode();

        gpuTimer.endFrame(encoder);
        counters.recordCommandBuffer();

        cpuTimer.beginSubmitCall();
        this.deps.gpu.device.queue.submit([encoder.finish()]);
        const submitCallMs = cpuTimer.endSubmitCall();

        gpuTimer.pollResults();
        counters.endFrame();

        const cpuMainMs = cpuTimer.endMainFrame();
        const freshGpuFrameMs = gpuTimer.consumeLastFrameGpuMs
          ? gpuTimer.consumeLastFrameGpuMs()
          : gpuTimer.getLastFrameGpuMs();
        const displayGpuFrameMs = gpuTimer.getLastFrameGpuMs();
        const pageHidden =
          typeof document !== 'undefined' && document.visibilityState === 'hidden';
        const isValid = frameTimeMs <= 250 && !pageHidden;
        const invalidReason = pageHidden
          ? 'visibility-hidden'
          : frameTimeMs > 250
            ? 'frame-interval-over-250ms'
            : undefined;
        const rawMemory = this.deps.resources.getMemorySnapshot();
        const memory = buildMemorySnapshot({
          gpuBufferBytes: rawMemory.gpuBufferBytes,
          gpuTextureBytes: rawMemory.gpuTextureBytes,
          cpuTypedArrayBytes: rawMemory.cpuTypedArrayBytes,
          activeBufferCount: rawMemory.activeBufferCount,
          activeTextureCount: rawMemory.activeTextureCount,
          resourcesCreated: rawMemory.resourcesCreated,
          resourcesDestroyed: rawMemory.resourcesDestroyed,
          profile: budgetProfile,
        });
        const errorCounts = this.deps.errors.getCounts();
        const counterSnapshot = counters.getSnapshot();

        const nextPhase = sampler.recordFrame({
          nowMs: effectiveNowMs,
          frameId: frameIndex,
          frameTimeMs,
          cpuMainMs,
          cpuCommandEncodeMs: commandEncodeMs,
          cpuSubmitCallMs: submitCallMs,
          gpuFrameMs: freshGpuFrameMs,
          isValid,
          invalidReason,
          pausedDurationMs: pausedTotalMs,
          counters: counterSnapshot,
          memory,
          errors: errorCounts,
        });

        const repeats = sampler.getCompletedRepeats();
        while (completedCount < repeats.length) {
          const repeatResult = repeats[completedCount];
          const workload: ScenarioWorkloadStats = scenario.getWorkloadStats();
          const report = buildBenchmarkReportV1({
            runId: createRunId(config, repeatResult.repeatIndex),
            deviceReport: this.deps.gpu.deviceReport,
            config,
            workload,
            repeatResult,
            cpuSnapshot: cpuTimer.getSnapshot(),
            gpuPassStats: gpuTimer.getPassStats?.(),
            gpuQueryStats: gpuTimer.getQueryLifecycleStats?.(),
            gpuPassSamples: gpuTimer.getRawPassSamples?.(),
          });
          reports.push(report);
          callbacks.onRepeatComplete?.(report, repeatResult);
          completedCount++;
        }

        if (nextPhase !== prevPhase) {
          prevPhase = nextPhase;
          callbacks.onPhaseChange?.(nextPhase, sampler.getCurrentRepeatIndex());
        }

        callbacks.onMetrics?.(
          {
            timestampMs: effectiveNowMs,
            frameIndex,
            frameTimeMs,
            cpuMainMs,
            gpuFrameMs: displayGpuFrameMs,
            counters: counterSnapshot,
            memory,
            errors: errorCounts,
          },
          nextPhase,
          sampler.getCurrentRepeatIndex(),
        );

        frameIndex++;
      }

      if (callbacks.signal?.aborted) {
        this.stopRequested = true;
      }

      if (this.stopRequested) {
        sampler.stop();
        const repeats = sampler.getCompletedRepeats();
        while (completedCount < repeats.length) {
          const repeatResult = repeats[completedCount];
          const workload = scenario.getWorkloadStats();
          const report = buildBenchmarkReportV1({
            runId: createRunId(config, repeatResult.repeatIndex),
            deviceReport: this.deps.gpu.deviceReport,
            config,
            workload,
            repeatResult,
            cpuSnapshot: cpuTimer.getSnapshot(),
            gpuPassStats: gpuTimer.getPassStats?.(),
            gpuQueryStats: gpuTimer.getQueryLifecycleStats?.(),
            gpuPassSamples: gpuTimer.getRawPassSamples?.(),
          });
          reports.push(report);
          callbacks.onRepeatComplete?.(report, repeatResult);
          completedCount++;
        }
      }

      return {
        reports,
        repeats: sampler.getCompletedRepeats(),
        aborted: this.stopRequested,
      };
    } finally {
      cpuTimer.stopLongTaskObserver();
      callbacks.signal?.removeEventListener('abort', onAbort);
      try {
        scenario.dispose();
        this.deps.bindGroups.clear();
      } finally {
        gpuTimer.dispose();
        this.running = false;
      }
    }
  }

  private nextFrameTimestamp(): Promise<number> {
    if (typeof requestAnimationFrame === 'function') {
      return new Promise((resolve) => {
        requestAnimationFrame((ts) => resolve(ts));
      });
    }
    return new Promise((resolve) => {
      setTimeout(() => resolve(performance.now()), 0);
    });
  }

  private pauseWaitTick(): Promise<void> {
    return new Promise((resolve) => {
      setTimeout(resolve, 40);
    });
  }
}
