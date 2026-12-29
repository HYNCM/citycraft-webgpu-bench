import type { IGpuContext } from '../core/contracts.js';
import { buildEnvironmentReport } from '../core/environment-profiler.js';
import type {
  AnomalyRecord,
  BenchmarkReportV1,
  DeviceReport,
  ErrorCounts,
  GpuPassSample,
  MemoryBudgetLevel,
  MetricsSnapshot,
  RawFrameSample,
  ScenarioId,
  ScenarioRunConfig,
  WorkloadCounts,
} from '../data/schemas/types.js';
import { detectRepeatAnomalies } from '../metrics/anomaly-detector.js';
import type { SamplerPhase } from '../metrics/sampler.js';
import {
  applySafetyMargin,
  CITY_ARCHETYPES,
  scaleArchetypeCounts,
} from './archetypes.js';
import {
  ASSESSMENT_STAGES,
  type AssessmentConfig,
  type AssessmentReportV1,
  type AssessmentStageId,
  type AssessmentStageMeta,
  type AssessmentStageRecord,
  type AssessmentVerdict,
  type BenchmarkState,
  type BottleneckExperiment,
  type CapacityAssessment,
  type CapacitySearchStep,
  type CapacityStatus,
  type CityArchetypeId,
  type FpsTierRecommendation,
  type IntegrityReport,
  type PreflightCheckItem,
  type PreflightResult,
} from './assessment-types.js';
import {
  BenchmarkRunner,
  type BenchmarkRunnerDeps,
} from './benchmark-runner.js';
import { analyzeBottlenecks } from './bottleneck-analyzer.js';
import { DEFAULT_PROFILE_PRESETS } from './profiles/default-profiles.js';

export interface AssessmentRunnerCallbacks {
  onStateChange?: (state: BenchmarkState, prevState: BenchmarkState) => void;
  onStageStart?: (stage: AssessmentStageMeta, index: number, total: number) => void;
  onStageComplete?: (record: AssessmentStageRecord, index: number, total: number) => void;
  onMetrics?: (snapshot: MetricsSnapshot, stageId: AssessmentStageId, phase: SamplerPhase) => void;
  onSearchStep?: (step: CapacitySearchStep) => void;
  onLog?: (msg: string, level?: 'INFO' | 'PASS' | 'WARN' | 'ERROR') => void;
}

function emptyErrors(): ErrorCounts {
  return {
    deviceLost: 0,
    validationErrors: 0,
    shaderErrors: 0,
    allocationErrors: 0,
  };
}

function sumErrors(e: ErrorCounts): number {
  return e.deviceLost + e.validationErrors + e.shaderErrors + e.allocationErrors;
}

function createUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `rep-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

/**
 * Runs real preflight checks against the provided GPU context, resolution, and browser environment.
 */
export function runPreflight(
  gpuContext: IGpuContext | null | undefined,
  resolution: [number, number],
): PreflightResult {
  const checks: PreflightCheckItem[] = [];
  const navigatorGpuAvailable =
    typeof navigator !== 'undefined' && 'gpu' in navigator && Boolean(navigator.gpu);
  const contextAvailable = Boolean(gpuContext && gpuContext.deviceReport.webgpuAvailable && !gpuContext.deviceReport.error);
  const webgpuAvailable = contextAvailable || navigatorGpuAvailable;

  checks.push({
    id: 'webgpu-api',
    label: 'WebGPU API',
    status: webgpuAvailable ? 'pass' : 'fail',
    detail: webgpuAvailable
      ? 'navigator.gpu / WebGPU 设备接口可用'
      : '当前浏览器或环境不支持 WebGPU（禁止回退 WebGL）',
    value: webgpuAvailable,
  });

  checks.push({
    id: 'adapter-device',
    label: 'GPU Adapter & Device',
    status: contextAvailable ? 'pass' : 'fail',
    detail: contextAvailable
      ? `已获取设备: ${gpuContext!.deviceReport.adapterInfo.description || gpuContext!.deviceReport.adapterInfo.device || gpuContext!.deviceReport.adapterInfo.vendor || 'WebGPU Device'}`
      : gpuContext?.deviceReport.error ?? '未能初始化 WebGPU Adapter / Device',
    value: contextAvailable,
  });

  const timestampQueryAvailable = Boolean(gpuContext?.timestampQuerySupported);
  checks.push({
    id: 'timestamp-query',
    label: 'Timestamp Query',
    status: timestampQueryAvailable ? 'pass' : 'warn',
    detail: timestampQueryAvailable
      ? '支持 timestamp-query，可采集真实 GPU 阶段耗时'
      : '不支持 timestamp-query，GPU 耗时将标记为 unavailable（不伪造数据）',
    value: timestampQueryAvailable,
  });

  const dpr =
    typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number'
      ? window.devicePixelRatio
      : 1;
  const resValid = resolution[0] >= 320 && resolution[1] >= 180;
  checks.push({
    id: 'resolution-dpr',
    label: '分辨率与 DPR',
    status: resValid ? 'pass' : 'warn',
    detail: `${resolution[0]}x${resolution[1]} @ DPR ${dpr.toFixed(2)}`,
    value: `${resolution[0]}x${resolution[1]}`,
  });

  const visibilityState =
    typeof document !== 'undefined' && typeof document.visibilityState === 'string'
      ? document.visibilityState
      : 'visible';
  checks.push({
    id: 'visibility',
    label: '页面可见性',
    status: visibilityState === 'hidden' ? 'warn' : 'pass',
    detail:
      visibilityState === 'hidden'
        ? '页面当前处于隐藏状态，可能导致浏览器节流'
        : `页面可见 (${visibilityState})`,
    value: visibilityState,
  });

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');

  let adapterInfoAvailability: PreflightResult['adapterInfoAvailability'] = 'unavailable';
  if (contextAvailable && gpuContext) {
    const info = gpuContext.deviceReport.adapterInfo;
    const hasFields = Boolean(info.description || info.device || info.vendor || info.architecture);
    adapterInfoAvailability = hasFields ? 'available' : 'restricted';
  }

  return {
    status: hasFail ? 'blocked' : hasWarn ? 'warning' : 'ready',
    checks,
    webgpuAvailable: contextAvailable,
    timestampQueryAvailable,
    adapterInfoAvailability,
    resolution: [resolution[0], resolution[1]],
    devicePixelRatio: dpr,
    visibilityState,
    checkedAt: new Date().toISOString(),
  };
}

export interface EvaluateCapacityStatusInput {
  hasUpperFail: boolean;
  verify1Passed: boolean;
  verify2Passed: boolean;
  bestPassingScale: number | null;
  invalidated: boolean;
}

/**
 * Honest capacity boundary status determination:
 * - 'invalid': environment interruption, device lost, or aborted before valid search
 * - 'confirmed': upper failing step found AND candidate passed 2 verification rounds
 * - 'at-least': all tested steps passed without failing (or candidate not yet 2x verified)
 * - 'not-reached': lowest tested step failed
 */
export function evaluateCapacityStatus(input: EvaluateCapacityStatusInput): CapacityStatus {
  if (input.invalidated) {
    return 'invalid';
  }
  if (input.bestPassingScale === null) {
    return 'not-reached';
  }
  if (input.hasUpperFail && input.verify1Passed && input.verify2Passed) {
    return 'confirmed';
  }
  return 'at-least';
}

function createInitialStageRecords(): AssessmentStageRecord[] {
  return ASSESSMENT_STAGES.map((meta) => ({
    index: meta.index,
    id: meta.id,
    title: meta.title,
    scenarioId: meta.scenarioId,
    status: 'pending',
    startedAt: null,
    finishedAt: null,
    durationMs: 0,
    report: null,
    fpsAvg: null,
    frameTimeP50Ms: null,
    frameTimeP95Ms: null,
    frameTimeP99Ms: null,
    cpuMainP95Ms: null,
    gpuFrameP95Ms: null,
    gpuTimingAvailable: false,
    estimatedGpuBytes: null,
    drawCalls: null,
    triangles: null,
    errors: emptyErrors(),
    reasons: [],
  }));
}

function fallbackDeviceReport(): DeviceReport {
  return {
    platform: 'unknown',
    osVersion: 'unknown',
    browser: 'unknown',
    browserVersion: 'unknown',
    adapterInfo: {},
    features: [],
    limits: {},
    deviceCreationMs: 0,
    timestampQuery: false,
    webgpuAvailable: false,
    error: 'WebGPU context unavailable',
  };
}

function applyStageReportMetrics(
  record: AssessmentStageRecord,
  report: BenchmarkReportV1,
): void {
  record.report = report;
  record.fpsAvg = report.metrics.fpsAvg;
  record.frameTimeP50Ms = report.metrics.frameTimeP50Ms;
  record.frameTimeP95Ms = report.metrics.frameTimeP95Ms;
  record.frameTimeP99Ms = report.metrics.frameTimeP99Ms;
  record.cpuMainP95Ms = report.metrics.cpuMainP95Ms;
  record.gpuFrameP95Ms = report.metrics.gpuFrameP95Ms;
  record.gpuTimingAvailable = report.metrics.gpuTimingAvailable;
  record.estimatedGpuBytes = report.metrics.estimatedGpuBytes;
  record.drawCalls = report.workload.drawCalls;
  record.triangles = report.workload.triangles;
  record.errors = { ...report.errors };
}

function percentileMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

export class AssessmentRunner {
  private readonly deps: BenchmarkRunnerDeps;
  private readonly runner: BenchmarkRunner;

  private state: BenchmarkState = 'idle';
  private paused = false;
  private stopRequested = false;
  private abortController: AbortController | null = null;
  private lastReport: AssessmentReportV1 | null = null;

  constructor(deps: BenchmarkRunnerDeps, customRunner?: BenchmarkRunner) {
    this.deps = deps;
    this.runner = customRunner ?? new BenchmarkRunner(deps);
  }

  getState(): BenchmarkState {
    return this.state;
  }

  getLastReport(): AssessmentReportV1 | null {
    return this.lastReport;
  }

  pause(): void {
    if (
      this.state === 'warmup' ||
      this.state === 'running' ||
      this.state === 'cooldown' ||
      this.state === 'initializing'
    ) {
      this.paused = true;
      this.setState('paused');
    }
  }

  resume(): void {
    if (this.state === 'paused') {
      this.paused = false;
      this.setState('running');
    }
  }

  stop(): void {
    if (
      this.state === 'idle' ||
      this.state === 'completed' ||
      this.state === 'cancelled' ||
      this.state === 'failed' ||
      this.state === 'blocked'
    ) {
      return;
    }
    this.stopRequested = true;
    this.paused = false;
    this.setState('stopping');
    this.abortController?.abort();
    this.runner.requestStop();
  }

  private callbacks: AssessmentRunnerCallbacks = {};

  private setState(next: BenchmarkState): void {
    if (this.state === next) return;
    const prev = this.state;
    this.state = next;
    this.callbacks.onStateChange?.(next, prev);
  }

  async start(
    config: AssessmentConfig,
    callbacks: AssessmentRunnerCallbacks = {},
  ): Promise<AssessmentReportV1> {
    if (
      this.state !== 'idle' &&
      this.state !== 'completed' &&
      this.state !== 'cancelled' &&
      this.state !== 'failed' &&
      this.state !== 'blocked'
    ) {
      throw new Error(`AssessmentRunner cannot start from state "${this.state}".`);
    }

    this.callbacks = callbacks;
    this.paused = false;
    this.stopRequested = false;
    this.abortController = new AbortController();

    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const reportId = createUuid();
    const runId = `assess-${config.mode}-${startedAt.replace(/[:.]/g, '-')}`;

    const stages = createInitialStageRecords();
    const searchSteps: CapacitySearchStep[] = [];
    const experiments: BottleneckExperiment[] = [];

    let visibilityInterrupted = false;
    let visibilityInterruptionCount = 0;
    let backgroundThrottlingDetected = false;
    let throttledFrameCount = 0;
    let pausedDurationMs = 0;
    let pauseCount = 0;
    let pauseStartedAtMs: number | null = null;
    let peakGpuBytes = 0;
    let peakMemoryLevel: MemoryBudgetLevel = 'ok';
    let fatalDeviceLost = false;
    let fatalErrorMsg: string | null = null;

    const origSetState = this.setState.bind(this);
    const trackedSetState = (next: BenchmarkState) => {
      if (next === 'paused' && pauseStartedAtMs === null) {
        pauseStartedAtMs = performance.now();
        pauseCount++;
      } else if (this.state === 'paused' && next !== 'paused' && pauseStartedAtMs !== null) {
        pausedDurationMs += Math.max(0, performance.now() - pauseStartedAtMs);
        pauseStartedAtMs = null;
      }
      origSetState(next);
    };
    this.setState = trackedSetState;

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        visibilityInterrupted = true;
        visibilityInterruptionCount++;
        callbacks.onLog?.('检测到页面隐藏 (visibilitychange: hidden)，结果完整性受影响', 'WARN');
      }
    };
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    let preflight: PreflightResult = {
      status: 'blocked',
      checks: [],
      webgpuAvailable: false,
      timestampQueryAvailable: false,
      adapterInfoAvailability: 'unavailable',
      resolution: [...config.resolution] as [number, number],
      devicePixelRatio: 1,
      visibilityState: 'unknown',
      checkedAt: startedAt,
    };

    try {
      // Stage 0: Preflight
      this.setState('preflight');
      const stage0 = stages[0];
      const stage0Meta = ASSESSMENT_STAGES[0];
      stage0.status = 'running';
      stage0.startedAt = new Date().toISOString();
      const s0Start = performance.now();
      callbacks.onStageStart?.(stage0Meta, 0, ASSESSMENT_STAGES.length);
      callbacks.onLog?.('正在执行 Preflight 设备与环境检查...', 'INFO');

      preflight = runPreflight(this.deps.gpu, config.resolution);
      stage0.finishedAt = new Date().toISOString();
      stage0.durationMs = Math.max(0, performance.now() - s0Start);
      stage0.status =
        preflight.status === 'blocked'
          ? 'failed'
          : preflight.status === 'warning'
            ? 'warn'
            : 'passed';
      stage0.reasons = preflight.checks
        .filter((c) => c.status !== 'pass')
        .map((c) => `${c.label}: ${c.detail}`);
      callbacks.onStageComplete?.(stage0, 0, ASSESSMENT_STAGES.length);

      if (preflight.status === 'blocked') {
        this.setState('blocked');
        callbacks.onLog?.('Preflight 阻断: WebGPU 不可用', 'ERROR');
        for (let i = 1; i < stages.length; i++) {
          stages[i].status = 'skipped';
        }
        return this.finalizeReport({
          reportId,
          runId,
          status: 'blocked',
          config,
          startedAt,
          startMs,
          preflight,
          stages,
          searchSteps,
          experiments,
          peakGpuBytes,
          peakMemoryLevel,
          integrity: {
            visibilityInterrupted,
            visibilityInterruptionCount,
            backgroundThrottlingDetected,
            throttledFrameCount,
            pausedDurationMs,
            pauseCount,
            thermalState: 'unknown',
            powerSource: 'unknown',
            dataCompleteness: 'partial',
            notes: ['Preflight 检查未通过，未执行 GPU 基准测试'],
          },
          verdictOverride: 'fail',
        });
      }

      // Stages 1-9: Real Scenarios 00..08
      const baseCounts: WorkloadCounts =
        config.mode === 'quick'
          ? { ...DEFAULT_PROFILE_PRESETS.quick.counts }
          : { ...DEFAULT_PROFILE_PRESETS.target.counts };

      for (let i = 1; i <= 9; i++) {
        if (this.stopRequested || fatalDeviceLost) {
          stages[i].status = 'skipped';
          continue;
        }

        const meta = ASSESSMENT_STAGES[i];
        const record = stages[i];
        const scenarioId = meta.scenarioId!;

        if (config.scenarioIds && config.scenarioIds.length > 0 && !config.scenarioIds.includes(scenarioId)) {
          record.status = 'skipped';
          continue;
        }

        record.status = 'running';
        record.startedAt = new Date().toISOString();
        const stageStart = performance.now();
        callbacks.onStageStart?.(meta, i, ASSESSMENT_STAGES.length);
        this.setState('initializing');

        const runConfig: ScenarioRunConfig = {
          scenarioId,
          profile: config.mode === 'quick' ? 'quick' : 'target',
          seed: config.seed,
          resolution: [config.resolution[0], config.resolution[1]],
          warmupSeconds: config.warmupSeconds,
          durationSeconds: config.sampleSeconds,
          repeats: config.repeatCount,
          qualityTier: config.qualityTier,
          counts: baseCounts,
        };

        try {
          const output = await this.runner.run(runConfig, {
            signal: this.abortController.signal,
            isPaused: () => this.paused,
            onLog: callbacks.onLog,
            onPhaseChange: (phase) => {
              if (!this.paused && !this.stopRequested) {
                if (phase === 'warmup') this.setState('warmup');
                else if (phase === 'sampling') this.setState('running');
              }
            },
            onMetrics: (snapshot, phase) => {
              if (snapshot.frameTimeMs > 250 && !this.paused) {
                backgroundThrottlingDetected = true;
                throttledFrameCount++;
              }
              if (snapshot.memory.estimatedGpuBytes > peakGpuBytes) {
                peakGpuBytes = snapshot.memory.estimatedGpuBytes;
              }
              if (snapshot.memory.budgetLevel === 'critical') {
                peakMemoryLevel = 'critical';
              } else if (snapshot.memory.budgetLevel === 'warning' && peakMemoryLevel === 'ok') {
                peakMemoryLevel = 'warning';
              }
              callbacks.onMetrics?.(snapshot, meta.id, phase);
            },
          });

          record.finishedAt = new Date().toISOString();
          record.durationMs = Math.max(0, performance.now() - stageStart);

          const lastRep = output.reports[output.reports.length - 1];
          if (lastRep) {
            applyStageReportMetrics(record, lastRep);
            if (lastRep.errors.deviceLost > 0) {
              fatalDeviceLost = true;
              record.status = 'failed';
              record.reasons.push(`deviceLost=${lastRep.errors.deviceLost}`);
            } else if (sumErrors(lastRep.errors) > 0) {
              record.status = 'failed';
              record.reasons.push('WebGPU validation/shader/allocation errors occurred');
            } else if (output.aborted) {
              record.status = 'incomplete';
            } else if (lastRep.metrics.frameTimeP95Ms > 33.33 || lastRep.metrics.cpuMainP95Ms > 8.0) {
              record.status = 'warn';
              if (lastRep.metrics.frameTimeP95Ms > 33.33) {
                record.reasons.push(`P95=${lastRep.metrics.frameTimeP95Ms.toFixed(2)}ms > 33.33ms`);
              }
              if (lastRep.metrics.cpuMainP95Ms > 8.0) {
                record.reasons.push(`CPU P95=${lastRep.metrics.cpuMainP95Ms.toFixed(2)}ms > 8.0ms`);
              }
            } else {
              record.status = 'passed';
            }
          } else {
            record.status = output.aborted ? 'incomplete' : 'failed';
            if (!output.aborted) {
              record.reasons.push('No completed repeat report');
            }
          }
        } catch (err) {
          record.finishedAt = new Date().toISOString();
          record.durationMs = Math.max(0, performance.now() - stageStart);
          record.status = this.stopRequested ? 'incomplete' : 'failed';
          const msg = err instanceof Error ? err.message : String(err);
          record.reasons.push(msg);
          callbacks.onLog?.(`Stage ${meta.id} error: ${msg}`, 'ERROR');
        }

        callbacks.onStageComplete?.(record, i, ASSESSMENT_STAGES.length);

        if (!this.stopRequested && !fatalDeviceLost && config.cooldownMs > 0 && i < 9) {
          this.setState('cooldown');
          await this.sleepWithPauseAndAbort(config.cooldownMs);
        }
      }

      // Stage 10: Adaptive Capacity Search & Bottleneck Confirmation
      const stage10Meta = ASSESSMENT_STAGES[10];
      const stage10 = stages[10];
      if (this.stopRequested || fatalDeviceLost) {
        stage10.status = 'skipped';
      } else {
        stage10.status = 'running';
        stage10.startedAt = new Date().toISOString();
        const s10Start = performance.now();
        callbacks.onStageStart?.(stage10Meta, 10, ASSESSMENT_STAGES.length);

        const searchResult = await this.runCapacitySearchAndExperiments({
          config,
          searchSteps,
          experiments,
          callbacks,
          onMemoryObservation: (bytes, level) => {
            if (bytes > peakGpuBytes) peakGpuBytes = bytes;
            if (level === 'critical') peakMemoryLevel = 'critical';
            else if (level === 'warning' && peakMemoryLevel === 'ok') peakMemoryLevel = 'warning';
          },
          onThrottleFrame: () => {
            backgroundThrottlingDetected = true;
            throttledFrameCount++;
          },
          onDeviceLost: () => {
            fatalDeviceLost = true;
          },
        });

        stage10.finishedAt = new Date().toISOString();
        stage10.durationMs = Math.max(0, performance.now() - s10Start);
        if (searchResult.lastReport) {
          applyStageReportMetrics(stage10, searchResult.lastReport);
        }
        stage10.status = this.stopRequested
          ? 'incomplete'
          : fatalDeviceLost
            ? 'failed'
            : searchSteps.some((s) => s.passed)
              ? 'passed'
              : 'warn';
        if (
          stage10.status === 'passed' &&
          searchResult.verifiedScale !== null &&
          stage10.reasons.length === 0
        ) {
          stage10.reasons.push(
            `Verified ${searchResult.verifiedScale.toFixed(2)}x full-res candidate`,
          );
        }
        callbacks.onStageComplete?.(stage10, 10, ASSESSMENT_STAGES.length);
      }

      // Aggregate & Generate Report
      if (this.stopRequested) {
        this.setState('stopping');
      } else if (fatalDeviceLost) {
        this.setState('failed');
      } else {
        this.setState('aggregating');
        this.setState('generating-report');
      }

      const finalStatus: AssessmentReportV1['status'] = this.stopRequested
        ? 'cancelled'
        : fatalDeviceLost || fatalErrorMsg !== null
          ? 'failed'
          : 'completed';

      const completedStagesCount = stages.filter(
        (s) => s.status === 'passed' || s.status === 'warn',
      ).length;
      const dataCompleteness: IntegrityReport['dataCompleteness'] =
        finalStatus === 'completed' && completedStagesCount >= 2 ? 'complete' : 'partial';

      const report = this.finalizeReport({
        reportId,
        runId,
        status: finalStatus,
        config,
        startedAt,
        startMs,
        preflight,
        stages,
        searchSteps,
        experiments,
        peakGpuBytes,
        peakMemoryLevel,
        integrity: {
          visibilityInterrupted,
          visibilityInterruptionCount,
          backgroundThrottlingDetected,
          throttledFrameCount,
          pausedDurationMs,
          pauseCount,
          thermalState: 'unknown',
          powerSource: 'unknown',
          dataCompleteness,
          notes: [
            ...(visibilityInterrupted ? ['测试期间发生页面切换/隐藏'] : []),
            ...(backgroundThrottlingDetected ? ['检测到超过 250ms 的异常帧间隔（可能存在后台节流）'] : []),
            ...(pausedDurationMs > 0 ? [`用户暂停累计 ${(pausedDurationMs / 1000).toFixed(1)}s（未计入采样）`] : []),
          ],
        },
      });

      this.setState(
        finalStatus === 'cancelled'
          ? 'cancelled'
          : finalStatus === 'failed'
            ? 'failed'
            : 'completed',
      );
      return report;
    } catch (err) {
      fatalErrorMsg = err instanceof Error ? err.message : String(err);
      this.setState('failed');
      const report = this.finalizeReport({
        reportId,
        runId,
        status: 'failed',
        config,
        startedAt,
        startMs,
        preflight,
        stages,
        searchSteps,
        experiments,
        peakGpuBytes,
        peakMemoryLevel,
        integrity: {
          visibilityInterrupted,
          visibilityInterruptionCount,
          backgroundThrottlingDetected,
          throttledFrameCount,
          pausedDurationMs,
          pauseCount,
          thermalState: 'unknown',
          powerSource: 'unknown',
          dataCompleteness: 'partial',
          notes: [`致命错误: ${fatalErrorMsg}`],
        },
        verdictOverride: 'fail',
      });
      return report;
    } finally {
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      this.abortController = null;
      this.paused = false;
      this.stopRequested = false;
    }
  }

  private async runCapacitySearchAndExperiments(params: {
    config: AssessmentConfig;
    searchSteps: CapacitySearchStep[];
    experiments: BottleneckExperiment[];
    callbacks: AssessmentRunnerCallbacks;
    onMemoryObservation: (bytes: number, level: MemoryBudgetLevel) => void;
    onThrottleFrame: () => void;
    onDeviceLost: () => void;
  }): Promise<{ lastReport: BenchmarkReportV1 | null; verifiedScale: number | null }> {
    const { config, searchSteps, experiments, callbacks } = params;
    const archetypeId = config.primaryArchetype;
    const stepSampleSec = config.mode === 'quick' ? 0.9 : Math.min(4.0, config.sampleSeconds);
    const stepWarmupSec = config.mode === 'quick' ? 0.4 : Math.min(1.5, config.warmupSeconds);

    const coarseScales =
      config.mode === 'quick'
        ? [0.25, 0.5, 0.75, 1.0, 1.25]
        : [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0];

    let stepIndex = 0;
    let lastReport: BenchmarkReportV1 | null = null;
    let primaryPassingReport: BenchmarkReportV1 | null = null;
    let primaryVerifiedReport: BenchmarkReportV1 | null = null;
    let primaryVerifiedScale: number | null = null;

    const runStep = async (
      scaleFactor: number,
      phase: CapacitySearchStep['phase'],
      stepTargetFps: number,
      stepBudgetMs: number,
      isPrimaryTier: boolean,
    ): Promise<CapacitySearchStep | null> => {
      if (this.stopRequested) return null;
      const counts = scaleArchetypeCounts(archetypeId, scaleFactor);
      let stepMemLevel: MemoryBudgetLevel = 'ok' as MemoryBudgetLevel;

      this.setState('initializing');
      const runConfig: ScenarioRunConfig = {
        scenarioId: '08-integrated-city',
        profile: config.mode === 'quick' ? 'quick' : 'target',
        seed: config.seed,
        resolution: [config.resolution[0], config.resolution[1]],
        warmupSeconds: stepWarmupSec,
        durationSeconds: stepSampleSec,
        repeats: 1,
        qualityTier: config.qualityTier,
        counts,
      };

      const output = await this.runner.run(runConfig, {
        signal: this.abortController?.signal,
        isPaused: () => this.paused,
        onPhaseChange: (p) => {
          if (!this.paused && !this.stopRequested) {
            if (p === 'warmup') this.setState('warmup');
            else if (p === 'sampling') this.setState('running');
          }
        },
        onMetrics: (snap, ph) => {
          if (snap.frameTimeMs > 250 && !this.paused) params.onThrottleFrame();
          if (snap.memory.budgetLevel === 'critical') stepMemLevel = 'critical';
          else if (snap.memory.budgetLevel === 'warning' && stepMemLevel === 'ok') {
            stepMemLevel = 'warning';
          }
          params.onMemoryObservation(snap.memory.estimatedGpuBytes, snap.memory.budgetLevel);
          callbacks.onMetrics?.(snap, 'capacity-search-verify', ph);
        },
      });

      const rep = output.reports[output.reports.length - 1];
      if (!rep) return null;
      lastReport = rep;

      if (rep.errors.deviceLost > 0) {
        params.onDeviceLost();
      }

      const frameP95LimitMs = stepTargetFps === 60 ? 17.5 : 34.3;
      const gpuOverBudget =
        this.deps.gpu?.timestampQuerySupported &&
        rep.metrics.gpuFrameP95Ms !== null &&
        rep.metrics.gpuFrameP95Ms > stepBudgetMs;

      const passed =
        rep.metrics.frameTimeP95Ms <= frameP95LimitMs &&
        !gpuOverBudget &&
        rep.metrics.fpsAvg > 0 &&
        sumErrors(rep.errors) === 0 &&
        stepMemLevel !== 'critical';

      const step: CapacitySearchStep = {
        stepIndex: stepIndex++,
        archetypeId,
        phase,
        scaleFactor,
        counts,
        targetFps: stepTargetFps,
        frameTimeP95BudgetMs: stepBudgetMs,
        fpsAvg: rep.metrics.fpsAvg,
        frameTimeP50Ms: rep.metrics.frameTimeP50Ms,
        frameTimeP95Ms: rep.metrics.frameTimeP95Ms,
        frameTimeP99Ms: rep.metrics.frameTimeP99Ms,
        cpuMainP95Ms: rep.metrics.cpuMainP95Ms,
        gpuFrameP95Ms: rep.metrics.gpuFrameP95Ms,
        estimatedGpuBytes: rep.metrics.estimatedGpuBytes,
        memoryBudgetLevel: stepMemLevel,
        errors: { ...rep.errors },
        passed,
        stopReason: !passed
          ? stepMemLevel === 'critical'
            ? 'memory-critical'
            : sumErrors(rep.errors) > 0
              ? 'gpu-error'
              : gpuOverBudget
                ? `gpuFrameP95Ms (${rep.metrics.gpuFrameP95Ms!.toFixed(2)}) > ${stepBudgetMs}`
                : `frameTimeP95Ms (${rep.metrics.frameTimeP95Ms.toFixed(2)}) > ${frameP95LimitMs.toFixed(1)}`
          : undefined,
      };
      searchSteps.push(step);
      callbacks.onSearchStep?.(step);
      if (passed && isPrimaryTier) {
        if (phase === 'verify-1' || phase === 'verify-2' || phase === 'verify-3') {
          primaryVerifiedReport = rep;
        } else {
          primaryPassingReport = rep;
        }
      }
      return step;
    };

    const runTierSearch = async (tierFps: 30 | 60): Promise<number | null> => {
      const budgetMs = tierFps === 60 ? 16.67 : 33.33;
      const isPrimary = tierFps === config.targetFps;
      let bestPassingScale: number | null = null;
      let firstFailingScale: number | null = null;

      // 1. Coarse search
      for (const scale of coarseScales.slice(0, config.maxSearchSteps)) {
        if (this.stopRequested) break;
        const step = await runStep(scale, 'coarse', tierFps, budgetMs, isPrimary);
        if (!step) break;
        if (step.errors.deviceLost > 0) break;
        if (step.passed) {
          bestPassingScale = scale;
        } else {
          firstFailingScale = scale;
          break;
        }
      }

      // 2. Optional binary refine if we have both a passing and failing bound
      if (!this.stopRequested && bestPassingScale !== null && firstFailingScale !== null) {
        const midScale = Number(((bestPassingScale + firstFailingScale) / 2).toFixed(2));
        if (midScale > bestPassingScale && midScale < firstFailingScale) {
          const refStep = await runStep(midScale, 'refine', tierFps, budgetMs, isPrimary);
          if (refStep?.passed) {
            bestPassingScale = midScale;
          }
        }
      }

      // 3. 3-round Candidate Verification
      if (!this.stopRequested && bestPassingScale !== null) {
        await runStep(bestPassingScale, 'verify-1', tierFps, budgetMs, isPrimary);
        if (!this.stopRequested) {
          await runStep(bestPassingScale, 'verify-2', tierFps, budgetMs, isPrimary);
        }
        if (!this.stopRequested) {
          await runStep(bestPassingScale, 'verify-3', tierFps, budgetMs, isPrimary);
        }
      }

      if (isPrimary) {
        primaryVerifiedScale = bestPassingScale;
      }
      return bestPassingScale;
    };

    if (config.targetFps === 60) {
      await runTierSearch(60);
      if (!this.stopRequested && config.maxSearchSteps > 1) {
        await runTierSearch(30);
      }
    } else {
      await runTierSearch(30);
      if (!this.stopRequested && config.include60FpsSearch) {
        await runTierSearch(60);
      }
    }

    // 4. Real Single-Variable Bottleneck Confirmation Experiments
    if (!this.stopRequested) {
      await this.runBottleneckExperiments(config, experiments, params);
    }

    return {
      lastReport: primaryVerifiedReport ?? primaryPassingReport ?? lastReport,
      verifiedScale: primaryVerifiedScale,
    };
  }

  private async runBottleneckExperiments(
    config: AssessmentConfig,
    experiments: BottleneckExperiment[],
    params: {
      onMemoryObservation: (bytes: number, level: MemoryBudgetLevel) => void;
      onThrottleFrame: () => void;
      onDeviceLost: () => void;
    },
  ): Promise<void> {
    const expWarmup = config.mode === 'quick' ? 0.3 : 0.8;
    const expSample = config.mode === 'quick' ? 0.8 : 2.0;

    const runQuickScenario = async (
      scenarioId: ScenarioId,
      resolution: [number, number],
      counts: WorkloadCounts,
      scenarioOptions: Record<string, unknown>,
    ): Promise<BenchmarkReportV1 | null> => {
      if (this.stopRequested) return null;
      const out = await this.runner.run(
        {
          scenarioId,
          profile: 'quick',
          seed: config.seed,
          resolution,
          warmupSeconds: expWarmup,
          durationSeconds: expSample,
          repeats: 1,
          qualityTier: config.qualityTier,
          counts,
          scenarioOptions,
        },
        {
          signal: this.abortController?.signal,
          isPaused: () => this.paused,
          onMetrics: (snap) => {
            if (snap.frameTimeMs > 250 && !this.paused) params.onThrottleFrame();
            params.onMemoryObservation(snap.memory.estimatedGpuBytes, snap.memory.budgetLevel);
          },
        },
      );
      const rep = out.reports[out.reports.length - 1] ?? null;
      if (rep && rep.errors.deviceLost > 0) params.onDeviceLost();
      return rep;
    };

    const expCounts = scaleArchetypeCounts(config.primaryArchetype, 0.5);

    // Experiment A: Draw submission batching (single unbatched vs by-material batched)
    const drawBase = await runQuickScenario('01-draw-submit', config.resolution, expCounts, {
      drawCount: 200,
      instanceCount: 200,
      batching: 'single',
    });
    const drawBatched = await runQuickScenario('01-draw-submit', config.resolution, expCounts, {
      drawCount: 10,
      instanceCount: 4000,
      batching: 'by-material',
    });
    if (drawBase && drawBatched) {
      const deltaPct =
        drawBase.metrics.frameTimeP95Ms > 0
          ? ((drawBatched.metrics.frameTimeP95Ms - drawBase.metrics.frameTimeP95Ms) /
              drawBase.metrics.frameTimeP95Ms) *
            100
          : 0;
      const cpuDeltaPct =
        drawBase.metrics.cpuMainP95Ms >= 4.0
          ? ((drawBatched.metrics.cpuMainP95Ms - drawBase.metrics.cpuMainP95Ms) /
              drawBase.metrics.cpuMainP95Ms) *
            100
          : 0;
      experiments.push({
        id: 'exp-draw-batching',
        name: 'Draw 合批对照实验',
        scenarioId: '01-draw-submit',
        hypothesis: '减少 Draw Call 数量与状态切换可显著降低 CPU 提交与帧时间',
        variableChanged: 'drawCount/batching',
        baselineValue: '200 draws (single)',
        experimentValue: '10 draws (by-material)',
        baselineFpsAvg: drawBase.metrics.fpsAvg,
        experimentFpsAvg: drawBatched.metrics.fpsAvg,
        baselineFrameTimeP95Ms: drawBase.metrics.frameTimeP95Ms,
        experimentFrameTimeP95Ms: drawBatched.metrics.frameTimeP95Ms,
        baselineCpuMainP95Ms: drawBase.metrics.cpuMainP95Ms,
        experimentCpuMainP95Ms: drawBatched.metrics.cpuMainP95Ms,
        baselineGpuFrameP95Ms: drawBase.metrics.gpuFrameP95Ms,
        experimentGpuFrameP95Ms: drawBatched.metrics.gpuFrameP95Ms,
        deltaFrameTimeP95Pct: deltaPct,
        supportsHypothesis: deltaPct <= -12 || cpuDeltaPct <= -20,
      });
    }

    // Experiment B: Resolution scaling (Full vs Half-Res)
    if (!this.stopRequested) {
      const halfRes: [number, number] = [
        Math.max(320, Math.floor(config.resolution[0] * 0.5)),
        Math.max(180, Math.floor(config.resolution[1] * 0.5)),
      ];
      const fullResRep = await runQuickScenario('08-integrated-city', config.resolution, expCounts, {});
      const halfResRep = await runQuickScenario('08-integrated-city', halfRes, expCounts, {});
      if (fullResRep && halfResRep) {
        const deltaPct =
          fullResRep.metrics.frameTimeP95Ms > 0
            ? ((halfResRep.metrics.frameTimeP95Ms - fullResRep.metrics.frameTimeP95Ms) /
                fullResRep.metrics.frameTimeP95Ms) *
              100
            : 0;
        const baseGpu = fullResRep.metrics.gpuFrameP95Ms;
        const expGpu = halfResRep.metrics.gpuFrameP95Ms;
        const gpuDeltaPct =
          baseGpu !== null && expGpu !== null && baseGpu >= 8.0
            ? ((expGpu - baseGpu) / baseGpu) * 100
            : 0;
        experiments.push({
          id: 'exp-resolution-scale',
          name: '渲染分辨率缩放对照实验',
          scenarioId: '08-integrated-city',
          hypothesis: '降低渲染分辨率可显著改善片元着色/Overdraw 瓶颈',
          variableChanged: 'resolution',
          baselineValue: `${config.resolution[0]}x${config.resolution[1]}`,
          experimentValue: `${halfRes[0]}x${halfRes[1]}`,
          baselineFpsAvg: fullResRep.metrics.fpsAvg,
          experimentFpsAvg: halfResRep.metrics.fpsAvg,
          baselineFrameTimeP95Ms: fullResRep.metrics.frameTimeP95Ms,
          experimentFrameTimeP95Ms: halfResRep.metrics.frameTimeP95Ms,
          baselineCpuMainP95Ms: fullResRep.metrics.cpuMainP95Ms,
          experimentCpuMainP95Ms: halfResRep.metrics.cpuMainP95Ms,
          baselineGpuFrameP95Ms: baseGpu,
          experimentGpuFrameP95Ms: expGpu,
          deltaFrameTimeP95Pct: deltaPct,
          supportsHypothesis: deltaPct <= -15 || gpuDeltaPct <= -20,
        });
      }
    }
  }

  private finalizeReport(input: {
    reportId: string;
    runId: string;
    status: AssessmentReportV1['status'];
    config: AssessmentConfig;
    startedAt: string;
    startMs: number;
    preflight: PreflightResult;
    stages: AssessmentStageRecord[];
    searchSteps: CapacitySearchStep[];
    experiments: BottleneckExperiment[];
    peakGpuBytes: number;
    peakMemoryLevel: MemoryBudgetLevel;
    integrity: IntegrityReport;
    verdictOverride?: AssessmentVerdict;
  }): AssessmentReportV1 {
    const finishedAt = new Date().toISOString();
    const durationMs = Math.max(0, performance.now() - input.startMs);
    const { config, stages, searchSteps, experiments, integrity, preflight } = input;

    const invalidated =
      input.status === 'cancelled' ||
      input.status === 'failed' ||
      input.status === 'blocked' ||
      integrity.visibilityInterrupted ||
      integrity.backgroundThrottlingDetected;

    const capacityAssessment = this.buildCapacityAssessment({
      config,
      searchSteps,
      invalidated,
    });

    const diagnostics = analyzeBottlenecks({
      stages,
      searchSteps,
      experiments,
      timestampQueryAvailable: preflight.timestampQueryAvailable,
      peakGpuBytes: input.peakGpuBytes,
      memoryBudgetLevel: input.peakMemoryLevel,
      targetFps: config.targetFps,
    });

    const measuredStages = stages.filter((s) => s.frameTimeP95Ms !== null);
    const fpsValues = measuredStages.map((s) => s.fpsAvg!).filter((v) => Number.isFinite(v));
    const p95Values = measuredStages.map((s) => s.frameTimeP95Ms!).filter((v) => Number.isFinite(v));
    const p99Values = measuredStages.map((s) => s.frameTimeP99Ms!).filter((v) => Number.isFinite(v));

    const deviceLostCount = stages.reduce((s, r) => s + r.errors.deviceLost, 0);
    const validationErrorCount = stages.reduce((s, r) => s + r.errors.validationErrors, 0);
    const shaderErrorCount = stages.reduce((s, r) => s + r.errors.shaderErrors, 0);
    const allocationErrorCount = stages.reduce((s, r) => s + r.errors.allocationErrors, 0);
    const failedStageCount = stages.filter((s) => s.status === 'failed').length;
    const warningCount = stages.filter((s) => s.status === 'warn').length;
    const completedStageCount = stages.filter(
      (s) => s.status === 'passed' || s.status === 'warn',
    ).length;

    let verdict: AssessmentVerdict;
    if (input.verdictOverride) {
      verdict = input.verdictOverride;
    } else if (input.status === 'cancelled') {
      verdict = 'incomplete';
    } else if (input.status === 'failed' || input.status === 'blocked' || deviceLostCount > 0 || failedStageCount > 0) {
      verdict = 'fail';
    } else if (integrity.visibilityInterrupted || integrity.backgroundThrottlingDetected) {
      verdict = 'invalid';
    } else if (warningCount > 0 || preflight.status === 'warning') {
      verdict = 'warn';
    } else {
      verdict = 'pass';
    }

    const deviceReport = this.deps.gpu?.deviceReport ?? fallbackDeviceReport();
    const environment = buildEnvironmentReport(deviceReport, {
      deviceLost: deviceLostCount > 0,
      userProvided: config.userProvidedHardwareNotes
        ? { gpuModel: config.userProvidedHardwareNotes }
        : undefined,
    });

    const anomalies: AnomalyRecord[] = [];
    let configuredDurationMs = 0;
    let actualDurationMs = 0;
    let totalValidFrames = 0;
    let totalDroppedFrames = 0;
    let stagesWithDurationMismatch = 0;
    const rawFrameSamples: RawFrameSample[] = [];
    const gpuPassSamples: GpuPassSample[] = [];

    for (const s of stages) {
      const rep = s.report;
      if (!rep) continue;
      if (rep.phaseTiming) {
        configuredDurationMs += rep.phaseTiming.configuredDurationMs;
        actualDurationMs += rep.phaseTiming.actualDurationMs;
        totalValidFrames += rep.phaseTiming.validSampleCount;
        totalDroppedFrames += rep.phaseTiming.droppedSampleCount;
      }
      const stageAnomalies = detectRepeatAnomalies({
        scope: s.id,
        phaseTiming: rep.phaseTiming,
        frameTimeP95Ms: s.frameTimeP95Ms,
        frameTimeP99Ms: s.frameTimeP99Ms,
        gpuQueryStats: rep.gpuQueryStats,
        minValidSamples: config.mode === 'quick' ? 5 : 15,
        aborted: s.status === 'incomplete' || s.status === 'skipped',
      });
      if (stageAnomalies.some((a) => a.code === 'DURATION_MISMATCH')) {
        stagesWithDurationMismatch++;
      }
      anomalies.push(...stageAnomalies);

      if (rep.rawFrameSamples && rawFrameSamples.length < 2000) {
        const take = Math.min(rep.rawFrameSamples.length, 2000 - rawFrameSamples.length);
        for (let k = 0; k < take; k++) {
          rawFrameSamples.push(rep.rawFrameSamples[k]!);
        }
      }
      if (rep.gpuPassSamples && gpuPassSamples.length < 2000) {
        const take = Math.min(rep.gpuPassSamples.length, 2000 - gpuPassSamples.length);
        for (let k = 0; k < take; k++) {
          gpuPassSamples.push(rep.gpuPassSamples[k]!);
        }
      }
    }

    const report: AssessmentReportV1 = {
      schemaVersion: '1.3.0',
      isRealMeasurement: true,
      reportId: input.reportId,
      runId: input.runId,
      status: input.status,
      testProfile: config.mode,
      startedAt: input.startedAt,
      finishedAt,
      durationMs,
      verdict,
      deviceReport,
      environment,
      preflight,
      config,
      stages,
      capacityAssessment,
      diagnostics,
      integrity,
      timingIntegrity: {
        configuredDurationMs,
        actualDurationMs,
        totalValidFrames,
        totalDroppedFrames,
        stagesWithDurationMismatch,
      },
      anomalies,
      resourceUsage: {
        trackedGpuBytesPeak: input.peakGpuBytes,
        note: '仅统计应用内已追踪的 WebGPU Buffer/Texture 估算占用，不等同于系统物理显存总量。',
      },
      rawSamples: {
        available: rawFrameSamples.length > 0 || gpuPassSamples.length > 0,
        frameSampleCount: rawFrameSamples.length,
        gpuPassSampleCount: gpuPassSamples.length,
        frameSamples: rawFrameSamples,
        gpuPassSamples,
      },
      summary: {
        overallFpsP50: percentileMedian(fpsValues),
        overallFrameTimeP95Ms: percentileMedian(p95Values),
        overallFrameTimeP99Ms: percentileMedian(p99Values),
        estimatedGpuResourceBytesPeak: input.peakGpuBytes > 0 ? input.peakGpuBytes : null,
        deviceLostCount,
        validationErrorCount,
        shaderErrorCount,
        allocationErrorCount,
        completedStageCount,
        totalStageCount: stages.length,
        failedStageCount,
        warningCount,
      },
    };

    this.lastReport = report;
    return report;
  }

  private buildCapacityAssessment(params: {
    config: AssessmentConfig;
    searchSteps: CapacitySearchStep[];
    invalidated: boolean;
  }): CapacityAssessment {
    const { config, searchSteps, invalidated } = params;
    const primary = config.primaryArchetype;
    const spec = CITY_ARCHETYPES[primary];

    const archSteps = searchSteps.filter((s) => s.archetypeId === primary);

    const buildTierRecommendation = (
      tierFps: 30 | 60,
      tierSteps: CapacitySearchStep[],
    ): FpsTierRecommendation => {
      const budgetMs = tierFps === 60 ? 16.67 : 33.33;
      const coarseAndRefine = tierSteps.filter((s) => s.phase === 'coarse' || s.phase === 'refine');
      const hasUpperFail = coarseAndRefine.some((s) => !s.passed);
      const passingSteps = coarseAndRefine.filter((s) => s.passed);
      const bestPassingStep =
        passingSteps.length > 0
          ? passingSteps.reduce((a, b) => (b.scaleFactor > a.scaleFactor ? b : a))
          : null;
      const maxTestedScaleFactor =
        tierSteps.length > 0
          ? tierSteps.reduce((m, s) => Math.max(m, s.scaleFactor), 0)
          : null;

      const verify1 = tierSteps.find((s) => s.phase === 'verify-1');
      const verify2 = tierSteps.find((s) => s.phase === 'verify-2');
      const verify3 = tierSteps.find((s) => s.phase === 'verify-3');
      const verifyRounds = [verify1, verify2, verify3].filter(Boolean);
      const verify1Passed = Boolean(verify1?.passed);
      const verify2Passed = Boolean(verify2?.passed);
      const verifyDisagreed =
        verifyRounds.length >= 2 &&
        verifyRounds.some((v) => v!.passed) &&
        verifyRounds.some((v) => !v!.passed);

      const status: CapacityStatus = verifyDisagreed
        ? 'unstable'
        : evaluateCapacityStatus({
            hasUpperFail,
            verify1Passed,
            verify2Passed,
            bestPassingScale: bestPassingStep ? bestPassingStep.scaleFactor : null,
            invalidated,
          });

      const measuredCounts = bestPassingStep ? bestPassingStep.counts : null;
      const measuredStable = measuredCounts
        ? {
            buildings: measuredCounts.buildings,
            trees: measuredCounts.trees,
            roadSegments: measuredCounts.roadSegments,
            activeVehicles: measuredCounts.vehicles,
            visiblePedestrians: measuredCounts.pedestrians,
            regionalTrafficAgents: measuredCounts.regionalTrafficAgents,
            residentChunks: measuredCounts.chunks,
            renderScale: 1.0,
            lodPreset: spec.lodPreset,
          }
        : null;

      const recommendedRuntimeBudget = measuredCounts
        ? applySafetyMargin(measuredCounts, config.safetyMarginPct, spec.lodPreset)
        : null;

      return {
        targetFps: tierFps,
        frameTimeP95BudgetMs: budgetMs,
        status,
        measuredStable,
        recommendedRuntimeBudget,
        maxTestedScaleFactor,
        verifiedScaleFactor: bestPassingStep ? bestPassingStep.scaleFactor : null,
        stopReason:
          status === 'confirmed'
            ? '找到上限拐点并通过候选复验'
            : status === 'unstable'
              ? '候选规模多轮复验结果不一致（unstable），建议降档或重测'
              : status === 'at-least'
                ? '所有已测档位均通过（尚未触及上限拐点或未完成多轮复验）'
                : status === 'not-reached'
                  ? `最低测试档位未达到 ${tierFps} FPS (P95 <= ${budgetMs}ms) 门槛`
                  : '测试中断或环境干扰导致容量结果无效',
      };
    };

    const steps30 = archSteps.filter((s) => s.targetFps === 30);
    const steps60 = archSteps.filter((s) => s.targetFps === 60);

    const target30Fps = buildTierRecommendation(
      30,
      steps30.length > 0
        ? steps30
        : archSteps.map((s) => ({
            ...s,
            targetFps: 30,
            frameTimeP95BudgetMs: 33.33,
            passed: s.frameTimeP95Ms <= 33.33 && s.fpsAvg > 0,
          })),
    );
    const target60Fps = steps60.length > 0 ? buildTierRecommendation(60, steps60) : null;
    const primaryTier = config.targetFps === 60 && target60Fps ? target60Fps : target30Fps;

    const byArchetype: Partial<Record<CityArchetypeId, FpsTierRecommendation>> = {
      [primary]: primaryTier,
    };

    return {
      primaryArchetype: primary,
      archetypes: config.archetypes.map((id) => CITY_ARCHETYPES[id]),
      capacityStatus: primaryTier.status,
      target30Fps,
      target60Fps,
      searchSteps,
      byArchetype,
    };
  }

  private async sleepWithPauseAndAbort(ms: number): Promise<void> {
    let remaining = ms;
    while (remaining > 0 && !this.stopRequested) {
      if (this.paused) {
        await new Promise((r) => setTimeout(r, 40));
        continue;
      }
      const chunk = Math.min(40, remaining);
      await new Promise((r) => setTimeout(r, chunk));
      remaining -= chunk;
    }
  }
}
