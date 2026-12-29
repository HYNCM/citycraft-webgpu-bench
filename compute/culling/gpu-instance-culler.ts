import type {
  ICounterTracker,
  IGpuResourceRegistry,
  IGpuTimer,
} from '../../core/contracts.js';
import type { ChunkMetadata } from '../../data/schemas/types.js';
import instanceCullWgsl from '../kernels/instance-cull.wgsl?raw';
import {
  computeDispatchCount,
  type WorkgroupSize,
} from '../vehicles/gpu-vehicle-compute.js';
import {
  FRUSTUM_FLOATS,
  cullChunksCpu,
  extractFrustumPlanes,
} from '../visibility/frustum.js';

export type CullingMode =
  | 'off'
  | 'cpu-chunk'
  | 'gpu-visibility'
  | 'gpu-compact-indirect';

export interface GpuInstanceCullerOptions {
  maxInstances: number;
  workgroupSize?: WorkgroupSize;
  baseRadius?: number;
}

const OWNER = 'gpu-instance-culler';
// CullUniforms: 6 vec4 planes (96B) + cameraPos vec4 (16B) + 4 u32/f32 (16B) = 128 bytes
const CULL_UNIFORM_BYTES = 128;

/**
 * Supports `off`, `cpu-chunk`, `gpu-visibility`, and `gpu-compact-indirect` culling modes.
 * Preallocates all uniform and indirect-reset TypedArrays for zero per-frame allocations.
 */
export class GpuInstanceCuller {
  readonly maxInstances: number;
  readonly workgroupSize: WorkgroupSize;
  private readonly device: GPUDevice;
  private readonly registry: IGpuResourceRegistry;
  private readonly baseRadius: number;

  private readonly uniformBuffer: GPUBuffer;
  private readonly visibilityBuffer: GPUBuffer;
  private readonly visibleIndicesBuffer: GPUBuffer;
  private readonly indirectArgsBuffer: GPUBuffer;
  private readonly pipeline: GPUComputePipeline;

  private boundInstanceBuffer: GPUBuffer | null = null;
  private bindGroup: GPUBindGroup | null = null;

  // Preallocated scratch buffers (zero per-frame allocations)
  private readonly planesScratch = new Float32Array(FRUSTUM_FLOATS);
  private readonly uniformBuf = new ArrayBuffer(CULL_UNIFORM_BYTES);
  private readonly uniformF32 = new Float32Array(this.uniformBuf);
  private readonly uniformU32 = new Uint32Array(this.uniformBuf);
  private readonly indirectResetArgs = new Uint32Array(5);
  private readonly visibleChunkIds: number[] = [];
  private disposed = false;

  constructor(
    device: GPUDevice,
    registry: IGpuResourceRegistry,
    options: GpuInstanceCullerOptions,
  ) {
    this.device = device;
    this.registry = registry;
    this.maxInstances = Math.max(1, options.maxInstances);
    this.workgroupSize = options.workgroupSize ?? 64;
    this.baseRadius = options.baseRadius ?? 10;

    this.uniformBuffer = device.createBuffer({
      label: 'instance-culler:uniforms',
      size: CULL_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    registry.registerBuffer(this.uniformBuffer, OWNER, 'uniforms');

    const flagsBytes = this.maxInstances * 4;
    this.visibilityBuffer = device.createBuffer({
      label: 'instance-culler:visibility-flags',
      size: flagsBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    registry.registerBuffer(this.visibilityBuffer, OWNER, 'visibility-flags');

    this.visibleIndicesBuffer = device.createBuffer({
      label: 'instance-culler:visible-indices',
      size: flagsBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    registry.registerBuffer(
      this.visibleIndicesBuffer,
      OWNER,
      'visible-indices',
    );

    // drawIndexedIndirect 5-u32 args: [indexCount, instanceCount, firstIndex, baseVertex, firstInstance]
    this.indirectArgsBuffer = device.createBuffer({
      label: 'instance-culler:indirect-args',
      size: 20,
      usage:
        GPUBufferUsage.INDIRECT |
        GPUBufferUsage.STORAGE |
        GPUBufferUsage.COPY_DST |
        GPUBufferUsage.COPY_SRC,
    });
    registry.registerBuffer(this.indirectArgsBuffer, OWNER, 'indirect-args');

    const module = device.createShaderModule({
      label: 'instance-cull-shader',
      code: instanceCullWgsl,
    });
    this.pipeline = device.createComputePipeline({
      label: `instance-cull-pipeline-${this.workgroupSize}`,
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

  getVisibilityBuffer(): GPUBuffer {
    return this.visibilityBuffer;
  }

  getVisibleIndicesBuffer(): GPUBuffer {
    return this.visibleIndicesBuffer;
  }

  getIndirectArgsBuffer(): GPUBuffer {
    return this.indirectArgsBuffer;
  }

  getVisibleChunkIds(): readonly number[] {
    return this.visibleChunkIds;
  }

  /**
   * Executes CPU chunk culling baseline into an internal preallocated array.
   */
  cullChunksOnCpu(
    viewProj: Float32Array,
    chunks: readonly ChunkMetadata[],
  ): readonly number[] {
    extractFrustumPlanes(viewProj, this.planesScratch);
    cullChunksCpu(this.planesScratch, chunks, this.visibleChunkIds);
    return this.visibleChunkIds;
  }

  /**
   * Dispatches GPU visibility / compaction culling for `instanceBuffer`.
   */
  cullGpu(
    encoder: GPUCommandEncoder,
    instanceBuffer: GPUBuffer,
    instanceCount: number,
    viewProj: Float32Array,
    cameraX: number,
    cameraY: number,
    cameraZ: number,
    maxDistance: number,
    mode: CullingMode,
    indexCount: number,
    firstIndex = 0,
    baseVertex = 0,
    firstInstance = 0,
    counters?: ICounterTracker,
    gpuTimer?: IGpuTimer,
  ): void {
    if (
      this.disposed ||
      mode === 'off' ||
      mode === 'cpu-chunk' ||
      instanceCount <= 0
    ) {
      return;
    }

    const clampedCount = Math.min(instanceCount, this.maxInstances);
    const compactEnabled = mode === 'gpu-compact-indirect' ? 1 : 0;

    if (compactEnabled === 1) {
      this.indirectResetArgs[0] = indexCount;
      this.indirectResetArgs[1] = 0; // instanceCount atomically incremented on GPU
      this.indirectResetArgs[2] = firstIndex;
      this.indirectResetArgs[3] = baseVertex;
      this.indirectResetArgs[4] = firstInstance;
      this.device.queue.writeBuffer(
        this.indirectArgsBuffer,
        0,
        this.indirectResetArgs,
      );
      counters?.recordBufferUpload(20);
    }

    extractFrustumPlanes(viewProj, this.planesScratch);
    this.uniformF32.set(this.planesScratch, 0);
    this.uniformF32[24] = cameraX;
    this.uniformF32[25] = cameraY;
    this.uniformF32[26] = cameraZ;
    this.uniformF32[27] = maxDistance;
    this.uniformU32[28] = clampedCount;
    this.uniformF32[29] = this.baseRadius;
    this.uniformU32[30] = compactEnabled;
    this.uniformU32[31] = 0;

    this.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformBuf);
    counters?.recordBufferUpload(CULL_UNIFORM_BYTES);

    if (this.boundInstanceBuffer !== instanceBuffer || !this.bindGroup) {
      this.boundInstanceBuffer = instanceBuffer;
      this.bindGroup = this.device.createBindGroup({
        label: 'instance-cull-bg',
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuffer } },
          { binding: 1, resource: { buffer: instanceBuffer } },
          { binding: 2, resource: { buffer: this.visibilityBuffer } },
          { binding: 3, resource: { buffer: this.visibleIndicesBuffer } },
          { binding: 4, resource: { buffer: this.indirectArgsBuffer } },
        ],
      });
    }

    const timestampWrites = gpuTimer?.getPassTimestampWrites(
      'instance-cull',
    ) as GPUComputePassTimestampWrites | undefined;
    const pass = encoder.beginComputePass(
      timestampWrites
        ? { label: 'instance-cull', timestampWrites }
        : { label: 'instance-cull' },
    );
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.dispatchWorkgroups(
      computeDispatchCount(clampedCount, this.workgroupSize),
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
    this.registry.destroyBuffer(this.visibilityBuffer);
    this.registry.destroyBuffer(this.visibleIndicesBuffer);
    this.registry.destroyBuffer(this.indirectArgsBuffer);
  }
}
