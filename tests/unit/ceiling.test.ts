import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CEILING_CONFIG,
  extractHardwareLimitsSummary,
  ResourceCeilingProber,
  type BenchmarkRunner,
  type BenchmarkRunnerCallbacks,
  type BenchmarkRunnerDeps,
  type BenchmarkRunOutput,
  type CeilingProbeConfig,
} from '../../benchmarks/index.js';
import type { IGpuContext } from '../../core/contracts.js';
import type {
  BenchmarkReportV1,
  ScenarioRunConfig,
} from '../../data/schemas/types.js';

function makeMockGpuContext(options: {
  timestampQuerySupported?: boolean;
  maxStorageBufferBindingSize?: number;
  maxBufferSize?: number;
  oomAfterChunks?: number;
} = {}): { gpu: IGpuContext; destroyedBuffers: number[] } {
  const destroyedBuffers: number[] = [];
  let createdCount = 0;
  const scopeStack: Array<'out-of-memory' | 'validation'> = [];
  let pendingOom = false;

  const device = {
    createBuffer: vi.fn((desc: { size: number; label?: string }) => {
      const idx = ++createdCount;
      if (
        options.oomAfterChunks !== undefined &&
        idx > options.oomAfterChunks
      ) {
        pendingOom = true;
      }
      return {
        size: desc.size,
        destroy: vi.fn(() => {
          destroyedBuffers.push(idx);
        }),
      } as unknown as GPUBuffer;
    }),
    queue: {
      writeBuffer: vi.fn(),
      onSubmittedWorkDone: vi.fn(async () => {}),
    },
    pushErrorScope: vi.fn((filter: 'out-of-memory' | 'validation') => {
      scopeStack.push(filter);
    }),
    popErrorScope: vi.fn(async () => {
      const filter = scopeStack.pop();
      if (filter === 'out-of-memory' && pendingOom) {
        pendingOom = false;
        return { message: 'Out of memory' } as GPUError;
      }
      return null;
    }),
  } as unknown as GPUDevice;

  const maxBufferSize = options.maxBufferSize ?? 256 * 1024 * 1024;
  const maxStorageBufferBindingSize =
    options.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;

  const gpu: IGpuContext = {
    adapter: {} as GPUAdapter,
    device,
    canvas: {} as HTMLCanvasElement,
    context: {} as GPUCanvasContext,
    presentationFormat: 'bgra8unorm',
    timestampQuerySupported: options.timestampQuerySupported ?? true,
    features: new Set(
      options.timestampQuerySupported === false ? [] : ['timestamp-query'],
    ),
    limits: {
      maxBufferSize,
      maxStorageBufferBindingSize,
      maxTextureDimension2D: 8192,
      maxTextureArrayLayers: 256,
      maxComputeWorkgroupSizeX: 256,
      maxComputeInvocationsPerWorkgroup: 256,
      maxBindGroups: 4,
      maxStorageBuffersPerShaderStage: 8,
    } as unknown as GPUSupportedLimits,
    deviceReport: {
      platform: 'macos',
      osVersion: '15.0',
      browser: 'Chrome',
      browserVersion: '159.0',
      adapterInfo: {
        vendor: 'apple',
        architecture: 'metal-3',
        device: 'Apple M4',
        description: 'Apple M4',
      },
      features:
        options.timestampQuerySupported === false ? [] : ['timestamp-query'],
      limits: {
        maxBufferSize,
        maxStorageBufferBindingSize,
        maxTextureDimension2D: 8192,
        maxTextureArrayLayers: 256,
        maxComputeWorkgroupSizeX: 256,
        maxComputeInvocationsPerWorkgroup: 256,
        maxBindGroups: 4,
        maxStorageBuffersPerShaderStage: 8,
      },
      deviceCreationMs: 12,
      timestampQuery: options.timestampQuerySupported ?? true,
      webgpuAvailable: true,
    },
    resize: vi.fn(),
    getCurrentTexture: vi.fn(),
    dispose: vi.fn(),
  };

  return { gpu, destroyedBuffers };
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
        estimatedGpuBytes: 32 * 1024 * 1024,
        gpuBufferBytes: 24 * 1024 * 1024,
        gpuTextureBytes: 8 * 1024 * 1024,
        cpuTypedArrayBytes: 4 * 1024 * 1024,
        jsHeapUsedBytes: null,
        activeBufferCount: 6,
        activeTextureCount: 2,
        resourcesCreated: 8,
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
  cfg: ScenarioRunConfig,
  overrides: {
    fpsAvg?: number;
    frameTimeP95Ms?: number;
    cpuMainP95Ms?: number;
    gpuFrameP95Ms?: number | null;
  } = {},
): BenchmarkReportV1 {
  return {
    schemaVersion: 1,
    runId: `fake-${cfg.scenarioId}`,
    timestamp: new Date().toISOString(),
    device: {
      platform: 'macos',
      cpu: 'Apple M4',
      gpu: 'metal-3',
      memoryGB: 16,
      browser: 'Chrome',
      browserVersion: '159',
      osVersion: '15',
    },
    scenario: {
      id: cfg.scenarioId,
      profile: cfg.profile,
      seed: cfg.seed,
      resolution: cfg.resolution,
      durationSeconds: cfg.durationSeconds,
    },
    workload: {
      buildings: cfg.counts?.buildings ?? 0,
      trees: cfg.counts?.trees ?? 0,
      roadSegments: cfg.counts?.roadSegments ?? 0,
      vehicles: cfg.counts?.vehicles ?? 0,
      pedestrians: cfg.counts?.pedestrians ?? 0,
      drawCalls: 10,
      triangles: 12000,
    },
    metrics: {
      fpsAvg: overrides.fpsAvg ?? 60,
      frameTimeP50Ms: 16.6,
      frameTimeP95Ms: overrides.frameTimeP95Ms ?? 16.8,
      frameTimeP99Ms: 17.0,
      cpuMainP95Ms: overrides.cpuMainP95Ms ?? 0.5,
      gpuFrameP95Ms:
        overrides.gpuFrameP95Ms !== undefined ? overrides.gpuFrameP95Ms : 3.0,
      gpuTimingAvailable: true,
      estimatedGpuBytes: 32 * 1024 * 1024,
      bufferUploadBytesPerSecond: 1024,
    },
    errors: {
      deviceLost: 0,
      validationErrors: 0,
      shaderErrors: 0,
      allocationErrors: 0,
    },
  };
}

function makeFakeRunner(
  handler: (cfg: ScenarioRunConfig) => Promise<BenchmarkRunOutput>,
): BenchmarkRunner {
  return {
    isRunning: () => false,
    requestStop: vi.fn(),
    run: vi.fn(
      async (cfg: ScenarioRunConfig, _cb?: BenchmarkRunnerCallbacks) =>
        handler(cfg),
    ),
  } as unknown as BenchmarkRunner;
}

describe('ResourceCeilingProber', () => {
  it('extracts hardware limits summary including theoretical 32B instance capacity', () => {
    const { gpu } = makeMockGpuContext({
      maxStorageBufferBindingSize: 128 * 1024 * 1024,
      maxBufferSize: 256 * 1024 * 1024,
      timestampQuerySupported: true,
    });
    const summary = extractHardwareLimitsSummary(gpu.deviceReport);
    expect(summary.maxBufferSizeBytes).toBe(256 * 1024 * 1024);
    expect(summary.theoreticalMaxInstances32B).toBe(4_194_304);
    expect(summary.timestampQuerySupported).toBe(true);
  });

  it('uses exponential escalation + binary search refinement and breaks past 60Hz VSync using GPU P95', async () => {
    const { gpu } = makeMockGpuContext({ timestampQuerySupported: true });
    const deps = makeMockDeps(gpu);

    // Suppose frameTimeP95Ms stays VSync-locked at 16.7ms, while GPU P95 crosses 33.33ms above 90,000 buildings
    const fakeRunner = makeFakeRunner(async (cfg) => {
      const buildings = cfg.counts?.buildings ?? 0;
      const gpuMs = buildings > 90_000 ? 38.0 : 12.0;
      return {
        reports: [
          makeFakeReport(cfg, {
            fpsAvg: 60,
            frameTimeP95Ms: 16.7,
            gpuFrameP95Ms: gpuMs,
          }),
        ],
        repeats: [],
        aborted: false,
      };
    });

    const prober = new ResourceCeilingProber(deps, fakeRunner);
    const cfg: CeilingProbeConfig = {
      ...DEFAULT_CEILING_CONFIG,
      probes: ['max-buildings'],
      binaryRefineSteps: 3,
      safetyMarginPct: 20,
    };

    const report = await prober.start(cfg);
    expect(report.status).toBe('completed');
    expect(report.results).toHaveLength(1);

    const res = report.results[0]!;
    expect(res.status).toBe('confirmed');
    expect(res.measuredMax).toBeGreaterThanOrEqual(60_000);
    expect(res.measuredMax).toBeLessThanOrEqual(90_000);
    expect(res.recommendedSafe).toBe(Math.floor(res.measuredMax! * 0.8));
    expect(res.firstFailValue).toBeGreaterThan(res.measuredMax!);
    expect(res.steps.some((s) => s.phase === 'exponential')).toBe(true);
    expect(res.steps.some((s) => s.phase === 'binary-refine')).toBe(true);
  });

  it('honestly reports safe-cap-reached when load stays within budget up to safeCap', async () => {
    const { gpu } = makeMockGpuContext({ timestampQuerySupported: true });
    const deps = makeMockDeps(gpu);

    const fakeRunner = makeFakeRunner(async (cfg) => ({
      reports: [
        makeFakeReport(cfg, {
          fpsAvg: 120,
          frameTimeP95Ms: 8.8,
          gpuFrameP95Ms: 2.5,
        }),
      ],
      repeats: [],
      aborted: false,
    }));

    const prober = new ResourceCeilingProber(deps, fakeRunner);
    const report = await prober.start({
      ...DEFAULT_CEILING_CONFIG,
      probes: ['max-city-scale'],
    });

    const res = report.results[0]!;
    expect(res.status).toBe('safe-cap-reached');
    expect(res.measuredMax).toBe(12.0);
    expect(res.recommendedSafe).toBe(9.6);
    expect(res.firstFailValue).toBeNull();
    expect(res.summary).toContain('12.00×');
    expect(res.summary).not.toContain('× ×');
  });

  it('stops max-gpu-buffer-pool cleanly on OOM error scope and destroys every allocated buffer', async () => {
    const { gpu, destroyedBuffers } = makeMockGpuContext({ oomAfterChunks: 3 });
    const deps = makeMockDeps(gpu);

    const prober = new ResourceCeilingProber(deps);
    const report = await prober.start({
      ...DEFAULT_CEILING_CONFIG,
      probes: ['max-gpu-buffer-pool'],
      maxGpuMemoryCapMb: 512,
    });

    const res = report.results[0]!;
    expect(res.summary).toContain('192');
    expect(res.measuredMax).toBe(192); // 3 * 64 MB
    expect(res.status).toBe('confirmed');
    expect(res.firstFailValue).toBe(256);
    // All 4 created buffers (3 passing + 1 failed) must have destroy() called
    expect(destroyedBuffers.length).toBeGreaterThanOrEqual(4);
  });

  it('aborts cleanly when stop() is called mid-probe', async () => {
    const { gpu } = makeMockGpuContext();
    const deps = makeMockDeps(gpu);

    let proberRef: ResourceCeilingProber;
    let calls = 0;
    const fakeRunner = makeFakeRunner(async (cfg) => {
      calls++;
      if (calls === 2) {
        proberRef.stop();
        return { reports: [], repeats: [], aborted: true };
      }
      return { reports: [makeFakeReport(cfg)], repeats: [], aborted: false };
    });

    proberRef = new ResourceCeilingProber(deps, fakeRunner);
    const report = await proberRef.start({
      ...DEFAULT_CEILING_CONFIG,
      probes: ['max-buildings'],
    });

    expect(report.status).toBe('aborted');
    expect(report.results[0]?.status).toBe('aborted');
  });

  it('applies VSync quantization tolerance to Frame P95 (<= 17.5ms @ 60 FPS) while keeping GPU P95 strict (<= 16.7ms)', async () => {
    const { gpu } = makeMockGpuContext({ timestampQuerySupported: true });
    const deps = makeMockDeps(gpu);

    const fakeRunner = makeFakeRunner(async (cfg) => {
      const b = cfg.counts?.buildings ?? 0;
      if (b <= 5_000) {
        // 120Hz VSync quantization jitter (17.0ms) with GPU well under 16.67ms -> MUST PASS
        return {
          reports: [makeFakeReport(cfg, { fpsAvg: 95, frameTimeP95Ms: 17.0, gpuFrameP95Ms: 11.8 })],
          repeats: [],
          aborted: false,
        };
      }
      if (b <= 10_000) {
        // GPU P95 > 16.67ms even when Frame P95 <= 17.5ms -> MUST FAIL strictly on GPU P95
        return {
          reports: [makeFakeReport(cfg, { fpsAvg: 75, frameTimeP95Ms: 17.2, gpuFrameP95Ms: 17.0 })],
          repeats: [],
          aborted: false,
        };
      }
      // Real frame drop (25.0ms > 17.5ms) -> MUST FAIL on Frame P95
      return {
        reports: [makeFakeReport(cfg, { fpsAvg: 55, frameTimeP95Ms: 25.0, gpuFrameP95Ms: 15.0 })],
        repeats: [],
        aborted: false,
      };
    });

    const prober = new ResourceCeilingProber(deps, fakeRunner);
    const report = await prober.start({
      ...DEFAULT_CEILING_CONFIG,
      probes: ['max-buildings'],
      targetFps: 60,
      qualityTier: 'realistic-game',
      binaryRefineSteps: 2,
      verificationRounds: 1,
      stepCooldownMs: 0,
    });

    const res = report.results[0]!;
    expect(res.status).toBe('confirmed');
    expect(res.measuredMax).toBeGreaterThanOrEqual(5_000);
    expect(res.steps.some((s) => s.value === 5_000 && s.passed)).toBe(true);
    const gpuFailStep = res.steps.find((s) => s.value === 10_000);
    expect(gpuFailStep?.passed).toBe(false);
    expect(gpuFailStep?.stopReason).toContain('GPU P95');
  });
});
