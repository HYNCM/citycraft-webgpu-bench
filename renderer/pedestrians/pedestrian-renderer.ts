import type { ICounterTracker } from '../../core/contracts.js';
import { PEDESTRIAN_BYTE_STRIDE, type PedestrianStore } from '../../data/schemas/types.js';
import type { Camera } from '../camera/camera.js';
import {
  type BatchStrategy,
  type GpuMeshBuffers,
  type RendererContext,
  STANDARD_VERTEX_LAYOUT,
  createBoxMeshData,
  createQuadMeshData,
  createRegisteredBuffer,
  uploadMeshData,
} from '../common/procedural-textures.js';
import pedestrianWgsl from '../shaders/pedestrian-crowd.wgsl?raw';

export interface PedestrianRenderOptions {
  useBillboard?: boolean;
  timeSeconds?: number;
  gaitAmplitude?: number;
  pedScale?: number;
  batchStrategy?: BatchStrategy;
  batchCount?: number;
  visibleCount?: number;
}

const PED_UNIFORM_FLOATS = 24;

export class PedestrianRenderer {
  private readonly ctx: RendererContext;
  private readonly owner = 'pedestrian-renderer';
  private readonly uniformData = new Float32Array(PED_UNIFORM_FLOATS);
  private readonly uniformBuffer: GPUBuffer;
  private readonly mesh3D: GpuMeshBuffers;
  private readonly meshBillboard: GpuMeshBuffers;

  private pedBuffer: GPUBuffer | null = null;
  private pedCount = 0;

  private pipeline: GPURenderPipeline | null = null;
  private uniformBg: GPUBindGroup | null = null;
  private storageBg: GPUBindGroup | null = null;
  private disposed = false;

  constructor(ctx: RendererContext) {
    this.ctx = ctx;

    this.uniformBuffer = createRegisteredBuffer(
      ctx.device,
      ctx.resources,
      this.owner,
      'pedestrian-uniforms',
      PED_UNIFORM_FLOATS * 4,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    );

    this.mesh3D = uploadMeshData(
      ctx.device,
      ctx.resources,
      this.owner,
      'pedestrian-3d',
      createBoxMeshData(0.55, 1.7, 0.4),
    );
    this.meshBillboard = uploadMeshData(
      ctx.device,
      ctx.resources,
      this.owner,
      'pedestrian-billboard',
      createQuadMeshData(0.65, 1.7),
    );

    this.ensurePipeline();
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
      `pedestrian-crowd:${this.ctx.colorFormat}:${this.ctx.depthFormat ?? 'none'}`,
      () => {
        const module = this.ctx.device.createShaderModule({
          label: 'pedestrian-crowd-shader',
          code: pedestrianWgsl,
        });
        return this.ctx.device.createRenderPipeline({
          label: 'pedestrian-crowd-pipeline',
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

    this.uniformBg = this.ctx.bindGroups.getOrCreate('ped-uniform-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'ped-uniform-bg',
        layout: this.pipeline!.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
      }),
    );
  }

  public uploadPedestrians(store: PedestrianStore, counters?: ICounterTracker): void {
    this.pedCount = store.count;
    const byteLength = Math.max(32, store.count * PEDESTRIAN_BYTE_STRIDE);

    if (!this.pedBuffer || this.pedBuffer.size < byteLength) {
      if (this.pedBuffer) {
        this.ctx.resources.destroyBuffer(this.pedBuffer);
      }
      this.pedBuffer = createRegisteredBuffer(
        this.ctx.device,
        this.ctx.resources,
        this.owner,
        'pedestrian-storage',
        byteLength,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      );
      this.ctx.bindGroups.invalidate('ped-storage-bg');
      this.storageBg = null;
    }

    if (store.count > 0) {
      const uploadBytes = store.count * PEDESTRIAN_BYTE_STRIDE;
      this.ctx.device.queue.writeBuffer(
        this.pedBuffer,
        0,
        store.packed.buffer,
        store.packed.byteOffset,
        uploadBytes,
      );
      counters?.recordBufferUpload(uploadBytes);
    }

    if (!this.storageBg && this.pipeline) {
      this.storageBg = this.ctx.bindGroups.getOrCreate('ped-storage-bg', () =>
        this.ctx.device.createBindGroup({
          label: 'ped-storage-bg',
          layout: this.pipeline!.getBindGroupLayout(1),
          entries: [{ binding: 0, resource: { buffer: this.pedBuffer! } }],
        }),
      );
    }
  }

  public render(
    pass: GPURenderPassEncoder,
    camera: Camera,
    counters: ICounterTracker,
    options: PedestrianRenderOptions = {},
  ): void {
    if (
      this.disposed ||
      !this.pipeline ||
      !this.uniformBg ||
      !this.storageBg ||
      this.pedCount === 0
    ) {
      return;
    }

    const count = Math.min(this.pedCount, options.visibleCount ?? this.pedCount);
    if (count <= 0) return;

    const useBillboard = options.useBillboard ?? false;
    camera.writeCameraUniforms(this.uniformData, 0);
    this.uniformData[20] = options.timeSeconds ?? 0;
    this.uniformData[21] = useBillboard ? 1.0 : 0.0;
    this.uniformData[22] = options.gaitAmplitude ?? 0.08;
    this.uniformData[23] = options.pedScale ?? 1.0;

    this.ctx.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformData);
    counters.recordBufferUpload(this.uniformData.byteLength);

    pass.setPipeline(this.pipeline);
    counters.recordPipelineSwitch();

    pass.setBindGroup(0, this.uniformBg);
    pass.setBindGroup(1, this.storageBg);
    counters.recordBindGroupSet();
    counters.recordBindGroupSet();

    const mesh = useBillboard ? this.meshBillboard : this.mesh3D;
    pass.setVertexBuffer(0, mesh.vertexBuffer);
    pass.setIndexBuffer(mesh.indexBuffer, mesh.indexFormat);

    const strategy = options.batchStrategy ?? 'single';
    const batchCount =
      strategy === 'single' ? 1 : Math.max(1, Math.min(count, options.batchCount ?? 3));
    const perBatch = Math.floor(count / batchCount);
    let offset = 0;

    for (let b = 0; b < batchCount; b++) {
      const c = b === batchCount - 1 ? count - offset : perBatch;
      if (c <= 0) continue;
      pass.drawIndexed(mesh.indexCount, c, 0, 0, offset);
      counters.recordDraw(mesh.triangleCount * c, c, mesh.vertexCount * c);
      offset += c;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ctx.resources.destroyByOwner(this.owner);
    this.pedBuffer = null;
  }
}
