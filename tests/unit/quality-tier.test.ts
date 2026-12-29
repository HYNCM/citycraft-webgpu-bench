import { describe, expect, it, vi } from 'vitest';
import {
  AssessmentRunner,
  DEFAULT_ASSESSMENT_CONFIGS,
  DEFAULT_CEILING_CONFIG,
  ResourceCeilingProber,
  type BenchmarkRunner,
  type BenchmarkRunnerCallbacks,
  type BenchmarkRunnerDeps,
  type BenchmarkRunOutput,
} from '../../benchmarks/index.js';
import { GpuResourceRegistry } from '../../core/index.js';
import type {
  IBindGroupCache,
  IGpuBufferPool,
  IGpuContext,
  IGpuErrorMonitor,
  IPipelineCache,
} from '../../core/contracts.js';
import {
  createHighPolyBuildingLod0Mesh,
  createHighPolyBuildingLodMeshes,
  createHighPolyTreeLodMeshes,
} from '../../data/generators/geometry.js';
import type {
  BenchmarkReportV1,
  ScenarioRunConfig,
} from '../../data/schemas/types.js';
import { buildAssessmentHtmlReport } from '../../metrics/assessment-report.js';
import {
  ShadowMapSystem,
  computeOrthoZeroToOne,
  resolveProceduralAtlasSizes,
  shadowDepthWgsl,
} from '../../renderer/index.js';

function makeMockShaderEnv(maxTextureDimension2D = 8192) {
  const resources = new GpuResourceRegistry();
  const createdTextures: Array<{ label: string; size: unknown; format: string }> = [];
  const createdBuffers: Array<{ label: string; size: number }> = [];

  const device = {
    limits: {
      maxTextureDimension2D,
      maxBufferSize: 268435456,
      maxStorageBufferBindingSize: 134217728,
      maxBindGroups: 4,
    },
    features: new Set(['timestamp-query']),
    createTexture: vi.fn((desc: { label?: string; size: unknown; format: string }) => {
      createdTextures.push({
        label: desc.label ?? '',
        size: desc.size,
        format: desc.format,
      });
      return {
        label: desc.label ?? '',
        createView: vi.fn(() => ({}) as GPUTextureView),
        destroy: vi.fn(),
      } as unknown as GPUTexture;
    }),
    createSampler: vi.fn(() => ({}) as GPUSampler),
    createBuffer: vi.fn((desc: { label?: string; size: number }) => {
      createdBuffers.push({ label: desc.label ?? '', size: desc.size });
      return {
        label: desc.label ?? '',
        size: desc.size,
        destroy: vi.fn(),
      } as unknown as GPUBuffer;
    }),
    createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
    createRenderPipeline: vi.fn(
      () =>
        ({
          getBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        }) as unknown as GPURenderPipeline,
    ),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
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

  return { device, resources, pipelines, bindGroups, createdTextures, createdBuffers };
}

function makeMockReport(config: ScenarioRunConfig): BenchmarkReportV1 {
  return {
    schemaVersion: 1,
    runId: `mock-${config.scenarioId}`,
    timestamp: new Date().toISOString(),
    device: {
      platform: 'macos',
      cpu: 'Apple M4',
      gpu: 'Apple M4',
      memoryGB: 16,
      browser: 'Chrome',
      browserVersion: '159.0',
      osVersion: '15.0',
    },
    scenario: {
      id: config.scenarioId,
      profile: config.profile,
      seed: config.seed,
      resolution: [config.resolution[0], config.resolution[1]],
      durationSeconds: config.durationSeconds,
      qualityTier: config.qualityTier ?? 'standard',
    },
    workload: {
      buildings: config.counts?.buildings ?? 1000,
      trees: config.counts?.trees ?? 1000,
      roadSegments: config.counts?.roadSegments ?? 100,
      vehicles: config.counts?.vehicles ?? 100,
      pedestrians: config.counts?.pedestrians ?? 100,
      drawCalls: 10,
      triangles: 50000,
    },
    metrics: {
      fpsAvg: 60,
      frameTimeP50Ms: 16.6,
      frameTimeP95Ms: 16.7,
      frameTimeP99Ms: 17.1,
      cpuMainP95Ms: 2.1,
      gpuFrameP95Ms: 5.5,
      gpuTimingAvailable: true,
      estimatedGpuBytes: 220 * 1024 * 1024,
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

describe('Real Game Quality Tier', () => {
  it('generates deterministic high-poly building LOD0 (>= 300 tris) and tree LOD0 (>= 100 tris)', () => {
    const bA = createHighPolyBuildingLod0Mesh(0);
    const bB = createHighPolyBuildingLod0Mesh(0);
    expect(bA.triangleCount).toBeGreaterThanOrEqual(300);
    expect(bA.vertexCount).toBeGreaterThan(200);
    expect(bA.positions).toEqual(bB.positions);
    expect(bA.indices).toEqual(bB.indices);
    expect(bA.bounds.min[1]).toBeCloseTo(0, 4);
    expect(bA.bounds.max[1]).toBeGreaterThan(3.0);

    for (let i = 0; i < bA.indices.length; i++) {
      expect(bA.indices[i]).toBeLessThan(bA.vertexCount);
    }

    const [lod0, lod1, lod2] = createHighPolyBuildingLodMeshes();
    expect(lod0.triangleCount).toBeGreaterThan(lod1.triangleCount);
    expect(lod1.triangleCount).toBeGreaterThan(lod2.triangleCount);

    const [t0, t1, t2] = createHighPolyTreeLodMeshes();
    expect(t0.triangleCount).toBeGreaterThanOrEqual(100);
    expect(t0.triangleCount).toBeGreaterThan(t1.triangleCount);
    expect(t1.triangleCount).toBeGreaterThan(t2.triangleCount);
    expect(t2.triangleCount).toBe(4);
  });

  it('resolves 4K texture atlas sizes and clamps to maxTextureDimension2D', () => {
    expect(resolveProceduralAtlasSizes(8192, 'standard')).toEqual({
      buildingSize: 256,
      foliageSize: 128,
      roadSize: 256,
    });
    expect(resolveProceduralAtlasSizes(8192, 'realistic-game')).toEqual({
      buildingSize: 4096,
      foliageSize: 1024,
      roadSize: 2048,
    });
    expect(resolveProceduralAtlasSizes(2048, 'realistic-game')).toEqual({
      buildingSize: 2048,
      foliageSize: 1024,
      roadSize: 2048,
    });
  });

  it('computes WebGPU [0,1] orthographic projection and manages 2048² depth32float shadow map lifecycle', () => {
    const ortho = computeOrthoZeroToOne(-100, 100, -100, 100, 10, 1010, new Float32Array(16));
    expect(ortho[0]).toBeCloseTo(0.01, 5);
    expect(ortho[5]).toBeCloseTo(0.01, 5);
    expect(ortho[10]).toBeCloseTo(-0.001, 5);
    expect(ortho[14]).toBeCloseTo(-0.01, 5);
    expect(ortho[15]).toBe(1);

    expect(shadowDepthWgsl).toContain('lightViewProj');

    const env = makeMockShaderEnv(8192);
    const shadow = new ShadowMapSystem(
      {
        device: env.device,
        resources: env.resources,
        pipelines: env.pipelines,
        bindGroups: env.bindGroups,
        colorFormat: 'bgra8unorm',
        depthFormat: 'depth24plus',
      },
      { resolution: 2048, extent: 900 },
    );

    expect(shadow.getResolution()).toBe(2048);
    expect(env.createdTextures[0]?.format).toBe('depth32float');
    // 2048 * 2048 * 4 bytes = 16 MiB
    expect(env.resources.getMemorySnapshot().gpuTextureBytes).toBe(2048 * 2048 * 4);

    shadow.updateLightCamera(123.4, -456.7);
    const lv = shadow.getLightViewProjMatrix();
    for (let i = 0; i < 16; i++) {
      expect(Number.isFinite(lv[i])).toBe(true);
    }

    shadow.dispose();
    expect(env.resources.getMemorySnapshot().gpuTextureBytes).toBe(0);
    expect(env.resources.getMemorySnapshot().gpuBufferBytes).toBe(0);
  });

  it('propagates qualityTier="realistic-game" through AssessmentRunner, ResourceCeilingProber, and HTML report', async () => {
    const seenConfigs: ScenarioRunConfig[] = [];
    const env = makeMockShaderEnv(8192);

    const mockGpu: IGpuContext = {
      adapter: {} as GPUAdapter,
      device: env.device,
      canvas: {} as HTMLCanvasElement,
      context: {} as GPUCanvasContext,
      presentationFormat: 'bgra8unorm',
      timestampQuerySupported: true,
      features: new Set(['timestamp-query']),
      limits: env.device.limits,
      deviceReport: {
        platform: 'macos',
        osVersion: '15.0',
        browser: 'Chrome',
        browserVersion: '159.0',
        adapterInfo: { description: 'Apple M4' },
        features: ['timestamp-query'],
        limits: {
          maxBufferSize: 268435456,
          maxStorageBufferBindingSize: 134217728,
          maxTextureDimension2D: 8192,
        },
        deviceCreationMs: 1,
        timestampQuery: true,
        webgpuAvailable: true,
      },
      resize: vi.fn(),
      getCurrentTexture: vi.fn(),
      dispose: vi.fn(),
    };

    const deps: BenchmarkRunnerDeps = {
      gpu: mockGpu,
      resources: env.resources,
      bufferPool: {} as IGpuBufferPool,
      pipelines: env.pipelines,
      bindGroups: env.bindGroups,
      errors: {
        attach: vi.fn(),
        reset: vi.fn(),
        isDeviceLost: () => false,
        getCounts: () => ({
          deviceLost: 0,
          validationErrors: 0,
          shaderErrors: 0,
          allocationErrors: 0,
        }),
        getRecentErrors: () => [],
      } as unknown as IGpuErrorMonitor,
    };

    const mockRunner = {
      run: vi.fn(
        async (
          cfg: ScenarioRunConfig,
          _cb?: BenchmarkRunnerCallbacks,
        ): Promise<BenchmarkRunOutput> => {
          seenConfigs.push(cfg);
          return {
            reports: [makeMockReport(cfg)],
            repeats: [],
            aborted: false,
          };
        },
      ),
      requestStop: vi.fn(),
      isRunning: () => false,
    } as unknown as BenchmarkRunner;

    const assessor = new AssessmentRunner(deps, mockRunner);
    const assessReport = await assessor.start({
      ...DEFAULT_ASSESSMENT_CONFIGS.quick,
      qualityTier: 'realistic-game',
      scenarioIds: ['02-building-density'],
      maxSearchSteps: 1,
    });

    expect(assessReport.config.qualityTier).toBe('realistic-game');
    expect(seenConfigs.length).toBeGreaterThanOrEqual(2);
    expect(seenConfigs.every((c) => c.qualityTier === 'realistic-game')).toBe(true);

    const html = buildAssessmentHtmlReport(assessReport);
    expect(html).toContain('真实游戏画质档 (LOD0 + 2048² Shadow + 4K Atlas)');

    seenConfigs.length = 0;
    const prober = new ResourceCeilingProber(deps, mockRunner);
    const ceilingReport = await prober.start({
      ...DEFAULT_CEILING_CONFIG,
      qualityTier: 'realistic-game',
      probes: ['max-buildings'],
      binaryRefineSteps: 0,
      stepCooldownMs: 0,
    });

    expect(ceilingReport.config.qualityTier).toBe('realistic-game');
    expect(seenConfigs.length).toBeGreaterThan(0);
    expect(seenConfigs.every((c) => c.qualityTier === 'realistic-game')).toBe(true);
  });

  it('uses adaptive lower start values, longer warmup, and inter-step queue drain in realistic-game ceiling probes', async () => {
    const env = makeMockShaderEnv(8192);
    const seenConfigs: ScenarioRunConfig[] = [];
    const mockGpu: IGpuContext = {
      adapter: {} as GPUAdapter,
      device: env.device,
      canvas: {} as HTMLCanvasElement,
      context: {} as GPUCanvasContext,
      presentationFormat: 'bgra8unorm',
      timestampQuerySupported: true,
      features: new Set(['timestamp-query']),
      limits: env.device.limits,
      deviceReport: {
        platform: 'macos',
        osVersion: '15.0',
        browser: 'Chrome',
        browserVersion: '159.0',
        adapterInfo: { description: 'Apple M4' },
        features: ['timestamp-query'],
        limits: {
          maxBufferSize: 268435456,
          maxStorageBufferBindingSize: 134217728,
          maxTextureDimension2D: 8192,
        },
        deviceCreationMs: 1,
        timestampQuery: true,
        webgpuAvailable: true,
      },
      resize: vi.fn(),
      getCurrentTexture: vi.fn(),
      dispose: vi.fn(),
    };

    const deps: BenchmarkRunnerDeps = {
      gpu: mockGpu,
      resources: env.resources,
      bufferPool: {} as IGpuBufferPool,
      pipelines: env.pipelines,
      bindGroups: env.bindGroups,
      errors: {
        attach: vi.fn(),
        reset: vi.fn(),
        isDeviceLost: () => false,
        getCounts: () => ({
          deviceLost: 0,
          validationErrors: 0,
          shaderErrors: 0,
          allocationErrors: 0,
        }),
        getRecentErrors: () => [],
      } as unknown as IGpuErrorMonitor,
    };

    const mockRunner = {
      run: vi.fn(async (cfg: ScenarioRunConfig): Promise<BenchmarkRunOutput> => {
        seenConfigs.push(cfg);
        const rep = makeMockReport(cfg);
        rep.metrics.frameTimeP95Ms = 8.5;
        if (cfg.scenarioId === '02-building-density' && (cfg.counts?.buildings ?? 0) >= 10_000) {
          rep.metrics.gpuFrameP95Ms = 20.5;
        } else {
          rep.metrics.gpuFrameP95Ms = 9.5;
        }
        return { reports: [rep], repeats: [], aborted: false };
      }),
      requestStop: vi.fn(),
      isRunning: () => false,
    } as unknown as BenchmarkRunner;

    const prober = new ResourceCeilingProber(deps, mockRunner);
    const report = await prober.start({
      ...DEFAULT_CEILING_CONFIG,
      targetFps: 60,
      qualityTier: 'realistic-game',
      probes: ['max-buildings', 'max-trees', 'max-city-scale'],
      binaryRefineSteps: 2,
      stepCooldownMs: 0,
    });

    const bldgRes = report.results.find((r) => r.id === 'max-buildings')!;
    expect(bldgRes.steps[0]?.value).toBe(2_500);
    expect(bldgRes.status).toBe('confirmed');
    expect(bldgRes.measuredMax).toBeGreaterThanOrEqual(5_000);
    expect(bldgRes.measuredMax).toBeLessThan(10_000);

    const treeRes = report.results.find((r) => r.id === 'max-trees')!;
    expect(treeRes.steps[0]?.value).toBe(10_000);

    const cityRes = report.results.find((r) => r.id === 'max-city-scale')!;
    expect(cityRes.steps[0]?.value).toBe(0.5);

    expect(seenConfigs.every((c) => c.warmupSeconds >= 0.55)).toBe(true);
    expect(env.device.queue.onSubmittedWorkDone).toHaveBeenCalled();
  });
});
