import type {
  ChunkMetadata,
  CityLayoutData,
  WorkloadCounts,
} from '../schemas/types.js';
import { DEFAULT_SEED, getZoneAt, type ZoneType } from '../seeds.js';
import { generatePedestrians, generateVehicles } from './agents.js';
import { generateBuildings } from './buildings.js';
import { generateRoadNetwork } from './roads.js';
import { generateVegetation } from './vegetation.js';

export const DEFAULT_WORLD_SIZE_METERS = 5000;
export const DEFAULT_CHUNK_SIZE_METERS = 256;

export { getZoneAt, type ZoneType };

export interface CityGridSpec {
  worldSizeMeters: number;
  chunkSizeMeters: number;
  gridCols: number;
  gridRows: number;
  chunks: ChunkMetadata[];
}

/**
 * Create a spatial grid of `chunkSizeMeters` x `chunkSizeMeters` chunks
 * centered around (0, 0). Default 400 chunks -> 20 x 20 covering 5,120m x 5,120m.
 */
export function createCityGrid(
  chunkCount = 400,
  worldSizeMeters = DEFAULT_WORLD_SIZE_METERS,
  chunkSizeMeters = DEFAULT_CHUNK_SIZE_METERS,
): CityGridSpec {
  const safeCount = Math.max(1, Math.floor(chunkCount));
  const gridCols = Math.max(1, Math.round(Math.sqrt(safeCount)));
  const gridRows = Math.max(1, Math.ceil(safeCount / gridCols));

  const spanX = gridCols * chunkSizeMeters;
  const spanZ = gridRows * chunkSizeMeters;
  const originX = -spanX * 0.5;
  const originZ = -spanZ * 0.5;

  const chunks: ChunkMetadata[] = [];
  for (let gz = 0; gz < gridRows && chunks.length < safeCount; gz++) {
    for (let gx = 0; gx < gridCols && chunks.length < safeCount; gx++) {
      const id = gz * gridCols + gx;
      const minX = originX + gx * chunkSizeMeters;
      const minZ = originZ + gz * chunkSizeMeters;
      const maxX = minX + chunkSizeMeters;
      const maxZ = minZ + chunkSizeMeters;
      chunks.push({
        id,
        gridX: gx,
        gridZ: gz,
        bounds: {
          min: [minX, 0, minZ],
          max: [maxX, 250, maxZ],
        },
        center: [(minX + maxX) * 0.5, 0, (minZ + maxZ) * 0.5],
        buildingStart: 0,
        buildingCount: 0,
        treeStart: 0,
        treeCount: 0,
        roadSegmentIds: [],
        dirty: false,
      });
    }
  }

  return {
    worldSizeMeters,
    chunkSizeMeters,
    gridCols,
    gridRows,
    chunks,
  };
}

/**
 * Map a world (x, z) coordinate to its containing chunk ID.
 */
export function worldToChunkId(
  x: number,
  z: number,
  grid: Pick<CityGridSpec, 'chunks' | 'chunkSizeMeters' | 'gridCols' | 'gridRows'>,
): number {
  if (grid.chunks.length === 0) return 0;
  const first = grid.chunks[0]!;
  const minX = first.bounds.min[0];
  const minZ = first.bounds.min[2];
  const gx = Math.max(
    0,
    Math.min(grid.gridCols - 1, Math.floor((x - minX) / grid.chunkSizeMeters)),
  );
  const gz = Math.max(
    0,
    Math.min(grid.gridRows - 1, Math.floor((z - minZ) / grid.chunkSizeMeters)),
  );
  const idx = Math.min(grid.chunks.length - 1, gz * grid.gridCols + gx);
  return grid.chunks[idx]!.id;
}

export interface CityLayoutOptions {
  seed?: number;
  counts: WorkloadCounts;
  worldSizeMeters?: number;
  chunkSizeMeters?: number;
}

/**
 * Generate the complete deterministic CityLayoutData for a workload profile.
 */
export function generateCityLayout(options: CityLayoutOptions): CityLayoutData {
  const seed = options.seed ?? DEFAULT_SEED;
  const worldSizeMeters = options.worldSizeMeters ?? DEFAULT_WORLD_SIZE_METERS;
  const chunkSizeMeters = options.chunkSizeMeters ?? DEFAULT_CHUNK_SIZE_METERS;
  const { counts } = options;

  const grid = createCityGrid(counts.chunks, worldSizeMeters, chunkSizeMeters);
  const buildings = generateBuildings(seed, counts.buildings, grid.chunks, worldSizeMeters);
  const trees = generateVegetation(seed, counts.trees, grid.chunks, worldSizeMeters);
  const roadNetwork = generateRoadNetwork(
    seed,
    counts.roadSegments,
    grid.chunks,
    worldSizeMeters,
    chunkSizeMeters,
  );
  const vehicles = generateVehicles(seed, counts.vehicles, roadNetwork);
  const pedestrians = generatePedestrians(seed, counts.pedestrians, roadNetwork, worldSizeMeters);

  return {
    seed,
    worldSizeMeters,
    chunkSizeMeters,
    gridCols: grid.gridCols,
    gridRows: grid.gridRows,
    chunks: grid.chunks,
    buildings,
    trees,
    roadNetwork,
    vehicles,
    pedestrians,
  };
}
