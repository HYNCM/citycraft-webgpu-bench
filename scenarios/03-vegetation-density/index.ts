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
  generateVegetation,
  getWorkloadCounts,
} from '../../data/index.js';
import {
  Camera,
  type LodTier,
  type ProceduralTextureSet,
  type RendererContext,
  ShadowMapSystem,
  VegetationRenderer,
  createProceduralTextureSet,
  createRegisteredBuffer,
} from '../../renderer/index.js';

export type VegetationShaderMode = 'opaque' | 'alpha-cutout';
export type VegetationSpeciesBatching = 'single' | 'multi';
export type VegetationCullingMode = 'none' | 'cpu-chunk' | 'gpu-compact-indirect';

const OWNER = 'scenario-03-vegetation-density';
const DEPTH_FORMAT: GPUTextureFormat = 'depth24plus';

function parseShaderMode(raw: unknown): VegetationShaderMode {
  return raw === 'opaque' ? 'opaque' : 'alpha-cutout';
}

function parseSpeciesBatching(raw: unknown): VegetationSpeciesBatching {
  return raw === 'single' ? 'single' : 'multi';
}

function parseCulling(raw: unknown): VegetationCullingMode {
  if (raw === 'none' || raw === 'cpu-chunk' || raw === 'gpu-compact-indirect') {
    return raw;
  }
  return 'gpu-compact-indirect';
}

function parseDistance(raw: unknown, fallback: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  return fallback;
}

export class VegetationDensityScenario implements BenchmarkScenario {
  readonly id = '03-vegetation-density' as const;
  readonly name = 'Vegetation Density & Alpha Cutout';
  readonly description =
    'Stresses 10k–200k trees with opaque vs alpha-cutout shading, species batching, LOD distances, and CPU/GPU culling.';
  readonly defaultOptions: Readonly<Record<string, unknown>> = {
    shaderMode: 'alpha-cutout',
    speciesBatching: 'multi',
    culling: 'gpu-compact-indirect',
    lodNearDist: 250,
    lodMidDist: 900,
  };

  private resources: IGpuResourceRegistry | null = null;
  private device: GPUDevice | null = null;
  private camera = new Camera({ near: 1.0, far: 10000 });

  private chunks: ChunkMetadata[] = [];
  private treeCount = 0;
  private shaderMode: VegetationShaderMode = 'alpha-cutout';
  private speciesBatching: VegetationSpeciesBatching = 'multi';
  private culling: VegetationCullingMode = 'gpu-compact-indirect';
  private lodNearDist = 250;
  private lodMidDist = 900;
  private qualityTier: QualityTier = 'standard';

  private textures: ProceduralTextureSet | null = null;
  private shadowMap: ShadowMapSystem | null = null;
  private vegetationRenderer: VegetationRenderer | null = null;
  private culler: GpuInstanceCuller | null = null;
  private cullInstanceBuffer: GPUBuffer | null = null;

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
    this.shaderMode = parseShaderMode(opts?.shaderMode);
    this.speciesBatching = parseSpeciesBatching(opts?.speciesBatching);
    this.culling = parseCulling(opts?.culling);
    this.lodNearDist = parseDistance(opts?.lodNearDist, 250);
    this.lodMidDist = parseDistance(opts?.lodMidDist, 900);
    this.qualityTier =
      ctx.config.qualityTier === 'realistic-game' ? 'realistic-game' : 'standard';

    const counts = getWorkloadCounts(ctx.config.profile, ctx.config.counts);
    const scaleOverride = opts?.scale;
    this.treeCount =
      typeof scaleOverride === 'number' && Number.isFinite(scaleOverride) && scaleOverride >= 0
        ? Math.floor(scaleOverride)
        : counts.trees;

    const chunkCount = Math.max(25, counts.chunks);
    const grid = createCityGrid(chunkCount, DEFAULT_WORLD_SIZE_METERS, DEFAULT_CHUNK_SIZE_METERS);
    this.chunks = grid.chunks;

    const store = generateVegetation(
      ctx.config.seed,
      this.treeCount,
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
    this.vegetationRenderer = new VegetationRenderer(rCtx, this.textures, {
      qualityTier: this.qualityTier,
    });
    if (this.qualityTier === 'realistic-game') {
      this.shadowMap = new ShadowMapSystem(rCtx, { resolution: 2048, extent: 1200 });
      this.vegetationRenderer.setShadowMap(this.shadowMap);
    }

    this.culler = new GpuInstanceCuller(ctx.gpu.device, ctx.resources, {
      maxInstances: Math.max(1, this.treeCount),
      workgroupSize: 64,
      baseRadius: 10,
    });

    this.cullInstanceBuffer = createRegisteredBuffer(
      ctx.gpu.device,
      ctx.resources,
      OWNER,
      'vegetation-cull-instances',
      Math.max(32, store.count * INSTANCE_BYTE_STRIDE),
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      store.packed,
      ctx.counters,
    );

    this.vegetationRenderer.uploadInstances(
      store,
      ctx.counters,
      this.culler.getVisibleIndicesBuffer(),
    );

    this.cpuVisibleCount = this.treeCount;
    this.chunksVisible = this.chunks.length;
    this.camera.setLookAt(1400, 260, 1400, 0, 10, 0);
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
      label: 'vegetation-density-depth',
      size: [safeW, safeH, 1],
      format: DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.resources.registerTexture(
      this.depthTexture,
      OWNER,
      safeW * safeH * 4,
      'vegetation-density-depth',
    );
    this.depthView = this.depthTexture.createView();
    this.depthWidth = safeW;
    this.depthHeight = safeH;
  }

  update(ctx: ScenarioFrameContext): void {
    this.camera.setAspect(ctx.width, ctx.height);
    const angle = ctx.timeSeconds * 0.16;
    const radius = 1200 + Math.sin(ctx.timeSeconds * 0.2) * 500;
    const height = 160 + Math.cos(ctx.timeSeconds * 0.25) * 90;
    this.camera.setLookAt(
      Math.cos(angle) * radius,
      height,
      Math.sin(angle) * radius,
      Math.cos(angle + 0.3) * 200,
      8,
      Math.sin(angle + 0.3) * 200,
    );

    if (this.culling === 'cpu-chunk' && this.culler) {
      const visibleIds = this.culler.cullChunksOnCpu(this.camera.viewProjMatrix, this.chunks);
      let visInstances = 0;
      for (let i = 0; i < visibleIds.length; i++) {
        const chunk = this.chunks[visibleIds[i]!];
        if (chunk) {
          visInstances += chunk.treeCount;
        }
      }
      this.cpuVisibleCount = visInstances;
      this.chunksVisible = visibleIds.length;
    } else {
      this.cpuVisibleCount = this.treeCount;
      this.chunksVisible = this.chunks.length;
    }

    ctx.counters.setSceneCounts(
      this.cpuVisibleCount,
      this.chunks.length,
      this.chunksVisible,
    );
  }

  render(ctx: ScenarioFrameContext): void {
    if (
      this.disposed ||
      !this.vegetationRenderer ||
      !this.culler ||
      !this.cullInstanceBuffer
    ) {
      return;
    }

    this.ensureDepthTexture(ctx.width, ctx.height);
    if (!this.depthView) return;

    const camDist = Math.hypot(
      this.camera.position[0],
      this.camera.position[1],
      this.camera.position[2],
    );
    const nearDist = this.qualityTier === 'realistic-game' ? Math.max(this.lodNearDist, 1600) : this.lodNearDist;
    const lodTier: LodTier =
      camDist < nearDist
        ? 'lod0'
        : camDist < this.lodMidDist
          ? 'lod1'
          : 'lod2';
    const indexCount = this.vegetationRenderer.getMeshIndexCount(lodTier);

    const useGpuCull = this.culling === 'gpu-compact-indirect';
    if (useGpuCull) {
      this.culler.cullGpu(
        ctx.encoder,
        this.cullInstanceBuffer,
        this.treeCount,
        this.camera.viewProjMatrix,
        this.camera.position[0],
        this.camera.position[1],
        this.camera.position[2],
        3200,
        'gpu-compact-indirect',
        indexCount,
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
      this.vegetationRenderer.renderShadow(shadowPass, this.shadowMap, ctx.counters, {
        lodTier: 'lod1',
        visibleCount: this.cpuVisibleCount,
        timeSeconds: ctx.timeSeconds,
      });
      shadowPass.end();
    }

    const timestampWrites = ctx.gpuTimer.getPassTimestampWrites(
      'vegetation-density',
    ) as GPURenderPassTimestampWrites | undefined;

    const pass = ctx.encoder.beginRenderPass({
      label: 'vegetation-density-pass',
      colorAttachments: [
        {
          view: ctx.colorView,
          clearValue: { r: 0.45, g: 0.62, b: 0.80, a: 1.0 },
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

    this.vegetationRenderer.render(pass, this.camera, ctx.counters, {
      alphaCutout: this.shaderMode === 'alpha-cutout',
      timeSeconds: ctx.timeSeconds,
      batchStrategy: this.speciesBatching === 'single' ? 'single' : 'by-archetype',
      batchCount: this.speciesBatching === 'single' ? 1 : 4,
      lodTier,
      visibleCount: this.cpuVisibleCount,
      indirectDrawArgsBuffer: useGpuCull ? this.culler.getIndirectArgsBuffer() : undefined,
      useIndirectIndex: useGpuCull,
    });

    pass.end();
  }

  getWorkloadStats(): ScenarioWorkloadStats {
    return {
      buildings: 0,
      trees: this.treeCount,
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
    this.vegetationRenderer?.dispose();
    this.textures?.dispose();
    this.resources?.destroyByOwner(OWNER);
    this.culler = null;
    this.shadowMap = null;
    this.vegetationRenderer = null;
    this.textures = null;
    this.cullInstanceBuffer = null;
    this.depthTexture = null;
    this.depthView = null;
    this.chunks = [];
    this.resources = null;
    this.device = null;
  }
}

export function createVegetationDensityScenario(): BenchmarkScenario {
  return new VegetationDensityScenario();
}
