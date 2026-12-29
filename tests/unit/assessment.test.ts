import { describe, expect, it, vi } from 'vitest';
import {
  analyzeBottlenecks,
  applySafetyMargin,
  ASSESSMENT_STAGES,
  AssessmentRunner,
  type AssessmentConfig,
  type AssessmentStageRecord,
  type BenchmarkRunner,
  type BenchmarkRunnerCallbacks,
  type BenchmarkRunnerDeps,
  type BenchmarkRunOutput,
  type BenchmarkState,
  CITY_ARCHETYPES,
  DEFAULT_ASSESSMENT_CONFIGS,
  evaluateCapacityStatus,
  runPreflight,
  scaleArchetypeCounts,
} from '../../benchmarks/index.js';
import type { IGpuContext } from '../../core/contracts.js';
import type {
  BenchmarkReportV1,
  ScenarioId,
  ScenarioRunConfig,
} from '../../data/schemas/types.js';

function makeMockGpuContext(overrides: {
  webgpuAvailable?: boolean;
  timestampQuerySupported?: boolean;
  error?: string;
} = {}): IGpuContext {
  const webgpuAvailable = overrides.webgpuAvailable ?? true;
  const timestampQuerySupported = overrides.timestampQuerySupported ?? false;
  return {
    adapter: {} as GPUAdapter,
    device: {} as GPUDevice,
    canvas: {} as HTMLCanvasElement,
    context: {} as GPUCanvasContext,
    presentationFormat: 'bgra8unorm',
    timestampQuerySupported,
    features: new Set(timestampQuerySupported ? ['timestamp-query'] : []),
    limits: {} as GPUSupportedLimits,
    deviceReport: {
      platform: 'macos',
      osVersion: '15.0',
      browser: 'Chrome',
      browserVersion: '132.0',
      adapterInfo: {
        vendor: 'Apple',
        architecture: 'Apple GPU',
        device: 'Apple M1',
        description: 'Apple M1',
      },
      features: timestampQuerySupported ? ['timestamp-query'] : [],
      limits: {},
      deviceCreationMs: 12,
      timestampQuery: timestampQuerySupported,
      webgpuAvailable,
      error: overrides.error,
    },
    resize: vi.fn(),
    getCurrentTexture: vi.fn(),
    dispose: vi.fn(),
  };
}

function makeMockDeps(gpu: IGpuContext): BenchmarkRunnerDeps {
  return {
    gpu,
    resources: {
      registerBuffer: vi.fn(() => 1),
      registerTexture: vi.fn(() => 2),
      touch: vi.fn(),
      unregister: vi.fn(),
      destroyBuffer: vi.fn(),
      destroyTexture: vi.fn(),
      destroyByOwner: vi.fn(() => 0),
      getMemorySnapshot: vi.fn(() => ({
        estimatedGpuBytes: 64 * 1024 * 1024,
        gpuBufferBytes: 48 * 1024 * 1024,
        gpuTextureBytes: 16 * 1024 * 1024,
        cpuTypedArrayBytes: 8 * 1024 * 1024,
        jsHeapUsedBytes: null,
        activeBufferCount: 10,
        activeTextureCount: 2,
        resourcesCreated: 12,
        resourcesDestroyed: 0,
        budgetLevel: 'ok' as const,
      })),
      listRecords: vi.fn(() => []),
      disposeAll: vi.fn(),
    },
    bufferPool: {
      acquire: vi.fn(),
      release: vi.fn(),
      trimUnused: vi.fn(() => 0),
      dispose: vi.fn(),
    },
    pipelines: {
      getOrCreateRenderPipeline: vi.fn(),
      getOrCreateComputePipeline: vi.fn(),
      has: vi.fn(() => false),
      clear: vi.fn(),
    },
    bindGroups: {
      getOrCreate: vi.fn(),
      invalidate: vi.fn(),
      clear: vi.fn(),
    },
    errors: {
      getCounts: vi.fn(() => ({
        deviceLost: 0,
        validationErrors: 0,
        shaderErrors: 0,
        allocationErrors: 0,
      })),
      getRecentErrors: vi.fn(() => []),
      isDeviceLost: vi.fn(() => false),
      recordShaderError: vi.fn(),
      recordAllocationError: vi.fn(),
      reset: vi.fn(),
      dispose: vi.fn(),
    },
  };
}

function makeFakeReport(
  config: ScenarioRunConfig,
  overrides: {
    fpsAvg?: number;
    frameTimeP95Ms?: number;
    cpuMainP95Ms?: number;
    gpuFrameP95Ms?: number | null;
    gpuTimingAvailable?: boolean;
    deviceLost?: number;
  } = {},
): BenchmarkReportV1 {
  const fpsAvg = overrides.fpsAvg ?? 45;
  return {
    schemaVersion: 1,
    runId: `${config.scenarioId}-run`,
    timestamp: '2026-12-29T12:00:00.000Z',
    device: {
      platform: 'macos',
      cpu: 'Apple M1',
      gpu: 'Apple M1',
      memoryGB: 16,
      browser: 'Chrome',
      browserVersion: '132.0',
      osVersion: '15.0',
    },
    scenario: {
      id: config.scenarioId,
      profile: config.profile,
      seed: config.seed,
      resolution: [config.resolution[0], config.resolution[1]],
      durationSeconds: config.durationSeconds,
    },
    workload: {
      buildings: config.counts?.buildings ?? 1000,
      trees: config.counts?.trees ?? 2000,
      roadSegments: config.counts?.roadSegments ?? 200,
      vehicles: config.counts?.vehicles ?? 50,
      pedestrians: config.counts?.pedestrians ?? 25,
      drawCalls: 24,
      triangles: 50000,
    },
    metrics: {
      fpsAvg,
      frameTimeP50Ms: 18.0,
      frameTimeP95Ms: overrides.frameTimeP95Ms ?? 22.0,
      frameTimeP99Ms: 26.0,
      cpuMainP95Ms: overrides.cpuMainP95Ms ?? 4.0,
      gpuFrameP95Ms: overrides.gpuFrameP95Ms ?? null,
      gpuTimingAvailable: overrides.gpuTimingAvailable ?? false,
      estimatedGpuBytes: 128 * 1024 * 1024,
      bufferUploadBytesPerSecond: 1024 * 1024,
    },
    errors: {
      deviceLost: overrides.deviceLost ?? 0,
      validationErrors: 0,
      shaderErrors: 0,
      allocationErrors: 0,
    },
  };
}

function makeFakeBenchmarkRunner(
  handler: (config: ScenarioRunConfig, callbacks: BenchmarkRunnerCallbacks) => Promise<BenchmarkRunOutput>,
): BenchmarkRunner {
  let stopRequested = false;
  return {
    isRunning: () => false,
    requestStop: () => {
      stopRequested = true;
    },
    run: async (config: ScenarioRunConfig, callbacks: BenchmarkRunnerCallbacks = {}) => {
      stopRequested = false;
      if (stopRequested || callbacks.signal?.aborted) {
        return { reports: [], repeats: [], aborted: true };
      }
      callbacks.onPhaseChange?.('warmup', 0);
      callbacks.onPhaseChange?.('sampling', 0);
      return handler(config, callbacks);
    },
  } as unknown as BenchmarkRunner;
}

describe('archetypes & safety margin', () => {
  it('defines exact compact, balanced, and sprawl archetypes', () => {
    expect(CITY_ARCHETYPES.compact.worldSizeMeters).toBe(3840);
    expect(CITY_ARCHETYPES.compact.lodPreset).toBe('high');
    expect(CITY_ARCHETYPES.compact.baseCounts.buildings).toBe(42000);
    expect(CITY_ARCHETYPES.compact.baseCounts.chunks).toBe(225);

    expect(CITY_ARCHETYPES.balanced.worldSizeMeters).toBe(5000);
    expect(CITY_ARCHETYPES.balanced.lodPreset).toBe('balanced');
    expect(CITY_ARCHETYPES.balanced.baseCounts.buildings).toBe(30000);
    expect(CITY_ARCHETYPES.balanced.baseCounts.trees).toBe(100000);
    expect(CITY_ARCHETYPES.balanced.baseCounts.chunks).toBe(400);

    expect(CITY_ARCHETYPES.sprawl.worldSizeMeters).toBe(6400);
    expect(CITY_ARCHETYPES.sprawl.lodPreset).toBe('performance');
    expect(CITY_ARCHETYPES.sprawl.baseCounts.trees).toBe(150000);
    expect(CITY_ARCHETYPES.sprawl.baseCounts.chunks).toBe(625);
  });

  it('scales archetype counts proportionally and applies 20% safety margin', () => {
    const half = scaleArchetypeCounts('balanced', 0.5);
    expect(half.buildings).toBe(15000);
    expect(half.trees).toBe(50000);
    expect(half.roadSegments).toBe(5000);
    expect(half.vehicles).toBe(150);
    expect(half.pedestrians).toBe(75);
    expect(half.chunks).toBe(200);

    const budget = applySafetyMargin(half, 20, 'balanced');
    expect(budget.buildings).toBe(12000);
    expect(budget.trees).toBe(40000);
    expect(budget.roadSegments).toBe(4000);
    expect(budget.activeVehicles).toBe(120);
    expect(budget.visiblePedestrians).toBe(60);
    expect(budget.residentChunks).toBe(160);
    expect(budget.lodPreset).toBe('balanced');
    expect(budget.renderScale).toBe(1.0);
  });
});

describe('evaluateCapacityStatus honest boundary rules', () => {
  it('returns confirmed ONLY when upper fail found and 2 verify rounds passed', () => {
    expect(
      evaluateCapacityStatus({
        hasUpperFail: true,
        verify1Passed: true,
        verify2Passed: true,
        bestPassingScale: 0.75,
        invalidated: false,
      }),
    ).toBe('confirmed');

    expect(
      evaluateCapacityStatus({
        hasUpperFail: true,
        verify1Passed: true,
        verify2Passed: false,
        bestPassingScale: 0.75,
        invalidated: false,
      }),
    ).toBe('at-least');
  });

  it('returns at-least when all tested steps passed without upper fail', () => {
    expect(
      evaluateCapacityStatus({
        hasUpperFail: false,
        verify1Passed: true,
        verify2Passed: true,
        bestPassingScale: 1.25,
        invalidated: false,
      }),
    ).toBe('at-least');
  });

  it('returns not-reached when lowest step failed and invalid when interrupted', () => {
    expect(
      evaluateCapacityStatus({
        hasUpperFail: true,
        verify1Passed: false,
        verify2Passed: false,
        bestPassingScale: null,
        invalidated: false,
      }),
    ).toBe('not-reached');

    expect(
      evaluateCapacityStatus({
        hasUpperFail: true,
        verify1Passed: true,
        verify2Passed: true,
        bestPassingScale: 1.0,
        invalidated: true,
      }),
    ).toBe('invalid');
  });
});

describe('analyzeBottlenecks timestamp-query & evidence rules', () => {
  function makeStage(
    id: ScenarioId,
    overrides: Partial<AssessmentStageRecord> = {},
  ): AssessmentStageRecord {
    return {
      index: 1,
      id,
      title: id,
      scenarioId: id,
      status: 'passed',
      startedAt: '2026-12-29T12:00:00.000Z',
      finishedAt: '2026-12-29T12:00:02.000Z',
      durationMs: 2000,
      report: null,
      fpsAvg: 60,
      frameTimeP50Ms: 16.2,
      frameTimeP95Ms: 16.8,
      frameTimeP99Ms: 17.5,
      cpuMainP95Ms: 3.2,
      gpuFrameP95Ms: null,
      gpuTimingAvailable: false,
      estimatedGpuBytes: 64 * 1024 * 1024,
      drawCalls: 20,
      triangles: 40000,
      errors: { deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 },
      reasons: [],
      ...overrides,
    };
  }

  it('never outputs confidence=high for GPU-bound categories when timestampQueryAvailable=false and includes explicit limitation', () => {
    const diag = analyzeBottlenecks({
      stages: [
        makeStage('03-vegetation-density', { frameTimeP95Ms: 38, cpuMainP95Ms: 4.5 }),
        makeStage('08-integrated-city', { frameTimeP95Ms: 35, cpuMainP95Ms: 5.0 }),
      ],
      searchSteps: [],
      experiments: [
        {
          id: 'exp-resolution-scale',
          name: '渲染分辨率缩放对照实验',
          scenarioId: '08-integrated-city',
          hypothesis: '降分辨率改善像素瓶颈',
          variableChanged: 'resolution',
          baselineValue: '1920x1080',
          experimentValue: '960x540',
          baselineFpsAvg: 28,
          experimentFpsAvg: 52,
          baselineFrameTimeP95Ms: 36,
          experimentFrameTimeP95Ms: 19,
          baselineCpuMainP95Ms: 5.0,
          experimentCpuMainP95Ms: 4.8,
          baselineGpuFrameP95Ms: null,
          experimentGpuFrameP95Ms: null,
          deltaFrameTimeP95Pct: -47.2,
          supportsHypothesis: true,
        },
      ],
      timestampQueryAvailable: false,
      peakGpuBytes: 128 * 1024 * 1024,
      memoryBudgetLevel: 'ok',
    });

    expect(diag.primaryBottleneck).toBe('gpu-fragment-overdraw');
    expect(diag.confidence).not.toBe('high');
    for (const item of diag.items) {
      if (item.category.startsWith('gpu-')) {
        expect(item.confidence).not.toBe('high');
      }
    }
    expect(diag.limitations).toContain(
      'GPU Timestamp Query 不可用，仅依据 CPU 与对照实验给出有限置信度诊断，不直接断言 GPU-bound',
    );
  });

  it('outputs unknown when all stages are comfortably under budget (VSync ceiling)', () => {
    const diag = analyzeBottlenecks({
      stages: [
        makeStage('00-device-baseline'),
        makeStage('02-building-density'),
        makeStage('08-integrated-city'),
      ],
      searchSteps: [],
      experiments: [],
      timestampQueryAvailable: false,
      peakGpuBytes: 64 * 1024 * 1024,
      memoryBudgetLevel: 'ok',
    });

    expect(diag.primaryBottleneck).toBe('unknown');
    expect(diag.confidence).toBe('low');
    expect(diag.items[0]?.category).toBe('unknown');
  });
});

describe('AssessmentRunner state machine, preflight, stop & capacity search', () => {
  it('blocks cleanly when WebGPU is unavailable', async () => {
    const gpu = makeMockGpuContext({ webgpuAvailable: false, error: 'No WebGPU' });
    const deps = makeMockDeps(gpu);
    const preflight = runPreflight(gpu, [1920, 1080]);
    expect(preflight.status).toBe('blocked');

    const runner = new AssessmentRunner(deps);
    const states: BenchmarkState[] = [];
    const report = await runner.start(DEFAULT_ASSESSMENT_CONFIGS.quick, {
      onStateChange: (s) => states.push(s),
    });

    expect(states).toEqual(['preflight', 'blocked']);
    expect(report.status).toBe('blocked');
    expect(report.verdict).toBe('fail');
    expect(report.schemaVersion).toBe('1.2.0');
    expect(report.isRealMeasurement).toBe(true);
    expect(report.stages).toHaveLength(ASSESSMENT_STAGES.length);
  });

  it('runs all 11 stages and produces confirmed capacity when upper fail + 2x verify pass', async () => {
    const gpu = makeMockGpuContext({ webgpuAvailable: true, timestampQuerySupported: false });
    const deps = makeMockDeps(gpu);

    const fakeRunner = makeFakeBenchmarkRunner(async (cfg) => {
      // In capacity search on 08-integrated-city, fail when buildings >= 30000 (1.0x balanced)
      const isSearchFail =
        cfg.scenarioId === '08-integrated-city' && (cfg.counts?.buildings ?? 0) >= 30000;
      const rep = makeFakeReport(cfg, {
        fpsAvg: isSearchFail ? 22 : 45,
        frameTimeP95Ms: isSearchFail ? 42.0 : 22.0,
      });
      return { reports: [rep], repeats: [], aborted: false };
    });

    const runner = new AssessmentRunner(deps, fakeRunner);
    const states: BenchmarkState[] = [];
    const cfg: AssessmentConfig = {
      ...DEFAULT_ASSESSMENT_CONFIGS.quick,
      cooldownMs: 5,
    };

    const report = await runner.start(cfg, {
      onStateChange: (s) => states.push(s),
    });

    expect(states[0]).toBe('preflight');
    expect(states).toContain('aggregating');
    expect(states).toContain('generating-report');
    expect(states[states.length - 1]).toBe('completed');
    expect(runner.getState()).toBe('completed');
    expect(runner.getLastReport()).toBe(report);

    expect(report.status).toBe('completed');
    expect(report.stages).toHaveLength(11);
    expect(report.capacityAssessment.capacityStatus).toBe('confirmed');
    expect(report.capacityAssessment.target30Fps.measuredStable?.buildings).toBeGreaterThan(0);
    expect(report.capacityAssessment.target30Fps.recommendedRuntimeBudget?.buildings).toBeLessThan(
      report.capacityAssessment.target30Fps.measuredStable!.buildings,
    );
  });

  it('supports pause, resume, and stop() returning partial cancelled report', async () => {
    const gpu = makeMockGpuContext({ webgpuAvailable: true, timestampQuerySupported: true });
    const deps = makeMockDeps(gpu);

    let callCount = 0;
    let runnerRef: AssessmentRunner;
    const fakeRunner = makeFakeBenchmarkRunner(async (cfg) => {
      callCount++;
      if (callCount === 2) {
        runnerRef.pause();
        expect(runnerRef.getState()).toBe('paused');
        runnerRef.resume();
        expect(runnerRef.getState()).toBe('running');
      }
      if (callCount === 3) {
        runnerRef.stop();
        return { reports: [], repeats: [], aborted: true };
      }
      return { reports: [makeFakeReport(cfg)], repeats: [], aborted: false };
    });

    runnerRef = new AssessmentRunner(deps, fakeRunner);
    const report = await runnerRef.start({
      ...DEFAULT_ASSESSMENT_CONFIGS.quick,
      cooldownMs: 0,
    });

    expect(report.status).toBe('cancelled');
    expect(report.verdict).toBe('incomplete');
    expect(report.integrity.dataCompleteness).toBe('partial');
    expect(report.integrity.pauseCount).toBe(1);
    expect(report.capacityAssessment.capacityStatus).toBe('invalid');
    expect(report.stages.some((s) => s.status === 'skipped')).toBe(true);
  });

  it('surfaces GPU P95 top-cost breakdown and minor P99 tail spike under VSync 60Hz', () => {
    const mkStage = (
      id: AssessmentStageRecord['id'],
      p95: number,
      p99: number,
      gpuP95: number,
    ): AssessmentStageRecord => ({
      index: 1,
      id,
      title: id,
      status: 'passed',
      durationMs: 14000,
      fpsAvg: 60,
      frameTimeP50Ms: 16.7,
      frameTimeP95Ms: p95,
      frameTimeP99Ms: p99,
      cpuMainP95Ms: 0.3,
      gpuFrameP95Ms: gpuP95,
      gpuTimingAvailable: true,
      drawCalls: 1,
      triangles: 360000,
      estimatedGpuBytes: 10 * 1024 * 1024,
      errors: { deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 },
      reasons: ['OK'],
      startedAt: null,
      finishedAt: null,
      report: null,
    });

    const diag = analyzeBottlenecks({
      stages: [
        mkStage('02-building-density', 17.0, 17.1, 5.11),
        mkStage('03-vegetation-density', 17.0, 17.1, 3.34),
        mkStage('04-road-network', 17.0, 19.5, 0.85),
        mkStage('08-integrated-city', 17.0, 18.0, 3.47),
      ],
      searchSteps: [],
      experiments: [],
      timestampQueryAvailable: true,
      peakGpuBytes: 21 * 1024 * 1024,
      memoryBudgetLevel: 'ok',
    });

    expect(diag.primaryBottleneck).toBe('unknown');
    expect(diag.items[0]?.evidence.some((e) => e.includes('5.11 ms'))).toBe(true);
    expect(diag.items[0]?.evidence.some((e) => e.includes('GPU 耗时前三阶段'))).toBe(true);
    expect(diag.items.some((i) => i.category === 'chunk-streaming' && i.severity === 'minor')).toBe(
      true,
    );
  });

  it('detects gpu-vertex-geometry directly from GPU P95 >= 10ms when timestamp-query is available', () => {
    const diag = analyzeBottlenecks({
      stages: [
        {
          index: 3,
          id: '02-building-density',
          title: 'Building Density',
          status: 'passed',
          durationMs: 10000,
          fpsAvg: 60,
          frameTimeP50Ms: 16.6,
          frameTimeP95Ms: 17.0,
          frameTimeP99Ms: 17.2,
          cpuMainP95Ms: 0.4,
          gpuFrameP95Ms: 12.5,
          gpuTimingAvailable: true,
          drawCalls: 1,
          triangles: 360000,
          estimatedGpuBytes: 64 * 1024 * 1024,
          errors: { deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 },
          reasons: ['OK'],
          startedAt: null,
          finishedAt: null,
          report: null,
        },
      ],
      searchSteps: [],
      experiments: [],
      timestampQueryAvailable: true,
      peakGpuBytes: 64 * 1024 * 1024,
      memoryBudgetLevel: 'ok',
    });

    expect(diag.primaryBottleneck).toBe('gpu-vertex-geometry');
    expect(diag.confidence).toBe('medium');
    expect(diag.items[0]?.evidence.some((e) => e.includes('GPU P95=12.50 ms'))).toBe(true);
  });

  it('downgrades low-load (<8ms) resolution sensitivity to minor observation instead of primary bottleneck', () => {
    const diag = analyzeBottlenecks({
      stages: [
        {
          index: 9,
          id: '08-integrated-city',
          title: 'Integrated City',
          status: 'passed',
          durationMs: 14000,
          fpsAvg: 120,
          frameTimeP50Ms: 8.3,
          frameTimeP95Ms: 9.0,
          frameTimeP99Ms: 9.3,
          cpuMainP95Ms: 0.6,
          gpuFrameP95Ms: 2.95,
          gpuTimingAvailable: true,
          drawCalls: 407,
          triangles: 350585,
          estimatedGpuBytes: 15.7 * 1024 * 1024,
          errors: { deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 },
          reasons: ['OK'],
          startedAt: null,
          finishedAt: null,
          report: null,
        },
      ],
      searchSteps: [],
      experiments: [
        {
          id: 'exp-resolution-scale',
          name: '渲染分辨率缩放对照实验',
          scenarioId: '08-integrated-city',
          hypothesis: '降低渲染分辨率可显著改善片元着色/Overdraw 瓶颈',
          variableChanged: 'resolution',
          baselineValue: '1920x1080',
          experimentValue: '960x540',
          baselineFpsAvg: 120,
          experimentFpsAvg: 120,
          baselineFrameTimeP95Ms: 9.0,
          experimentFrameTimeP95Ms: 8.9,
          baselineCpuMainP95Ms: 0.6,
          experimentCpuMainP95Ms: 0.6,
          baselineGpuFrameP95Ms: 2.23,
          experimentGpuFrameP95Ms: 1.77,
          deltaFrameTimeP95Pct: -1.1,
          supportsHypothesis: false,
        },
      ],
      timestampQueryAvailable: true,
      peakGpuBytes: 21.3 * 1024 * 1024,
      memoryBudgetLevel: 'ok',
    });

    expect(diag.primaryBottleneck).toBe('unknown');
    expect(diag.confidence).toBe('low');
    const minorItem = diag.items.find(
      (i) => i.category === 'gpu-fragment-overdraw' && i.severity === 'minor',
    );
    expect(minorItem).toBeDefined();
    expect(minorItem?.confidence).toBe('low');
    expect(minorItem?.counterEvidence.some((c) => c.includes('< 8.0 ms'))).toBe(true);
  });

  it('reports high-confidence gpu-fragment-overdraw when high-load (>=8ms) resolution experiment supports hypothesis', () => {
    const diag = analyzeBottlenecks({
      stages: [
        {
          index: 9,
          id: '08-integrated-city',
          title: 'Integrated City',
          status: 'passed',
          durationMs: 14000,
          fpsAvg: 42,
          frameTimeP50Ms: 22.0,
          frameTimeP95Ms: 26.5,
          frameTimeP99Ms: 28.0,
          cpuMainP95Ms: 0.9,
          gpuFrameP95Ms: 14.5,
          gpuTimingAvailable: true,
          drawCalls: 407,
          triangles: 350585,
          estimatedGpuBytes: 15.7 * 1024 * 1024,
          errors: { deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 },
          reasons: ['OK'],
          startedAt: null,
          finishedAt: null,
          report: null,
        },
      ],
      searchSteps: [],
      experiments: [
        {
          id: 'exp-resolution-scale',
          name: '渲染分辨率缩放对照实验',
          scenarioId: '08-integrated-city',
          hypothesis: '降低渲染分辨率可显著改善片元着色/Overdraw 瓶颈',
          variableChanged: 'resolution',
          baselineValue: '1920x1080',
          experimentValue: '960x540',
          baselineFpsAvg: 42,
          experimentFpsAvg: 58,
          baselineFrameTimeP95Ms: 26.5,
          experimentFrameTimeP95Ms: 18.0,
          baselineCpuMainP95Ms: 0.9,
          experimentCpuMainP95Ms: 0.9,
          baselineGpuFrameP95Ms: 12.5,
          experimentGpuFrameP95Ms: 8.5,
          deltaFrameTimeP95Pct: -32.0,
          supportsHypothesis: true,
        },
      ],
      timestampQueryAvailable: true,
      peakGpuBytes: 21.3 * 1024 * 1024,
      memoryBudgetLevel: 'ok',
    });

    expect(diag.primaryBottleneck).toBe('gpu-fragment-overdraw');
    expect(diag.confidence).toBe('high');
  });

  it('keeps Stage 10 summary on full-res verified candidate metrics instead of half-res experiment metrics', async () => {
    const gpu = makeMockGpuContext({ webgpuAvailable: true, timestampQuerySupported: true });
    const deps = makeMockDeps(gpu);

    const fakeRunner = makeFakeBenchmarkRunner(async (cfg) => {
      const isHalfRes = cfg.resolution[0] < 1000;
      const rep = makeFakeReport(cfg, {
        fpsAvg: 120,
        frameTimeP95Ms: 9.0,
        gpuFrameP95Ms: isHalfRes ? 1.77 : 2.95,
      });
      return { reports: [rep], repeats: [], aborted: false };
    });

    const runner = new AssessmentRunner(deps, fakeRunner);
    const report = await runner.start({
      ...DEFAULT_ASSESSMENT_CONFIGS.quick,
      cooldownMs: 0,
    });

    const stage10 = report.stages.find((s) => s.id === 'capacity-search-verify');
    expect(stage10).toBeDefined();
    expect(stage10?.gpuFrameP95Ms).toBeCloseTo(2.95, 2);
  });
});
