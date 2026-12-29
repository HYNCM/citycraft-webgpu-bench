import { describe, expect, it, vi } from 'vitest';
import {
  AssessmentRunner,
  DEFAULT_ASSESSMENT_CONFIGS,
  DEFAULT_CEILING_CONFIG,
  ResourceCeilingProber,
  analyzeBottlenecks,
  type AssessmentStageRecord,
  type BenchmarkRunner,
  type BenchmarkRunnerDeps,
  type BenchmarkRunOutput,
} from '../../benchmarks/index.js';
import {
  GpuResourceRegistry,
  type IBindGroupCache,
  type IGpuContext,
  type IPipelineCache,
} from '../../core/index.js';
import type {
  BenchmarkReportV1,
  DeviceReport,
  ScenarioRunConfig,
} from '../../data/schemas/types.js';
import { WebGpuTimer } from '../../metrics/index.js';
import {
  BuildingRenderer,
  ShadowMapSystem,
  createProceduralTextureSet,
} from '../../renderer/index.js';

function makeDeviceReport(): DeviceReport {
  return {
    platform: 'macos',
    osVersion: '10.15.7',
    browser: 'Chrome',
    browserVersion: '159.0.0.0',
    adapterInfo: { vendor: 'apple', architecture: 'metal-3', isFallbackAdapter: 'false' },
    features: ['core-features-and-limits', 'timestamp-query'],
    limits: {
      maxStorageBufferBindingSize: 134217728,
      maxTextureDimension2D: 8192,
      maxBindGroups: 4,
      maxBufferSize: 268435456,
    },
    deviceCreationMs: 10,
    timestampQuery: true,
    webgpuAvailable: true,
  };
}

function makeMockGpuEnv() {
  const resources = new GpuResourceRegistry();
  const createdTextures: Array<{ label: string; mipLevelCount?: number }> = [];
  const bindGroupEntries: Array<{ label: string; entries: Array<{ binding: number; resource: unknown }> }> = [];

  const device = {
    limits: makeDeviceReport().limits,
    features: new Set(['timestamp-query']),
    createTexture: vi.fn((desc: { label?: string; mipLevelCount?: number }) => {
      createdTextures.push({ label: desc.label ?? '', mipLevelCount: desc.mipLevelCount });
      return {
        label: desc.label ?? '',
        createView: vi.fn(() => ({}) as GPUTextureView),
        destroy: vi.fn(),
      } as unknown as GPUTexture;
    }),
    createSampler: vi.fn(() => ({}) as GPUSampler),
    createBuffer: vi.fn((desc: { label?: string; size: number; usage?: number }) => ({
      label: desc.label ?? '',
      size: desc.size,
      usage: desc.usage ?? 0,
      destroy: vi.fn(),
      mapAsync: vi.fn(async () => {}),
      getMappedRange: vi.fn(() => new BigUint64Array([1_000_000n, 3_500_000n]).buffer),
      unmap: vi.fn(),
    })) as unknown as GPUDevice['createBuffer'],
    createQuerySet: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUQuerySet),
    createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
    createRenderPipeline: vi.fn(
      () =>
        ({
          getBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        }) as unknown as GPURenderPipeline,
    ),
    createBindGroup: vi.fn((desc: { label?: string; entries: Array<{ binding: number; resource: unknown }> }) => {
      bindGroupEntries.push({ label: desc.label ?? '', entries: desc.entries });
      return {} as GPUBindGroup;
    }),
    queue: {
      writeBuffer: vi.fn(),
      writeTexture: vi.fn(),
      onSubmittedWorkDone: vi.fn(async () => {}),
    },
    pushErrorScope: vi.fn(),
    popErrorScope: vi.fn(async () => null),
  } as unknown as GPUDevice;

  const pipelines: IPipelineCache = {
    getOrCreateRenderPipeline: vi.fn((_k, factory) => factory()),
    getOrCreateComputePipeline: vi.fn((_k, factory) => factory()),
    has: vi.fn(() => false),
    clear: vi.fn(),
  };
  const bindGroups: IBindGroupCache = {
    getOrCreate: vi.fn((_k, factory) => factory()),
    invalidate: vi.fn(),
    clear: vi.fn(),
  };

  return { device, resources, pipelines, bindGroups, createdTextures, bindGroupEntries };
}

describe('Code Review Fixes Regression Suite', () => {
  it('P0 #1: BuildingRenderer.renderShadow binds the real visibleIndicesBuffer on indirect shadow draws', () => {
    const env = makeMockGpuEnv();
    const rCtx = {
      device: env.device,
      resources: env.resources,
      pipelines: env.pipelines,
      bindGroups: env.bindGroups,
      colorFormat: 'bgra8unorm' as GPUTextureFormat,
      depthFormat: 'depth24plus' as GPUTextureFormat,
    };

    const renderer = new BuildingRenderer(rCtx);
    const shadow = new ShadowMapSystem(rCtx);
    const realInstanceBuf = { label: 'real-instances', size: 1024 } as GPUBuffer;
    const realVisBuf = { label: 'real-visible-indices', size: 1024 } as GPUBuffer;
    renderer.setExternalInstanceBuffer(realInstanceBuf, 10, realVisBuf);

    const pass = {
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      drawIndexed: vi.fn(),
      drawIndexedIndirect: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    const counters = {
      recordBufferUpload: vi.fn(),
      recordPipelineSwitch: vi.fn(),
      recordBindGroupSet: vi.fn(),
      recordDraw: vi.fn(),
    } as never;

    renderer.renderShadow(pass, shadow, counters, {
      useIndirectIndex: true,
      indirectDrawArgsBuffer: {} as GPUBuffer,
    });

    const shadowBg = env.bindGroupEntries.find((b) => b.label === 'shadow-building-indirect');
    expect(shadowBg).toBeDefined();
    expect((shadowBg!.entries[1]?.resource as { buffer: GPUBuffer }).buffer).toBe(realVisBuf);
  });

  it('P0 #2: WebGpuTimer.consumeLastFrameGpuMs returns each completed sample only once', async () => {
    const g = globalThis as unknown as {
      GPUMapMode?: { READ: number };
      GPUBufferUsage?: Record<string, number>;
    };
    const prevMapMode = g.GPUMapMode;
    const prevBufUsage = g.GPUBufferUsage;
    g.GPUMapMode = { READ: 1 };
    g.GPUBufferUsage = { MAP_READ: 1, COPY_DST: 8, COPY_SRC: 4, QUERY_RESOLVE: 512 };
    try {
      const env = makeMockGpuEnv();
      const timer = new WebGpuTimer(env.device);
      const encoder = {
        resolveQuerySet: vi.fn(),
        copyBufferToBuffer: vi.fn(),
      } as unknown as GPUCommandEncoder;

      expect(timer.consumeLastFrameGpuMs()).toBeNull();
      timer.beginFrame(encoder);
      timer.getPassTimestampWrites('test-pass');
      timer.endFrame(encoder);
      timer.pollResults();
      await Promise.resolve();
      await Promise.resolve();

      expect(timer.getLastFrameGpuMs()).toBeCloseTo(2.5, 4);
      expect(timer.consumeLastFrameGpuMs()).toBeCloseTo(2.5, 4);
      expect(timer.consumeLastFrameGpuMs()).toBeNull();
      expect(timer.getLastFrameGpuMs()).toBeCloseTo(2.5, 4);
    } finally {
      g.GPUMapMode = prevMapMode;
      g.GPUBufferUsage = prevBufUsage;
    }
  });

  it('P0 #3: AssessmentRunner honors config.targetFps=60 and populates target60Fps', async () => {
    const env = makeMockGpuEnv();
    const gpu: IGpuContext = {
      adapter: {} as GPUAdapter,
      device: env.device,
      canvas: {} as HTMLCanvasElement,
      context: {} as GPUCanvasContext,
      presentationFormat: 'bgra8unorm',
      timestampQuerySupported: true,
      features: new Set(['timestamp-query']),
      limits: env.device.limits,
      deviceReport: makeDeviceReport(),
      resize: vi.fn(),
      getCurrentTexture: vi.fn(),
      dispose: vi.fn(),
    };
    const deps: BenchmarkRunnerDeps = {
      gpu,
      resources: env.resources,
      bufferPool: {} as never,
      pipelines: env.pipelines,
      bindGroups: env.bindGroups,
      errors: {
        attach: vi.fn(),
        reset: vi.fn(),
        isDeviceLost: () => false,
        getCounts: () => ({ deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 }),
        getRecentErrors: () => [],
      } as never,
    };
    const mockRunner = {
      run: vi.fn(async (cfg: ScenarioRunConfig): Promise<BenchmarkRunOutput> => {
        const bldg = cfg.counts?.buildings ?? 0;
        const p95 = bldg >= 20_000 ? 22.0 : 12.0; // passes 30 FPS, fails 60 FPS at >= 20k
        const rep: BenchmarkReportV1 = {
          schemaVersion: 1,
          runId: `r-${cfg.scenarioId}`,
          timestamp: new Date().toISOString(),
          device: { platform: 'macos', cpu: 'M4', gpu: 'metal-3', memoryGB: 16, browser: 'Chrome', browserVersion: '159', osVersion: '10.15.7' },
          scenario: { id: cfg.scenarioId, profile: cfg.profile, seed: cfg.seed, resolution: cfg.resolution, durationSeconds: cfg.durationSeconds },
          workload: { buildings: bldg, trees: 0, roadSegments: 0, vehicles: 0, pedestrians: 0, drawCalls: 1, triangles: 100 },
          metrics: { fpsAvg: 60, frameTimeP50Ms: p95, frameTimeP95Ms: p95, frameTimeP99Ms: p95, cpuMainP95Ms: 1, gpuFrameP95Ms: p95, gpuTimingAvailable: true, estimatedGpuBytes: 1024, bufferUploadBytesPerSecond: 0 },
          errors: { deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 },
        };
        return { reports: [rep], repeats: [], aborted: false };
      }),
      requestStop: vi.fn(),
      isRunning: () => false,
    } as unknown as BenchmarkRunner;

    const assessor = new AssessmentRunner(deps, mockRunner);
    const report = await assessor.start({
      ...DEFAULT_ASSESSMENT_CONFIGS.quick,
      targetFps: 60,
      scenarioIds: ['02-building-density'],
      maxSearchSteps: 4,
      cooldownMs: 0,
    });

    expect(report.capacityAssessment.target60Fps).not.toBeNull();
    expect(report.capacityAssessment.target60Fps?.targetFps).toBe(60);
    expect(report.capacityAssessment.target60Fps?.status).toBe('confirmed');
    expect(report.capacityAssessment.capacityStatus).toBe('confirmed');
  });

  it('P1 #7, #9, #10, #11: generates 4K mipmaps, scales 60 FPS bottleneck thresholds with shadow-map evidence, and separates allocation peak', async () => {
    const env = makeMockGpuEnv();
    const texSet = createProceduralTextureSet(env.device, env.resources, 'mip-test', {
      qualityTier: 'realistic-game',
    });
    const albedoTex = env.createdTextures.find((t) => t.label === 'proc-building-albedo-4096');
    expect(albedoTex?.mipLevelCount).toBe(13); // log2(4096) + 1
    texSet.dispose();

    const vegStage: AssessmentStageRecord = {
      index: 4,
      id: '03-vegetation-density',
      title: 'Veg',
      status: 'passed',
      startedAt: null,
      finishedAt: null,
      durationMs: 1000,
      fpsAvg: 60,
      frameTimeP50Ms: 12,
      frameTimeP95Ms: 14,
      frameTimeP99Ms: 15,
      cpuMainP95Ms: 0.4,
      gpuFrameP95Ms: 14.2,
      gpuTimingAvailable: true,
      estimatedGpuBytes: 250 * 1024 * 1024,
      drawCalls: 1,
      triangles: 100000,
      errors: { deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 },
      reasons: [],
      report: {
        schemaVersion: 1,
        runId: 'v1',
        timestamp: '',
        device: { platform: 'macos', cpu: 'M4', gpu: 'metal-3', memoryGB: 16, browser: 'Chrome', browserVersion: '159', osVersion: '10.15.7' },
        scenario: { id: '03-vegetation-density', profile: 'quick', seed: 1, resolution: [1920, 1080], durationSeconds: 1 },
        workload: { buildings: 0, trees: 36000, roadSegments: 0, vehicles: 0, pedestrians: 0, drawCalls: 1, triangles: 100000 },
        metrics: { fpsAvg: 60, frameTimeP50Ms: 12, frameTimeP95Ms: 14, frameTimeP99Ms: 15, cpuMainP95Ms: 0.4, gpuFrameP95Ms: 14.2, gpuTimingAvailable: true, estimatedGpuBytes: 250 * 1024 * 1024, bufferUploadBytesPerSecond: 0 },
        errors: { deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 },
        gpuPassStats: [
          { passName: 'shadow-map', sampleCount: 50, avgMs: 5.5, p50Ms: 5.4, p95Ms: 6.1, p99Ms: 6.3 },
          { passName: 'vegetation-density', sampleCount: 50, avgMs: 8.0, p50Ms: 8.0, p95Ms: 8.1, p99Ms: 8.5 },
        ],
      },
    };
    const diag = analyzeBottlenecks({
      stages: [vegStage],
      searchSteps: [],
      experiments: [],
      timestampQueryAvailable: true,
      peakGpuBytes: 250 * 1024 * 1024,
      memoryBudgetLevel: 'ok',
      targetFps: 60,
    });
    expect(diag.primaryBottleneck).toBe('gpu-fragment-overdraw');

    const gpu: IGpuContext = {
      adapter: {} as GPUAdapter,
      device: env.device,
      canvas: {} as HTMLCanvasElement,
      context: {} as GPUCanvasContext,
      presentationFormat: 'bgra8unorm',
      timestampQuerySupported: true,
      features: new Set(['timestamp-query']),
      limits: env.device.limits,
      deviceReport: makeDeviceReport(),
      resize: vi.fn(),
      getCurrentTexture: vi.fn(),
      dispose: vi.fn(),
    };
    const prober = new ResourceCeilingProber(
      {
        gpu,
        resources: env.resources,
        bufferPool: {} as never,
        pipelines: env.pipelines,
        bindGroups: env.bindGroups,
        errors: {
          attach: vi.fn(),
          reset: vi.fn(),
          isDeviceLost: () => false,
          getCounts: () => ({ deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 }),
          getRecentErrors: () => [],
        } as never,
      },
      {
        run: vi.fn(async (cfg: ScenarioRunConfig): Promise<BenchmarkRunOutput> => {
          const rep: BenchmarkReportV1 = {
            schemaVersion: 1,
            runId: 'r',
            timestamp: '',
            device: { platform: 'macos', cpu: 'M4', gpu: 'metal-3', memoryGB: 16, browser: 'Chrome', browserVersion: '159', osVersion: '10.15.7' },
            scenario: { id: cfg.scenarioId, profile: cfg.profile, seed: cfg.seed, resolution: cfg.resolution, durationSeconds: cfg.durationSeconds },
            workload: { buildings: 0, trees: 0, roadSegments: 0, vehicles: 0, pedestrians: 0, drawCalls: 200, triangles: 200 },
            metrics: { fpsAvg: 60, frameTimeP50Ms: 8, frameTimeP95Ms: 18, frameTimeP99Ms: 19, cpuMainP95Ms: 0.5, gpuFrameP95Ms: 18, gpuTimingAvailable: true, estimatedGpuBytes: 12 * 1024 * 1024, bufferUploadBytesPerSecond: 0 },
            errors: { deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 },
            gpuPassStats: [{ passName: 'draw-submit', sampleCount: 42, avgMs: 1, p50Ms: 1, p95Ms: 2, p99Ms: 2 }],
          };
          return { reports: [rep], repeats: [], aborted: false };
        }),
        requestStop: vi.fn(),
        isRunning: () => false,
      } as unknown as BenchmarkRunner,
    );

    const cRep = await prober.start({
      ...DEFAULT_CEILING_CONFIG,
      probes: ['max-draw-calls', 'max-gpu-buffer-pool'],
      maxGpuMemoryCapMb: 128,
      verificationRounds: 0,
      stepCooldownMs: 0,
    });
    expect(cRep.resourceUsage?.trackedGpuBytesPeak).toBe(12 * 1024 * 1024);
    expect(cRep.resourceUsage?.allocationProbePeakBytes).toBe(128 * 1024 * 1024);
    const drawSteps = cRep.results.find((r) => r.id === 'max-draw-calls')!.steps.length;
    expect(cRep.rawSamplesSummary?.gpuPassSampleCount).toBe(drawSteps * 42);
  });
});
