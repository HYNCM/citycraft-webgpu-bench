import type { IGpuResourceRegistry } from '../core/contracts.js';
import baselineComputeWgsl from './kernels/baseline-compute.wgsl?raw';

export {
  FRUSTUM_FLOATS,
  FRUSTUM_PLANE_COUNT,
  cullChunksCpu,
  extractFrustumPlanes,
  isAabb3DInFrustum,
  isAabbInFrustum,
  isSphereInFrustum,
} from './visibility/frustum.js';

export {
  GpuVehicleCompute,
  computeDispatchCount,
  type GpuVehicleComputeOptions,
  type WorkgroupSize,
} from './vehicles/gpu-vehicle-compute.js';

export {
  GpuInstanceCuller,
  type CullingMode,
  type GpuInstanceCullerOptions,
} from './culling/gpu-instance-culler.js';

export {
  GpuTransformUpdater,
  type GpuTransformUpdaterOptions,
} from './transform/gpu-transform-updater.js';

export interface BaselineComputeResult {
  passed: boolean;
  count: number;
  maxError: number;
  elapsedMs: number;
}

const BASELINE_OWNER = 'baseline-compute';

/**
 * Scenario 00 baseline compute verification:
 * Runs `out[i] = in[i] * 2.0 + 1.0` via `baseline-compute.wgsl` and verifies
 * all elements via async readback. Cleans up all GPU buffers via `registry`.
 */
export async function runBaselineComputeCheck(
  device: GPUDevice,
  registry: IGpuResourceRegistry,
  count = 256,
): Promise<BaselineComputeResult> {
  const startMs = performance.now();
  const safeCount = Math.max(1, count);
  const byteSize = safeCount * 4;

  const inputBuffer = device.createBuffer({
    label: 'baseline-compute:input',
    size: byteSize,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  registry.registerBuffer(inputBuffer, BASELINE_OWNER, 'input');

  const outputBuffer = device.createBuffer({
    label: 'baseline-compute:output',
    size: byteSize,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  registry.registerBuffer(outputBuffer, BASELINE_OWNER, 'output');

  const stagingBuffer = device.createBuffer({
    label: 'baseline-compute:staging',
    size: byteSize,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  registry.registerBuffer(stagingBuffer, BASELINE_OWNER, 'staging');

  try {
    const inputData = new Float32Array(safeCount);
    for (let i = 0; i < safeCount; i++) {
      inputData[i] = i;
    }
    device.queue.writeBuffer(inputBuffer, 0, inputData);

    const module = device.createShaderModule({
      label: 'baseline-compute-shader',
      code: baselineComputeWgsl,
    });
    const pipeline = device.createComputePipeline({
      label: 'baseline-compute-pipeline',
      layout: 'auto',
      compute: {
        module,
        entryPoint: 'main',
      },
    });
    const bindGroup = device.createBindGroup({
      label: 'baseline-compute-bg',
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: inputBuffer } },
        { binding: 1, resource: { buffer: outputBuffer } },
      ],
    });

    const encoder = device.createCommandEncoder({
      label: 'baseline-compute-encoder',
    });
    const pass = encoder.beginComputePass({ label: 'baseline-compute-pass' });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(safeCount / 64));
    pass.end();
    encoder.copyBufferToBuffer(outputBuffer, 0, stagingBuffer, 0, byteSize);
    device.queue.submit([encoder.finish()]);

    await stagingBuffer.mapAsync(GPUMapMode.READ);
    const result = new Float32Array(stagingBuffer.getMappedRange(0, byteSize));

    let maxError = 0;
    for (let i = 0; i < safeCount; i++) {
      const expected = i * 2 + 1;
      const err = Math.abs(result[i] - expected);
      if (err > maxError) maxError = err;
    }
    stagingBuffer.unmap();

    return {
      passed: maxError < 1e-5,
      count: safeCount,
      maxError,
      elapsedMs: performance.now() - startMs,
    };
  } finally {
    registry.destroyBuffer(inputBuffer);
    registry.destroyBuffer(outputBuffer);
    registry.destroyBuffer(stagingBuffer);
  }
}
