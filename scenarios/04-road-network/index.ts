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
  type ChunkMetadata,
  type RoadNetworkData,
  type RoadSegmentData,
  createCityGrid,
  generateRoadNetwork,
  getWorkloadCounts,
} from '../../data/index.js';
import {
  type BatchStrategy,
  Camera,
  type ProceduralTextureSet,
  RoadRenderer,
  createProceduralTextureSet,
} from '../../renderer/index.js';

export type RoadBatchingOption = 'per-segment-naive' | 'by-material' | 'by-chunk-256m';

export interface RoadNetworkCustomStats {
  batching: RoadBatchingOption;
  batchCount: number;
  dirtyRebuildCount: number;
  lastRebuildMs: number;
  lastRebuildBytes: number;
}

const OWNER = 'scenario-04-road-network';
const DEPTH_FORMAT: GPUTextureFormat = 'depth24plus';

function parseRoadBatching(raw: unknown): RoadBatchingOption {
  if (raw === 'per-segment-naive' || raw === 'by-material' || raw === 'by-chunk-256m') {
    return raw;
  }
  return 'by-chunk-256m';
}

function toRendererBatchStrategy(opt: RoadBatchingOption): BatchStrategy {
  if (opt === 'per-segment-naive') return 'naive-per-segment';
  if (opt === 'by-material') return 'by-material';
  return 'by-chunk';
}

function parseDirtyInterval(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return raw;
  }
  return 2.0;
}

export class RoadNetworkScenario implements BenchmarkScenario {
  readonly id = '04-road-network' as const;
  readonly name = 'Road Network & Dirty Chunk Rebuild';
  readonly description =
    'Stresses 1k–20k road segments with per-segment, by-material, and 256m chunk batching plus periodic dirty-chunk local rebuilds.';
  readonly defaultOptions: Readonly<Record<string, unknown>> = {
    batching: 'by-chunk-256m',
    dirtyEditIntervalSec: 2.0,
  };

  private resources: IGpuResourceRegistry | null = null;
  private device: GPUDevice | null = null;
  private camera = new Camera({ near: 1.0, far: 12000 });

  private chunks: ChunkMetadata[] = [];
  private roadNetwork: RoadNetworkData | null = null;
  private segmentsByChunk = new Map<number, RoadSegmentData[]>();
  private nonEmptyChunkIds: number[] = [];

  private batching: RoadBatchingOption = 'by-chunk-256m';
  private dirtyEditIntervalSec = 2.0;
  private nextDirtyEditTimeSec = 2.0;
  private dirtyCursor = 0;
  private dirtyRebuildCount = 0;
  private lastRebuildMs = 0;
  private lastRebuildBytes = 0;

  private textures: ProceduralTextureSet | null = null;
  private roadRenderer: RoadRenderer | null = null;

  private depthTexture: GPUTexture | null = null;
  private depthView: GPUTextureView | null = null;
  private depthWidth = 0;
  private depthHeight = 0;
  private disposed = false;

  init(ctx: ScenarioInitContext): void {
    this.disposed = false;
    this.resources = ctx.resources;
    this.device = ctx.gpu.device;

    const opts = ctx.config.scenarioOptions;
    this.batching = parseRoadBatching(opts?.batching);
    this.dirtyEditIntervalSec = parseDirtyInterval(opts?.dirtyEditIntervalSec);
    this.nextDirtyEditTimeSec = this.dirtyEditIntervalSec;
    this.dirtyCursor = 0;
    this.dirtyRebuildCount = 0;
    this.lastRebuildMs = 0;
    this.lastRebuildBytes = 0;

    const counts = getWorkloadCounts(ctx.config.profile, ctx.config.counts);
    const scaleOverride = opts?.scale;
    const roadCount =
      typeof scaleOverride === 'number' && Number.isFinite(scaleOverride) && scaleOverride >= 0
        ? Math.floor(scaleOverride)
        : counts.roadSegments;

    const chunkCount = Math.max(25, counts.chunks);
    const grid = createCityGrid(chunkCount, DEFAULT_WORLD_SIZE_METERS, DEFAULT_CHUNK_SIZE_METERS);
    this.chunks = grid.chunks;

    this.roadNetwork = generateRoadNetwork(
      ctx.config.seed,
      roadCount,
      this.chunks,
      grid.worldSizeMeters,
      DEFAULT_CHUNK_SIZE_METERS,
    );

    this.segmentsByChunk.clear();
    this.nonEmptyChunkIds = [];
    for (let i = 0; i < this.roadNetwork.segments.length; i++) {
      const seg = this.roadNetwork.segments[i]!;
      let list = this.segmentsByChunk.get(seg.chunkId);
      if (!list) {
        list = [];
        this.segmentsByChunk.set(seg.chunkId, list);
        this.nonEmptyChunkIds.push(seg.chunkId);
      }
      list.push(seg);
    }

    this.textures = createProceduralTextureSet(ctx.gpu.device, ctx.resources, `${OWNER}-tex`);
    this.roadRenderer = new RoadRenderer(
      {
        device: ctx.gpu.device,
        resources: ctx.resources,
        pipelines: ctx.pipelines,
        bindGroups: ctx.bindGroups,
        colorFormat: ctx.gpu.presentationFormat,
        depthFormat: DEPTH_FORMAT,
      },
      this.textures,
    );

    this.roadRenderer.buildFromNetwork(
      this.roadNetwork,
      toRendererBatchStrategy(this.batching),
      ctx.counters,
    );

    this.camera.setLookAt(1600, 620, 1600, 0, 0, 0);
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
      label: 'road-network-depth',
      size: [safeW, safeH, 1],
      format: DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.resources.registerTexture(
      this.depthTexture,
      OWNER,
      safeW * safeH * 4,
      'road-network-depth',
    );
    this.depthView = this.depthTexture.createView();
    this.depthWidth = safeW;
    this.depthHeight = safeH;
  }

  update(ctx: ScenarioFrameContext): void {
    this.camera.setAspect(ctx.width, ctx.height);
    const angle = ctx.timeSeconds * 0.15;
    const radius = 1750;
    this.camera.setLookAt(
      Math.cos(angle) * radius,
      540 + Math.sin(ctx.timeSeconds * 0.22) * 140,
      Math.sin(angle) * radius,
      0,
      0,
      0,
    );

    if (
      this.dirtyEditIntervalSec > 0 &&
      this.batching === 'by-chunk-256m' &&
      this.roadRenderer &&
      this.nonEmptyChunkIds.length > 0 &&
      ctx.timeSeconds >= this.nextDirtyEditTimeSec
    ) {
      this.nextDirtyEditTimeSec = ctx.timeSeconds + this.dirtyEditIntervalSec;
      const chunkId = this.nonEmptyChunkIds[this.dirtyCursor % this.nonEmptyChunkIds.length]!;
      this.dirtyCursor++;
      const segs = this.segmentsByChunk.get(chunkId);
      if (segs && segs.length > 0) {
        const firstSeg = segs[0]!;
        firstSeg.width = firstSeg.width > 12 ? firstSeg.width - 0.5 : firstSeg.width + 0.5;

        const t0 = performance.now();
        this.roadRenderer.rebuildChunkBatch(chunkId, segs, ctx.counters);
        this.lastRebuildMs = performance.now() - t0;
        this.lastRebuildBytes = segs.length * (4 * 32 + 6 * 4);
        this.dirtyRebuildCount++;
      }
    }

    const segCount = this.roadNetwork?.segmentCount ?? 0;
    ctx.counters.setSceneCounts(segCount, this.chunks.length, this.chunks.length);
  }

  render(ctx: ScenarioFrameContext): void {
    if (this.disposed || !this.roadRenderer) return;

    this.ensureDepthTexture(ctx.width, ctx.height);
    if (!this.depthView) return;

    const timestampWrites = ctx.gpuTimer.getPassTimestampWrites(
      'road-network',
    ) as GPURenderPassTimestampWrites | undefined;

    const pass = ctx.encoder.beginRenderPass({
      label: 'road-network-pass',
      colorAttachments: [
        {
          view: ctx.colorView,
          clearValue: { r: 0.14, g: 0.17, b: 0.21, a: 1.0 },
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

    this.roadRenderer.render(pass, this.camera, ctx.counters, {
      batchStrategy: toRendererBatchStrategy(this.batching),
    });

    pass.end();
  }

  getWorkloadStats(): ScenarioWorkloadStats & RoadNetworkCustomStats {
    const segCount = this.roadNetwork?.segmentCount ?? 0;
    return {
      buildings: 0,
      trees: 0,
      roadSegments: segCount,
      vehicles: 0,
      pedestrians: 0,
      chunksTotal: this.chunks.length,
      chunksLoaded: this.chunks.length,
      chunksVisible: this.chunks.length,
      instancesVisible: segCount,
      batching: this.batching,
      batchCount: this.roadRenderer?.getBatchCount() ?? 0,
      dirtyRebuildCount: this.dirtyRebuildCount,
      lastRebuildMs: this.lastRebuildMs,
      lastRebuildBytes: this.lastRebuildBytes,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.roadRenderer?.dispose();
    this.textures?.dispose();
    this.resources?.destroyByOwner(OWNER);
    this.roadRenderer = null;
    this.textures = null;
    this.roadNetwork = null;
    this.segmentsByChunk.clear();
    this.nonEmptyChunkIds = [];
    this.chunks = [];
    this.depthTexture = null;
    this.depthView = null;
    this.resources = null;
    this.device = null;
  }
}

export function createRoadNetworkScenario(): BenchmarkScenario {
  return new RoadNetworkScenario();
}
