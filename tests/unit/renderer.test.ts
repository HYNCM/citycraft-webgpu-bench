import { describe, expect, it } from 'vitest';
import type { IGpuResourceRegistry } from '../../core/contracts.js';
import {
  INSTANCE_FLOATS,
  PEDESTRIAN_FLOATS,
  VEHICLE_FLOATS,
  type ChunkMetadata,
  type CityLayoutData,
  type MemorySnapshot,
} from '../../data/schemas/types.js';
import {
  Camera,
  CameraTrajectory,
  ChunkManager,
  INTEGRATED_CITY_LOOP_DURATION_SEC,
  type Scenario07Route,
  basicInstancedWgsl,
  buildingPbrWgsl,
  createCameraPose,
  pedestrianCrowdWgsl,
  roadWgsl,
  terrainWgsl,
  triangleWgsl,
  vegetationCutoutWgsl,
  vehicleWgsl,
} from '../../renderer/index.js';

function transformPoint(m: Float32Array, x: number, y: number, z: number): [number, number, number] {
  const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
  const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
  const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
  const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
  return [cx / cw, cy / cw, cz / cw];
}

function createMockCity(cols = 20, rows = 20, chunkSize = 256): CityLayoutData {
  const chunks: ChunkMetadata[] = [];
  const totalChunks = cols * rows;
  const buildingsPerChunk = 10;
  const treesPerChunk = 20;

  const totalBuildings = totalChunks * buildingsPerChunk;
  const totalTrees = totalChunks * treesPerChunk;

  const buildingPacked = new Float32Array(totalBuildings * INSTANCE_FLOATS);
  const treePacked = new Float32Array(totalTrees * INSTANCE_FLOATS);

  for (let gz = 0; gz < rows; gz++) {
    for (let gx = 0; gx < cols; gx++) {
      const id = gz * cols + gx;
      const minX = gx * chunkSize;
      const minZ = gz * chunkSize;
      const maxX = minX + chunkSize;
      const maxZ = minZ + chunkSize;
      chunks.push({
        id,
        gridX: gx,
        gridZ: gz,
        bounds: { min: [minX, 0, minZ], max: [maxX, 50, maxZ] },
        center: [minX + chunkSize * 0.5, 0, minZ + chunkSize * 0.5],
        buildingStart: id * buildingsPerChunk,
        buildingCount: buildingsPerChunk,
        treeStart: id * treesPerChunk,
        treeCount: treesPerChunk,
        roadSegmentIds: [id],
        dirty: true,
      });
    }
  }

  return {
    seed: 1337,
    worldSizeMeters: cols * chunkSize,
    chunkSizeMeters: chunkSize,
    gridCols: cols,
    gridRows: rows,
    chunks,
    buildings: {
      positions: new Float32Array(totalBuildings * 3),
      rotations: new Float32Array(totalBuildings),
      scales: new Float32Array(totalBuildings),
      colors: new Uint32Array(totalBuildings),
      typeIds: new Uint16Array(totalBuildings),
      flags: new Uint32Array(totalBuildings),
      chunkIds: new Uint16Array(totalBuildings),
      packed: buildingPacked,
      count: totalBuildings,
      capacity: totalBuildings,
    },
    trees: {
      positions: new Float32Array(totalTrees * 3),
      rotations: new Float32Array(totalTrees),
      scales: new Float32Array(totalTrees),
      colors: new Uint32Array(totalTrees),
      typeIds: new Uint16Array(totalTrees),
      flags: new Uint32Array(totalTrees),
      chunkIds: new Uint16Array(totalTrees),
      packed: treePacked,
      count: totalTrees,
      capacity: totalTrees,
    },
    roadNetwork: {
      segments: [],
      intersections: [],
      segmentCount: 0,
      intersectionCount: 0,
      chunkSizeMeters: chunkSize,
    },
    vehicles: {
      positions: new Float32Array(VEHICLE_FLOATS),
      velocities: new Float32Array(3),
      roadIds: new Uint32Array(1),
      progress: new Float32Array(1),
      speeds: new Float32Array(1),
      headings: new Float32Array(1),
      packed: new Float32Array(VEHICLE_FLOATS),
      count: 0,
      capacity: 1,
    },
    pedestrians: {
      positions: new Float32Array(PEDESTRIAN_FLOATS),
      velocities: new Float32Array(3),
      headings: new Float32Array(1),
      phases: new Float32Array(1),
      states: new Uint8Array(1),
      colors: new Uint32Array(1),
      packed: new Float32Array(PEDESTRIAN_FLOATS),
      count: 0,
      capacity: 1,
    },
  };
}

function createMockGpuAndRegistry() {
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
  const destroyedOwners: string[] = [];
  const activeByOwner = new Map<string, number>();

  const device = {
    createBuffer: (desc: GPUBufferDescriptor) =>
      ({
        size: desc.size,
        usage: desc.usage,
        label: desc.label ?? '',
        destroy: () => {},
      }) as unknown as GPUBuffer,
    queue: {
      writeBuffer: () => {},
    },
  } as unknown as GPUDevice;

  const resources: IGpuResourceRegistry = {
    registerBuffer(_buffer, owner) {
      activeByOwner.set(owner, (activeByOwner.get(owner) ?? 0) + 1);
      return activeByOwner.size;
    },
    registerTexture(_tex, owner) {
      activeByOwner.set(owner, (activeByOwner.get(owner) ?? 0) + 1);
      return activeByOwner.size;
    },
    touch() {},
    unregister() {},
    destroyBuffer() {},
    destroyTexture() {},
    destroyByOwner(owner: string) {
      destroyedOwners.push(owner);
      const count = activeByOwner.get(owner) ?? 0;
      activeByOwner.delete(owner);
      return count;
    },
    getMemorySnapshot(): MemorySnapshot {
      return {
        estimatedGpuBytes: 0,
        gpuBufferBytes: 0,
        gpuTextureBytes: 0,
        cpuTypedArrayBytes: 0,
        jsHeapUsedBytes: null,
        activeBufferCount: 0,
        activeTextureCount: 0,
        resourcesCreated: 0,
        resourcesDestroyed: 0,
        budgetLevel: 'ok',
      };
    },
    listRecords() {
      return [];
    },
    disposeAll() {
      activeByOwner.clear();
    },
  };

  return { device, resources, destroyedOwners, activeByOwner };
}

describe('Camera matrix math', () => {
  it('projects near/far planes into WebGPU [0, 1] NDC depth and centers target', () => {
    const cam = new Camera({
      fovYRadians: Math.PI / 2,
      aspect: 1,
      near: 1,
      far: 100,
      position: [0, 0, 10],
      target: [0, 0, 0],
    });

    const nearNdc = transformPoint(cam.viewProjMatrix, 0, 0, 9);
    expect(nearNdc[0]).toBeCloseTo(0, 5);
    expect(nearNdc[1]).toBeCloseTo(0, 5);
    expect(nearNdc[2]).toBeCloseTo(0, 5);

    const farNdc = transformPoint(cam.viewProjMatrix, 0, 0, -90);
    expect(farNdc[0]).toBeCloseTo(0, 5);
    expect(farNdc[1]).toBeCloseTo(0, 5);
    expect(farNdc[2]).toBeCloseTo(1, 5);

    const targetNdc = transformPoint(cam.viewProjMatrix, 0, 0, 0);
    expect(targetNdc[0]).toBeCloseTo(0, 5);
    expect(targetNdc[1]).toBeCloseTo(0, 5);
    expect(targetNdc[2]).toBeGreaterThan(0);
    expect(targetNdc[2]).toBeLessThan(1);
  });

  it('reuses internal Float32Array(16) buffers without reallocation', () => {
    const cam = new Camera();
    const vpRef = cam.viewProjMatrix;
    const vRef = cam.viewMatrix;
    const pRef = cam.projMatrix;

    cam.setLookAt(100, 200, 300, 0, 0, 0);
    cam.setAspect(1920, 1080);

    expect(cam.viewProjMatrix).toBe(vpRef);
    expect(cam.viewMatrix).toBe(vRef);
    expect(cam.projMatrix).toBe(pRef);
  });
});

describe('CameraTrajectory deterministic evaluation', () => {
  it('evaluates all 6 Scenario 07 routes deterministically with finite poses', () => {
    const routes: Scenario07Route[] = [
      'overview',
      'arterial-fly',
      'fast-sweep',
      'boundary-bounce',
      'zoom-cycle',
      'revisit-loop',
    ];
    const poseA = createCameraPose();
    const poseB = createCameraPose();

    for (const route of routes) {
      const traj = new CameraTrajectory({ mode: route, worldSizeMeters: 5000 });
      traj.evaluate(12.5, poseA);
      traj.evaluate(12.5, poseB);

      expect(Array.from(poseA.position)).toEqual(Array.from(poseB.position));
      expect(Array.from(poseA.target)).toEqual(Array.from(poseB.target));
      for (let i = 0; i < 3; i++) {
        expect(Number.isFinite(poseA.position[i])).toBe(true);
        expect(Number.isFinite(poseA.target[i])).toBe(true);
      }
    }
  });

  it('evaluates exact 330s Scenario 08 integrated city loop segments and wraps seamlessly', () => {
    const traj = new CameraTrajectory({ mode: 'integrated-city-loop', worldSizeMeters: 5000 });
    expect(INTEGRATED_CITY_LOOP_DURATION_SEC).toBe(330);

    expect(traj.getIntegratedSegment(0)).toBe('high-overview');
    expect(traj.getIntegratedSegment(29.9)).toBe('high-overview');
    expect(traj.getIntegratedSegment(30)).toBe('low-flythrough');
    expect(traj.getIntegratedSegment(90)).toBe('commercial-street');
    expect(traj.getIntegratedSegment(150)).toBe('park');
    expect(traj.getIntegratedSegment(210)).toBe('intersection');
    expect(traj.getIntegratedSegment(270)).toBe('fast-cross-zone');
    expect(traj.getIntegratedSegment(330)).toBe('high-overview');

    const p0 = createCameraPose();
    const p330 = createCameraPose();
    traj.evaluate(0, p0);
    traj.evaluate(330, p330);
    for (let i = 0; i < 3; i++) {
      expect(p330.position[i]).toBeCloseTo(p0.position[i], 4);
      expect(p330.target[i]).toBeCloseTo(p0.target[i], 4);
    }
  });
});

describe('ChunkManager load/evict residency', () => {
  it('loads chunks within view radius, avoids duplicate loads, and evicts LRU while preserving logical data', () => {
    const city = createMockCity(20, 20, 256);
    const { device, resources, destroyedOwners } = createMockGpuAndRegistry();
    const manager = new ChunkManager({
      chunkSizeMeters: 256,
      gridCols: 20,
      gridRows: 20,
      viewRadiusMeters: 400,
      maxResidentChunks: 10,
    });

    // Frame 1 at (640, 640)
    manager.updateResidency(640, 640, 1, city, device, resources);
    const stats1 = manager.getStats();
    expect(stats1.totalChunks).toBe(400);
    expect(stats1.chunkLoads).toBeGreaterThan(0);
    expect(stats1.residentChunks).toBeLessThanOrEqual(10);
    expect(stats1.duplicateLoads).toBe(0);

    const loadsAfterFirst = stats1.chunkLoads;
    // Frame 2 at same position -> no extra loads, 0 duplicate loads
    manager.updateResidency(640, 640, 2, city, device, resources);
    const stats2 = manager.getStats();
    expect(stats2.chunkLoads).toBe(loadsAfterFirst);
    expect(stats2.duplicateLoads).toBe(0);

    // Frame 3 far away at (4200, 4200) -> triggers LRU eviction of distant chunks
    manager.updateResidency(4200, 4200, 3, city, device, resources);
    const stats3 = manager.getStats();
    expect(stats3.chunkEvictions).toBeGreaterThan(0);
    expect(stats3.residentChunks).toBeLessThanOrEqual(10);
    expect(destroyedOwners.length).toBe(stats3.chunkEvictions);

    // Logical city data remains completely preserved after GPU eviction
    expect(city.chunks.length).toBe(400);
    expect(city.buildings.count).toBe(4000);
    expect(city.trees.count).toBe(8000);

    manager.dispose(resources);
    expect(manager.getStats().residentChunks).toBe(0);
  });
});

describe('WGSL ?raw shader modules', () => {
  it('loads all 8 standalone WGSL shaders with vertex and fragment entry points', () => {
    const shaders = [
      triangleWgsl,
      basicInstancedWgsl,
      buildingPbrWgsl,
      vegetationCutoutWgsl,
      roadWgsl,
      vehicleWgsl,
      pedestrianCrowdWgsl,
      terrainWgsl,
    ];
    for (const src of shaders) {
      expect(typeof src).toBe('string');
      expect(src.length).toBeGreaterThan(50);
      expect(src).toContain('@vertex');
      expect(src).toContain('@fragment');
      expect(src).toContain('vs_main');
      expect(src).toContain('fs_main');
    }
  });
});
