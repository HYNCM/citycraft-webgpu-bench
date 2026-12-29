import type { ICounterTracker } from '../../core/contracts.js';
import { VEHICLE_BYTE_STRIDE, type VehicleStore } from '../../data/schemas/types.js';
import type { Camera } from '../camera/camera.js';
import {
  type GpuMeshBuffers,
  type RendererContext,
  STANDARD_VERTEX_LAYOUT,
  createBoxMeshData,
  createRegisteredBuffer,
  uploadMeshData,
} from '../common/procedural-textures.js';
import vehicleWgsl from '../shaders/vehicle.wgsl?raw';

export interface VehicleRenderOptions {
  vehicleScale?: number;
  timeSeconds?: number;
  visibleCount?: number;
}

const VEHICLE_UNIFORM_FLOATS = 24;

export class VehicleRenderer {
  private readonly ctx: RendererContext;
  private readonly owner = 'vehicle-renderer';
  private readonly uniformData = new Float32Array(VEHICLE_UNIFORM_FLOATS);
  private readonly uniformBuffer: GPUBuffer;
  private readonly mesh: GpuMeshBuffers;

  private vehicleBuffer: GPUBuffer | null = null;
  private ownsVehicleBuffer = false;
  private vehicleCount = 0;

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
      'vehicle-uniforms',
      VEHICLE_UNIFORM_FLOATS * 4,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    );

    this.mesh = uploadMeshData(
      ctx.device,
      ctx.resources,
      this.owner,
      'vehicle-chassis',
      createBoxMeshData(2.0, 1.4, 4.2),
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
      `vehicle:${this.ctx.colorFormat}:${this.ctx.depthFormat ?? 'none'}`,
      () => {
        const module = this.ctx.device.createShaderModule({
          label: 'vehicle-shader',
          code: vehicleWgsl,
        });
        return this.ctx.device.createRenderPipeline({
          label: 'vehicle-pipeline',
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

    this.uniformBg = this.ctx.bindGroups.getOrCreate('vehicle-uniform-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'vehicle-uniform-bg',
        layout: this.pipeline!.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
      }),
    );
  }

  /**
   * CPU path: uploads VehicleStore.packed to a GPU storage buffer.
   */
  public uploadVehicles(store: VehicleStore, counters?: ICounterTracker): void {
    this.vehicleCount = store.count;
    const byteLength = Math.max(32, store.count * VEHICLE_BYTE_STRIDE);

    if (!this.vehicleBuffer || !this.ownsVehicleBuffer || this.vehicleBuffer.size < byteLength) {
      if (this.vehicleBuffer && this.ownsVehicleBuffer) {
        this.ctx.resources.destroyBuffer(this.vehicleBuffer);
      }
      this.vehicleBuffer = createRegisteredBuffer(
        this.ctx.device,
        this.ctx.resources,
        this.owner,
        'vehicle-storage',
        byteLength,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      );
      this.ownsVehicleBuffer = true;
      this.ctx.bindGroups.invalidate('vehicle-storage-bg');
      this.storageBg = null;
    }

    if (store.count > 0) {
      const uploadBytes = store.count * VEHICLE_BYTE_STRIDE;
      this.ctx.device.queue.writeBuffer(
        this.vehicleBuffer,
        0,
        store.packed.buffer,
        store.packed.byteOffset,
        uploadBytes,
      );
      counters?.recordBufferUpload(uploadBytes);
    }

    this.ensureStorageBindGroup();
  }

  /**
   * GPU Compute path: binds an external GPU storage buffer directly without CPU upload.
   */
  public setExternalVehicleBuffer(buffer: GPUBuffer, count: number): void {
    if (this.vehicleBuffer !== buffer) {
      if (this.vehicleBuffer && this.ownsVehicleBuffer) {
        this.ctx.resources.destroyBuffer(this.vehicleBuffer);
      }
      this.vehicleBuffer = buffer;
      this.ownsVehicleBuffer = false;
      this.ctx.bindGroups.invalidate('vehicle-storage-bg');
      this.storageBg = null;
    }
    this.vehicleCount = count;
    this.ensureStorageBindGroup();
  }

  private ensureStorageBindGroup(): void {
    if (!this.vehicleBuffer || !this.pipeline || this.storageBg) return;
    this.storageBg = this.ctx.bindGroups.getOrCreate('vehicle-storage-bg', () =>
      this.ctx.device.createBindGroup({
        label: 'vehicle-storage-bg',
        layout: this.pipeline!.getBindGroupLayout(1),
        entries: [{ binding: 0, resource: { buffer: this.vehicleBuffer! } }],
      }),
    );
  }

  public render(
    pass: GPURenderPassEncoder,
    camera: Camera,
    counters: ICounterTracker,
    options: VehicleRenderOptions = {},
  ): void {
    if (
      this.disposed ||
      !this.pipeline ||
      !this.uniformBg ||
      !this.storageBg ||
      this.vehicleCount === 0
    ) {
      return;
    }

    const count = Math.min(this.vehicleCount, options.visibleCount ?? this.vehicleCount);
    if (count <= 0) return;

    camera.writeCameraUniforms(this.uniformData, 0);
    this.uniformData[20] = options.vehicleScale ?? 1.0;
    this.uniformData[21] = options.timeSeconds ?? 0;
    this.uniformData[22] = 0;
    this.uniformData[23] = 0;

    this.ctx.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformData);
    counters.recordBufferUpload(this.uniformData.byteLength);

    pass.setPipeline(this.pipeline);
    counters.recordPipelineSwitch();

    pass.setBindGroup(0, this.uniformBg);
    pass.setBindGroup(1, this.storageBg);
    counters.recordBindGroupSet();
    counters.recordBindGroupSet();

    pass.setVertexBuffer(0, this.mesh.vertexBuffer);
    pass.setIndexBuffer(this.mesh.indexBuffer, this.mesh.indexFormat);
    pass.drawIndexed(this.mesh.indexCount, count, 0, 0, 0);

    counters.recordDraw(
      this.mesh.triangleCount * count,
      count,
      this.mesh.vertexCount * count,
    );
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ctx.resources.destroyByOwner(this.owner);
    this.vehicleBuffer = null;
    this.ownsVehicleBuffer = false;
  }
}
