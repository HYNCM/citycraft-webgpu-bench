import { describe, expect, it } from 'vitest';
import {
  BUILDING_ARCHETYPE_COUNT,
  DEFAULT_CHUNK_SIZE_METERS,
  DEFAULT_SEED,
  DEFAULT_WORLD_SIZE_METERS,
  INSTANCE_BYTE_STRIDE,
  INSTANCE_FLOATS,
  PEDESTRIAN_BYTE_STRIDE,
  PEDESTRIAN_FLOATS,
  TREE_LOD_COUNT,
  TREE_SPECIES_COUNT,
  VEHICLE_BYTE_STRIDE,
  VEHICLE_FLOATS,
  WORKLOAD_PROFILES,
  buildChunkRoadMeshes,
  buildMergedRoadMeshByMaterial,
  buildSegmentMesh,
  createBillboardQuadMesh,
  createBuildingArchetypes,
  createBuildingFarLodMesh,
  createCityGrid,
  createPedestrianMesh,
  createRng,
  createTreeSpeciesLods,
  createUnitTriangleMesh,
  createVehicleMesh,
  f32ToU32Bits,
  generateCityLayout,
  getWorkloadCounts,
  hashCoords,
  packRgba8,
  rebuildDirtyChunkRoadMesh,
  stepVehicleStore,
  u32ToF32Bits,
  unpackRgba8,
  worldToChunkId,
} from '../../data/index.js';

describe('data/seeds & bit-packing', () => {
  it('Mulberry32 PRNG and coordinate hash are deterministic', () => {
    const a = createRng(DEFAULT_SEED);
    const b = createRng(DEFAULT_SEED);
    for (let i = 0; i < 64; i++) {
      expect(a()).toBe(b());
    }

    const c = createRng(DEFAULT_SEED + 1);
    expect(c()).not.toBe(createRng(DEFAULT_SEED)());

    expect(hashCoords(12, -34, DEFAULT_SEED)).toBe(hashCoords(12, -34, DEFAULT_SEED));
    expect(hashCoords(12, -34, DEFAULT_SEED)).not.toBe(hashCoords(13, -34, DEFAULT_SEED));
  });

  it('RGBA8 packing and u32<->f32 bitcast round-trip cleanly', () => {
    const packed = packRgba8(120, 200, 45, 255);
    expect(unpackRgba8(packed)).toEqual([120, 200, 45, 255]);
    const f32 = u32ToF32Bits(packed);
    expect(f32ToU32Bits(f32)).toBe(packed);
  });
});

describe('data/fixtures/profiles', () => {
  it('matches exact Section 1.2 workload profile counts', () => {
    expect(WORKLOAD_PROFILES.small).toEqual({
      buildings: 5_000,
      trees: 10_000,
      roadSegments: 1_000,
      vehicles: 100,
      regionalTrafficAgents: 1_000,
      pedestrians: 50,
      chunks: 25,
    });
    expect(WORKLOAD_PROFILES.target).toEqual({
      buildings: 30_000,
      trees: 100_000,
      roadSegments: 10_000,
      vehicles: 300,
      regionalTrafficAgents: 2_000,
      pedestrians: 150,
      chunks: 400,
    });
    expect(WORKLOAD_PROFILES.extreme).toEqual({
      buildings: 60_000,
      trees: 200_000,
      roadSegments: 20_000,
      vehicles: 1_000,
      regionalTrafficAgents: 10_000,
      pedestrians: 500,
      chunks: 900,
    });
    expect(getWorkloadCounts('target', { buildings: 1234 }).buildings).toBe(1234);
  });
});

describe('data/generators/geometry', () => {
  it('generates 24 building archetypes + far LOD box mesh', () => {
    const archetypes = createBuildingArchetypes();
    expect(archetypes).toHaveLength(BUILDING_ARCHETYPE_COUNT);
    for (const mesh of archetypes) {
      expect(mesh.vertexCount).toBeGreaterThan(0);
      expect(mesh.indexCount).toBeGreaterThan(0);
      expect(mesh.triangleCount).toBe(mesh.indexCount / 3);
      expect(mesh.bounds.min[1]).toBeGreaterThanOrEqual(-1e-5);
      expect(mesh.bounds.max[1]).toBeGreaterThan(0);
    }

    const farLod = createBuildingFarLodMesh();
    expect(farLod.triangleCount).toBe(12);
    expect(farLod.vertexCount).toBe(24);
  });

  it('generates 4 tree species x 3 LODs + vehicle, pedestrian, billboard, and unit triangle', () => {
    const trees = createTreeSpeciesLods();
    expect(trees).toHaveLength(TREE_SPECIES_COUNT);
    for (const lods of trees) {
      expect(lods).toHaveLength(TREE_LOD_COUNT);
      // Near LOD should have >= mid LOD triangles, and far LOD is cross-quad (4 tris)
      expect(lods[0]!.triangleCount).toBeGreaterThanOrEqual(lods[1]!.triangleCount);
      expect(lods[2]!.triangleCount).toBe(4);
    }

    const vehicle = createVehicleMesh();
    expect(vehicle.triangleCount).toBe(24);

    const ped = createPedestrianMesh();
    expect(ped.triangleCount).toBe(72);
    // Verify limb encoding in UV.x
    const uvSet = new Set<number>();
    for (let i = 0; i < ped.uvs.length; i += 2) {
      uvSet.add(ped.uvs[i]!);
    }
    expect(uvSet.has(0.0)).toBe(true);
    expect(uvSet.has(0.25)).toBe(true);
    expect(uvSet.has(0.5)).toBe(true);

    const quad = createBillboardQuadMesh();
    expect(quad.triangleCount).toBe(2);

    const tri = createUnitTriangleMesh();
    expect(tri.triangleCount).toBe(1);
    expect(tri.vertexCount).toBe(3);
  });
});

describe('data/generators/city-layout & stores', () => {
  it('creates 400 chunks (20x20) of 256m x 256m covering 5km x 5km', () => {
    const grid = createCityGrid(400, DEFAULT_WORLD_SIZE_METERS, DEFAULT_CHUNK_SIZE_METERS);
    expect(grid.gridCols).toBe(20);
    expect(grid.gridRows).toBe(20);
    expect(grid.chunks).toHaveLength(400);

    const first = grid.chunks[0]!;
    const last = grid.chunks[399]!;
    expect(first.bounds.max[0] - first.bounds.min[0]).toBe(256);
    expect(first.bounds.max[2] - first.bounds.min[2]).toBe(256);
    expect(last.bounds.max[0] - first.bounds.min[0]).toBe(5120);
    expect(last.bounds.max[2] - first.bounds.min[2]).toBe(5120);

    const centerChunkId = worldToChunkId(0, 0, grid);
    expect(centerChunkId).toBeGreaterThanOrEqual(0);
    expect(centerChunkId).toBeLessThan(400);
  });

  it('produces byte-identical layouts for the same seed and 32-byte aligned buffers', () => {
    const counts = getWorkloadCounts('quick');
    const layoutA = generateCityLayout({ seed: 123456, counts });
    const layoutB = generateCityLayout({ seed: 123456, counts });
    const layoutC = generateCityLayout({ seed: 654321, counts });

    expect(INSTANCE_FLOATS).toBe(8);
    expect(INSTANCE_BYTE_STRIDE).toBe(32);
    expect(VEHICLE_FLOATS).toBe(8);
    expect(VEHICLE_BYTE_STRIDE).toBe(32);
    expect(PEDESTRIAN_FLOATS).toBe(8);
    expect(PEDESTRIAN_BYTE_STRIDE).toBe(32);

    expect(layoutA.buildings.count).toBe(counts.buildings);
    expect(layoutA.buildings.packed.byteLength).toBe(counts.buildings * 32);
    expect(layoutA.trees.count).toBe(counts.trees);
    expect(layoutA.trees.packed.byteLength).toBe(counts.trees * 32);
    expect(layoutA.roadNetwork.segmentCount).toBe(counts.roadSegments);
    expect(layoutA.vehicles.count).toBe(counts.vehicles);
    expect(layoutA.vehicles.packed.byteLength).toBe(counts.vehicles * 32);
    expect(layoutA.pedestrians.count).toBe(counts.pedestrians);
    expect(layoutA.pedestrians.packed.byteLength).toBe(counts.pedestrians * 32);

    // Byte-identical check
    expect(new Uint8Array(layoutA.buildings.packed.buffer)).toEqual(
      new Uint8Array(layoutB.buildings.packed.buffer),
    );
    expect(new Uint8Array(layoutA.trees.packed.buffer)).toEqual(
      new Uint8Array(layoutB.trees.packed.buffer),
    );
    expect(new Uint8Array(layoutA.vehicles.packed.buffer)).toEqual(
      new Uint8Array(layoutB.vehicles.packed.buffer),
    );
    expect(new Uint8Array(layoutA.pedestrians.packed.buffer)).toEqual(
      new Uint8Array(layoutB.pedestrians.packed.buffer),
    );

    // Different seed produces different data
    expect(new Uint8Array(layoutA.buildings.packed.buffer)).not.toEqual(
      new Uint8Array(layoutC.buildings.packed.buffer),
    );

    // Verify chunk grouping sums match total counts
    let bSum = 0;
    let tSum = 0;
    for (const chunk of layoutA.chunks) {
      bSum += chunk.buildingCount;
      tSum += chunk.treeCount;
    }
    expect(bSum).toBe(counts.buildings);
    expect(tSum).toBe(counts.trees);
  });

  it('builds road meshes by material, by chunk, and rebuilds dirty chunks incrementally', () => {
    const counts = getWorkloadCounts('quick');
    const layout = generateCityLayout({ seed: DEFAULT_SEED, counts });

    const singleSegMesh = buildSegmentMesh(layout.roadNetwork.segments[0]!);
    expect(singleSegMesh.triangleCount).toBe(2);

    const byMat = buildMergedRoadMeshByMaterial(layout.roadNetwork);
    const totalMatTris =
      byMat.highway.triangleCount +
      byMat.arterial.triangleCount +
      byMat.collector.triangleCount +
      byMat.local.triangleCount;
    expect(totalMatTris).toBe(layout.roadNetwork.segmentCount * 2);

    const chunkMeshes = buildChunkRoadMeshes(layout.roadNetwork, layout.chunks);
    expect(chunkMeshes.size).toBeGreaterThan(0);

    const targetChunk = layout.chunks.find((c) => c.roadSegmentIds.length > 0)!;
    targetChunk.dirty = true;
    const rebuilt = rebuildDirtyChunkRoadMesh(layout.roadNetwork, targetChunk);
    expect(targetChunk.dirty).toBe(false);
    expect(rebuilt.triangleCount).toBe(targetChunk.roadSegmentIds.length * 2);
  });

  it('steps vehicles deterministically along road segments', () => {
    const counts = getWorkloadCounts('quick');
    const layout = generateCityLayout({ seed: DEFAULT_SEED, counts });
    const initialX = layout.vehicles.packed[0]!;
    const initialZ = layout.vehicles.packed[2]!;

    stepVehicleStore(layout.vehicles, layout.roadNetwork, 1.0);
    const nextX = layout.vehicles.packed[0]!;
    const nextZ = layout.vehicles.packed[2]!;

    expect(nextX !== initialX || nextZ !== initialZ).toBe(true);
  });
});
