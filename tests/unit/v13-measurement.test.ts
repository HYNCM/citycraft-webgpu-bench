import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CEILING_CONFIG,
  ResourceCeilingProber,
  evaluateCapacityStatus,
  type BenchmarkRunner,
  type BenchmarkRunnerDeps,
  type BenchmarkRunOutput,
} from '../../benchmarks/index.js';
import {
  GpuResourceRegistry,
  buildEnvironmentReport,
  type IGpuContext,
} from '../../core/index.js';
import type {
  BenchmarkReportV1,
  DeviceReport,
  ScenarioRunConfig,
} from '../../data/schemas/types.js';
import {
  BenchmarkSampler,
  CpuTimer,
  FrameTimingStore,
  buildAssessmentReportV1,
  buildFrameSamplesCsv,
  buildGpuPassSamplesCsv,
  detectCeilingScalingAnomalies,
  detectRepeatAnomalies,
  validateAssessmentReport,
} from '../../metrics/index.js';
import {
  DEFAULT_ASSESSMENT_CONFIGS,
  type AssessmentStageRecord,
  type CapacityAssessment,
  type DiagnosticsReport,
  type IntegrityReport,
  type PreflightResult,
} from '../../benchmarks/assessment-types.js';

function makeBaseDeviceReport(overrides: Partial<DeviceReport> = {}): DeviceReport {
  return {
    platform: 'macos',
    osVersion: '10.15.7',
    browser: 'Chrome',
    browserVersion: '159.0.0.0',
    adapterInfo: {
      vendor: 'apple',
      architecture: 'metal-3',
      isFallbackAdapter: 'false',
    },
    features: ['core-features-and-limits', 'timestamp-query'],
    limits: {
      maxStorageBufferBindingSize: 134217728,
      maxTextureDimension2D: 8192,
      maxBindGroups: 4,
      maxBufferSize: 268435456,
    },
    deviceCreationMs: 12,
    timestampQuery: true,
    webgpuAvailable: true,
    ...overrides,
  };
}

describe('V1.3 Measurement Engine', () => {
  it('EnvironmentProfiler handles macOS UA-frozen 10.15.7 + metal-3 and typed isFallbackAdapter', () => {
    const env = buildEnvironmentReport(makeBaseDeviceReport());
    expect(env.platform.osVersion).toBeNull();
    expect(env.platform.osVersionSource).toBe('userAgent-frozen');
    expect(env.platform.rawUaOsVersion).toBe('10.15.7');
    expect(env.gpu.isFallbackAdapter).toBe(false);
    expect(env.validation.status).toBe('warning');
    expect(env.validation.issues.some((i) => i.code === 'OS_UA_VERSION_FROZEN')).toBe(true);

    const mismatchEnv = buildEnvironmentReport(
      makeBaseDeviceReport({
        platform: 'windows',
        osVersion: 'Windows NT 10.0',
        adapterInfo: { vendor: 'apple', architecture: 'metal-3', isFallbackAdapter: 'true' },
      }),
    );
    expect(mismatchEnv.gpu.isFallbackAdapter).toBe(true);
    expect(mismatchEnv.validation.issues.some((i) => i.code === 'FALLBACK_ADAPTER')).toBe(true);
    expect(mismatchEnv.validation.issues.some((i) => i.code === 'OS_GPU_METADATA_MISMATCH')).toBe(true);
  });

  it('FrameTimingStore separates valid vs dropped (>250ms) frames and retains raw samples', () => {
    const store = new FrameTimingStore(64);
    store.record(8.5, 0.4, 2.1, { frameId: 0, timestampMs: 100, cpuCommandEncodeMs: 0.2, cpuSubmitCallMs: 0.1 });
    store.record(320.0, 1.0, null, { frameId: 1, timestampMs: 420, cpuCommandEncodeMs: 0.3, cpuSubmitCallMs: 0.2 });
    store.record(9.5, 0.5, 2.5, { frameId: 2, timestampMs: 430, cpuCommandEncodeMs: 0.25, cpuSubmitCallMs: 0.15 });

    const stats = store.computeStats();
    expect(stats.validSampleCount).toBe(2);
    expect(stats.droppedSampleCount).toBe(1);
    expect(stats.frameTimeMaxMs).toBe(9.5);
    expect(stats.cpuEncodeP95Ms).toBeCloseTo(0.25, 4);
    expect(stats.cpuSubmitP95Ms).toBeCloseTo(0.15, 4);

    const raw = store.getRawSamples();
    expect(raw).toHaveLength(3);
    expect(raw[1]?.isValid).toBe(false);
    expect(raw[1]?.invalidReason).toBe('background-throttled-or-stall');
  });

  it('BenchmarkSampler.stop() computes actual sampling duration accurately and populates PhaseTiming', () => {
    const sampler = new BenchmarkSampler({
      warmupSeconds: 0.5,
      durationSeconds: 5.0,
      repeats: 1,
    });
    const emptyCounters = {
      drawCalls: 1,
      triangles: 10,
      vertices: 30,
      instancesSubmitted: 1,
      instancesVisible: 1,
      pipelineSwitches: 1,
      bindGroupSets: 1,
      commandBuffers: 1,
      computeDispatches: 0,
      bufferUploadBytes: 0,
      readbackBytes: 0,
      chunksLoaded: 0,
      chunksVisible: 0,
    };
    const emptyMem = {
      estimatedGpuBytes: 1024,
      gpuBufferBytes: 1024,
      gpuTextureBytes: 0,
      cpuTypedArrayBytes: 0,
      jsHeapUsedBytes: null,
      activeBufferCount: 1,
      activeTextureCount: 0,
      resourcesCreated: 1,
      resourcesDestroyed: 0,
      budgetLevel: 'ok' as const,
    };
    const emptyErr = { deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 };

    sampler.start(1000);
    sampler.recordFrame({ nowMs: 1200, frameTimeMs: 16, cpuMainMs: 1, gpuFrameMs: 2, counters: emptyCounters, memory: emptyMem, errors: emptyErr });
    sampler.recordFrame({ nowMs: 1600, frameTimeMs: 16, cpuMainMs: 1, gpuFrameMs: 2, counters: emptyCounters, memory: emptyMem, errors: emptyErr });
    sampler.recordFrame({ nowMs: 2100, frameTimeMs: 16, cpuMainMs: 1, gpuFrameMs: 2, counters: emptyCounters, memory: emptyMem, errors: emptyErr });
    sampler.stop();

    const reps = sampler.getCompletedRepeats();
    expect(reps).toHaveLength(1);
    expect(reps[0]!.durationSeconds).toBeCloseTo(0.5, 2);
    expect(reps[0]!.phaseTiming!.actualDurationMs).toBeCloseTo(500, 1);
    expect(reps[0]!.phaseTiming!.configuredDurationMs).toBe(5000);
    expect(reps[0]!.rawFrameSamples!.length).toBe(2);
  });

  it('CpuTimer tracks commandEncodeMs separately from submitCallMs', () => {
    const timer = new CpuTimer(16);
    timer.beginMainFrame();
    timer.beginCommandEncode();
    timer.endCommandEncode();
    timer.beginSubmitCall();
    timer.endSubmitCall();
    timer.endMainFrame();

    const snap = timer.getSnapshot();
    expect(snap.commandEncodeMs).toBeGreaterThanOrEqual(0);
    expect(snap.submitCallMs).toBeGreaterThanOrEqual(0);
    expect(snap.longTaskCount).toBe(0);
  });

  it('AnomalyDetector flags insufficient samples, duration mismatch, and non-monotonic scaling', () => {
    const repeatAnoms = detectRepeatAnomalies({
      scope: '08-integrated-city',
      phaseTiming: {
        startedAtMs: 0,
        endedAtMs: 200,
        configuredDurationMs: 2000,
        actualDurationMs: 200,
        activeSamplingDurationMs: 200,
        pausedDurationMs: 0,
        excludedDurationMs: 0,
        sampleCount: 4,
        validSampleCount: 4,
        droppedSampleCount: 0,
      },
      frameTimeP95Ms: 10,
      frameTimeP99Ms: 12,
      minValidSamples: 10,
    });
    expect(repeatAnoms.some((a) => a.code === 'INSUFFICIENT_SAMPLES')).toBe(true);
    expect(repeatAnoms.some((a) => a.code === 'DURATION_MISMATCH')).toBe(true);

    const scalingAnoms = detectCeilingScalingAnomalies('max-city-scale', [
      { stepIndex: 0, phase: 'exponential', value: 4, displayValue: '4.00×', frameTimeP95Ms: 16.4, gpuFrameP95Ms: null, passed: true },
      { stepIndex: 1, phase: 'exponential', value: 6, displayValue: '6.00×', frameTimeP95Ms: 8.8, gpuFrameP95Ms: null, passed: true },
    ]);
    expect(scalingAnoms.some((a) => a.code === 'NON_MONOTONIC_SCALING')).toBe(true);
  });

  it('GpuResourceRegistry tracks peakTrackedBytes and categorizes resources', () => {
    const reg = new GpuResourceRegistry();
    const buf = { size: 4096, usage: 0x80, label: 'building-instances', destroy: vi.fn() } as unknown as GPUBuffer;
    const tex = { usage: 0x06, label: 'proc-building-albedo', destroy: vi.fn() } as unknown as GPUTexture;

    reg.registerBuffer(buf, 'building-renderer', 'building-instances');
    reg.registerTexture(tex, 'tex', 1024 * 1024, 'proc-building-albedo');
    reg.destroyBuffer(buf);

    const summary = reg.getTrackedResourceSummary();
    expect(summary.peakTrackedBytes).toBe(4096 + 1024 * 1024);
    expect(summary.currentTrackedBytes).toBe(1024 * 1024);
    expect(summary.byCategory.texture).toBe(1024 * 1024);
    expect(summary.byCategory.instance).toBe(0);
  });

  it('ResourceCeilingProber outputs null FPS for allocation probes and marks unstable verification', async () => {
    const device = {
      limits: makeBaseDeviceReport().limits,
      features: new Set(['timestamp-query']),
      createBuffer: vi.fn((d: { size: number }) => ({ size: d.size, destroy: vi.fn() })),
      queue: { writeBuffer: vi.fn(), onSubmittedWorkDone: vi.fn(async () => {}) },
      pushErrorScope: vi.fn(),
      popErrorScope: vi.fn(async () => null),
    } as unknown as GPUDevice;

    const gpu: IGpuContext = {
      adapter: {} as GPUAdapter,
      device,
      canvas: {} as HTMLCanvasElement,
      context: {} as GPUCanvasContext,
      presentationFormat: 'bgra8unorm',
      timestampQuerySupported: true,
      features: new Set(['timestamp-query']),
      limits: device.limits,
      deviceReport: makeBaseDeviceReport(),
      resize: vi.fn(),
      getCurrentTexture: vi.fn(),
      dispose: vi.fn(),
    };

    const deps: BenchmarkRunnerDeps = {
      gpu,
      resources: new GpuResourceRegistry(),
      bufferPool: {} as never,
      pipelines: {} as never,
      bindGroups: {} as never,
      errors: {
        attach: vi.fn(),
        reset: vi.fn(),
        isDeviceLost: () => false,
        getCounts: () => ({ deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 }),
        getRecentErrors: () => [],
      } as never,
    };

    let call = 0;
    const mockRunner = {
      run: vi.fn(async (cfg: ScenarioRunConfig): Promise<BenchmarkRunOutput> => {
        call++;
        const bldg = cfg.counts?.buildings ?? 0;
        // Pass 15k, fail 30k, then fail 2nd verify round -> unstable
        const isVerifyFail = call >= 4;
        const p95 = bldg >= 30_000 || isVerifyFail ? 40 : 12;
        const rep: BenchmarkReportV1 = {
          schemaVersion: 1,
          runId: `r-${call}`,
          timestamp: new Date().toISOString(),
          device: {
            platform: 'macos',
            cpu: 'Apple',
            gpu: 'metal-3',
            memoryGB: 16,
            browser: 'Chrome',
            browserVersion: '159.0',
            osVersion: '10.15.7',
          },
          scenario: {
            id: cfg.scenarioId,
            profile: cfg.profile,
            seed: cfg.seed,
            resolution: cfg.resolution,
            durationSeconds: cfg.durationSeconds,
          },
          workload: { buildings: bldg, trees: 0, roadSegments: 0, vehicles: 0, pedestrians: 0, drawCalls: 1, triangles: 100 },
          metrics: {
            fpsAvg: 60,
            frameTimeP50Ms: p95,
            frameTimeP95Ms: p95,
            frameTimeP99Ms: p95,
            cpuMainP95Ms: 1,
            gpuFrameP95Ms: p95,
            gpuTimingAvailable: true,
            estimatedGpuBytes: 1024,
            bufferUploadBytesPerSecond: 0,
          },
          errors: { deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 },
        };
        return { reports: [rep], repeats: [], aborted: false };
      }),
      requestStop: vi.fn(),
      isRunning: () => false,
    } as unknown as BenchmarkRunner;

    const prober = new ResourceCeilingProber(deps, mockRunner);
    const report = await prober.start({
      ...DEFAULT_CEILING_CONFIG,
      probes: ['max-buildings', 'max-gpu-buffer-pool'],
      binaryRefineSteps: 0,
      verificationRounds: 3,
      stepCooldownMs: 0,
      maxGpuMemoryCapMb: 128,
    });

    expect(report.schemaVersion).toBe('1.3.0');
    expect(report.environment?.validation.status).toBe('warning');

    const bldg = report.results.find((r) => r.id === 'max-buildings')!;
    expect(bldg.kind).toBe('render');
    expect(bldg.status).toBe('unstable');
    expect(bldg.v13Status).toBe('unstable');
    expect(bldg.verification?.status).toBe('unstable');

    const pool = report.results.find((r) => r.id === 'max-gpu-buffer-pool')!;
    expect(pool.kind).toBe('allocation');
    expect(pool.v13Status).toBe('resource-cap-reached');
    expect(pool.steps[0]?.fpsAvg).toBeNull();
    expect(pool.steps[0]?.frameTimeP95Ms).toBeNull();
    expect(pool.steps[0]?.notApplicableReason).toBe('allocation-probe-no-render-loop');
  });

  it('validateAssessmentReport and raw sample CSV builders work on v1.3.0 reports', () => {
    const preflight: PreflightResult = {
      status: 'ready',
      checks: [],
      webgpuAvailable: true,
      timestampQueryAvailable: true,
      adapterInfoAvailability: 'available',
      resolution: [1920, 1080],
      devicePixelRatio: 1,
      visibilityState: 'visible',
      checkedAt: new Date().toISOString(),
    };
    const capacityAssessment: CapacityAssessment = {
      primaryArchetype: 'balanced',
      archetypes: [],
      capacityStatus: evaluateCapacityStatus({
        hasUpperFail: true,
        verify1Passed: true,
        verify2Passed: true,
        bestPassingScale: 1,
        invalidated: false,
      }),
      target30Fps: {
        targetFps: 30,
        frameTimeP95BudgetMs: 33.33,
        status: 'confirmed',
        measuredStable: null,
        recommendedRuntimeBudget: null,
        maxTestedScaleFactor: 1,
        verifiedScaleFactor: 1,
        stopReason: 'ok',
      },
      target60Fps: null,
      searchSteps: [],
      byArchetype: {},
    };
    const diagnostics: DiagnosticsReport = {
      primaryBottleneck: 'unknown',
      confidence: 'low',
      items: [],
      experiments: [],
      limitations: [],
    };
    const integrity: IntegrityReport = {
      visibilityInterrupted: false,
      visibilityInterruptionCount: 0,
      backgroundThrottlingDetected: false,
      throttledFrameCount: 0,
      pausedDurationMs: 0,
      pauseCount: 0,
      thermalState: 'unknown',
      powerSource: 'unknown',
      dataCompleteness: 'complete',
      notes: [],
    };
    const stage: AssessmentStageRecord = {
      index: 1,
      id: '00-device-baseline',
      title: 'Baseline',
      status: 'passed',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 1000,
      report: {
        schemaVersion: 1,
        runId: 'r1',
        timestamp: new Date().toISOString(),
        device: { platform: 'macos', cpu: 'M4', gpu: 'metal-3', memoryGB: 16, browser: 'Chrome', browserVersion: '159', osVersion: '10.15.7' },
        scenario: { id: '00-device-baseline', profile: 'quick', seed: 1, resolution: [1920, 1080], durationSeconds: 1 },
        workload: { buildings: 0, trees: 0, roadSegments: 0, vehicles: 0, pedestrians: 0, drawCalls: 1, triangles: 1 },
        metrics: { fpsAvg: 60, frameTimeP50Ms: 16.6, frameTimeP95Ms: 16.7, frameTimeP99Ms: 17, cpuMainP95Ms: 0.5, gpuFrameP95Ms: 1.2, gpuTimingAvailable: true, estimatedGpuBytes: 1024, bufferUploadBytesPerSecond: 0 },
        errors: { deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 },
        rawFrameSamples: [
          { frameId: 0, timestampMs: 10, frameIntervalMs: 16.6, cpuMainWorkMs: 0.5, cpuCommandEncodeMs: 0.2, cpuSubmitCallMs: 0.1, gpuPassDurationMs: 1.2, isValid: true },
        ],
        gpuPassSamples: [
          { sampleId: 0, passName: 'baseline', durationMs: 1.2, queryValid: true },
        ],
      },
      fpsAvg: 60,
      frameTimeP50Ms: 16.6,
      frameTimeP95Ms: 16.7,
      frameTimeP99Ms: 17,
      cpuMainP95Ms: 0.5,
      gpuFrameP95Ms: 1.2,
      gpuTimingAvailable: true,
      estimatedGpuBytes: 1024,
      drawCalls: 1,
      triangles: 1,
      errors: { deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 },
      reasons: [],
    };

    const report = buildAssessmentReportV1({
      runId: 'test-v13',
      status: 'completed',
      startedAt: new Date().toISOString(),
      deviceReport: makeBaseDeviceReport(),
      preflight,
      config: DEFAULT_ASSESSMENT_CONFIGS.quick,
      stages: [stage],
      capacityAssessment,
      diagnostics,
      integrity,
    });

    expect(report.schemaVersion).toBe('1.3.0');
    expect(validateAssessmentReport(report).valid).toBe(true);
    expect(buildFrameSamplesCsv(report)).toContain('00-device-baseline,0,10.000,16.600');
    expect(buildGpuPassSamplesCsv(report)).toContain('00-device-baseline,0,baseline,1.2000,true');
  });
});
