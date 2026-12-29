import type {
  ICounterTracker,
  IGpuResourceRegistry,
  IGpuTimer,
} from '../../core/contracts.js';
import {
  VEHICLE_BYTE_STRIDE,
  VEHICLE_FLOATS,
  type RoadNetworkData,
  type VehicleStore,
} from '../../data/schemas/types.js';
import vehicleIntegrateWgsl from '../kernels/vehicle-integrate.wgsl?raw';

export type WorkgroupSize = 64 | 128 | 256;

export function computeDispatchCount(
  itemCount: number,
  workgroupSize: WorkgroupSize,
): number {
  if (itemCount <= 0) return 0;
  return Math.ceil(itemCount / workgroupSize);
}

export interface GpuVehicleComputeOptions {
  workgroupSize?: WorkgroupSize;
  readbackIntervalFrames?: number;
  readbackSampleCount?: number;
}

interface ReadbackSlot {
  buffer: GPUBuffer;
  pendingCopy: boolean;
  inFlight: boolean;
}

const OWNER = 'gpu-vehicle-compute';
const READBACK_RING_SIZE = 4;

/**
 * Manages GPU-side vehicle integration via `vehicle-integrate.wgsl` and exposes
 * the 32-byte-stride vehicle storage buffer directly to the renderer.
 */
export class GpuVehicleCompute {
  readonly workgroupSize: WorkgroupSize;
  private readonly device: GPUDevice;
  private readonly registry: IGpuResourceRegistry;
  private readonly vehicleCount: number;
  private readonly readbackIntervalFrames: number;
  private readonly readbackSampleCount: number;
  private readonly readbackBytes: number;

  private readonly vehicleBuffer: GPUBuffer;
  private readonly roadStateBuffer: GPUBuffer;
  private readonly segmentBuffer: GPUBuffer;
  private readonly uniformBuffer: GPUBuffer;
  private readonly pipeline: GPUComputePipeline;
  private readonly bindGroup: GPUBindGroup;
  private readonly readbackRing: ReadbackSlot[] = [];

  private readonly simParamsBuf = new ArrayBuffer(16);
  private readonly simParamsF32 = new Float32Array(this.simParamsBuf);
  private readonly simParamsU32 = new Uint32Array(this.simParamsBuf);
  private readonly lastSample: Float32Array | null;
  private disposed = false;

  constructor(
    device: GPUDevice,
    registry: IGpuResourceRegistry,
    vehicles: VehicleStore,
    roadNetwork: RoadNetworkData,
    options: GpuVehicleComputeOptions = {},
  ) {
    this.device = device;
    this.registry = registry;
    this.workgroupSize = options.workgroupSize ?? 64;
    this.vehicleCount = vehicles.count;
    this.readbackIntervalFrames = Math.max(1, options.readbackIntervalFrames ?? 30);
    this.readbackSampleCount = Math.min(
      this.vehicleCount,
      Math.max(0, options.readbackSampleCount ?? 16),
    );
    this.readbackBytes = this.readbackSampleCount * VEHICLE_BYTE_STRIDE;
    this.lastSample =
      this.readbackSampleCount > 0
        ? new Float32Array(this.readbackSampleCount * VEHICLE_FLOATS)
        : null;

    const vehicleBytes = Math.max(1, this.vehicleCount) * VEHICLE_BYTE_STRIDE;
    this.vehicleBuffer = device.createBuffer({
      label: 'vehicle-compute:vehicles',
      size: vehicleBytes,
      usage:
        GPUBufferUsage.STORAGE |
        GPUBufferUsage.VERTEX |
        GPUBufferUsage.COPY_SRC |
        GPUBufferUsage.COPY_DST,
    });
    registry.registerBuffer(this.vehicleBuffer, OWNER, 'vehicles');
    if (this.vehicleCount > 0) {
      device.queue.writeBuffer(
        this.vehicleBuffer,
        0,
        vehicles.packed.buffer,
        vehicles.packed.byteOffset,
        this.vehicleCount * VEHICLE_BYTE_STRIDE,
      );
    }

    // VehicleRoadState: 16 bytes per vehicle (roadId u32, progress f32, targetSpeed f32, _pad u32)
    const roadStateBytes = Math.max(1, this.vehicleCount) * 16;
    this.roadStateBuffer = device.createBuffer({
      label: 'vehicle-compute:road-states',
      size: roadStateBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    registry.registerBuffer(this.roadStateBuffer, OWNER, 'road-states');
    if (this.vehicleCount > 0) {
      const stateBuf = new ArrayBuffer(roadStateBytes);
      const stateU32 = new Uint32Array(stateBuf);
      const stateF32 = new Float32Array(stateBuf);
      for (let i = 0; i < this.vehicleCount; i++) {
        const base = i * 4;
        stateU32[base] = vehicles.roadIds[i];
        stateF32[base + 1] = vehicles.progress[i];
        stateF32[base + 2] = Math.max(4, vehicles.speeds[i]);
        stateU32[base + 3] = 0;
      }
      device.queue.writeBuffer(this.roadStateBuffer, 0, stateBuf);
    }

    // RoadSegmentGpu: 32 bytes per segment
    const segCount = Math.max(1, roadNetwork.segments.length);
    const segBytes = segCount * 32;
    this.segmentBuffer = device.createBuffer({
      label: 'vehicle-compute:segments',
      size: segBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    registry.registerBuffer(this.segmentBuffer, OWNER, 'segments');
    {
      const segBuf = new ArrayBuffer(segBytes);
      const segF32 = new Float32Array(segBuf);
      const segU32 = new Uint32Array(segBuf);
      for (let i = 0; i < roadNetwork.segments.length; i++) {
        const s = roadNetwork.segments[i];
        const dx = s.end[0] - s.start[0];
        const dy = s.end[1] - s.start[1];
        const dz = s.end[2] - s.start[2];
        const len = Math.hypot(dx, dy, dz);
        const inv = len > 1e-6 ? 1 / len : 0;
        const base = i * 8;
        segF32[base] = s.start[0];
        segF32[base + 1] = s.start[1];
        segF32[base + 2] = s.start[2];
        segF32[base + 3] = len;
        segF32[base + 4] = dx * inv;
        segF32[base + 5] = dy * inv;
        segF32[base + 6] = dz * inv;
        segU32[base + 7] = (i + 1) % segCount;
      }
      device.queue.writeBuffer(this.segmentBuffer, 0, segBuf);
    }

    this.uniformBuffer = device.createBuffer({
      label: 'vehicle-compute:sim-params',
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    registry.registerBuffer(this.uniformBuffer, OWNER, 'sim-params');

    if (this.readbackBytes > 0) {
      for (let i = 0; i < READBACK_RING_SIZE; i++) {
        const rb = device.createBuffer({
          label: `vehicle-compute:readback-${i}`,
          size: this.readbackBytes,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        });
        registry.registerBuffer(rb, OWNER, `readback-${i}`);
        this.readbackRing.push({
          buffer: rb,
          pendingCopy: false,
          inFlight: false,
        });
      }
    }

    const module = device.createShaderModule({
      label: 'vehicle-integrate-shader',
      code: vehicleIntegrateWgsl,
    });
    this.pipeline = device.createComputePipeline({
      label: `vehicle-integrate-pipeline-${this.workgroupSize}`,
      layout: 'auto',
      compute: {
        module,
        entryPoint: 'main',
        constants: {
          WORKGROUP_SIZE: this.workgroupSize,
        },
      },
    });

    this.bindGroup = device.createBindGroup({
      label: 'vehicle-integrate-bg',
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: { buffer: this.vehicleBuffer } },
        { binding: 2, resource: { buffer: this.roadStateBuffer } },
        { binding: 3, resource: { buffer: this.segmentBuffer } },
      ],
    });
  }

  getVehicleBuffer(): GPUBuffer {
    return this.vehicleBuffer;
  }

  getVehicleCount(): number {
    return this.vehicleCount;
  }

  getLastReadbackSample(): Float32Array | null {
    return this.lastSample;
  }

  /**
   * Encodes the vehicle integration compute pass with zero per-frame allocations.
   */
  dispatch(
    encoder: GPUCommandEncoder,
    dt: number,
    timeSeconds: number,
    frameIndex: number,
    segmentCount: number,
    counters?: ICounterTracker,
    gpuTimer?: IGpuTimer,
  ): void {
    if (this.disposed || this.vehicleCount === 0) return;

    this.simParamsF32[0] = dt;
    this.simParamsU32[1] = this.vehicleCount;
    this.simParamsU32[2] = Math.max(1, segmentCount);
    this.simParamsF32[3] = timeSeconds;

    this.device.queue.writeBuffer(this.uniformBuffer, 0, this.simParamsBuf);
    counters?.recordBufferUpload(16);

    const timestampWrites = gpuTimer?.getPassTimestampWrites(
      'vehicle-integrate',
    ) as GPUComputePassTimestampWrites | undefined;
    const pass = encoder.beginComputePass(
      timestampWrites
        ? { label: 'vehicle-integrate', timestampWrites }
        : { label: 'vehicle-integrate' },
    );
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.dispatchWorkgroups(
      computeDispatchCount(this.vehicleCount, this.workgroupSize),
    );
    pass.end();
    counters?.recordComputeDispatch();

    if (
      this.readbackBytes > 0 &&
      frameIndex % this.readbackIntervalFrames === 0
    ) {
      for (let i = 0; i < this.readbackRing.length; i++) {
        const slot = this.readbackRing[i];
        if (!slot.inFlight && !slot.pendingCopy) {
          encoder.copyBufferToBuffer(
            this.vehicleBuffer,
            0,
            slot.buffer,
            0,
            this.readbackBytes,
          );
          slot.pendingCopy = true;
          break;
        }
      }
    }
  }

  /**
   * Triggers non-blocking async readback on any slot copied this frame.
   * Must be called after `device.queue.submit([encoder.finish()])`.
   */
  pollReadback(counters?: ICounterTracker): void {
    if (this.disposed || this.readbackBytes === 0 || !this.lastSample) return;

    for (let i = 0; i < this.readbackRing.length; i++) {
      const slot = this.readbackRing[i];
      if (!slot.pendingCopy || slot.inFlight) continue;
      slot.pendingCopy = false;
      slot.inFlight = true;

      slot.buffer
        .mapAsync(GPUMapMode.READ)
        .then(() => {
          if (!this.disposed && this.lastSample) {
            const mapped = new Float32Array(
              slot.buffer.getMappedRange(0, this.readbackBytes),
            );
            this.lastSample.set(mapped);
            counters?.recordReadback(this.readbackBytes);
          }
          slot.buffer.unmap();
          slot.inFlight = false;
        })
        .catch(() => {
          slot.inFlight = false;
        });
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.registry.destroyBuffer(this.vehicleBuffer);
    this.registry.destroyBuffer(this.roadStateBuffer);
    this.registry.destroyBuffer(this.segmentBuffer);
    this.registry.destroyBuffer(this.uniformBuffer);
    for (let i = 0; i < this.readbackRing.length; i++) {
      this.registry.destroyBuffer(this.readbackRing[i].buffer);
    }
    this.readbackRing.length = 0;
  }
}
