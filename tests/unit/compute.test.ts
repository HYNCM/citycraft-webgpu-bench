import { describe, expect, it, vi } from 'vitest';
import {
  FRUSTUM_FLOATS,
  GpuInstanceCuller,
  GpuTransformUpdater,
  GpuVehicleCompute,
  computeDispatchCount,
  cullChunksCpu,
  extractFrustumPlanes,
  isAabb3DInFrustum,
  isAabbInFrustum,
  isSphereInFrustum,
  runBaselineComputeCheck,
} from '../../compute/index.js';
import baselineComputeWgsl from '../../compute/kernels/baseline-compute.wgsl?raw';
import instanceCullWgsl from '../../compute/kernels/instance-cull.wgsl?raw';
import transformUpdateWgsl from '../../compute/kernels/transform-update.wgsl?raw';
import vehicleIntegrateWgsl from '../../compute/kernels/vehicle-integrate.wgsl?raw';
import type { IGpuResourceRegistry } from '../../core/contracts.js';
import {
  VEHICLE_FLOATS,
  type ChunkMetadata,
  type RoadNetworkData,
  type VehicleStore,
} from '../../data/schemas/types.js';

/**
 * Builds a column-major WebGPU perspective * lookAt matrix (NDC z in [0, 1])
 * with camera at (0, 0, 10) looking toward (0, 0, 0), up = (0, 1, 0).
 */
function makeTestViewProj(
  fovDeg = 60,
  aspect = 1,
  near = 1,
  far = 100,
): Float32Array {
  const f = 1 / Math.tan((fovDeg * Math.PI) / 360);
  const nf = 1 / (near - far);

  // Perspective (WebGPU z in [0, 1]) column-major
  const p = new Float32Array(16);
  p[0] = f / aspect;
  p[5] = f;
  p[10] = far * nf;
  p[11] = -1;
  p[14] = far * near * nf;

  // LookAt translation by (0, 0, -10)
  const v = new Float32Array(16);
  v[0] = 1;
  v[5] = 1;
  v[10] = 1;
  v[14] = -10;
  v[15] = 1;

  // out = p * v
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        p[0 * 4 + row] * v[col * 4 + 0] +
        p[1 * 4 + row] * v[col * 4 + 1] +
        p[2 * 4 + row] * v[col * 4 + 2] +
        p[3 * 4 + row] * v[col * 4 + 3];
    }
  }
  return out;
}

function createMockRegistry(): {
  registry: IGpuResourceRegistry;
  activeBuffers: Set<GPUBuffer>;
  destroyedBuffers: GPUBuffer[];
} {
  let nextId = 1;
  const activeBuffers = new Set<GPUBuffer>();
  const destroyedBuffers: GPUBuffer[] = [];

  const registry: IGpuResourceRegistry = {
    registerBuffer(buffer: GPUBuffer) {
      activeBuffers.add(buffer);
      return nextId++;
    },
    registerTexture() {
      return nextId++;
    },
    touch() {},
    unregister() {},
    destroyBuffer(buffer: GPUBuffer) {
      if (activeBuffers.delete(buffer)) {
        destroyedBuffers.push(buffer);
        buffer.destroy();
      }
    },
    destroyTexture() {},
    destroyByOwner() {
      return 0;
    },
    getMemorySnapshot() {
      return {
        estimatedGpuBytes: 0,
        gpuBufferBytes: 0,
        gpuTextureBytes: 0,
        cpuTypedArrayBytes: 0,
        jsHeapUsedBytes: null,
        activeBufferCount: activeBuffers.size,
        activeTextureCount: 0,
        resourcesCreated: nextId - 1,
        resourcesDestroyed: destroyedBuffers.length,
        budgetLevel: 'ok',
      };
    },
    listRecords() {
      return [];
    },
    disposeAll() {
      for (const b of activeBuffers) {
        destroyedBuffers.push(b);
        b.destroy();
      }
      activeBuffers.clear();
    },
  };

  return { registry, activeBuffers, destroyedBuffers };
}

function createMockGpuDevice(baselineCount = 256) {
  // Ensure GPUBufferUsage & GPUMapMode exist in Node test env
  if (typeof globalThis.GPUBufferUsage === 'undefined') {
    (globalThis as unknown as Record<string, unknown>).GPUBufferUsage = {
      MAP_READ: 0x0001,
      MAP_WRITE: 0x0002,
      COPY_SRC: 0x0004,
      COPY_DST: 0x0008,
      INDEX: 0x0010,
      VERTEX: 0x0020,
      UNIFORM: 0x0040,
      STORAGE: 0x0080,
      INDIRECT: 0x0100,
      QUERY_RESOLVE: 0x0200,
    };
  }
  if (typeof globalThis.GPUMapMode === 'undefined') {
    (globalThis as unknown as Record<string, unknown>).GPUMapMode = {
      READ: 0x0001,
      WRITE: 0x0002,
    };
  }

  const expectedOut = new Float32Array(baselineCount);
  for (let i = 0; i < baselineCount; i++) {
    expectedOut[i] = i * 2 + 1;
  }

  const writeBufferCalls: Array<{ buffer: GPUBuffer; data: ArrayBufferLike }> =
    [];
  const dispatchCalls: number[] = [];

  const createMockBuffer = (desc: GPUBufferDescriptor): GPUBuffer => {
    const backing = new ArrayBuffer(desc.size);
    if (desc.label === 'baseline-compute:staging') {
      new Float32Array(backing).set(
        expectedOut.subarray(0, desc.size / 4),
      );
    }
    return {
      label: desc.label ?? '',
      size: desc.size,
      usage: desc.usage,
      mapState: 'unmapped',
      mapAsync: vi.fn().mockResolvedValue(undefined),
      getMappedRange: vi.fn((offset = 0, size = desc.size) =>
        backing.slice(offset, offset + size),
      ),
      unmap: vi.fn(),
      destroy: vi.fn(),
    } as unknown as GPUBuffer;
  };

  const device = {
    createBuffer: vi.fn((desc: GPUBufferDescriptor) => createMockBuffer(desc)),
    createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
    createComputePipeline: vi.fn(
      () =>
        ({
          getBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        }) as unknown as GPUComputePipeline,
    ),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    createCommandEncoder: vi.fn(() => ({
      beginComputePass: vi.fn(() => ({
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        dispatchWorkgroups: vi.fn((x: number) => {
          dispatchCalls.push(x);
        }),
        end: vi.fn(),
      })),
      copyBufferToBuffer: vi.fn(),
      finish: vi.fn(() => ({}) as GPUCommandBuffer),
    })),
    queue: {
      writeBuffer: vi.fn((buffer: GPUBuffer, _offset: number, data: ArrayBufferView | ArrayBuffer) => {
        const ab = data instanceof ArrayBuffer ? data : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        writeBufferCalls.push({ buffer, data: ab });
      }),
      submit: vi.fn(),
    },
  } as unknown as GPUDevice;

  return { device, writeBufferCalls, dispatchCalls };
}

describe('compute/visibility/frustum', () => {
  it('extracts 6 normalized frustum planes from column-major viewProj', () => {
    const vp = makeTestViewProj(60, 1, 1, 100);
    const planes = extractFrustumPlanes(vp);
    expect(planes.length).toBe(FRUSTUM_FLOATS);

    for (let i = 0; i < FRUSTUM_FLOATS; i += 4) {
      const len = Math.hypot(planes[i], planes[i + 1], planes[i + 2]);
      expect(len).toBeCloseTo(1, 5);
    }
  });

  it('accurately culls spheres and AABBs against all 6 planes', () => {
    const vp = makeTestViewProj(60, 1, 1, 100);
    const planes = extractFrustumPlanes(vp);

    // Center of frustum (z = 0, distance 10 from camera at z = 10)
    expect(isSphereInFrustum(planes, 0, 0, 0, 1)).toBe(true);
    expect(isAabbInFrustum(planes, -1, -1, -1, 1, 1, 1)).toBe(true);

    // In front of near plane (z = 9.5 -> 0.5m from camera, near = 1m)
    expect(isSphereInFrustum(planes, 0, 0, 9.5, 0.1)).toBe(false);
    expect(isAabbInFrustum(planes, -0.1, -0.1, 9.4, 0.1, 0.1, 9.6)).toBe(false);

    // Beyond far plane (z = -95 -> 105m from camera, far = 100m)
    expect(isSphereInFrustum(planes, 0, 0, -95, 1)).toBe(false);
    expect(isAabbInFrustum(planes, -1, -1, -96, 1, 1, -94)).toBe(false);

    // Far outside left/right/top/bottom at z = 0 (half-width at d=10, fov=60 is ~5.77)
    expect(isSphereInFrustum(planes, 10, 0, 0, 0.5)).toBe(false);
    expect(isSphereInFrustum(planes, -10, 0, 0, 0.5)).toBe(false);
    expect(isSphereInFrustum(planes, 0, 10, 0, 0.5)).toBe(false);
    expect(isSphereInFrustum(planes, 0, -10, 0, 0.5)).toBe(false);

    // Partially intersecting frustum edge -> visible
    expect(
      isAabb3DInFrustum(planes, {
        min: [4, -1, -1],
        max: [20, 1, 1],
      }),
    ).toBe(true);
  });

  it('cullChunksCpu populates output array without reallocating', () => {
    const vp = makeTestViewProj(60, 1, 1, 100);
    const planes = extractFrustumPlanes(vp);
    const chunks: ChunkMetadata[] = [
      {
        id: 10,
        gridX: 0,
        gridZ: 0,
        bounds: { min: [-2, -2, -2], max: [2, 2, 2] },
        center: [0, 0, 0],
        buildingStart: 0,
        buildingCount: 1,
        treeStart: 0,
        treeCount: 0,
        roadSegmentIds: [],
        dirty: false,
      },
      {
        id: 20,
        gridX: 1,
        gridZ: 0,
        bounds: { min: [50, -2, -2], max: [60, 2, 2] },
        center: [55, 0, 0],
        buildingStart: 1,
        buildingCount: 1,
        treeStart: 0,
        treeCount: 0,
        roadSegmentIds: [],
        dirty: false,
      },
    ];

    const outIds: number[] = [999];
    const visibleCount = cullChunksCpu(planes, chunks, outIds);
    expect(visibleCount).toBe(1);
    expect(outIds).toEqual([10]);
  });
});

describe('WGSL ?raw shaders and workgroup dispatch math', () => {
  it('loads all 4 standalone WGSL kernels with valid entry points', () => {
    expect(baselineComputeWgsl).toContain('@compute');
    expect(baselineComputeWgsl).toContain('fn main(');
    expect(baselineComputeWgsl).toContain('* 2.0 + 1.0');

    expect(vehicleIntegrateWgsl).toContain('@compute');
    expect(vehicleIntegrateWgsl).toContain('override WORKGROUP_SIZE: u32 = 64u;');
    expect(vehicleIntegrateWgsl).toContain('struct VehiclePacked');
    expect(vehicleIntegrateWgsl).toContain('fn main(');

    expect(instanceCullWgsl).toContain('@compute');
    expect(instanceCullWgsl).toContain('override WORKGROUP_SIZE: u32 = 64u;');
    expect(instanceCullWgsl).toContain('struct IndirectDrawArgs');
    expect(instanceCullWgsl).toContain('atomicAdd(&indirectArgs.instanceCount, 1u)');
    expect(instanceCullWgsl).toContain('fn main(');

    expect(transformUpdateWgsl).toContain('@compute');
    expect(transformUpdateWgsl).toContain('override WORKGROUP_SIZE: u32 = 64u;');
    expect(transformUpdateWgsl).toContain('struct InstancePacked');
    expect(transformUpdateWgsl).toContain('fn main(');
  });

  it('computes workgroup dispatch counts accurately for 64, 128, 256', () => {
    expect(computeDispatchCount(0, 64)).toBe(0);
    expect(computeDispatchCount(1, 64)).toBe(1);
    expect(computeDispatchCount(64, 64)).toBe(1);
    expect(computeDispatchCount(65, 64)).toBe(2);
    expect(computeDispatchCount(5000, 64)).toBe(79);
    expect(computeDispatchCount(5000, 128)).toBe(40);
    expect(computeDispatchCount(5000, 256)).toBe(20);
  });
});

describe('GPU compute controllers (mocked WebGPU)', () => {
  it('runBaselineComputeCheck verifies out[i] = in[i] * 2 + 1 and cleans up buffers', async () => {
    const { device, dispatchCalls } = createMockGpuDevice(128);
    const { registry, activeBuffers, destroyedBuffers } = createMockRegistry();

    const res = await runBaselineComputeCheck(device, registry, 128);
    expect(res.passed).toBe(true);
    expect(res.count).toBe(128);
    expect(res.maxError).toBe(0);
    expect(dispatchCalls).toEqual([2]);
    expect(activeBuffers.size).toBe(0);
    expect(destroyedBuffers.length).toBe(3);
  });

  it('GpuVehicleCompute dispatches with configured workgroupSize and cleans up on dispose', () => {
    const { device, dispatchCalls } = createMockGpuDevice();
    const { registry, activeBuffers } = createMockRegistry();

    const count = 300;
    const vehicles: VehicleStore = {
      positions: new Float32Array(count * 3),
      velocities: new Float32Array(count * 3),
      roadIds: new Uint32Array(count),
      progress: new Float32Array(count),
      speeds: new Float32Array(count).fill(10),
      headings: new Float32Array(count),
      packed: new Float32Array(count * VEHICLE_FLOATS),
      count,
      capacity: count,
    };
    const roadNetwork: RoadNetworkData = {
      segments: [
        {
          id: 0,
          start: [0, 0, 0],
          end: [100, 0, 0],
          width: 8,
          lanes: 2,
          roadClass: 'arterial',
          chunkId: 0,
          startNodeId: 0,
          endNodeId: 1,
        },
      ],
      intersections: [],
      segmentCount: 1,
      intersectionCount: 0,
      chunkSizeMeters: 256,
    };

    const compute = new GpuVehicleCompute(
      device,
      registry,
      vehicles,
      roadNetwork,
      { workgroupSize: 128, readbackSampleCount: 8 },
    );
    expect(compute.getVehicleCount()).toBe(300);
    expect(compute.getVehicleBuffer()).toBeDefined();
    expect(activeBuffers.size).toBe(8); // vehicle, roadState, segment, uniform + 4 readback ring

    const encoder = device.createCommandEncoder();
    compute.dispatch(encoder, 1 / 60, 1.0, 0, 1);
    expect(dispatchCalls).toEqual([3]); // ceil(300 / 128) = 3

    compute.dispose();
    expect(activeBuffers.size).toBe(0);
  });

  it('GpuInstanceCuller resets indirect args and skips off/cpu-chunk modes', () => {
    const { device, writeBufferCalls, dispatchCalls } = createMockGpuDevice();
    const { registry, activeBuffers } = createMockRegistry();

    const culler = new GpuInstanceCuller(device, registry, {
      maxInstances: 1000,
      workgroupSize: 256,
    });
    const vp = makeTestViewProj();
    const encoder = device.createCommandEncoder();
    const dummyInstanceBuf = device.createBuffer({
      size: 1000 * 32,
      usage: GPUBufferUsage.STORAGE,
    });

    culler.cullGpu(encoder, dummyInstanceBuf, 500, vp, 0, 0, 10, 0, 'off', 36);
    expect(dispatchCalls.length).toBe(0);

    culler.cullGpu(
      encoder,
      dummyInstanceBuf,
      500,
      vp,
      0,
      0,
      10,
      500,
      'gpu-compact-indirect',
      36,
      0,
      0,
      0,
    );
    expect(dispatchCalls).toEqual([2]); // ceil(500 / 256) = 2
    const resetCall = writeBufferCalls.find(
      (c) => c.buffer === culler.getIndirectArgsBuffer(),
    );
    expect(resetCall).toBeDefined();
    const resetU32 = new Uint32Array(resetCall!.data);
    expect(Array.from(resetU32)).toEqual([36, 0, 0, 0, 0]);

    culler.dispose();
    expect(activeBuffers.size).toBe(0);
  });

  it('GpuTransformUpdater dispatches compute and cleans up on dispose', () => {
    const { device, dispatchCalls } = createMockGpuDevice();
    const { registry, activeBuffers } = createMockRegistry();

    const updater = new GpuTransformUpdater(device, registry, {
      workgroupSize: 64,
    });
    const encoder = device.createCommandEncoder();
    const dummyInstanceBuf = device.createBuffer({
      size: 200 * 32,
      usage: GPUBufferUsage.STORAGE,
    });

    updater.dispatch(encoder, dummyInstanceBuf, 200, 1 / 60, 2.5);
    expect(dispatchCalls).toEqual([4]); // ceil(200 / 64) = 4

    updater.dispose();
    expect(activeBuffers.size).toBe(0);
  });
});
