import type { ICounterTracker } from '../../core/contracts.js';
import type { MeshData } from '../../data/schemas/types.js';
import type { Camera } from '../camera/camera.js';
import {
  type GpuMeshBuffers,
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
import terrainWgsl from '../shaders/terrain.wgsl?raw';

export interface TerrainRenderOptions {
  worldSizeMeters?: number;
  chunkSizeMeters?: number;
  fogDensity?: number;
}

const TERRAIN_UNIFORM_FLOATS = 44;

function createTerrainPlaneMesh(worldSize: number): MeshData {
  const positions = new Float32Array([
    0, 0, 0,
    worldSize, 0, 0,
    worldSize, 0, worldSize,
    0, 0, worldSize,
  ]);
  const normals = new Float32Array([
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
  ]);
  const uvs = new Float32Array([
    0, 0,
    1, 0,
    1, 1,
    0, 1,
  ]);
  const indices = new Uint16Array([0, 2, 1, 0, 3, 2]);
  return {
    positions,
    normals,
    uvs,
    indices,
    bounds: { min: [0, 0, 0], max: [worldSize, 0, worldSize] },
    vertexCount: 4,
    indexCount: 6,
    triangleCount: 2,
  };
}

export class TerrainRenderer {
  private readonly ctx: RendererContext;
  private readonly owner = 'terrain-renderer';
  private readonly uniformData = new Float32Array(TERRAIN_UNIFORM_FLOATS);
  private readonly uniformBuffer: GPUBuffer;
  private readonly mesh: GpuMeshBuffers;
  private readonly worldSize: number;
  private readonly fallbackShadow: FallbackShadowResources;

  private pipeline: GPURenderPipeline | null = null;
  private uniformBg: GPUBindGroup | null = null;
  private shadowBg: GPUBindGroup | null = null;
  private shadowMap: ShadowMapSystem | null = null;
  private disposed = false;

  constructor(ctx: RendererContext, worldSizeMeters = 5120) {
    this.ctx = ctx;
    this.worldSize = worldSizeMeters;

    this.uniformBuffer = createRegisteredBuffer(
      ctx.device,
      ctx.resources,
      this.owner,
      'terrain-uniforms',
      TERRAIN_UNIFORM_FLOATS * 4,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    );

    this.fallbackShadow = createFallbackShadowResources(
      ctx.device,
      ctx.resources,
      this.owner,
    );

    this.mesh = uploadMeshData(
      ctx.device,
      ctx.resources,
      this.owner,
      'terrain-plane',
      createTerrainPlaneMesh(this.worldSize),
    );

    this.ensurePipeline();
    this.setShadowMap(null);
  }

  public setShadowMap(shadowMap: ShadowMapSystem | null): void {
    this.shadowMap = shadowMap;
    if (!this.pipeline) return;
    this.ctx.bindGroups.invalidate('terrain-shadow-bg');
    const sampler = shadowMap ? shadowMap.getComparisonSampler() : this.fallbackShadow.sampler;
    const view = shadowMap ? shadowMap.getShadowTextureView() : this.fallbackShadow.view;
    this.shadowBg = this.ctx.bindGroups.getOrCreate('terrain-shadow-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'terrain-shadow-bg',
        layout: this.pipeline!.getBindGroupLayout(1),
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
      `terrain:${this.ctx.colorFormat}:${this.ctx.depthFormat ?? 'none'}`,
      () => {
        const module = this.ctx.device.createShaderModule({
          label: 'terrain-shader',
          code: terrainWgsl,
        });
        return this.ctx.device.createRenderPipeline({
          label: 'terrain-pipeline',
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

    this.uniformBg = this.ctx.bindGroups.getOrCreate('terrain-uniform-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'terrain-uniform-bg',
        layout: this.pipeline!.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
      }),
    );
  }

  public render(
    pass: GPURenderPassEncoder,
    camera: Camera,
    counters: ICounterTracker,
    options: TerrainRenderOptions = {},
  ): void {
    if (this.disposed || !this.pipeline || !this.uniformBg || !this.shadowBg) return;

    camera.writeCameraUniforms(this.uniformData, 0);
    this.uniformData[20] = options.worldSizeMeters ?? this.worldSize;
    this.uniformData[21] = options.chunkSizeMeters ?? 256;
    this.uniformData[22] = options.fogDensity ?? 0.00022;
    this.uniformData[23] = 0;
    if (this.shadowMap) {
      this.shadowMap.writeShadowUniforms(this.uniformData, 24);
    } else {
      this.uniformData.fill(0, 24, TERRAIN_UNIFORM_FLOATS);
    }

    this.ctx.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformData);
    counters.recordBufferUpload(this.uniformData.byteLength);

    pass.setPipeline(this.pipeline);
    counters.recordPipelineSwitch();

    pass.setBindGroup(0, this.uniformBg);
    pass.setBindGroup(1, this.shadowBg);
    counters.recordBindGroupSet();
    counters.recordBindGroupSet();

    pass.setVertexBuffer(0, this.mesh.vertexBuffer);
    pass.setIndexBuffer(this.mesh.indexBuffer, this.mesh.indexFormat);
    pass.drawIndexed(this.mesh.indexCount, 1, 0, 0, 0);

    counters.recordDraw(this.mesh.triangleCount, 1, this.mesh.vertexCount);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ctx.resources.destroyByOwner(this.owner);
  }
}
