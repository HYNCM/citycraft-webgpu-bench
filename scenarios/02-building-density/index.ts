import { GpuInstanceCuller } from '../../compute/index.js';
import type {
  BenchmarkScenario,
  IGpuResourceRegistry,
  ScenarioFrameContext,
  ScenarioInitContext,
  ScenarioWorkloadStats,
} from '../../core/contracts.js';
import {
  DEFAULT_CHUNK_SIZE_METERS,
  DEFAULT_WORLD_SIZE_METERS,
  INSTANCE_BYTE_STRIDE,
  type ChunkMetadata,
  type QualityTier,
  createCityGrid,
  generateBuildings,
  getWorkloadCounts,
} from '../../data/index.js';
import {
  type BatchStrategy,
  BuildingRenderer,
  Camera,
  type LodTier,
  type ProceduralTextureSet,
  type RendererContext,
  ShadowMapSystem,
  createProceduralTextureSet,
  createRegisteredBuffer,
} from '../../renderer/index.js';

export type BuildingGrouping = 'single-archetype' | 'by-archetype' | 'by-material';
export type BuildingMaterialMode = 'basic' | 'pbr';
export type BuildingCullingMode = 'none' | 'cpu-chunk' | 'gpu-compact-indirect';

const OWNER = 'scenario-02-building-density';
const DEPTH_FORMAT: GPUTextureFormat = 'depth24plus';

function parseGrouping(raw: unknown): BuildingGrouping {
  if (raw === 'single-archetype' || raw === 'by-archetype' || raw === 'by-material') {
    return raw;
  }
  return 'by-archetype';
}

function parseMaterial(raw: unknown): BuildingMaterialMode {
  return raw === 'basic' ? 'basic' : 'pbr';
}

function parseCulling(raw: unknown): BuildingCullingMode {
  if (raw === 'none' || raw === 'cpu-chunk' || raw === 'gpu-compact-indirect') {
    return raw;
  }
  return 'gpu-compact-indirect';
}

function groupingToBatchStrategy(grouping: BuildingGrouping): BatchStrategy {
  if (grouping === 'single-archetype') return 'single';
  if (grouping === 'by-material') return 'by-material';
  return 'by-archetype';
}

export class BuildingDensityScenario implements BenchmarkScenario {
  readonly id = '02-building-density' as const;
  readonly name = 'Building Density & Instancing';
  readonly description =
    'Stresses 5k–60k building instances with archetype/material grouping, basic vs PBR shaders, LOD, and CPU/GPU culling.';
  readonly defaultOptions: Readonly<Record<string, unknown>> = {
    grouping: 'by-archetype',
    material: 'pbr',
    culling: 'gpu-compact-indirect',
    useLod: true,
  };

  private resources: IGpuResourceRegistry | null = null;
  private device: GPUDevice | null = null;
  private camera = new Camera({ near: 1.0, far: 12000 });

  private chunks: ChunkMetadata[] = [];
  private buildingCount = 0;
  private grouping: BuildingGrouping = 'by-archetype';
  private material: BuildingMaterialMode = 'pbr';
  private culling: BuildingCullingMode = 'gpu-compact-indirect';
  private useLod = true;
  private qualityTier: QualityTier = 'standard';

  private textures: ProceduralTextureSet | null = null;
  private shadowMap: ShadowMapSystem | null = null;
  private buildingRenderer: BuildingRenderer | null = null;
  private culler: GpuInstanceCuller | null = null;
  private instanceBuffer: GPUBuffer | null = null;

  private depthTexture: GPUTexture | null = null;
  private depthView: GPUTextureView | null = null;
  private depthWidth = 0;
  private depthHeight = 0;

  private cpuVisibleCount = 0;
  private chunksVisible = 0;
  private disposed = false;

  init(ctx: ScenarioInitContext): void {
    this.disposed = false;
    this.resources = ctx.resources;
    this.device = ctx.gpu.device;

    const opts = ctx.config.scenarioOptions;
    this.grouping = parseGrouping(opts?.grouping);
    this.material = parseMaterial(opts?.material);
    this.culling = parseCulling(opts?.culling);
    this.useLod = opts?.useLod !== false;
    this.qualityTier =
      ctx.config.qualityTier === 'realistic-game' ? 'realistic-game' : 'standard';

    const counts = getWorkloadCounts(ctx.config.profile, ctx.config.counts);
    const scaleOverride = opts?.scale;
    this.buildingCount =
      typeof scaleOverride === 'number' && Number.isFinite(scaleOverride) && scaleOverride >= 0
        ? Math.floor(scaleOverride)
        : counts.buildings;

    const chunkCount = Math.max(25, counts.chunks);
    const grid = createCityGrid(chunkCount, DEFAULT_WORLD_SIZE_METERS, DEFAULT_CHUNK_SIZE_METERS);
    this.chunks = grid.chunks;

    const store = generateBuildings(
      ctx.config.seed,
      this.buildingCount,
      this.chunks,
      grid.worldSizeMeters,
    );

    this.textures = createProceduralTextureSet(ctx.gpu.device, ctx.resources, `${OWNER}-tex`, {
      qualityTier: this.qualityTier,
    });
    const rCtx: RendererContext = {
      device: ctx.gpu.device,
      resources: ctx.resources,
      pipelines: ctx.pipelines,
      bindGroups: ctx.bindGroups,
      colorFormat: ctx.gpu.presentationFormat,
      depthFormat: DEPTH_FORMAT,
    };
    this.buildingRenderer = new BuildingRenderer(rCtx, this.textures, undefined, {
      qualityTier: this.qualityTier,
    });
    if (this.qualityTier === 'realistic-game') {
      this.shadowMap = new ShadowMapSystem(rCtx, { resolution: 2048, extent: 1400 });
      this.buildingRenderer.setShadowMap(this.shadowMap);
    }

    this.culler = new GpuInstanceCuller(ctx.gpu.device, ctx.resources, {
      maxInstances: Math.max(1, this.buildingCount),
      workgroupSize: 64,
      baseRadius: 24,
    });

    this.instanceBuffer = createRegisteredBuffer(
      ctx.gpu.device,
      ctx.resources,
      OWNER,
      'building-density-instances',
      Math.max(32, store.count * INSTANCE_BYTE_STRIDE),
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      store.packed,
      ctx.counters,
    );

    this.buildingRenderer.setExternalInstanceBuffer(
      this.instanceBuffer,
      store.count,
      this.culler.getVisibleIndicesBuffer(),
    );

    this.cpuVisibleCount = this.buildingCount;
    this.chunksVisible = this.chunks.length;
    this.camera.setLookAt(1800, 420, 1800, 0, 20, 0);
  }

  private ensureDepthTexture(width: number, height: number): void {
    if (!this.device || !this.resources) return;
    if (this.depthTexture && this.depthWidth === width && this.depthHeight === height) {
      return;
    }
    if (this.depthTexture) {
      this.resources.destroyTexture(this.depthTexture);
    }
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    this.depthTexture = this.device.createTexture({
      label: 'building-density-depth',
      size: [safeW, safeH, 1],
      format: DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.resources.registerTexture(
      this.depthTexture,
      OWNER,
      safeW * safeH * 4,
      'building-density-depth',
    );
    this.depthView = this.depthTexture.createView();
    this.depthWidth = safeW;
    this.depthHeight = safeH;
  }

  update(ctx: ScenarioFrameContext): void {
    this.camera.setAspect(ctx.width, ctx.height);
    const angle = ctx.timeSeconds * 0.14;
    const radius = 1900;
    const height = 340 + Math.sin(ctx.timeSeconds * 0.23) * 140;
    this.camera.setLookAt(
      Math.cos(angle) * radius,
      height,
      Math.sin(angle) * radius,
      Math.cos(angle + 0.4) * 350,
      25,
      Math.sin(angle + 0.4) * 350,
    );

    if (this.culling === 'cpu-chunk' && this.culler) {
      const visibleIds = this.culler.cullChunksOnCpu(this.camera.viewProjMatrix, this.chunks);
      let visInstances = 0;
      for (let i = 0; i < visibleIds.length; i++) {
        const chunk = this.chunks[visibleIds[i]!];
        if (chunk) {
          visInstances += chunk.buildingCount;
        }
      }
      this.cpuVisibleCount = visInstances;
      this.chunksVisible = visibleIds.length;
    } else {
      this.cpuVisibleCount = this.buildingCount;
      this.chunksVisible = this.chunks.length;
    }

    ctx.counters.setSceneCounts(
      this.cpuVisibleCount,
      this.chunks.length,
      this.chunksVisible,
    );
  }

  render(ctx: ScenarioFrameContext): void {
    if (this.disposed || !this.buildingRenderer || !this.culler || !this.instanceBuffer) {
      return;
    }

    this.ensureDepthTexture(ctx.width, ctx.height);
    if (!this.depthView) return;

    const camDist = Math.hypot(
      this.camera.position[0],
      this.camera.position[1],
      this.camera.position[2],
    );
    const lodTier: LodTier =
      !this.useLod || this.qualityTier === 'realistic-game'
        ? 'lod0'
        : camDist < 1400
          ? 'lod0'
          : camDist < 2200
            ? 'lod1'
            : 'lod2';

    const useGpuCull = this.culling === 'gpu-compact-indirect';
    if (useGpuCull) {
      this.culler.cullGpu(
        ctx.encoder,
        this.instanceBuffer,
        this.buildingCount,
        this.camera.viewProjMatrix,
        this.camera.position[0],
        this.camera.position[1],
        this.camera.position[2],
        3800,
        'gpu-compact-indirect',
        this.buildingRenderer.getMeshIndexCount(lodTier),
        0,
        0,
        0,
        ctx.counters,
        ctx.gpuTimer,
      );
    }

    if (this.shadowMap) {
      this.shadowMap.updateLightCamera(this.camera.target[0], this.camera.target[2]);
      const shadowPass = this.shadowMap.beginShadowPass(ctx.encoder, ctx.gpuTimer);
      this.buildingRenderer.renderShadow(shadowPass, this.shadowMap, ctx.counters, {
        lodTier,
        visibleCount: this.cpuVisibleCount,
        indirectDrawArgsBuffer: useGpuCull ? this.culler.getIndirectArgsBuffer() : undefined,
        useIndirectIndex: useGpuCull,
      });
      shadowPass.end();
    }

    const timestampWrites = ctx.gpuTimer.getPassTimestampWrites(
      'building-density',
    ) as GPURenderPassTimestampWrites | undefined;

    const pass = ctx.encoder.beginRenderPass({
      label: 'building-density-pass',
      colorAttachments: [
        {
          view: ctx.colorView,
          clearValue: { r: 0.42, g: 0.58, b: 0.78, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: this.depthView,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
      timestampWrites,
    });

    this.buildingRenderer.render(pass, this.camera, ctx.counters, {
      usePbrTextures: this.material === 'pbr',
      batchStrategy: groupingToBatchStrategy(this.grouping),
      lodTier,
      batchCount: this.grouping === 'single-archetype' ? 1 : 8,
      visibleCount: this.cpuVisibleCount,
      indirectDrawArgsBuffer: useGpuCull ? this.culler.getIndirectArgsBuffer() : undefined,
      useIndirectIndex: useGpuCull,
    });

    pass.end();
  }

  getWorkloadStats(): ScenarioWorkloadStats {
    return {
      buildings: this.buildingCount,
      trees: 0,
      roadSegments: 0,
      vehicles: 0,
      pedestrians: 0,
      chunksTotal: this.chunks.length,
      chunksLoaded: this.chunks.length,
      chunksVisible: this.chunksVisible,
      instancesVisible: this.cpuVisibleCount,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.culler?.dispose();
    this.shadowMap?.dispose();
    this.buildingRenderer?.dispose();
    this.textures?.dispose();
    this.resources?.destroyByOwner(OWNER);
    this.culler = null;
    this.shadowMap = null;
    this.buildingRenderer = null;
    this.textures = null;
    this.instanceBuffer = null;
    this.depthTexture = null;
    this.depthView = null;
    this.chunks = [];
    this.resources = null;
    this.device = null;
  }
}

export function createBuildingDensityScenario(): BenchmarkScenario {
  return new BuildingDensityScenario();
}
