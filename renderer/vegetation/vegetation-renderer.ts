import type { ICounterTracker } from '../../core/contracts.js';
import { createHighPolyTreeLodMeshes } from '../../data/generators/geometry.js';
import {
  INSTANCE_BYTE_STRIDE,
  type InstanceStore,
  type QualityTier,
} from '../../data/schemas/types.js';
import type { Camera } from '../camera/camera.js';
import {
  type BatchStrategy,
  type GpuMeshBuffers,
  type LodTier,
  type ProceduralTextureSet,
  type RendererContext,
  STANDARD_VERTEX_LAYOUT,
  createBoxMeshData,
  createQuadMeshData,
  createRegisteredBuffer,
  uploadMeshData,
} from '../common/procedural-textures.js';
import {
  type FallbackShadowResources,
  type ShadowMapSystem,
  createFallbackShadowResources,
} from '../common/shadow-map.js';
import vegetationWgsl from '../shaders/vegetation-cutout.wgsl?raw';

export interface VegetationRenderOptions {
  alphaCutout?: boolean;
  alphaCutoff?: number;
  windStrength?: number;
  timeSeconds?: number;
  batchStrategy?: BatchStrategy;
  lodTier?: LodTier;
  batchCount?: number;
  visibleCount?: number;
  indirectDrawArgsBuffer?: GPUBuffer;
  visibleIndicesBuffer?: GPUBuffer;
  useIndirectIndex?: boolean;
}

const VEG_UNIFORM_FLOATS = 44; // mat4(16) + camPos(4) + params(4) + lightViewProj(16) + shadowParams(4)

export interface VegetationRendererOptions {
  qualityTier?: QualityTier;
}

export class VegetationRenderer {
  private readonly ctx: RendererContext;
  private readonly owner = 'vegetation-renderer';
  private readonly uniformData = new Float32Array(VEG_UNIFORM_FLOATS);
  private readonly uniformBuffer: GPUBuffer;
  private readonly fallbackVisibleIndicesBuffer: GPUBuffer;
  private readonly fallbackShadow: FallbackShadowResources;

  private readonly lodMeshes: GpuMeshBuffers[] = [];
  private instanceBuffer: GPUBuffer | null = null;
  private visibleIndicesBuffer: GPUBuffer | null = null;
  private instanceCount = 0;

  private pipeline: GPURenderPipeline | null = null;
  private uniformBg: GPUBindGroup | null = null;
  private instanceBg: GPUBindGroup | null = null;
  private textureBg: GPUBindGroup | null = null;
  private shadowBg: GPUBindGroup | null = null;
  private shadowMap: ShadowMapSystem | null = null;
  private disposed = false;

  constructor(
    ctx: RendererContext,
    textures?: ProceduralTextureSet,
    options: VegetationRendererOptions = {},
  ) {
    this.ctx = ctx;

    this.uniformBuffer = createRegisteredBuffer(
      ctx.device,
      ctx.resources,
      this.owner,
      'vegetation-uniforms',
      VEG_UNIFORM_FLOATS * 4,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    );

    this.fallbackShadow = createFallbackShadowResources(
      ctx.device,
      ctx.resources,
      this.owner,
    );

    this.fallbackVisibleIndicesBuffer = createRegisteredBuffer(
      ctx.device,
      ctx.resources,
      this.owner,
      'vegetation-fallback-vis',
      16,
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      new Uint32Array([0, 1, 2, 3]),
    );

    if (options.qualityTier === 'realistic-game') {
      const [lod0, lod1, lod2] = createHighPolyTreeLodMeshes();
      this.lodMeshes.push(
        uploadMeshData(ctx.device, ctx.resources, this.owner, 'veg-hp-lod0', lod0),
        uploadMeshData(ctx.device, ctx.resources, this.owner, 'veg-hp-lod1', lod1),
        uploadMeshData(ctx.device, ctx.resources, this.owner, 'veg-hp-lod2-billboard', lod2),
      );
    } else {
      // LOD0: 3-cross-card canopy + box, LOD1: simple box canopy, LOD2: billboard quad
      this.lodMeshes.push(
        uploadMeshData(ctx.device, ctx.resources, this.owner, 'veg-lod0', createBoxMeshData(2.2, 4.5, 2.2)),
        uploadMeshData(ctx.device, ctx.resources, this.owner, 'veg-lod1', createBoxMeshData(1.8, 3.8, 1.8)),
        uploadMeshData(ctx.device, ctx.resources, this.owner, 'veg-lod2-billboard', createQuadMeshData(2.6, 4.2)),
      );
    }

    this.ensurePipeline();
    this.setShadowMap(null);
    if (textures) {
      this.setTextures(textures);
    }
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
      `vegetation-cutout:${this.ctx.colorFormat}:${this.ctx.depthFormat ?? 'none'}`,
      () => {
        const module = this.ctx.device.createShaderModule({
          label: 'vegetation-cutout-shader',
          code: vegetationWgsl,
        });
        return this.ctx.device.createRenderPipeline({
          label: 'vegetation-cutout-pipeline',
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

    this.uniformBg = this.ctx.bindGroups.getOrCreate('veg-uniform-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'veg-uniform-bg',
        layout: this.pipeline!.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
      }),
    );
  }

  public setTextures(textures: ProceduralTextureSet): void {
    if (!this.pipeline) return;
    this.textureBg = this.ctx.bindGroups.getOrCreate('veg-tex-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'veg-tex-bg',
        layout: this.pipeline!.getBindGroupLayout(2),
        entries: [
          { binding: 0, resource: textures.linearSampler },
          { binding: 1, resource: textures.foliageLeafMask.createView() },
        ],
      }),
    );
  }

  public setShadowMap(shadowMap: ShadowMapSystem | null): void {
    this.shadowMap = shadowMap;
    if (!this.pipeline) return;
    this.ctx.bindGroups.invalidate('veg-shadow-bg');
    const sampler = shadowMap ? shadowMap.getComparisonSampler() : this.fallbackShadow.sampler;
    const view = shadowMap ? shadowMap.getShadowTextureView() : this.fallbackShadow.view;
    this.shadowBg = this.ctx.bindGroups.getOrCreate('veg-shadow-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'veg-shadow-bg',
        layout: this.pipeline!.getBindGroupLayout(3),
        entries: [
          { binding: 0, resource: sampler },
          { binding: 1, resource: view },
        ],
      }),
    );
  }

  public getMeshIndexCount(tier: LodTier = 'auto'): number {
    const lodIdx = tier === 'lod2' ? 2 : tier === 'lod1' ? 1 : 0;
    return this.lodMeshes[lodIdx]?.indexCount ?? this.lodMeshes[0]?.indexCount ?? 36;
  }

  public renderShadow(
    pass: GPURenderPassEncoder,
    shadowMap: ShadowMapSystem,
    counters: ICounterTracker,
    options: {
      lodTier?: LodTier;
      visibleCount?: number;
      timeSeconds?: number;
      windStrength?: number;
      indirectDrawArgsBuffer?: GPUBuffer;
      useIndirectIndex?: boolean;
    } = {},
  ): void {
    if (this.disposed || !this.instanceBuffer || this.instanceCount === 0) return;
    const visibleCount = Math.min(
      this.instanceCount,
      options.visibleCount ?? this.instanceCount,
    );
    if (visibleCount <= 0 && !options.indirectDrawArgsBuffer) return;

    const lodIdx = options.lodTier === 'lod2' ? 2 : options.lodTier === 'lod0' ? 0 : 1;
    const mesh = this.lodMeshes[lodIdx];
    const visBuf = options.useIndirectIndex
      ? (this.visibleIndicesBuffer ?? this.fallbackVisibleIndicesBuffer)
      : this.fallbackVisibleIndicesBuffer;
    shadowMap.renderInstancedMesh(
      pass,
      mesh,
      this.instanceBuffer,
      visBuf,
      visibleCount,
      counters,
      {
        useIndirectIndex: options.useIndirectIndex,
        indirectDrawArgsBuffer: options.indirectDrawArgsBuffer,
        timeSeconds: options.timeSeconds ?? 0,
        windStrength: options.windStrength ?? 0.06,
        cacheKey: options.useIndirectIndex ? 'shadow-veg-indirect' : 'shadow-veg-inst',
      },
    );
  }

  public uploadInstances(
    store: InstanceStore,
    counters?: ICounterTracker,
    visibleIndicesBuffer?: GPUBuffer,
  ): void {
    this.instanceCount = store.count;
    this.visibleIndicesBuffer = visibleIndicesBuffer ?? null;
    this.ctx.bindGroups.invalidate('shadow-veg-inst');
    this.ctx.bindGroups.invalidate('shadow-veg-indirect');
    const byteLength = Math.max(32, store.count * INSTANCE_BYTE_STRIDE);

    if (!this.instanceBuffer || this.instanceBuffer.size < byteLength) {
      if (this.instanceBuffer) {
        this.ctx.resources.destroyBuffer(this.instanceBuffer);
      }
      this.instanceBuffer = createRegisteredBuffer(
        this.ctx.device,
        this.ctx.resources,
        this.owner,
        'vegetation-instances',
        byteLength,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      );
      this.ctx.bindGroups.invalidate('veg-instance-bg');
    }

    if (store.count > 0) {
      const uploadBytes = store.count * INSTANCE_BYTE_STRIDE;
      this.ctx.device.queue.writeBuffer(
        this.instanceBuffer,
        0,
        store.packed.buffer,
        store.packed.byteOffset,
        uploadBytes,
      );
      counters?.recordBufferUpload(uploadBytes);
    }

    const visBuf = visibleIndicesBuffer ?? this.fallbackVisibleIndicesBuffer;
    this.instanceBg = this.ctx.bindGroups.getOrCreate('veg-instance-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'veg-instance-bg',
        layout: this.pipeline!.getBindGroupLayout(1),
        entries: [
          { binding: 0, resource: { buffer: this.instanceBuffer! } },
          { binding: 1, resource: { buffer: visBuf } },
        ],
      }),
    );
  }

  public render(
    pass: GPURenderPassEncoder,
    camera: Camera,
    counters: ICounterTracker,
    options: VegetationRenderOptions = {},
  ): void {
    if (
      this.disposed ||
      !this.pipeline ||
      !this.uniformBg ||
      !this.instanceBg ||
      !this.textureBg ||
      !this.shadowBg ||
      this.instanceCount === 0
    ) {
      return;
    }

    const visibleCount = Math.min(
      this.instanceCount,
      options.visibleCount ?? this.instanceCount,
    );
    if (visibleCount === 0 && !options.indirectDrawArgsBuffer) return;

    camera.writeCameraUniforms(this.uniformData, 0);
    this.uniformData[20] = options.timeSeconds ?? 0;
    this.uniformData[21] =
      options.alphaCutout === false ? 0.0 : (options.alphaCutoff ?? 0.5);
    this.uniformData[22] = options.windStrength ?? 0.06;
    this.uniformData[23] = options.useIndirectIndex ? 1.0 : 0.0;
    if (this.shadowMap) {
      this.shadowMap.writeShadowUniforms(this.uniformData, 24);
    } else {
      this.uniformData.fill(0, 24, VEG_UNIFORM_FLOATS);
    }

    this.ctx.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformData);
    counters.recordBufferUpload(this.uniformData.byteLength);

    pass.setPipeline(this.pipeline);
    counters.recordPipelineSwitch();

    pass.setBindGroup(0, this.uniformBg);
    pass.setBindGroup(1, this.instanceBg);
    pass.setBindGroup(2, this.textureBg);
    pass.setBindGroup(3, this.shadowBg);
    counters.recordBindGroupSet();
    counters.recordBindGroupSet();
    counters.recordBindGroupSet();
    counters.recordBindGroupSet();

    const lodIdx =
      options.lodTier === 'lod2'
        ? 2
        : options.lodTier === 'lod1'
          ? 1
          : 0;
    const mesh = this.lodMeshes[lodIdx];
    pass.setVertexBuffer(0, mesh.vertexBuffer);
    pass.setIndexBuffer(mesh.indexBuffer, mesh.indexFormat);

    if (options.indirectDrawArgsBuffer) {
      pass.drawIndexedIndirect(options.indirectDrawArgsBuffer, 0);
      counters.recordDraw(
        mesh.triangleCount,
        visibleCount,
        mesh.vertexCount,
      );
      return;
    }

    const strategy = options.batchStrategy ?? 'single';
    const batchCount =
      strategy === 'single' ? 1 : Math.max(1, Math.min(visibleCount, options.batchCount ?? 4));
    const perBatch = Math.floor(visibleCount / batchCount);
    let offset = 0;

    for (let b = 0; b < batchCount; b++) {
      const count = b === batchCount - 1 ? visibleCount - offset : perBatch;
      if (count <= 0) continue;
      pass.drawIndexed(mesh.indexCount, count, 0, 0, offset);
      counters.recordDraw(mesh.triangleCount, count, mesh.vertexCount);
      offset += count;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ctx.resources.destroyByOwner(this.owner);
    this.instanceBuffer = null;
  }
}
