import type {
  BenchmarkScenario,
  IGpuResourceRegistry,
  ScenarioFrameContext,
  ScenarioInitContext,
  ScenarioWorkloadStats,
} from '../../core/contracts.js';
import {
  createCityGrid,
  generatePedestrians,
  generateRoadNetwork,
  getWorkloadCounts,
  PEDESTRIAN_FLOATS,
  type PedestrianStore,
  type RoadNetworkData,
} from '../../data/index.js';
import {
  Camera,
  createProceduralTextureSet,
  PedestrianRenderer,
  RoadRenderer,
  TerrainRenderer,
  type ProceduralTextureSet,
  type RendererContext,
} from '../../renderer/index.js';

export type PedestrianRepresentation = 'lowpoly-gpu-gait' | 'billboard';

const OWNER = 'scenario-06-pedestrian-crowd';
const DEPTH_FORMAT: GPUTextureFormat = 'depth24plus';

function resolvePedestrianScale(val: unknown, fallback: number): number {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return Math.floor(val);
  }
  return fallback;
}

/**
 * Sorts pedestrian packed buffer in-place by animation state (0=idle, 1=walk, 2=brisk)
 * so batched rendering can draw each state cleanly without per-frame copies.
 */
function sortPedestriansByState(store: PedestrianStore): void {
  const count = store.count;
  if (count <= 1) return;

  const indices = new Uint32Array(count);
  for (let i = 0; i < count; i++) indices[i] = i;
  indices.sort((a, b) => store.states[a] - store.states[b]);

  const sortedPacked = new Float32Array(count * PEDESTRIAN_FLOATS);
  for (let i = 0; i < count; i++) {
    const src = indices[i] * PEDESTRIAN_FLOATS;
    const dst = i * PEDESTRIAN_FLOATS;
    for (let k = 0; k < PEDESTRIAN_FLOATS; k++) {
      sortedPacked[dst + k] = store.packed[src + k];
    }
  }
  store.packed.set(sortedPacked);
}

export class PedestrianCrowdScenario implements BenchmarkScenario {
  readonly id = '06-pedestrian-crowd' as const;
  readonly name = '06 · Pedestrian Crowd';
  readonly description =
    'Evaluates near-field pedestrian scale (50–5000), low-poly GPU gait vs billboard, and animation state batching.';
  readonly defaultOptions: Readonly<Record<string, unknown>> = {
    pedestrianScale: 150,
    representation: 'lowpoly-gpu-gait',
    batchByAnimState: true,
    gaitAmplitude: 0.08,
  };

  private resources: IGpuResourceRegistry | null = null;
  private device: GPUDevice | null = null;
  private depthTexture: GPUTexture | null = null;
  private depthView: GPUTextureView | null = null;
  private depthWidth = 0;
  private depthHeight = 0;

  private textures: ProceduralTextureSet | null = null;
  private camera: Camera | null = null;
  private terrainRenderer: TerrainRenderer | null = null;
  private roadRenderer: RoadRenderer | null = null;
  private pedestrianRenderer: PedestrianRenderer | null = null;

  private roadNetwork: RoadNetworkData | null = null;
  private pedestrianCount = 0;
  private representation: PedestrianRepresentation = 'lowpoly-gpu-gait';
  private batchByAnimState = true;
  private gaitAmplitude = 0.08;

  init(ctx: ScenarioInitContext): void {
    this.resources = ctx.resources;
    this.device = ctx.gpu.device;

    const counts = getWorkloadCounts(ctx.config.profile, ctx.config.counts);
    const opts = ctx.config.scenarioOptions ?? {};
    this.pedestrianCount =
      ctx.config.counts?.pedestrians ??
      resolvePedestrianScale(opts.pedestrianScale, counts.pedestrians);
    this.representation =
      opts.representation === 'billboard' ? 'billboard' : 'lowpoly-gpu-gait';
    this.batchByAnimState = opts.batchByAnimState !== false;
    this.gaitAmplitude =
      typeof opts.gaitAmplitude === 'number' ? opts.gaitAmplitude : 0.08;

    const worldSize = 1000;
    const grid = createCityGrid(16, worldSize, 256);
    this.roadNetwork = generateRoadNetwork(
      ctx.config.seed,
      Math.min(200, counts.roadSegments),
      grid.chunks,
      worldSize,
      256,
    );

    const pedestrians = generatePedestrians(
      ctx.config.seed,
      this.pedestrianCount,
      this.roadNetwork,
      worldSize,
    );
    if (this.batchByAnimState) {
      sortPedestriansByState(pedestrians);
    }

    const [resW, resH] = ctx.config.resolution;
    this.camera = new Camera({
      aspect: resW / Math.max(1, resH),
      position: [0, 22, 65],
      target: [0, 1.2, 0],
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
    );
    this.terrainRenderer = new TerrainRenderer(rCtx, worldSize);
    this.roadRenderer = new RoadRenderer(rCtx, this.textures);
    this.roadRenderer.buildFromNetwork(this.roadNetwork, 'by-material', ctx.counters);
    this.pedestrianRenderer = new PedestrianRenderer(rCtx);
    this.pedestrianRenderer.uploadPedestrians(pedestrians, ctx.counters);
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
    if (!this.camera) return;
    this.camera.setAspect(ctx.width, ctx.height);
    const angle = ctx.timeSeconds * 0.15;
    this.camera.setLookAt(
      Math.sin(angle) * 75,
      18 + Math.sin(ctx.timeSeconds * 0.3) * 4,
      Math.cos(angle) * 75,
      0,
      1.2,
      0,
    );
    ctx.counters.setSceneCounts(this.pedestrianCount, 16, 16);
  }

  render(ctx: ScenarioFrameContext): void {
    if (
      !this.camera ||
      !this.terrainRenderer ||
      !this.roadRenderer ||
      !this.pedestrianRenderer
    ) {
      return;
    }

    const depthView = this.ensureDepthTexture(ctx.width, ctx.height);
    const timestampWrites = ctx.gpuTimer.getPassTimestampWrites('pedestrian-render') as
      | GPURenderPassTimestampWrites
      | undefined;

    const pass = ctx.encoder.beginRenderPass({
      label: `${OWNER}:render`,
      colorAttachments: [
        {
          view: ctx.colorView,
          clearValue: { r: 0.07, g: 0.09, b: 0.12, a: 1 },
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
    this.pedestrianRenderer.render(pass, this.camera, ctx.counters, {
      useBillboard: this.representation === 'billboard',
      timeSeconds: ctx.timeSeconds,
      gaitAmplitude: this.gaitAmplitude,
      batchStrategy: this.batchByAnimState ? 'by-material' : 'single',
      batchCount: this.batchByAnimState ? 3 : 1,
    });

    pass.end();
  }

  getWorkloadStats(): ScenarioWorkloadStats {
    return {
      buildings: 0,
      trees: 0,
      roadSegments: this.roadNetwork?.segmentCount ?? 0,
      vehicles: 0,
      pedestrians: this.pedestrianCount,
      chunksTotal: 16,
      chunksLoaded: 16,
      chunksVisible: 16,
      instancesVisible: this.pedestrianCount,
    };
  }

  dispose(): void {
    this.pedestrianRenderer?.dispose();
    this.pedestrianRenderer = null;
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
    this.roadNetwork = null;
  }
}

export function createPedestrianCrowdScenario(): BenchmarkScenario {
  return new PedestrianCrowdScenario();
}
