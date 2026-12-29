import type {
  ICounterTracker,
  IGpuResourceRegistry,
  IGpuTimer,
} from '../../core/contracts.js';
import transformUpdateWgsl from '../kernels/transform-update.wgsl?raw';
import {
  computeDispatchCount,
  type WorkgroupSize,
} from '../vehicles/gpu-vehicle-compute.js';

export interface GpuTransformUpdaterOptions {
  workgroupSize?: WorkgroupSize;
  rotationSpeed?: number;
  bobAmplitude?: number;
  bobFrequency?: number;
}

const OWNER = 'gpu-transform-updater';
const TRANSFORM_UNIFORM_BYTES = 32;

/**
 * Dispatches `transform-update.wgsl` to update 32-byte stride instance buffers on GPU.
 */
export class GpuTransformUpdater {
  readonly workgroupSize: WorkgroupSize;
  private readonly device: GPUDevice;
  private readonly registry: IGpuResourceRegistry;
  private readonly uniformBuffer: GPUBuffer;
  private readonly pipeline: GPUComputePipeline;

  private readonly rotationSpeed: number;
  private readonly bobAmplitude: number;
  private readonly bobFrequency: number;

  private boundInstanceBuffer: GPUBuffer | null = null;
  private bindGroup: GPUBindGroup | null = null;

  private readonly paramsBuf = new ArrayBuffer(TRANSFORM_UNIFORM_BYTES);
  private readonly paramsF32 = new Float32Array(this.paramsBuf);
  private readonly paramsU32 = new Uint32Array(this.paramsBuf);
  private disposed = false;

  constructor(
    device: GPUDevice,
    registry: IGpuResourceRegistry,
    options: GpuTransformUpdaterOptions = {},
  ) {
    this.device = device;
    this.registry = registry;
    this.workgroupSize = options.workgroupSize ?? 64;
    this.rotationSpeed = options.rotationSpeed ?? 0.5;
    this.bobAmplitude = options.bobAmplitude ?? 0.0;
    this.bobFrequency = options.bobFrequency ?? 2.0;

    this.uniformBuffer = device.createBuffer({
      label: 'transform-updater:params',
      size: TRANSFORM_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    registry.registerBuffer(this.uniformBuffer, OWNER, 'params');

    const module = device.createShaderModule({
      label: 'transform-update-shader',
      code: transformUpdateWgsl,
    });
    this.pipeline = device.createComputePipeline({
      label: `transform-update-pipeline-${this.workgroupSize}`,
      layout: 'auto',
      compute: {
        module,
        entryPoint: 'main',
        constants: {
          WORKGROUP_SIZE: this.workgroupSize,
        },
      },
    });
  }

  dispatch(
    encoder: GPUCommandEncoder,
    instanceBuffer: GPUBuffer,
    instanceCount: number,
    dt: number,
    timeSeconds: number,
    counters?: ICounterTracker,
    gpuTimer?: IGpuTimer,
  ): void {
    if (this.disposed || instanceCount <= 0) return;

    this.paramsF32[0] = dt;
    this.paramsF32[1] = timeSeconds;
    this.paramsU32[2] = instanceCount;
    this.paramsF32[3] = this.rotationSpeed;
    this.paramsF32[4] = this.bobAmplitude;
    this.paramsF32[5] = this.bobFrequency;
    this.paramsU32[6] = 0;
    this.paramsU32[7] = 0;

    this.device.queue.writeBuffer(this.uniformBuffer, 0, this.paramsBuf);
    counters?.recordBufferUpload(TRANSFORM_UNIFORM_BYTES);

    if (this.boundInstanceBuffer !== instanceBuffer || !this.bindGroup) {
      this.boundInstanceBuffer = instanceBuffer;
      this.bindGroup = this.device.createBindGroup({
        label: 'transform-update-bg',
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuffer } },
          { binding: 1, resource: { buffer: instanceBuffer } },
        ],
      });
    }

    const timestampWrites = gpuTimer?.getPassTimestampWrites(
      'transform-update',
    ) as GPUComputePassTimestampWrites | undefined;
    const pass = encoder.beginComputePass(
      timestampWrites
        ? { label: 'transform-update', timestampWrites }
        : { label: 'transform-update' },
    );
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.dispatchWorkgroups(
      computeDispatchCount(instanceCount, this.workgroupSize),
    );
    pass.end();
    counters?.recordComputeDispatch();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.bindGroup = null;
    this.boundInstanceBuffer = null;
    this.registry.destroyBuffer(this.uniformBuffer);
  }
}
