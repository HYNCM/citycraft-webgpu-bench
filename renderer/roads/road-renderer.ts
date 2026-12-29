import type { ICounterTracker } from '../../core/contracts.js';
import type { RoadNetworkData, RoadSegmentData } from '../../data/schemas/types.js';
import type { Camera } from '../camera/camera.js';
import {
  type BatchStrategy,
  type GpuMeshBuffers,
  type ProceduralTextureSet,
  type RendererContext,
  STANDARD_VERTEX_LAYOUT,
  createRegisteredBuffer,
  uploadMeshData,
} from '../common/procedural-textures.js';
import {
  type FallbackShadowResources,
  type ShadowMapSystem,
  createFallbackShadowResources,
} from '../common/shadow-map.js';
import roadWgsl from '../shaders/road.wgsl?raw';

export interface RoadRenderOptions {
  batchStrategy?: BatchStrategy;
  fogDensity?: number;
  ambient?: number;
}

const ROAD_UNIFORM_FLOATS = 44;

interface RoadBatch {
  key: string;
  mesh: GpuMeshBuffers;
}

function buildMeshFromSegments(segments: readonly RoadSegmentData[]): {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  bounds: { min: [number, number, number]; max: [number, number, number] };
  vertexCount: number;
  indexCount: number;
  triangleCount: number;
} {
  const segCount = segments.length;
  const vertexCount = segCount * 4;
  const indexCount = segCount * 6;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const indices = new Uint32Array(indexCount);

  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < segCount; i++) {
    const seg = segments[i];
    const dx = seg.end[0] - seg.start[0];
    const dz = seg.end[2] - seg.start[2];
    const len = Math.hypot(dx, dz) || 1;
    const nx = (-dz / len) * (seg.width * 0.5);
    const nz = (dx / len) * (seg.width * 0.5);

    const y = Math.max(seg.start[1], 0.08);
    const vLen = len * 0.08;

    const vBase = i * 4;
    const pBase = vBase * 3;
    const uBase = vBase * 2;
    const iBase = i * 6;

    // 4 vertices of road quad
    positions[pBase] = seg.start[0] - nx;
    positions[pBase + 1] = y;
    positions[pBase + 2] = seg.start[2] - nz;

    positions[pBase + 3] = seg.start[0] + nx;
    positions[pBase + 4] = y;
    positions[pBase + 5] = seg.start[2] + nz;

    positions[pBase + 6] = seg.end[0] + nx;
    positions[pBase + 7] = y;
    positions[pBase + 8] = seg.end[2] + nz;

    positions[pBase + 9] = seg.end[0] - nx;
    positions[pBase + 10] = y;
    positions[pBase + 11] = seg.end[2] - nz;

    for (let k = 0; k < 4; k++) {
      normals[pBase + k * 3 + 1] = 1;
      const vx = positions[pBase + k * 3];
      const vz = positions[pBase + k * 3 + 2];
      if (vx < minX) minX = vx;
      if (vx > maxX) maxX = vx;
      if (vz < minZ) minZ = vz;
      if (vz > maxZ) maxZ = vz;
    }

    uvs[uBase] = 0;
    uvs[uBase + 1] = 0;
    uvs[uBase + 2] = 1;
    uvs[uBase + 3] = 0;
    uvs[uBase + 4] = 1;
    uvs[uBase + 5] = vLen;
    uvs[uBase + 6] = 0;
    uvs[uBase + 7] = vLen;

    indices[iBase] = vBase;
    indices[iBase + 1] = vBase + 1;
    indices[iBase + 2] = vBase + 2;
    indices[iBase + 3] = vBase;
    indices[iBase + 4] = vBase + 2;
    indices[iBase + 5] = vBase + 3;
  }

  return {
    positions,
    normals,
    uvs,
    indices,
    bounds: {
      min: [minX === Infinity ? 0 : minX, 0, minZ === Infinity ? 0 : minZ],
      max: [maxX === -Infinity ? 0 : maxX, 0.2, maxZ === -Infinity ? 0 : maxZ],
    },
    vertexCount,
    indexCount,
    triangleCount: segCount * 2,
  };
}

export class RoadRenderer {
  private readonly ctx: RendererContext;
  private readonly owner = 'road-renderer';
  private readonly uniformData = new Float32Array(ROAD_UNIFORM_FLOATS);
  private readonly uniformBuffer: GPUBuffer;
  private readonly fallbackShadow: FallbackShadowResources;

  private batches: RoadBatch[] = [];
  private pipeline: GPURenderPipeline | null = null;
  private uniformBg: GPUBindGroup | null = null;
  private textureBg: GPUBindGroup | null = null;
  private shadowBg: GPUBindGroup | null = null;
  private shadowMap: ShadowMapSystem | null = null;
  private disposed = false;

  constructor(ctx: RendererContext, textures?: ProceduralTextureSet) {
    this.ctx = ctx;

    this.uniformBuffer = createRegisteredBuffer(
      ctx.device,
      ctx.resources,
      this.owner,
      'road-uniforms',
      ROAD_UNIFORM_FLOATS * 4,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    );

    this.fallbackShadow = createFallbackShadowResources(
      ctx.device,
      ctx.resources,
      this.owner,
    );

    this.ensurePipeline();
    this.setShadowMap(null);
    if (textures) {
      this.setTextures(textures);
    }
  }

  public setShadowMap(shadowMap: ShadowMapSystem | null): void {
    this.shadowMap = shadowMap;
    if (!this.pipeline) return;
    this.ctx.bindGroups.invalidate('road-shadow-bg');
    const sampler = shadowMap ? shadowMap.getComparisonSampler() : this.fallbackShadow.sampler;
    const view = shadowMap ? shadowMap.getShadowTextureView() : this.fallbackShadow.view;
    this.shadowBg = this.ctx.bindGroups.getOrCreate('road-shadow-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'road-shadow-bg',
        layout: this.pipeline!.getBindGroupLayout(2),
        entries: [
          { binding: 0, resource: sampler },
          { binding: 1, resource: view },
        ],
      }),
    );
  }

  private ensurePipeline(): void {
    const depthStencil: GPUDepthStencilState | undefined = this.ctx.depthFormat
      ? {
          format: this.ctx.depthFormat,
          depthWriteEnabled: true,
          depthCompare: 'less',
        }
      : undefined;

    this.pipeline = this.ctx.pipelines.getOrCreateRenderPipeline(
      `road:${this.ctx.colorFormat}:${this.ctx.depthFormat ?? 'none'}`,
      () => {
        const module = this.ctx.device.createShaderModule({
          label: 'road-shader',
          code: roadWgsl,
        });
        return this.ctx.device.createRenderPipeline({
          label: 'road-pipeline',
          layout: 'auto',
          vertex: {
            module,
            entryPoint: 'vs_main',
            buffers: [STANDARD_VERTEX_LAYOUT],
          },
          fragment: {
            module,
            entryPoint: 'fs_main',
            targets: [{ format: this.ctx.colorFormat }],
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil,
        });
      },
    );

    this.uniformBg = this.ctx.bindGroups.getOrCreate('road-uniform-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'road-uniform-bg',
        layout: this.pipeline!.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
      }),
    );
  }

  public setTextures(textures: ProceduralTextureSet): void {
    if (!this.pipeline) return;
    this.textureBg = this.ctx.bindGroups.getOrCreate('road-tex-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'road-tex-bg',
        layout: this.pipeline!.getBindGroupLayout(1),
        entries: [
          { binding: 0, resource: textures.repeatSampler },
          { binding: 1, resource: textures.roadAsphalt.createView() },
        ],
      }),
    );
  }

  public buildFromNetwork(
    network: RoadNetworkData,
    strategy: BatchStrategy = 'by-chunk',
    counters?: ICounterTracker,
  ): void {
    // Destroy previous batch buffers only (keep uniformBuffer)
    for (let i = 0; i < this.batches.length; i++) {
      this.ctx.resources.destroyBuffer(this.batches[i].mesh.vertexBuffer);
      this.ctx.resources.destroyBuffer(this.batches[i].mesh.indexBuffer);
    }
    this.batches = [];

    if (network.segments.length === 0) return;

    const groups = new Map<string, RoadSegmentData[]>();
    for (let i = 0; i < network.segments.length; i++) {
      const seg = network.segments[i];
      let key = 'all';
      if (strategy === 'naive-per-segment') {
        key = `seg-${seg.id}`;
      } else if (strategy === 'by-material') {
        key = `class-${seg.roadClass}`;
      } else if (strategy === 'by-chunk') {
        key = `chunk-${seg.chunkId}`;
      }
      let list = groups.get(key);
      if (!list) {
        list = [];
        groups.set(key, list);
      }
      list.push(seg);
    }

    for (const [key, segs] of groups.entries()) {
      const meshData = buildMeshFromSegments(segs);
      const mesh = uploadMeshData(
        this.ctx.device,
        this.ctx.resources,
        this.owner,
        `road-${key}`,
        meshData,
        counters,
      );
      this.batches.push({ key, mesh });
    }
  }

  public rebuildChunkBatch(
    chunkId: number,
    segments: readonly RoadSegmentData[],
    counters?: ICounterTracker,
  ): void {
    const key = `chunk-${chunkId}`;
    const existingIdx = this.batches.findIndex((b) => b.key === key);
    if (existingIdx >= 0) {
      this.ctx.resources.destroyBuffer(this.batches[existingIdx].mesh.vertexBuffer);
      this.ctx.resources.destroyBuffer(this.batches[existingIdx].mesh.indexBuffer);
      this.batches.splice(existingIdx, 1);
    }
    if (segments.length === 0) return;
    const meshData = buildMeshFromSegments(segments);
    const mesh = uploadMeshData(
      this.ctx.device,
      this.ctx.resources,
      this.owner,
      `road-${key}`,
      meshData,
      counters,
    );
    this.batches.push({ key, mesh });
  }

  public getBatchCount(): number {
    return this.batches.length;
  }

  public render(
    pass: GPURenderPassEncoder,
    camera: Camera,
    counters: ICounterTracker,
    options: RoadRenderOptions = {},
  ): void {
    if (
      this.disposed ||
      !this.pipeline ||
      !this.uniformBg ||
      !this.textureBg ||
      !this.shadowBg ||
      this.batches.length === 0
    ) {
      return;
    }

    camera.writeCameraUniforms(this.uniformData, 0);
    this.uniformData[20] = options.fogDensity ?? 0.00022;
    this.uniformData[21] = options.ambient ?? 0.35;
    this.uniformData[22] = 0;
    this.uniformData[23] = 0;
    if (this.shadowMap) {
      this.shadowMap.writeShadowUniforms(this.uniformData, 24);
    } else {
      this.uniformData.fill(0, 24, ROAD_UNIFORM_FLOATS);
    }

    this.ctx.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformData);
    counters.recordBufferUpload(this.uniformData.byteLength);

    pass.setPipeline(this.pipeline);
    counters.recordPipelineSwitch();

    pass.setBindGroup(0, this.uniformBg);
    pass.setBindGroup(1, this.textureBg);
    pass.setBindGroup(2, this.shadowBg);
    counters.recordBindGroupSet();
    counters.recordBindGroupSet();
    counters.recordBindGroupSet();

    for (let i = 0; i < this.batches.length; i++) {
      const m = this.batches[i].mesh;
      pass.setVertexBuffer(0, m.vertexBuffer);
      pass.setIndexBuffer(m.indexBuffer, m.indexFormat);
      pass.drawIndexed(m.indexCount, 1, 0, 0, 0);
      counters.recordDraw(m.triangleCount, 1, m.vertexCount);
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ctx.resources.destroyByOwner(this.owner);
    this.batches = [];
  }
}
