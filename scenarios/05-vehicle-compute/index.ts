import { GpuVehicleCompute, type WorkgroupSize } from '../../compute/index.js';
import type {
  BenchmarkScenario,
  IGpuResourceRegistry,
  ScenarioFrameContext,
  ScenarioInitContext,
  ScenarioWorkloadStats,
} from '../../core/contracts.js';
import {
  createCityGrid,
  generateRoadNetwork,
  generateVehicles,
  getWorkloadCounts,
  stepVehicleStore,
  VEHICLE_FLOATS,
  type RoadNetworkData,
  type VehicleStore,
} from '../../data/index.js';
import {
  Camera,
  createProceduralTextureSet,
  RoadRenderer,
  TerrainRenderer,
  VehicleRenderer,
  type ProceduralTextureSet,
  type RendererContext,
} from '../../renderer/index.js';
import type { SimulationWorkerRequest, SimulationWorkerResponse } from '../../workers/simulation.worker.js';

export type VehicleComputePath = 'cpu-worker' | 'gpu-compute';

const OWNER = 'scenario-05-vehicle-compute';
const DEPTH_FORMAT: GPUTextureFormat = 'depth24plus';

function resolveVehicleScale(val: unknown, fallback: number): number {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return Math.floor(val);
  }
  return fallback;
}

function resolveWorkgroupSize(val: unknown): WorkgroupSize {
  if (val === 128 || val === 256) return val;
  return 64;
}

export class VehicleComputeScenario implements BenchmarkScenario {
  readonly id = '05-vehicle-compute' as const;
  readonly name = '05 · Vehicle Compute';
  readonly description =
    'Compares CPU Worker SoA vehicle integration against GPU Compute storage integration.';
  readonly defaultOptions: Readonly<Record<string, unknown>> = {
    vehicleScale: 300,
    path: 'gpu-compute',
    workgroupSize: 64,
    sampledReadback: true,
    readbackIntervalFrames: 30,
  };

  private resources: IGpuResourceRegistry | null = null;
  private device: GPUDevice | null = null;
  private depthTexture: GPUTexture | null = null;
  private depthView: GPUTextureView | null = null;
  private depthWidth = 0;
  private depthHeight = 0;

  private textures: ProceduralTextureSet | null = null;
  private camera: Camera | null = null;
  private roadRenderer: RoadRenderer | null = null;
  private terrainRenderer: TerrainRenderer | null = null;
  private vehicleRenderer: VehicleRenderer | null = null;
  private gpuCompute: GpuVehicleCompute | null = null;

  private roadNetwork: RoadNetworkData | null = null;
  private vehicleStore: VehicleStore | null = null;
  private path: VehicleComputePath = 'gpu-compute';
  private vehicleCount = 0;
  private chunkCount = 0;

  // CPU Worker state (zero per-frame allocations via buffer recycling)
  private worker: Worker | null = null;
  private workerBusy = false;
  private latestWorkerPacked: Float32Array | null = null;
  private recycledBuffer: ArrayBuffer | null = null;

  async init(ctx: ScenarioInitContext): Promise<void> {
    this.resources = ctx.resources;
    this.device = ctx.gpu.device;

    const counts = getWorkloadCounts(ctx.config.profile, ctx.config.counts);
    const opts = ctx.config.scenarioOptions ?? {};
    this.path = opts.path === 'cpu-worker' ? 'cpu-worker' : 'gpu-compute';
    const workgroupSize = resolveWorkgroupSize(opts.workgroupSize);
    const sampledReadback = opts.sampledReadback !== false;
    const readbackIntervalFrames =
      typeof opts.readbackIntervalFrames === 'number' && opts.readbackIntervalFrames > 0
        ? Math.floor(opts.readbackIntervalFrames)
        : 30;

    this.vehicleCount =
      ctx.config.counts?.vehicles ??
      resolveVehicleScale(opts.vehicleScale, counts.vehicles);
    this.chunkCount = Math.max(25, Math.min(400, counts.chunks));

    const worldSize = 5000;
    const grid = createCityGrid(this.chunkCount, worldSize, 256);
    this.roadNetwork = generateRoadNetwork(
      ctx.config.seed,
      counts.roadSegments,
      grid.chunks,
      worldSize,
      256,
    );

    const [resW, resH] = ctx.config.resolution;
    this.camera = new Camera({
      aspect: resW / Math.max(1, resH),
      position: [0, 320, 480],
      target: [0, 0, 0],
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
    this.roadRenderer.buildFromNetwork(this.roadNetwork, 'by-chunk', ctx.counters);
    this.vehicleRenderer = new VehicleRenderer(rCtx);

    // Both paths use identical seed, vehicle count, and road network
    this.vehicleStore = generateVehicles(
      ctx.config.seed,
      this.vehicleCount,
      this.roadNetwork,
    );

    if (this.path === 'gpu-compute') {
      this.gpuCompute = new GpuVehicleCompute(
        ctx.gpu.device,
        ctx.resources,
        this.vehicleStore,
        this.roadNetwork,
        {
          workgroupSize,
          readbackIntervalFrames,
          readbackSampleCount: sampledReadback ? Math.min(16, this.vehicleCount) : 0,
        },
      );
      this.vehicleRenderer.setExternalVehicleBuffer(
        this.gpuCompute.getVehicleBuffer(),
        this.gpuCompute.getVehicleCount(),
      );
    } else {
      this.vehicleRenderer.uploadVehicles(this.vehicleStore, ctx.counters);
      if (typeof Worker !== 'undefined') {
        await this.initWorker(ctx.config.seed, this.vehicleCount, this.roadNetwork);
      }
    }
  }

  private initWorker(
    seed: number,
    vehicleCount: number,
    roadNetwork: RoadNetworkData,
  ): Promise<void> {
    return new Promise((resolve) => {
      const worker = new Worker(
        new URL('../../workers/simulation.worker.ts', import.meta.url),
        { type: 'module' },
      );
      this.worker = worker;
      this.workerBusy = false;
      this.latestWorkerPacked = null;
      this.recycledBuffer = new ArrayBuffer(vehicleCount * VEHICLE_FLOATS * 4);

      worker.onmessage = (event: MessageEvent<SimulationWorkerResponse>) => {
        const msg = event.data;
        if (msg.type === 'initialized') {
          resolve();
          return;
        }
        if (msg.type === 'stepped') {
          this.workerBusy = false;
          if (this.latestWorkerPacked && !this.recycledBuffer) {
            this.recycledBuffer = this.latestWorkerPacked.buffer as ArrayBuffer;
          }
          this.latestWorkerPacked = msg.packed;
        }
      };

      const initMsg: SimulationWorkerRequest = {
        type: 'init',
        seed,
        vehicleCount,
        roadNetwork,
      };
      worker.postMessage(initMsg);
    });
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
    if (!this.camera || !this.roadNetwork || !this.vehicleStore || !this.vehicleRenderer) {
      return;
    }

    this.camera.setAspect(ctx.width, ctx.height);
    const angle = ctx.timeSeconds * 0.12;
    this.camera.setLookAt(
      Math.cos(angle) * 420,
      240,
      Math.sin(angle) * 420,
      0,
      0,
      0,
    );

    const dt = Math.min(0.05, Math.max(0.001, ctx.deltaSeconds));

    if (this.path === 'gpu-compute' && this.gpuCompute) {
      this.gpuCompute.pollReadback(ctx.counters);
      this.gpuCompute.dispatch(
        ctx.encoder,
        dt,
        ctx.timeSeconds,
        ctx.frameIndex,
        this.roadNetwork.segmentCount,
        ctx.counters,
        ctx.gpuTimer,
      );
    } else if (this.worker) {
      if (this.latestWorkerPacked) {
        this.vehicleStore.packed.set(this.latestWorkerPacked);
        if (!this.recycledBuffer) {
          this.recycledBuffer = this.latestWorkerPacked.buffer as ArrayBuffer;
        }
        this.latestWorkerPacked = null;
        this.vehicleRenderer.uploadVehicles(this.vehicleStore, ctx.counters);
      }
      if (!this.workerBusy) {
        this.workerBusy = true;
        const buf = this.recycledBuffer;
        this.recycledBuffer = null;
        const stepMsg: SimulationWorkerRequest = buf
          ? { type: 'step', dtSeconds: dt, recycledBuffer: buf }
          : { type: 'step', dtSeconds: dt };
        if (buf) {
          this.worker.postMessage(stepMsg, [buf]);
        } else {
          this.worker.postMessage(stepMsg);
        }
      }
    } else {
      stepVehicleStore(this.vehicleStore, this.roadNetwork, dt);
      this.vehicleRenderer.uploadVehicles(this.vehicleStore, ctx.counters);
    }

    ctx.counters.setSceneCounts(this.vehicleCount, this.chunkCount, this.chunkCount);
  }

  render(ctx: ScenarioFrameContext): void {
    if (!this.camera || !this.vehicleRenderer || !this.roadRenderer || !this.terrainRenderer) {
      return;
    }

    const depthView = this.ensureDepthTexture(ctx.width, ctx.height);
    const timestampWrites = ctx.gpuTimer.getPassTimestampWrites('vehicle-render') as
      | GPURenderPassTimestampWrites
      | undefined;

    const pass = ctx.encoder.beginRenderPass({
      label: `${OWNER}:render`,
      colorAttachments: [
        {
          view: ctx.colorView,
          clearValue: { r: 0.06, g: 0.08, b: 0.11, a: 1 },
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
    this.vehicleRenderer.render(pass, this.camera, ctx.counters, {
      timeSeconds: ctx.timeSeconds,
    });

    pass.end();
  }

  getWorkloadStats(): ScenarioWorkloadStats {
    return {
      buildings: 0,
      trees: 0,
      roadSegments: this.roadNetwork?.segmentCount ?? 0,
      vehicles: this.vehicleCount,
      pedestrians: 0,
      chunksTotal: this.chunkCount,
      chunksLoaded: this.chunkCount,
      chunksVisible: this.chunkCount,
      instancesVisible: this.vehicleCount,
    };
  }

  dispose(): void {
    if (this.worker) {
      this.worker.postMessage({ type: 'dispose' } satisfies SimulationWorkerRequest);
      this.worker.terminate();
      this.worker = null;
    }
    this.gpuCompute?.dispose();
    this.gpuCompute = null;
    this.vehicleRenderer?.dispose();
    this.vehicleRenderer = null;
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
    this.vehicleStore = null;
    this.latestWorkerPacked = null;
    this.recycledBuffer = null;
  }
}

export function createVehicleComputeScenario(): BenchmarkScenario {
  return new VehicleComputeScenario();
}
