import { GpuVehicleCompute, type WorkgroupSize } from '../../compute/index.js';
import type {
  BenchmarkScenario,
  IGpuResourceRegistry,
  ScenarioFrameContext,
  ScenarioInitContext,
  ScenarioWorkloadStats,
} from '../../core/contracts.js';
import {
  generateCityLayout,
  generateVehicles,
  getWorkloadCounts,
  type CityLayoutData,
  type QualityTier,
} from '../../data/index.js';
import {
  BuildingRenderer,
  Camera,
  CameraTrajectory,
  ChunkManager,
  createCameraPose,
  createProceduralTextureSet,
  PedestrianRenderer,
  RoadRenderer,
  ShadowMapSystem,
  TerrainRenderer,
  VehicleRenderer,
  VegetationRenderer,
  type CameraPose,
  type ProceduralTextureSet,
  type RendererContext,
} from '../../renderer/index.js';

const OWNER = 'scenario-08-integrated-city';
const DEPTH_FORMAT: GPUTextureFormat = 'depth24plus';
const WORLD_SIZE_METERS = 5000;
const CHUNK_SIZE_METERS = 256;
const HALF_WORLD = WORLD_SIZE_METERS * 0.5;

function resolveWorkgroupSize(val: unknown): WorkgroupSize {
  if (val === 128 || val === 256) return val;
  return 64;
}

export class IntegratedCityScenario implements BenchmarkScenario {
  readonly id = '08-integrated-city' as const;
  readonly name = '08 · Integrated City';
  readonly description =
    'Full 5km×5km integrated city workload with 330s 6-phase loop and 30-minute soak stability.';
  readonly defaultOptions: Readonly<Record<string, unknown>> = {
    viewRadiusMeters: 1000,
    maxResidentChunks: 80,
    workgroupSize: 64,
    sampledReadback: true,
    usePbrTextures: true,
  };

  private resources: IGpuResourceRegistry | null = null;
  private device: GPUDevice | null = null;
  private depthTexture: GPUTexture | null = null;
  private depthView: GPUTextureView | null = null;
  private depthWidth = 0;
  private depthHeight = 0;

  private city: CityLayoutData | null = null;
  private chunkManager: ChunkManager | null = null;
  private camera: Camera | null = null;
  private trajectory: CameraTrajectory | null = null;
  private readonly pose: CameraPose = createCameraPose();

  private textures: ProceduralTextureSet | null = null;
  private shadowMap: ShadowMapSystem | null = null;
  private terrainRenderer: TerrainRenderer | null = null;
  private roadRenderer: RoadRenderer | null = null;
  private buildingRenderer: BuildingRenderer | null = null;
  private vegetationRenderer: VegetationRenderer | null = null;
  private vehicleRenderer: VehicleRenderer | null = null;
  private pedestrianRenderer: PedestrianRenderer | null = null;
  private gpuVehicleCompute: GpuVehicleCompute | null = null;

  private qualityTier: QualityTier = 'standard';
  private totalVehicleCount = 0;
  private visibleBuildings = 0;
  private visibleTrees = 0;
  private usePbrTextures = true;

  init(ctx: ScenarioInitContext): void {
    this.resources = ctx.resources;
    this.device = ctx.gpu.device;

    const counts = getWorkloadCounts(ctx.config.profile, ctx.config.counts);
    const opts = ctx.config.scenarioOptions ?? {};
    const viewRadiusMeters =
      typeof opts.viewRadiusMeters === 'number' && opts.viewRadiusMeters > 0
        ? opts.viewRadiusMeters
        : 1000;
    const maxResidentChunks =
      typeof opts.maxResidentChunks === 'number' && opts.maxResidentChunks > 0
        ? Math.floor(opts.maxResidentChunks)
        : 80;
    const workgroupSize = resolveWorkgroupSize(opts.workgroupSize);
    const sampledReadback = opts.sampledReadback !== false;
    this.usePbrTextures = opts.usePbrTextures !== false;
    this.qualityTier =
      ctx.config.qualityTier === 'realistic-game' ? 'realistic-game' : 'standard';

    this.city = generateCityLayout({
      seed: ctx.config.seed,
      counts,
      worldSizeMeters: WORLD_SIZE_METERS,
      chunkSizeMeters: CHUNK_SIZE_METERS,
    });

    this.chunkManager = new ChunkManager({
      chunkSizeMeters: CHUNK_SIZE_METERS,
      gridCols: this.city.gridCols,
      gridRows: this.city.gridRows,
      viewRadiusMeters,
      maxResidentChunks,
    });

    const [resW, resH] = ctx.config.resolution;
    this.camera = new Camera({
      aspect: resW / Math.max(1, resH),
    });
    this.trajectory = new CameraTrajectory({
      mode: 'integrated-city-loop',
      worldSizeMeters: WORLD_SIZE_METERS,
    });

    const rCtx: RendererContext = {
      device: ctx.gpu.device,
      resources: ctx.resources,
      pipelines: ctx.pipelines,
      bindGroups: ctx.bindGroups,
      colorFormat: ctx.gpu.presentationFormat,
      depthFormat: DEPTH_FORMAT,
    };

    this.textures = createProceduralTextureSet(
      ctx.gpu.device,
      ctx.resources,
      `${OWNER}:textures`,
      { qualityTier: this.qualityTier },
    );
    this.terrainRenderer = new TerrainRenderer(rCtx, WORLD_SIZE_METERS);
    this.roadRenderer = new RoadRenderer(rCtx, this.textures);
    this.roadRenderer.buildFromNetwork(this.city.roadNetwork, 'by-chunk', ctx.counters);

    this.buildingRenderer = new BuildingRenderer(rCtx, this.textures, undefined, {
      qualityTier: this.qualityTier,
    });
    this.buildingRenderer.uploadInstances(this.city.buildings, ctx.counters);

    this.vegetationRenderer = new VegetationRenderer(rCtx, this.textures, {
      qualityTier: this.qualityTier,
    });
    this.vegetationRenderer.uploadInstances(this.city.trees, ctx.counters);

    if (this.qualityTier === 'realistic-game') {
      this.shadowMap = new ShadowMapSystem(rCtx, { resolution: 2048, extent: 900 });
      this.terrainRenderer.setShadowMap(this.shadowMap);
      this.roadRenderer.setShadowMap(this.shadowMap);
      this.buildingRenderer.setShadowMap(this.shadowMap);
      this.vegetationRenderer.setShadowMap(this.shadowMap);
    }

    this.pedestrianRenderer = new PedestrianRenderer(rCtx);
    this.pedestrianRenderer.uploadPedestrians(this.city.pedestrians, ctx.counters);

    // Combine near vehicles + regional traffic agents for GPU compute integration
    this.totalVehicleCount = counts.vehicles + counts.regionalTrafficAgents;
    const allVehicles = generateVehicles(
      ctx.config.seed,
      this.totalVehicleCount,
      this.city.roadNetwork,
    );
    this.gpuVehicleCompute = new GpuVehicleCompute(
      ctx.gpu.device,
      ctx.resources,
      allVehicles,
      this.city.roadNetwork,
      {
        workgroupSize,
        readbackIntervalFrames: 60,
        readbackSampleCount: sampledReadback
          ? Math.min(16, this.totalVehicleCount)
          : 0,
      },
    );

    this.vehicleRenderer = new VehicleRenderer(rCtx);
    this.vehicleRenderer.setExternalVehicleBuffer(
      this.gpuVehicleCompute.getVehicleBuffer(),
      this.gpuVehicleCompute.getVehicleCount(),
    );
  }

  private ensureDepthTexture(width: number, height: number): GPUTextureView {
    if (
      !this.depthTexture ||
      !this.depthView ||
      this.depthWidth !== width ||
      this.depthHeight !== height
    ) {
      if (this.depthTexture && this.resources) {
        this.resources.destroyTexture(this.depthTexture);
      }
      this.depthWidth = Math.max(1, width);
      this.depthHeight = Math.max(1, height);
      this.depthTexture = this.device!.createTexture({
        label: `${OWNER}:depth`,
        size: [this.depthWidth, this.depthHeight, 1],
        format: DEPTH_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.resources?.registerTexture(
        this.depthTexture,
        OWNER,
        this.depthWidth * this.depthHeight * 4,
        'depth',
      );
      this.depthView = this.depthTexture.createView();
    }
    return this.depthView;
  }

  update(ctx: ScenarioFrameContext): void {
    if (
      !this.camera ||
      !this.trajectory ||
      !this.chunkManager ||
      !this.city ||
      !this.device ||
      !this.resources
    ) {
      return;
    }

    this.camera.setAspect(ctx.width, ctx.height);
    this.trajectory.evaluate(ctx.timeSeconds, this.pose);
    // Align CameraTrajectory [0, 5000] space with city-layout [-2500, +2500] space
    this.pose.position[0] -= HALF_WORLD;
    this.pose.position[2] -= HALF_WORLD;
    this.pose.target[0] -= HALF_WORLD;
    this.pose.target[2] -= HALF_WORLD;
    this.camera.applyPose(this.pose);

    this.chunkManager.updateResidency(
      this.camera.position[0],
      this.camera.position[2],
      ctx.frameIndex,
      this.city,
      this.device,
      this.resources,
      ctx.counters,
    );

    if (this.gpuVehicleCompute) {
      const dt = Math.min(0.05, Math.max(0.001, ctx.deltaSeconds));
      this.gpuVehicleCompute.pollReadback(ctx.counters);
      this.gpuVehicleCompute.dispatch(
        ctx.encoder,
        dt,
        ctx.timeSeconds,
        ctx.frameIndex,
        this.city.roadNetwork.segmentCount,
        ctx.counters,
        ctx.gpuTimer,
      );
    }

    const stats = this.chunkManager.getStats();
    const ratio =
      stats.totalChunks > 0
        ? Math.min(1, stats.residentChunks / stats.totalChunks)
        : 1;
    this.visibleBuildings = Math.max(
      1,
      Math.floor(this.city.buildings.count * ratio),
    );
    this.visibleTrees = Math.max(1, Math.floor(this.city.trees.count * ratio));

    ctx.counters.setSceneCounts(
      this.visibleBuildings +
        this.visibleTrees +
        this.totalVehicleCount +
        this.city.pedestrians.count,
      stats.residentChunks,
      stats.residentChunks,
    );
  }

  render(ctx: ScenarioFrameContext): void {
    if (
      !this.camera ||
      !this.terrainRenderer ||
      !this.roadRenderer ||
      !this.buildingRenderer ||
      !this.vegetationRenderer ||
      !this.vehicleRenderer ||
      !this.pedestrianRenderer ||
      !this.city
    ) {
      return;
    }

    const depthView = this.ensureDepthTexture(ctx.width, ctx.height);

    if (this.shadowMap) {
      this.shadowMap.updateLightCamera(this.camera.target[0], this.camera.target[2]);
      const shadowPass = this.shadowMap.beginShadowPass(ctx.encoder, ctx.gpuTimer);
      this.buildingRenderer.renderShadow(shadowPass, this.shadowMap, ctx.counters, {
        lodTier: 'lod0',
        visibleCount: this.visibleBuildings,
      });
      this.vegetationRenderer.renderShadow(shadowPass, this.shadowMap, ctx.counters, {
        lodTier: 'lod1',
        visibleCount: this.visibleTrees,
        timeSeconds: ctx.timeSeconds,
      });
      shadowPass.end();
    }

    const timestampWrites = ctx.gpuTimer.getPassTimestampWrites('integrated-city') as
      | GPURenderPassTimestampWrites
      | undefined;

    const pass = ctx.encoder.beginRenderPass({
      label: `${OWNER}:render`,
      colorAttachments: [
        {
          view: ctx.colorView,
          clearValue: { r: 0.06, g: 0.1, b: 0.15, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: depthView,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
      ...(timestampWrites ? { timestampWrites } : {}),
    });

    this.terrainRenderer.render(pass, this.camera, ctx.counters);
    this.roadRenderer.render(pass, this.camera, ctx.counters);
    this.buildingRenderer.render(pass, this.camera, ctx.counters, {
      usePbrTextures: this.usePbrTextures,
      visibleCount: this.visibleBuildings,
    });
    this.vegetationRenderer.render(pass, this.camera, ctx.counters, {
      timeSeconds: ctx.timeSeconds,
      visibleCount: this.visibleTrees,
    });
    this.vehicleRenderer.render(pass, this.camera, ctx.counters, {
      timeSeconds: ctx.timeSeconds,
    });
    this.pedestrianRenderer.render(pass, this.camera, ctx.counters, {
      timeSeconds: ctx.timeSeconds,
      batchStrategy: 'by-material',
      batchCount: 3,
    });

    pass.end();
  }

  getWorkloadStats(): ScenarioWorkloadStats {
    const stats = this.chunkManager?.getStats();
    return {
      buildings: this.city?.buildings.count ?? 0,
      trees: this.city?.trees.count ?? 0,
      roadSegments: this.city?.roadNetwork.segmentCount ?? 0,
      vehicles: this.totalVehicleCount,
      pedestrians: this.city?.pedestrians.count ?? 0,
      chunksTotal: this.city?.chunks.length ?? 0,
      chunksLoaded: stats?.residentChunks ?? 0,
      chunksVisible: stats?.residentChunks ?? 0,
      instancesVisible:
        this.visibleBuildings +
        this.visibleTrees +
        this.totalVehicleCount +
        (this.city?.pedestrians.count ?? 0),
    };
  }

  dispose(): void {
    this.gpuVehicleCompute?.dispose();
    this.gpuVehicleCompute = null;
    if (this.chunkManager && this.resources) {
      this.chunkManager.dispose(this.resources);
    }
    this.chunkManager = null;
    this.shadowMap?.dispose();
    this.shadowMap = null;
    this.vehicleRenderer?.dispose();
    this.vehicleRenderer = null;
    this.pedestrianRenderer?.dispose();
    this.pedestrianRenderer = null;
    this.buildingRenderer?.dispose();
    this.buildingRenderer = null;
    this.vegetationRenderer?.dispose();
    this.vegetationRenderer = null;
    this.roadRenderer?.dispose();
    this.roadRenderer = null;
    this.terrainRenderer?.dispose();
    this.terrainRenderer = null;
    this.textures?.dispose();
    this.textures = null;
    if (this.depthTexture && this.resources) {
      this.resources.destroyTexture(this.depthTexture);
    }
    this.depthTexture = null;
    this.depthView = null;
    this.resources?.destroyByOwner(OWNER);
    this.resources = null;
    this.device = null;
    this.city = null;
    this.camera = null;
    this.trajectory = null;
  }
}

export function createIntegratedCityScenario(): BenchmarkScenario {
  return new IntegratedCityScenario();
}
