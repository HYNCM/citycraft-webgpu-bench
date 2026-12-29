import { scaleArchetypeCounts } from './archetypes.js';
import type { CityArchetypeId } from './assessment-types.js';
import {
  BenchmarkRunner,
  type BenchmarkRunnerDeps,
} from './benchmark-runner.js';
import {
  buildEnvironmentReport,
  type EnvironmentReport,
} from '../core/environment-profiler.js';
import type {
  AnomalyRecord,
  DeviceReport,
  ErrorCounts,
  GpuPassTimingStats,
  MemoryBudgetLevel,
  MetricsSnapshot,
  QualityTier,
  ScenarioId,
  ScenarioKind,
  ScenarioRunConfig,
  V13CapacityStatus,
  WorkloadCounts,
} from '../data/schemas/types.js';
import { detectCeilingScalingAnomalies } from '../metrics/anomaly-detector.js';

export type CeilingProbeId =
  | 'max-buildings'
  | 'max-trees'
  | 'max-draw-calls'
  | 'max-compute-agents'
  | 'max-city-scale'
  | 'max-gpu-buffer-pool';

export type CeilingCriterion = 'auto-gpu-or-frame' | 'frame-p95-only';

export type CeilingStatus =
  | 'confirmed'
  | 'safe-cap-reached'
  | 'error-stopped'
  | 'not-reached'
  | 'aborted'
  | 'unstable';

export interface CeilingProbeConfig {
  targetFps: 30 | 60;
  qualityTier: QualityTier;
  criterion: CeilingCriterion;
  archetype: CityArchetypeId;
  resolution: [number, number];
  seed: number;
  safetyMarginPct: number;
  maxGpuMemoryCapMb: number;
  warmupSeconds: number;
  sampleSeconds: number;
  binaryRefineSteps: number;
  verificationRounds?: number;
  stepCooldownMs?: number;
  probes: CeilingProbeId[];
}

export interface HardwareLimitsSummary {
  maxBufferSizeBytes: number;
  maxStorageBufferBindingSizeBytes: number;
  theoreticalMaxInstances32B: number;
  maxTextureDimension2D: number;
  maxTextureArrayLayers: number;
  maxComputeWorkgroupSizeX: number;
  maxComputeInvocationsPerWorkgroup: number;
  maxBindGroups: number;
  maxStorageBuffersPerShaderStage: number;
  timestampQuerySupported: boolean;
}

export interface CeilingStepMeasurement {
  stepIndex: number;
  phase: 'exponential' | 'binary-refine' | 'verify';
  value: number;
  displayValue: string;
  fpsAvg: number | null;
  frameTimeP50Ms?: number | null;
  frameTimeP95Ms: number | null;
  frameTimeP99Ms?: number | null;
  cpuMainP95Ms: number | null;
  gpuFrameP95Ms: number | null;
  estimatedGpuBytes: number;
  validSampleCount?: number;
  droppedSampleCount?: number;
  actualDurationMs?: number;
  configuredDurationMs?: number;
  notApplicableReason?: string | null;
  gpuPassStats?: GpuPassTimingStats[];
  passed: boolean;
  stopReason: string | null;
}

export interface CeilingCandidateVerification {
  roundsConfigured: number;
  roundsCompleted: number;
  passedRounds: number;
  p95VariancePct: number | null;
  status: 'verified' | 'unstable' | 'skipped';
}

export interface CeilingProbeResult {
  id: CeilingProbeId;
  kind: ScenarioKind;
  title: string;
  unit: string;
  status: CeilingStatus;
  v13Status: V13CapacityStatus;
  measuredMax: number | null;
  recommendedSafe: number | null;
  safeCap: number;
  firstFailValue: number | null;
  peakGpuP95Ms: number | null;
  peakFrameP95Ms: number | null;
  peakCpuP95Ms: number | null;
  peakEstimatedGpuBytes: number;
  verification?: CeilingCandidateVerification;
  steps: CeilingStepMeasurement[];
  summary: string;
}

export interface ResourceCeilingReport {
  schemaVersion: '1.2.0' | '1.3.0';
  reportId: string;
  timestamp: string;
  durationMs: number;
  status: 'completed' | 'aborted';
  isRealMeasurement: true;
  deviceReport: DeviceReport;
  environment?: EnvironmentReport;
  timingIntegrity?: {
    configuredDurationMs: number;
    actualDurationMs: number;
    totalValidFrames: number;
    totalDroppedFrames: number;
    minValidFramesMet: boolean;
  };
  anomalies?: AnomalyRecord[];
  resourceUsage?: {
    trackedGpuBytesPeak: number;
    allocationProbePeakBytes?: number;
    disclaimer: string;
  };
  rawSamplesSummary?: {
    available: boolean;
    frameSampleCount: number;
    gpuPassSampleCount: number;
  };
  config: CeilingProbeConfig;
  hardwareLimits: HardwareLimitsSummary;
  results: CeilingProbeResult[];
}

export interface CeilingProbeCallbacks {
  onProbeStart?: (probeId: CeilingProbeId, index: number, total: number) => void;
  onStepComplete?: (probeId: CeilingProbeId, step: CeilingStepMeasurement) => void;
  onProbeComplete?: (result: CeilingProbeResult, index: number, total: number) => void;
  onMetrics?: (snapshot: MetricsSnapshot, probeId: CeilingProbeId) => void;
  onLog?: (message: string, level?: 'INFO' | 'WARN' | 'ERROR') => void;
}

export interface CeilingProbeMeta {
  id: CeilingProbeId;
  kind: ScenarioKind;
  title: string;
  unit: string;
  description: string;
}

export const CEILING_PROBE_META: Record<CeilingProbeId, CeilingProbeMeta> = {
  'max-buildings': {
    id: 'max-buildings',
    kind: 'render',
    title: '最大建筑实例上限',
    unit: '栋',
    description: '指数递增建筑实例数（PBR + GPU Compaction），探测几何与像素渲染上限。',
  },
  'max-trees': {
    id: 'max-trees',
    kind: 'render',
    title: '最大植被实例上限',
    unit: '株',
    description: '指数递增 Alpha-Cutout 树木实例数，探测植被 Overdraw 与剔除上限。',
  },
  'max-draw-calls': {
    id: 'max-draw-calls',
    kind: 'render',
    title: '最大 Draw Call 上限',
    unit: 'Draws',
    description: '指数递增逐帧 Draw Call 与 BindGroup 切换次数，探测 CPU 提交上限。',
  },
  'max-compute-agents': {
    id: 'max-compute-agents',
    kind: 'compute',
    title: '最大 GPU Compute 代理上限',
    unit: '辆',
    description: '指数递增 WGSL Compute 车辆代理数，探测 Storage Buffer 计算与渲染上限。',
  },
  'max-city-scale': {
    id: 'max-city-scale',
    kind: 'integrated',
    title: '综合城市场景极限倍率',
    unit: '×',
    description: '按所选城市原型同步倍增建筑/植被/车辆/行人，探测综合城市承载极限。',
  },
  'max-gpu-buffer-pool': {
    id: 'max-gpu-buffer-pool',
    kind: 'allocation',
    title: '安全可分配 GPU Buffer 上限',
    unit: 'MB',
    description: '在安全上限与 out-of-memory ErrorScope 保护下逐块探测可用显存池余量，结束后立即释放。',
  },
};

export const ALL_CEILING_PROBES: readonly CeilingProbeId[] = [
  'max-buildings',
  'max-trees',
  'max-draw-calls',
  'max-compute-agents',
  'max-city-scale',
  'max-gpu-buffer-pool',
];

export const DEFAULT_CEILING_CONFIG: CeilingProbeConfig = {
  targetFps: 30,
  qualityTier: 'standard',
  criterion: 'auto-gpu-or-frame',
  archetype: 'balanced',
  resolution: [1920, 1080],
  seed: 20261229,
  safetyMarginPct: 20,
  maxGpuMemoryCapMb: 1024,
  warmupSeconds: 0.35,
  sampleSeconds: 0.9,
  binaryRefineSteps: 3,
  verificationRounds: 3,
  stepCooldownMs: 160,
  probes: [...ALL_CEILING_PROBES],
};

const CEILING_STORAGE_KEY = 'citycraft-bench-ceiling-v1';

function createReportId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `ceiling-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

export function getFrameP95BudgetLimitMs(targetFps: 30 | 60): number {
  return targetFps === 60 ? 17.5 : 34.3;
}

function sumErrors(errors: ErrorCounts): number {
  return (
    errors.deviceLost +
    errors.validationErrors +
    errors.shaderErrors +
    errors.allocationErrors
  );
}

function formatProbeValue(probeId: CeilingProbeId, value: number): string {
  if (probeId === 'max-city-scale') {
    return `${value.toFixed(2)}×`;
  }
  if (probeId === 'max-gpu-buffer-pool') {
    return `${Math.round(value)} MB`;
  }
  return Math.round(value).toLocaleString('en-US');
}

function formatValueWithUnit(probeId: CeilingProbeId, value: number): string {
  if (probeId === 'max-city-scale') {
    return `${value.toFixed(2)}×`;
  }
  if (probeId === 'max-gpu-buffer-pool') {
    return `${Math.round(value)} MB`;
  }
  return `${Math.round(value).toLocaleString('en-US')} ${CEILING_PROBE_META[probeId].unit}`;
}

function applySafeDiscount(
  probeId: CeilingProbeId,
  measuredMax: number,
  safetyMarginPct: number,
): number {
  const clamped = Math.max(0, Math.min(80, safetyMarginPct));
  const factor = (100 - clamped) / 100;
  if (probeId === 'max-city-scale') {
    return Number(Math.max(0.1, measuredMax * factor).toFixed(2));
  }
  return Math.max(1, Math.floor(measuredMax * factor));
}

export function extractHardwareLimitsSummary(
  deviceReport: DeviceReport,
): HardwareLimitsSummary {
  const limits = deviceReport.limits ?? {};
  const maxBufferSizeBytes =
    typeof limits.maxBufferSize === 'number' && limits.maxBufferSize > 0
      ? limits.maxBufferSize
      : 268435456;
  const maxStorageBufferBindingSizeBytes =
    typeof limits.maxStorageBufferBindingSize === 'number' &&
    limits.maxStorageBufferBindingSize > 0
      ? limits.maxStorageBufferBindingSize
      : 134217728;

  return {
    maxBufferSizeBytes,
    maxStorageBufferBindingSizeBytes,
    theoreticalMaxInstances32B: Math.floor(maxStorageBufferBindingSizeBytes / 32),
    maxTextureDimension2D:
      typeof limits.maxTextureDimension2D === 'number' ? limits.maxTextureDimension2D : 8192,
    maxTextureArrayLayers:
      typeof limits.maxTextureArrayLayers === 'number' ? limits.maxTextureArrayLayers : 256,
    maxComputeWorkgroupSizeX:
      typeof limits.maxComputeWorkgroupSizeX === 'number'
        ? limits.maxComputeWorkgroupSizeX
        : 256,
    maxComputeInvocationsPerWorkgroup:
      typeof limits.maxComputeInvocationsPerWorkgroup === 'number'
        ? limits.maxComputeInvocationsPerWorkgroup
        : 256,
    maxBindGroups: typeof limits.maxBindGroups === 'number' ? limits.maxBindGroups : 4,
    maxStorageBuffersPerShaderStage:
      typeof limits.maxStorageBuffersPerShaderStage === 'number'
        ? limits.maxStorageBuffersPerShaderStage
        : 8,
    timestampQuerySupported: Boolean(deviceReport.timestampQuery),
  };
}

interface ProbeSpec {
  id: CeilingProbeId;
  scenarioId: ScenarioId;
  startValue: number;
  multiplier: number;
  safeCap: number;
  isFloatScale?: boolean;
  fixedLadder?: readonly number[];
  minRefineStep: number;
  buildRunConfig: (
    value: number,
    config: CeilingProbeConfig,
  ) => ScenarioRunConfig;
}

function buildProbeSpec(
  probeId: CeilingProbeId,
  limits: HardwareLimitsSummary,
  config: CeilingProbeConfig,
): ProbeSpec {
  const maxStorage = limits.maxStorageBufferBindingSizeBytes;
  const isRealistic = config.qualityTier === 'realistic-game';
  const gpuHeavyWarmup = isRealistic
    ? Math.max(config.warmupSeconds, 0.55)
    : config.warmupSeconds;
  const common = {
    seed: config.seed,
    resolution: [config.resolution[0], config.resolution[1]] as [number, number],
    warmupSeconds: config.warmupSeconds,
    durationSeconds: config.sampleSeconds,
    repeats: 1,
    profile: 'quick' as const,
    qualityTier: config.qualityTier,
  };

  switch (probeId) {
    case 'max-buildings': {
      const cap = Math.max(
        30_000,
        Math.min(600_000, Math.floor((maxStorage * 0.7) / 32)),
      );
      return {
        id: probeId,
        scenarioId: '02-building-density',
        startValue: isRealistic ? 2_500 : 15_000,
        multiplier: 2,
        safeCap: cap,
        minRefineStep: isRealistic ? 500 : 2_500,
        buildRunConfig: (val) => ({
          ...common,
          warmupSeconds: gpuHeavyWarmup,
          scenarioId: '02-building-density',
          counts: { buildings: Math.round(val), chunks: 400 },
          scenarioOptions: {
            grouping: 'by-archetype',
            material: 'pbr',
            culling: 'gpu-compact-indirect',
            useLod: true,
          },
        }),
      };
    }
    case 'max-trees': {
      const cap = Math.max(
        50_000,
        Math.min(1_000_000, Math.floor((maxStorage * 0.7) / 32)),
      );
      return {
        id: probeId,
        scenarioId: '03-vegetation-density',
        startValue: isRealistic ? 10_000 : 30_000,
        multiplier: 2,
        safeCap: cap,
        minRefineStep: isRealistic ? 2_000 : 5_000,
        buildRunConfig: (val) => ({
          ...common,
          warmupSeconds: gpuHeavyWarmup,
          scenarioId: '03-vegetation-density',
          counts: { trees: Math.round(val), chunks: 400 },
          scenarioOptions: {
            shaderMode: 'alpha-cutout',
            speciesBatching: 'multi',
            culling: 'gpu-compact-indirect',
          },
        }),
      };
    }
    case 'max-draw-calls': {
      return {
        id: probeId,
        scenarioId: '01-draw-submit',
        startValue: 200,
        multiplier: 2,
        safeCap: 16_000,
        minRefineStep: 50,
        buildRunConfig: (val) => {
          const draws = Math.max(1, Math.round(val));
          return {
            ...common,
            scenarioId: '01-draw-submit',
            scenarioOptions: {
              drawCount: draws,
              instanceCount: Math.max(draws, 1000),
              batching: 'by-material',
              multiPipeline: false,
              multiBindGroup: true,
            },
          };
        },
      };
    }
    case 'max-compute-agents': {
      const cap = Math.max(
        10_000,
        Math.min(250_000, Math.floor((maxStorage * 0.6) / 32)),
      );
      return {
        id: probeId,
        scenarioId: '05-vehicle-compute',
        startValue: 2_000,
        multiplier: 2.5,
        safeCap: cap,
        minRefineStep: 500,
        buildRunConfig: (val) => ({
          ...common,
          scenarioId: '05-vehicle-compute',
          counts: { vehicles: Math.round(val), chunks: 400 },
          scenarioOptions: {
            path: 'gpu-compute',
            workgroupSize: 64,
            sampledReadback: false,
          },
        }),
      };
    }
    case 'max-city-scale': {
      return {
        id: probeId,
        scenarioId: '08-integrated-city',
        startValue: isRealistic ? 0.5 : 1.0,
        multiplier: 2,
        safeCap: 12.0,
        isFloatScale: true,
        fixedLadder: isRealistic
          ? [0.5, 1.0, 2.0, 4.0, 6.0, 8.0, 12.0]
          : [1.0, 2.0, 4.0, 6.0, 8.0, 12.0],
        minRefineStep: 0.25,
        buildRunConfig: (val, cfg) => {
          const scaled = scaleArchetypeCounts(cfg.archetype, val);
          const clamped: WorkloadCounts = {
            ...scaled,
            // Keep road/chunk generation fast while scaling instanced entities freely
            roadSegments: Math.min(40_000, scaled.roadSegments),
            chunks: Math.min(900, Math.max(25, scaled.chunks)),
          };
          return {
            ...common,
            warmupSeconds: gpuHeavyWarmup,
            scenarioId: '08-integrated-city',
            counts: clamped,
          };
        },
      };
    }
    case 'max-gpu-buffer-pool': {
      const capMb = Math.max(128, Math.min(2048, Math.round(config.maxGpuMemoryCapMb)));
      return {
        id: probeId,
        scenarioId: '00-device-baseline',
        startValue: 64,
        multiplier: 1,
        safeCap: capMb,
        minRefineStep: 64,
        buildRunConfig: () => ({
          ...common,
          scenarioId: '00-device-baseline',
        }),
      };
    }
  }
}

export function saveLatestCeilingReport(report: ResourceCeilingReport): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(CEILING_STORAGE_KEY, JSON.stringify(report));
    return true;
  } catch {
    return false;
  }
}

export function loadLatestCeilingReport(): ResourceCeilingReport | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(CEILING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ResourceCeilingReport>;
    if (
      parsed &&
      (parsed.schemaVersion === '1.2.0' || parsed.schemaVersion === '1.3.0') &&
      parsed.isRealMeasurement === true &&
      Array.isArray(parsed.results)
    ) {
      if (parsed.config && !parsed.config.qualityTier) {
        parsed.config.qualityTier = 'standard';
      }
      return parsed as ResourceCeilingReport;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Exponential escalation + binary-search refinement prober to measure real
 * hardware/performance ceilings on the active WebGPU device.
 */
export class ResourceCeilingProber {
  private readonly deps: BenchmarkRunnerDeps;
  private readonly runner: BenchmarkRunner;
  private running = false;
  private stopRequested = false;
  private abortController: AbortController | null = null;

  constructor(deps: BenchmarkRunnerDeps, runner?: BenchmarkRunner) {
    this.deps = deps;
    this.runner = runner ?? new BenchmarkRunner(deps);
  }

  isRunning(): boolean {
    return this.running;
  }

  stop(): void {
    this.stopRequested = true;
    this.abortController?.abort();
    this.runner.requestStop();
  }

  async start(
    config: CeilingProbeConfig,
    callbacks: CeilingProbeCallbacks = {},
  ): Promise<ResourceCeilingReport> {
    if (this.running) {
      throw new Error('ResourceCeilingProber is already running.');
    }

    this.running = true;
    this.stopRequested = false;
    this.abortController = new AbortController();

    const startMs = performance.now();
    const limits = extractHardwareLimitsSummary(this.deps.gpu.deviceReport);
    const probes =
      config.probes.length > 0 ? config.probes : [...ALL_CEILING_PROBES];
    const results: CeilingProbeResult[] = [];

    const cooldownMs = Math.max(0, config.stepCooldownMs ?? 160);

    try {
      for (let i = 0; i < probes.length; i++) {
        const probeId = probes[i]!;
        if (this.stopRequested || this.deps.errors.isDeviceLost()) {
          break;
        }
        if (i > 0) {
          await this.settleBetweenSteps(cooldownMs);
          if (this.stopRequested || this.deps.errors.isDeviceLost()) {
            break;
          }
        }
        callbacks.onProbeStart?.(probeId, i, probes.length);
        callbacks.onLog?.(
          `开始探测 [${i + 1}/${probes.length}] ${CEILING_PROBE_META[probeId].title}`,
          'INFO',
        );

        const result =
          probeId === 'max-gpu-buffer-pool'
            ? await this.runGpuBufferPoolProbe(config, limits, callbacks)
            : await this.runScenarioCeilingProbe(probeId, config, limits, callbacks);

        results.push(result);
        callbacks.onProbeComplete?.(result, i, probes.length);
        callbacks.onLog?.(
          `完成 ${CEILING_PROBE_META[probeId].title}: ${result.summary}`,
          result.status === 'error-stopped' ? 'WARN' : 'INFO',
        );
      }

      const environment = buildEnvironmentReport(this.deps.gpu.deviceReport, {
        deviceLost: this.deps.errors.isDeviceLost(),
      });
      const anomalies: AnomalyRecord[] = [];
      let totalConfiguredMs = 0;
      let totalActualMs = 0;
      let totalValidFrames = 0;
      let totalDroppedFrames = 0;
      let totalGpuPassSamples = 0;
      let renderPeakBytes = 0;
      let allocationPeakBytes = 0;

      for (const r of results) {
        if (r.kind === 'allocation') {
          if (r.peakEstimatedGpuBytes > allocationPeakBytes) {
            allocationPeakBytes = r.peakEstimatedGpuBytes;
          }
        } else {
          if (r.peakEstimatedGpuBytes > renderPeakBytes) {
            renderPeakBytes = r.peakEstimatedGpuBytes;
          }
          anomalies.push(...detectCeilingScalingAnomalies(r.id, r.steps));
          for (const s of r.steps) {
            totalConfiguredMs += s.configuredDurationMs ?? 0;
            totalActualMs += s.actualDurationMs ?? 0;
            totalValidFrames += s.validSampleCount ?? 0;
            totalDroppedFrames += s.droppedSampleCount ?? 0;
            if (s.gpuPassStats) {
              for (const ps of s.gpuPassStats) {
                totalGpuPassSamples += ps.sampleCount;
              }
            }
          }
        }
      }

      const report: ResourceCeilingReport = {
        schemaVersion: '1.3.0',
        reportId: createReportId(),
        timestamp: new Date().toISOString(),
        durationMs: Math.max(0, performance.now() - startMs),
        status: this.stopRequested ? 'aborted' : 'completed',
        isRealMeasurement: true,
        deviceReport: this.deps.gpu.deviceReport,
        environment,
        timingIntegrity: {
          configuredDurationMs: totalConfiguredMs,
          actualDurationMs: totalActualMs,
          totalValidFrames,
          totalDroppedFrames,
          minValidFramesMet:
            totalValidFrames > 0 ||
            results.every((r) => r.kind === 'allocation'),
        },
        anomalies,
        resourceUsage: {
          trackedGpuBytesPeak: renderPeakBytes > 0 ? renderPeakBytes : allocationPeakBytes,
          allocationProbePeakBytes: allocationPeakBytes,
          disclaimer:
            'trackedGpuBytesPeak 统计渲染/计算场景内已追踪的 WebGPU Buffer/Texture 峰值；缓冲池探测峰值单独记录于 allocationProbePeakBytes，不等同于系统物理显存总量。',
        },
        rawSamplesSummary: {
          available: totalValidFrames > 0 || totalGpuPassSamples > 0,
          frameSampleCount: totalValidFrames + totalDroppedFrames,
          gpuPassSampleCount: totalGpuPassSamples,
        },
        config: {
          ...config,
          resolution: [config.resolution[0], config.resolution[1]],
          probes: [...probes],
        },
        hardwareLimits: limits,
        results,
      };
      return report;
    } finally {
      this.running = false;
      this.abortController = null;
    }
  }

  private async settleBetweenSteps(cooldownMs: number): Promise<void> {
    if (this.stopRequested) return;
    try {
      const queue = this.deps.gpu.device?.queue as
        | { onSubmittedWorkDone?: () => Promise<void> }
        | undefined;
      if (queue && typeof queue.onSubmittedWorkDone === 'function') {
        await queue.onSubmittedWorkDone();
      }
    } catch {
      // Ignore queue drain errors during shutdown
    }
    let remaining = Math.max(0, cooldownMs);
    while (remaining > 0 && !this.stopRequested) {
      const chunk = Math.min(40, remaining);
      await new Promise((resolve) => setTimeout(resolve, chunk));
      remaining -= chunk;
    }
  }

  private evaluateStepPass(
    probeId: CeilingProbeId,
    frameTimeP95Ms: number,
    cpuMainP95Ms: number,
    gpuFrameP95Ms: number | null,
    fpsAvg: number,
    memLevel: MemoryBudgetLevel,
    errors: ErrorCounts,
    config: CeilingProbeConfig,
  ): { passed: boolean; stopReason: string | null } {
    const budgetMs = 1000 / config.targetFps;
    const frameBudgetLimitMs = getFrameP95BudgetLimitMs(config.targetFps);
    if (errors.deviceLost > 0) {
      return { passed: false, stopReason: 'device-lost' };
    }
    if (sumErrors(errors) > 0) {
      return { passed: false, stopReason: 'gpu-validation-or-alloc-error' };
    }
    if (memLevel === 'critical') {
      return { passed: false, stopReason: 'memory-budget-critical' };
    }
    if (fpsAvg <= 0) {
      return { passed: false, stopReason: 'zero-fps' };
    }
    if (frameTimeP95Ms > frameBudgetLimitMs) {
      return {
        passed: false,
        stopReason: `Frame P95 ${frameTimeP95Ms.toFixed(2)}ms > ${frameBudgetLimitMs.toFixed(1)}ms (VSync 容差)`,
      };
    }

    if (
      config.criterion === 'auto-gpu-or-frame' &&
      this.deps.gpu.timestampQuerySupported &&
      gpuFrameP95Ms !== null &&
      gpuFrameP95Ms > budgetMs
    ) {
      return {
        passed: false,
        stopReason: `GPU P95 ${gpuFrameP95Ms.toFixed(2)}ms > ${budgetMs.toFixed(1)}ms`,
      };
    }

    if (config.criterion === 'auto-gpu-or-frame' && probeId === 'max-draw-calls') {
      const cpuLimit = Math.min(budgetMs * 0.75, 16.0);
      if (cpuMainP95Ms > cpuLimit) {
        return {
          passed: false,
          stopReason: `CPU P95 ${cpuMainP95Ms.toFixed(2)}ms > ${cpuLimit.toFixed(1)}ms`,
        };
      }
    }

    return { passed: true, stopReason: null };
  }

  private async runScenarioCeilingProbe(
    probeId: CeilingProbeId,
    config: CeilingProbeConfig,
    limits: HardwareLimitsSummary,
    callbacks: CeilingProbeCallbacks,
  ): Promise<CeilingProbeResult> {
    const meta = CEILING_PROBE_META[probeId];
    const spec = buildProbeSpec(probeId, limits, config);
    const steps: CeilingStepMeasurement[] = [];

    let stepIndex = 0;
    let lastPassValue: number | null = null;
    let firstFailValue: number | null = null;
    let hitError = false;
    let peakGpuP95Ms: number | null = null;
    let peakFrameP95Ms: number | null = null;
    let peakCpuP95Ms: number | null = null;
    let peakEstimatedGpuBytes = 0;

    const cooldownMs = Math.max(0, config.stepCooldownMs ?? 160);

    const executeValue = async (
      value: number,
      phase: CeilingStepMeasurement['phase'],
    ): Promise<CeilingStepMeasurement | null> => {
      if (this.stopRequested || this.deps.errors.isDeviceLost()) {
        return null;
      }

      if (stepIndex > 0) {
        await this.settleBetweenSteps(cooldownMs);
        if (this.stopRequested || this.deps.errors.isDeviceLost()) {
          return null;
        }
      }

      let stepMemLevel: MemoryBudgetLevel = 'ok';
      let stepPeakBytes = 0;
      const runCfg = spec.buildRunConfig(value, config);

      try {
        const out = await this.runner.run(runCfg, {
          signal: this.abortController?.signal,
          onMetrics: (snap) => {
            if (snap.memory.budgetLevel === 'critical') stepMemLevel = 'critical';
            else if (snap.memory.budgetLevel === 'warning' && stepMemLevel === 'ok') {
              stepMemLevel = 'warning';
            }
            if (snap.memory.estimatedGpuBytes > stepPeakBytes) {
              stepPeakBytes = snap.memory.estimatedGpuBytes;
            }
            callbacks.onMetrics?.(snap, probeId);
          },
        });

        const rep = out.reports[out.reports.length - 1];
        if (!rep || out.aborted) {
          return null;
        }

        const evalRes = this.evaluateStepPass(
          probeId,
          rep.metrics.frameTimeP95Ms,
          rep.metrics.cpuMainP95Ms,
          rep.metrics.gpuFrameP95Ms,
          rep.metrics.fpsAvg,
          stepMemLevel,
          rep.errors,
          config,
        );

        if (sumErrors(rep.errors) > 0) {
          hitError = true;
        }

        const step: CeilingStepMeasurement = {
          stepIndex: stepIndex++,
          phase,
          value,
          displayValue: formatProbeValue(probeId, value),
          fpsAvg: rep.metrics.fpsAvg,
          frameTimeP50Ms: rep.metrics.frameTimeP50Ms,
          frameTimeP95Ms: rep.metrics.frameTimeP95Ms,
          frameTimeP99Ms: rep.metrics.frameTimeP99Ms,
          cpuMainP95Ms: rep.metrics.cpuMainP95Ms,
          gpuFrameP95Ms: rep.metrics.gpuFrameP95Ms,
          estimatedGpuBytes: Math.max(stepPeakBytes, rep.metrics.estimatedGpuBytes),
          validSampleCount: rep.phaseTiming?.validSampleCount ?? 0,
          droppedSampleCount: rep.phaseTiming?.droppedSampleCount ?? 0,
          actualDurationMs: rep.phaseTiming?.actualDurationMs ?? 0,
          configuredDurationMs:
            rep.phaseTiming?.configuredDurationMs ?? runCfg.durationSeconds * 1000,
          notApplicableReason: null,
          ...(rep.gpuPassStats ? { gpuPassStats: rep.gpuPassStats } : {}),
          passed: evalRes.passed,
          stopReason: evalRes.stopReason,
        };

        steps.push(step);
        callbacks.onStepComplete?.(probeId, step);

        if (evalRes.passed) {
          if (
            peakFrameP95Ms === null ||
            (step.frameTimeP95Ms !== null && step.frameTimeP95Ms > peakFrameP95Ms)
          ) {
            peakFrameP95Ms = step.frameTimeP95Ms;
          }
          if (
            peakCpuP95Ms === null ||
            (step.cpuMainP95Ms !== null && step.cpuMainP95Ms > peakCpuP95Ms)
          ) {
            peakCpuP95Ms = step.cpuMainP95Ms;
          }
          if (
            step.gpuFrameP95Ms !== null &&
            (peakGpuP95Ms === null || step.gpuFrameP95Ms > peakGpuP95Ms)
          ) {
            peakGpuP95Ms = step.gpuFrameP95Ms;
          }
          if (step.estimatedGpuBytes > peakEstimatedGpuBytes) {
            peakEstimatedGpuBytes = step.estimatedGpuBytes;
          }
        }

        return step;
      } catch (err) {
        hitError = true;
        const msg = err instanceof Error ? err.message : String(err);
        const failStep: CeilingStepMeasurement = {
          stepIndex: stepIndex++,
          phase,
          value,
          displayValue: formatProbeValue(probeId, value),
          fpsAvg: 0,
          frameTimeP95Ms: 0,
          cpuMainP95Ms: 0,
          gpuFrameP95Ms: null,
          estimatedGpuBytes: stepPeakBytes,
          passed: false,
          stopReason: msg,
        };
        steps.push(failStep);
        callbacks.onStepComplete?.(probeId, failStep);
        return failStep;
      }
    };

    // 1. Exponential Escalation
    if (spec.fixedLadder) {
      for (const candidate of spec.fixedLadder) {
        if (candidate > spec.safeCap) break;
        const step = await executeValue(candidate, 'exponential');
        if (!step) break;
        if (step.passed) {
          lastPassValue = candidate;
        } else {
          firstFailValue = candidate;
          break;
        }
      }
    } else {
      let current = spec.startValue;
      while (current <= spec.safeCap && !this.stopRequested) {
        const step = await executeValue(current, 'exponential');
        if (!step) break;
        if (step.passed) {
          lastPassValue = current;
          if (current >= spec.safeCap) {
            break;
          }
          const nextRaw = Math.round(current * spec.multiplier);
          current = nextRaw > current ? Math.min(spec.safeCap, nextRaw) : spec.safeCap;
        } else {
          firstFailValue = current;
          break;
        }
      }
    }

    // 2. Binary-Search Refinement between [lastPassValue, firstFailValue]
    if (
      !this.stopRequested &&
      !hitError &&
      lastPassValue !== null &&
      firstFailValue !== null &&
      config.binaryRefineSteps > 0
    ) {
      let lo = lastPassValue;
      let hi = firstFailValue;
      for (let r = 0; r < config.binaryRefineSteps; r++) {
        if (this.stopRequested || hi - lo <= spec.minRefineStep) {
          break;
        }
        const rawMid = (lo + hi) * 0.5;
        const mid = spec.isFloatScale
          ? Number((Math.round(rawMid / spec.minRefineStep) * spec.minRefineStep).toFixed(2))
          : Math.round(rawMid / spec.minRefineStep) * spec.minRefineStep;

        if (mid <= lo || mid >= hi) {
          break;
        }
        const refStep = await executeValue(mid, 'binary-refine');
        if (!refStep) break;
        if (refStep.passed) {
          lo = mid;
          lastPassValue = mid;
        } else {
          hi = mid;
          firstFailValue = mid;
        }
      }
    }

    // 3. Candidate Verification (default 3 rounds when boundary found)
    const verifyRounds = config.verificationRounds ?? 3;
    let verification: CeilingCandidateVerification = {
      roundsConfigured: verifyRounds,
      roundsCompleted: 0,
      passedRounds: 0,
      p95VariancePct: null,
      status: 'skipped',
    };

    if (
      !this.stopRequested &&
      !hitError &&
      lastPassValue !== null &&
      firstFailValue !== null &&
      verifyRounds > 0
    ) {
      const verifyP95s: number[] = [];
      for (let v = 0; v < verifyRounds; v++) {
        if (this.stopRequested) break;
        const vStep = await executeValue(lastPassValue, 'verify');
        if (!vStep) break;
        verification.roundsCompleted++;
        if (vStep.passed) {
          verification.passedRounds++;
        }
        const metricMs = vStep.gpuFrameP95Ms ?? vStep.frameTimeP95Ms;
        if (metricMs !== null && metricMs > 0) {
          verifyP95s.push(metricMs);
        }
      }
      if (verifyP95s.length >= 2) {
        const minV = Math.min(...verifyP95s);
        const maxV = Math.max(...verifyP95s);
        verification.p95VariancePct =
          minV > 0 ? ((maxV - minV) / minV) * 100 : 0;
      }
      const isUnstable =
        verification.roundsCompleted > 0 &&
        (verification.passedRounds < verification.roundsCompleted ||
          (verification.p95VariancePct !== null && verification.p95VariancePct > 35));
      verification.status = isUnstable ? 'unstable' : 'verified';
    }

    let status: CeilingStatus;
    let v13Status: V13CapacityStatus;
    if (this.stopRequested) {
      status = 'aborted';
      v13Status = 'incomplete';
    } else if (lastPassValue === null) {
      status = hitError ? 'error-stopped' : 'not-reached';
      v13Status = hitError ? 'invalid' : 'invalid';
    } else if (firstFailValue !== null) {
      if (verification.status === 'unstable') {
        status = 'unstable';
        v13Status = 'unstable';
      } else if (
        hitError &&
        steps.find((s) => s.value === firstFailValue)?.stopReason?.includes('error')
      ) {
        status = 'error-stopped';
        v13Status = 'resource-cap-reached';
      } else {
        status = 'confirmed';
        v13Status = 'capacity-found';
      }
    } else {
      status = 'safe-cap-reached';
      v13Status = 'safe-cap-reached';
    }

    const recommendedSafe =
      lastPassValue !== null
        ? applySafeDiscount(probeId, lastPassValue, config.safetyMarginPct)
        : null;

    const summary =
      status === 'confirmed'
        ? `实测上限 ${formatValueWithUnit(probeId, lastPassValue!)}（推荐安全预算 ${formatValueWithUnit(probeId, recommendedSafe!)}，首败点 ${formatValueWithUnit(probeId, firstFailValue!)}）`
        : status === 'unstable'
          ? `候选值 ${formatValueWithUnit(probeId, lastPassValue!)} 复验不稳定（${verification.passedRounds}/${verification.roundsCompleted} 轮通过），需降档或重测`
          : status === 'safe-cap-reached'
            ? `达到安全探测上限 ${formatValueWithUnit(probeId, lastPassValue!)} 仍通过（未触发性能拐点）`
            : status === 'error-stopped' && lastPassValue !== null
              ? `在 ${formatValueWithUnit(probeId, firstFailValue!)} 触及资源/设备错误，稳定上限 ${formatValueWithUnit(probeId, lastPassValue)}`
              : status === 'aborted'
                ? '探测已被用户中止'
                : `最低探测档位 (${formatValueWithUnit(probeId, spec.startValue)}) 即未达目标门槛`;

    return {
      id: probeId,
      kind: meta.kind,
      title: meta.title,
      unit: meta.unit,
      status,
      v13Status,
      measuredMax: lastPassValue,
      recommendedSafe,
      safeCap: spec.safeCap,
      firstFailValue,
      peakGpuP95Ms,
      peakFrameP95Ms,
      peakCpuP95Ms,
      peakEstimatedGpuBytes,
      verification,
      steps,
      summary,
    };
  }

  /**
   * Safely probes contiguous GPU storage buffer allocation capacity using
   * pushErrorScope('out-of-memory') up to `maxGpuMemoryCapMb`, then releases all
   * allocated buffers immediately.
   */
  private async runGpuBufferPoolProbe(
    config: CeilingProbeConfig,
    limits: HardwareLimitsSummary,
    callbacks: CeilingProbeCallbacks,
  ): Promise<CeilingProbeResult> {
    const meta = CEILING_PROBE_META['max-gpu-buffer-pool'];
    const device = this.deps.gpu.device;
    const capMb = Math.max(128, Math.min(2048, Math.round(config.maxGpuMemoryCapMb)));
    const chunkBytes = Math.min(64 * 1024 * 1024, limits.maxBufferSizeBytes);
    const chunkMb = Math.max(1, Math.round(chunkBytes / (1024 * 1024)));
    const allocatedBuffers: GPUBuffer[] = [];
    const steps: CeilingStepMeasurement[] = [];

    let totalMb = 0;
    let stepIndex = 0;
    let oomTriggered = false;
    let errorReason: string | null = null;
    const touchData = new Uint32Array(64);
    touchData[0] = 0xdeadbeef;

    const storageCopyDstUsage =
      typeof GPUBufferUsage !== 'undefined'
        ? GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
        : 0x0080 | 0x0008;

    try {
      while (totalMb + chunkMb <= capMb && !this.stopRequested) {
        device.pushErrorScope('out-of-memory');
        device.pushErrorScope('validation');

        let buf: GPUBuffer | null = null;
        let syncErr: string | null = null;
        try {
          buf = device.createBuffer({
            label: `ceiling-probe-chunk-${stepIndex}`,
            size: chunkBytes,
            usage: storageCopyDstUsage,
          });
          device.queue.writeBuffer(buf, 0, touchData);
          if (chunkBytes >= 512) {
            device.queue.writeBuffer(buf, chunkBytes - touchData.byteLength, touchData);
          }
          await device.queue.onSubmittedWorkDone();
        } catch (err) {
          syncErr = err instanceof Error ? err.message : String(err);
        }

        const valErr = await device.popErrorScope();
        const oomErr = await device.popErrorScope();

        if (syncErr || valErr || oomErr) {
          if (buf) {
            try {
              buf.destroy();
            } catch {
              // ignore destroy failure on invalid buffer
            }
          }
          oomTriggered = true;
          errorReason =
            syncErr ||
            oomErr?.message ||
            valErr?.message ||
            'GPU buffer allocation failed';
          const failMb = totalMb + chunkMb;
          const failStep: CeilingStepMeasurement = {
            stepIndex: stepIndex++,
            phase: 'exponential',
            value: failMb,
            displayValue: `${failMb} MB`,
            fpsAvg: null,
            frameTimeP95Ms: null,
            cpuMainP95Ms: null,
            gpuFrameP95Ms: null,
            estimatedGpuBytes: failMb * 1024 * 1024,
            notApplicableReason: 'allocation-probe-no-render-loop',
            passed: false,
            stopReason: errorReason,
          };
          steps.push(failStep);
          callbacks.onStepComplete?.('max-gpu-buffer-pool', failStep);
          break;
        }

        if (buf) {
          allocatedBuffers.push(buf);
        }
        totalMb += chunkMb;
        const passStep: CeilingStepMeasurement = {
          stepIndex: stepIndex++,
          phase: 'exponential',
          value: totalMb,
          displayValue: `${totalMb} MB`,
          fpsAvg: null,
          frameTimeP95Ms: null,
          cpuMainP95Ms: null,
          gpuFrameP95Ms: null,
          estimatedGpuBytes: totalMb * 1024 * 1024,
          notApplicableReason: 'allocation-probe-no-render-loop',
          passed: true,
          stopReason: null,
        };
        steps.push(passStep);
        callbacks.onStepComplete?.('max-gpu-buffer-pool', passStep);
      }
    } finally {
      for (const b of allocatedBuffers) {
        try {
          b.destroy();
        } catch {
          // ignore
        }
      }
    }

    const status: CeilingStatus = this.stopRequested
      ? 'aborted'
      : oomTriggered
        ? totalMb > 0
          ? 'confirmed'
          : 'error-stopped'
        : 'safe-cap-reached';

    const v13Status: V13CapacityStatus = this.stopRequested
      ? 'incomplete'
      : oomTriggered
        ? totalMb > 0
          ? 'capacity-found'
          : 'invalid'
        : 'resource-cap-reached';

    const recommendedSafe =
      totalMb > 0 ? applySafeDiscount('max-gpu-buffer-pool', totalMb, config.safetyMarginPct) : null;

    const summary =
      status === 'confirmed'
        ? `安全可分配 Storage Pool 达 ${totalMb} MB（在 ${totalMb + chunkMb} MB 触发 OOM 保护，已全数释放）`
        : status === 'safe-cap-reached'
          ? `达到安全探测上限 ${totalMb} MB 无 OOM（已全数释放；不等同于物理显存总量）`
          : status === 'aborted'
            ? '缓冲池探测已中止并释放所有临时 Buffer'
            : `缓冲池分配失败: ${errorReason ?? 'unknown'}`;

    return {
      id: 'max-gpu-buffer-pool',
      kind: meta.kind,
      title: meta.title,
      unit: meta.unit,
      status,
      v13Status,
      measuredMax: totalMb > 0 ? totalMb : null,
      recommendedSafe,
      safeCap: capMb,
      firstFailValue: oomTriggered ? totalMb + chunkMb : null,
      peakGpuP95Ms: null,
      peakFrameP95Ms: null,
      peakCpuP95Ms: null,
      peakEstimatedGpuBytes: totalMb * 1024 * 1024,
      steps,
      summary,
    };
  }
}
