import type { ICounterTracker } from '../../core/contracts.js';
import { createHighPolyBuildingLodMeshes } from '../../data/generators/geometry.js';
import {
  INSTANCE_BYTE_STRIDE,
  type InstanceStore,
  type MeshData,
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
  createRegisteredBuffer,
  uploadMeshData,
} from '../common/procedural-textures.js';
import {
  type FallbackShadowResources,
  type ShadowMapSystem,
  createFallbackShadowResources,
} from '../common/shadow-map.js';
import basicInstancedWgsl from '../shaders/basic-instanced.wgsl?raw';
import buildingPbrWgsl from '../shaders/building-pbr.wgsl?raw';

export interface BuildingRenderOptions {
  usePbrTextures?: boolean;
  batchStrategy?: BatchStrategy;
  lodTier?: LodTier;
  batchCount?: number;
  visibleCount?: number;
  indirectDrawArgsBuffer?: GPUBuffer;
  visibleIndicesBuffer?: GPUBuffer;
  useIndirectIndex?: boolean;
  fogDensity?: number;
  ambient?: number;
}

const BUILDING_UNIFORM_FLOATS = 48; // mat4(16) + camPos(4) + sunDir(4) + params(4) + lightViewProj(16) + shadowParams(4)
const BASIC_UNIFORM_FLOATS = 24; // mat4(16) + camPos(4) + params(4)

export interface BuildingRendererOptions {
  qualityTier?: QualityTier;
}

const BUFFER_USAGE_UNIFORM_DST =
  typeof GPUBufferUsage !== 'undefined'
    ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    : 0x40 | 0x08;
const BUFFER_USAGE_STORAGE_DST =
  typeof GPUBufferUsage !== 'undefined'
    ? GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    : 0x80 | 0x08;

export class BuildingRenderer {
  private readonly ctx: RendererContext;
  private readonly owner = 'building-renderer';

  private readonly pbrUniformData = new Float32Array(BUILDING_UNIFORM_FLOATS);
  private readonly basicUniformData = new Float32Array(BASIC_UNIFORM_FLOATS);

  private readonly pbrUniformBuffer: GPUBuffer;
  private readonly basicUniformBuffer: GPUBuffer;
  private readonly fallbackShadow: FallbackShadowResources;

  private readonly lodMeshes: GpuMeshBuffers[] = [];
  private instanceBuffer: GPUBuffer | null = null;
  private visibleIndicesBuffer: GPUBuffer | null = null;
  private fallbackVisibleIndicesBuffer: GPUBuffer;
  private instanceCount = 0;

  private pbrPipeline: GPURenderPipeline | null = null;
  private basicPipeline: GPURenderPipeline | null = null;
  private pbrUniformBg: GPUBindGroup | null = null;
  private basicUniformBg: GPUBindGroup | null = null;
  private instanceBg: GPUBindGroup | null = null;
  private textureBg: GPUBindGroup | null = null;
  private shadowBg: GPUBindGroup | null = null;
  private shadowMap: ShadowMapSystem | null = null;

  private disposed = false;

  constructor(
    ctx: RendererContext,
    textures?: ProceduralTextureSet,
    archetypeMeshes?: readonly MeshData[],
    options: BuildingRendererOptions = {},
  ) {
    this.ctx = ctx;

    this.pbrUniformBuffer = createRegisteredBuffer(
      ctx.device,
      ctx.resources,
      this.owner,
      'building-pbr-uniforms',
      BUILDING_UNIFORM_FLOATS * 4,
      BUFFER_USAGE_UNIFORM_DST,
    );

    this.basicUniformBuffer = createRegisteredBuffer(
      ctx.device,
      ctx.resources,
      this.owner,
      'building-basic-uniforms',
      BASIC_UNIFORM_FLOATS * 4,
      BUFFER_USAGE_UNIFORM_DST,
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
      'building-fallback-visible-indices',
      16,
      BUFFER_USAGE_STORAGE_DST,
      new Uint32Array([0, 1, 2, 3]),
    );

    if (archetypeMeshes && archetypeMeshes.length > 0) {
      for (let i = 0; i < archetypeMeshes.length; i++) {
        this.lodMeshes.push(
          uploadMeshData(
            ctx.device,
            ctx.resources,
            this.owner,
            `building-mesh-${i}`,
            archetypeMeshes[i],
          ),
        );
      }
    } else if (options.qualityTier === 'realistic-game') {
      const [lod0, lod1, lod2] = createHighPolyBuildingLodMeshes();
      this.lodMeshes.push(
        uploadMeshData(ctx.device, ctx.resources, this.owner, 'building-hp-lod0', lod0),
        uploadMeshData(ctx.device, ctx.resources, this.owner, 'building-hp-lod1', lod1),
        uploadMeshData(ctx.device, ctx.resources, this.owner, 'building-hp-lod2', lod2),
      );
    } else {
      // Default LOD0 (detailed tower), LOD1 (mid), LOD2 (low box)
      this.lodMeshes.push(
        uploadMeshData(ctx.device, ctx.resources, this.owner, 'building-lod0', createBoxMeshData(1, 3, 1)),
        uploadMeshData(ctx.device, ctx.resources, this.owner, 'building-lod1', createBoxMeshData(1, 2.5, 1)),
        uploadMeshData(ctx.device, ctx.resources, this.owner, 'building-lod2', createBoxMeshData(1, 2, 1)),
      );
    }

    this.ensurePipelines();
    this.setShadowMap(null);
    if (textures) {
      this.setTextures(textures);
    }
  }

  private ensurePipelines(): void {
    const depthStencil: GPUDepthStencilState | undefined = this.ctx.depthFormat
      ? {
          format: this.ctx.depthFormat,
          depthWriteEnabled: true,
          depthCompare: 'less',
        }
      : undefined;

    this.pbrPipeline = this.ctx.pipelines.getOrCreateRenderPipeline(
      `building-pbr:${this.ctx.colorFormat}:${this.ctx.depthFormat ?? 'none'}`,
      () => {
        const module = this.ctx.device.createShaderModule({
          label: 'building-pbr-shader',
          code: buildingPbrWgsl,
        });
        return this.ctx.device.createRenderPipeline({
          label: 'building-pbr-pipeline',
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
          primitive: { topology: 'triangle-list', cullMode: 'back' },
          depthStencil,
        });
      },
    );

    this.basicPipeline = this.ctx.pipelines.getOrCreateRenderPipeline(
      `basic-instanced:${this.ctx.colorFormat}:${this.ctx.depthFormat ?? 'none'}`,
      () => {
        const module = this.ctx.device.createShaderModule({
          label: 'basic-instanced-shader',
          code: basicInstancedWgsl,
        });
        return this.ctx.device.createRenderPipeline({
          label: 'basic-instanced-pipeline',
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
          primitive: { topology: 'triangle-list', cullMode: 'back' },
          depthStencil,
        });
      },
    );

    this.pbrUniformBg = this.ctx.bindGroups.getOrCreate('building-pbr-uniform-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'building-pbr-uniform-bg',
        layout: this.pbrPipeline!.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.pbrUniformBuffer } }],
      }),
    );

    this.basicUniformBg = this.ctx.bindGroups.getOrCreate('building-basic-uniform-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'building-basic-uniform-bg',
        layout: this.basicPipeline!.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.basicUniformBuffer } }],
      }),
    );
  }

  public setTextures(textures: ProceduralTextureSet): void {
    if (!this.pbrPipeline) return;
    this.textureBg = this.ctx.bindGroups.getOrCreate('building-pbr-tex-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'building-pbr-tex-bg',
        layout: this.pbrPipeline!.getBindGroupLayout(2),
        entries: [
          { binding: 0, resource: textures.repeatSampler },
          { binding: 1, resource: textures.buildingAlbedo.createView() },
          { binding: 2, resource: textures.buildingNormal.createView() },
          { binding: 3, resource: textures.buildingRoughnessMetallic.createView() },
        ],
      }),
    );
  }

  public setShadowMap(shadowMap: ShadowMapSystem | null): void {
    this.shadowMap = shadowMap;
    if (!this.pbrPipeline) return;
    this.ctx.bindGroups.invalidate('building-shadow-bg');
    const sampler = shadowMap ? shadowMap.getComparisonSampler() : this.fallbackShadow.sampler;
    const view = shadowMap ? shadowMap.getShadowTextureView() : this.fallbackShadow.view;
    this.shadowBg = this.ctx.bindGroups.getOrCreate('building-shadow-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'building-shadow-bg',
        layout: this.pbrPipeline!.getBindGroupLayout(3),
        entries: [
          { binding: 0, resource: sampler },
          { binding: 1, resource: view },
        ],
      }),
    );
  }

  public getMeshIndexCount(tier: LodTier = 'auto'): number {
    const lodIndex = this.selectLodIndex(tier);
    return this.lodMeshes[lodIndex]?.indexCount ?? this.lodMeshes[0]?.indexCount ?? 36;
  }

  public renderShadow(
    pass: GPURenderPassEncoder,
    shadowMap: ShadowMapSystem,
    counters: ICounterTracker,
    options: {
      lodTier?: LodTier;
      visibleCount?: number;
      indirectDrawArgsBuffer?: GPUBuffer;
      useIndirectIndex?: boolean;
    } = {},
  ): void {
    if (this.disposed || !this.instanceBuffer || this.instanceCount === 0) return;
    const visibleCount = Math.min(
      this.instanceCount,
      options.visibleCount ?? this.instanceCount,
    );
    if (visibleCount === 0 && !options.indirectDrawArgsBuffer) return;

    const lodIndex = this.selectLodIndex(options.lodTier ?? 'lod0');
    const mesh = this.lodMeshes[lodIndex] ?? this.lodMeshes[0];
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
        cacheKey: options.useIndirectIndex ? 'shadow-building-indirect' : 'shadow-building-inst',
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
    this.ctx.bindGroups.invalidate('shadow-building-inst');
    this.ctx.bindGroups.invalidate('shadow-building-indirect');
    const byteLength = Math.max(32, store.count * INSTANCE_BYTE_STRIDE);

    if (!this.instanceBuffer || this.instanceBuffer.size < byteLength) {
      if (this.instanceBuffer) {
        this.ctx.resources.destroyBuffer(this.instanceBuffer);
      }
      this.instanceBuffer = createRegisteredBuffer(
        this.ctx.device,
        this.ctx.resources,
        this.owner,
        'building-instances',
        byteLength,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      );
      this.ctx.bindGroups.invalidate('building-instance-bg');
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

    this.rebuildInstanceBindGroup(visibleIndicesBuffer);
  }

  public setExternalInstanceBuffer(
    instanceBuffer: GPUBuffer,
    count: number,
    visibleIndicesBuffer?: GPUBuffer,
  ): void {
    this.instanceBuffer = instanceBuffer;
    this.instanceCount = count;
    this.visibleIndicesBuffer = visibleIndicesBuffer ?? null;
    this.ctx.bindGroups.invalidate('building-instance-bg');
    this.ctx.bindGroups.invalidate('shadow-building-inst');
    this.ctx.bindGroups.invalidate('shadow-building-indirect');
    this.rebuildInstanceBindGroup(visibleIndicesBuffer);
  }

  private rebuildInstanceBindGroup(visibleIndicesBuffer?: GPUBuffer): void {
    if (!this.instanceBuffer || !this.pbrPipeline) return;
    const visBuf = visibleIndicesBuffer ?? this.fallbackVisibleIndicesBuffer;
    this.instanceBg = this.ctx.bindGroups.getOrCreate('building-instance-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'building-instance-bg',
        layout: this.pbrPipeline!.getBindGroupLayout(1),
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
    options: BuildingRenderOptions = {},
  ): void {
    if (this.disposed || !this.instanceBuffer || this.instanceCount === 0 || !this.instanceBg) {
      return;
    }

    const usePbr = (options.usePbrTextures ?? true) && this.textureBg !== null;
    const useIndirect = options.useIndirectIndex ? 1.0 : 0.0;
    const visibleCount = Math.min(
      this.instanceCount,
      options.visibleCount ?? this.instanceCount,
    );
    if (visibleCount === 0 && !options.indirectDrawArgsBuffer) return;

    if (usePbr && this.pbrPipeline && this.pbrUniformBg && this.textureBg && this.shadowBg) {
      camera.writeCameraUniforms(this.pbrUniformData, 0);
      this.pbrUniformData[20] = 0.55;
      this.pbrUniformData[21] = 0.78;
      this.pbrUniformData[22] = 0.3;
      this.pbrUniformData[23] = 0.0;
      this.pbrUniformData[24] = useIndirect;
      this.pbrUniformData[25] = 1.0;
      this.pbrUniformData[26] = options.ambient ?? 0.28;
      this.pbrUniformData[27] = options.fogDensity ?? 0.00022;
      if (this.shadowMap) {
        this.shadowMap.writeShadowUniforms(this.pbrUniformData, 28);
      } else {
        this.pbrUniformData.fill(0, 28, BUILDING_UNIFORM_FLOATS);
      }

      this.ctx.device.queue.writeBuffer(this.pbrUniformBuffer, 0, this.pbrUniformData);
      counters.recordBufferUpload(this.pbrUniformData.byteLength);

      pass.setPipeline(this.pbrPipeline);
      counters.recordPipelineSwitch();

      pass.setBindGroup(0, this.pbrUniformBg);
      pass.setBindGroup(1, this.instanceBg);
      pass.setBindGroup(2, this.textureBg);
      pass.setBindGroup(3, this.shadowBg);
      counters.recordBindGroupSet();
      counters.recordBindGroupSet();
      counters.recordBindGroupSet();
      counters.recordBindGroupSet();
    } else if (this.basicPipeline && this.basicUniformBg) {
      camera.writeCameraUniforms(this.basicUniformData, 0);
      this.basicUniformData[20] = useIndirect;
      this.basicUniformData[21] = 0;
      this.basicUniformData[22] = 0;
      this.basicUniformData[23] = 0;

      this.ctx.device.queue.writeBuffer(this.basicUniformBuffer, 0, this.basicUniformData);
      counters.recordBufferUpload(this.basicUniformData.byteLength);

      pass.setPipeline(this.basicPipeline);
      counters.recordPipelineSwitch();

      pass.setBindGroup(0, this.basicUniformBg);
      pass.setBindGroup(1, this.instanceBg);
      counters.recordBindGroupSet();
      counters.recordBindGroupSet();
    } else {
      return;
    }

    const lodIndex = this.selectLodIndex(options.lodTier ?? 'auto');
    const mesh = this.lodMeshes[lodIndex] ?? this.lodMeshes[0];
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
      strategy === 'single' ? 1 : Math.max(1, Math.min(visibleCount, options.batchCount ?? 8));
    const perBatch = Math.floor(visibleCount / batchCount);
    let offset = 0;

    for (let b = 0; b < batchCount; b++) {
      const count = b === batchCount - 1 ? visibleCount - offset : perBatch;
      if (count <= 0) continue;

      if (strategy === 'by-archetype' && this.lodMeshes.length > 1) {
        const m = this.lodMeshes[b % this.lodMeshes.length];
        pass.setVertexBuffer(0, m.vertexBuffer);
        pass.setIndexBuffer(m.indexBuffer, m.indexFormat);
        pass.drawIndexed(m.indexCount, count, 0, 0, offset);
        counters.recordDraw(m.triangleCount, count, m.vertexCount);
      } else {
        pass.drawIndexed(mesh.indexCount, count, 0, 0, offset);
        counters.recordDraw(mesh.triangleCount, count, mesh.vertexCount);
      }
      offset += count;
    }
  }

  private selectLodIndex(tier: LodTier): number {
    if (tier === 'lod0') return 0;
    if (tier === 'lod1') return Math.min(1, this.lodMeshes.length - 1);
    if (tier === 'lod2') return Math.min(2, this.lodMeshes.length - 1);
    return 0;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ctx.resources.destroyByOwner(this.owner);
    this.instanceBuffer = null;
  }
}
