import {
  INSTANCE_FLOATS,
  type ChunkMetadata,
  type InstanceStore,
} from '../schemas/types.js';
import {
  createRng,
  getZoneAt,
  randomInt,
  randomRange,
  u32ToF32Bits,
  varyColorRgba8,
} from '../seeds.js';
import { BUILDING_ARCHETYPE_COUNT } from './geometry.js';

/**
 * Allocate an empty InstanceStore with WGSL-aligned 32-byte packed stride.
 */
export function createInstanceStore(capacity: number): InstanceStore {
  const cap = Math.max(0, Math.floor(capacity));
  return {
    positions: new Float32Array(cap * 3),
    rotations: new Float32Array(cap),
    scales: new Float32Array(cap),
    colors: new Uint32Array(cap),
    typeIds: new Uint16Array(cap),
    flags: new Uint32Array(cap),
    chunkIds: new Uint16Array(cap),
    packed: new Float32Array(cap * INSTANCE_FLOATS),
    count: 0,
    capacity: cap,
  };
}

interface TempBuilding {
  x: number;
  y: number;
  z: number;
  scale: number;
  rotY: number;
  color: number;
  typeId: number;
  flags: number;
  chunkId: number;
}

/**
 * Generate `count` deterministic buildings distributed by zone and grouped
 * contiguously by (chunkId, archetypeId). Updates `chunk.buildingStart` and
 * `chunk.buildingCount` on each ChunkMetadata.
 */
export function generateBuildings(
  seed: number,
  count: number,
  chunks: ChunkMetadata[],
  worldSizeMeters: number,
): InstanceStore {
  const store = createInstanceStore(count);
  if (count <= 0 || chunks.length === 0) {
    return store;
  }

  const rng = createRng(seed ^ 0x424c4447);
  const firstChunk = chunks[0]!;
  const chunkSize = firstChunk.bounds.max[0] - firstChunk.bounds.min[0];
  const minWorldX = firstChunk.bounds.min[0];
  const minWorldZ = firstChunk.bounds.min[2];

  // Infer grid dimensions from chunks
  let maxGridX = 0;
  let maxGridZ = 0;
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]!;
    if (c.gridX > maxGridX) maxGridX = c.gridX;
    if (c.gridZ > maxGridZ) maxGridZ = c.gridZ;
  }
  const gridCols = maxGridX + 1;
  const gridRows = maxGridZ + 1;
  const spanX = gridCols * chunkSize;
  const spanZ = gridRows * chunkSize;

  const temp: TempBuilding[] = new Array(count);

  for (let i = 0; i < count; i++) {
    // Rejection-bias slightly toward downtown/residential vs parks
    let x = 0;
    let z = 0;
    let zone = getZoneAt(0, 0, seed, worldSizeMeters);
    for (let attempt = 0; attempt < 4; attempt++) {
      x = minWorldX + rng() * spanX;
      z = minWorldZ + rng() * spanZ;
      zone = getZoneAt(x, z, seed, worldSizeMeters);
      if (zone !== 'park' || rng() < 0.08) {
        break;
      }
    }

    const gx = Math.max(0, Math.min(gridCols - 1, Math.floor((x - minWorldX) / chunkSize)));
    const gz = Math.max(0, Math.min(gridRows - 1, Math.floor((z - minWorldZ) / chunkSize)));
    const chunkIdx = Math.min(chunks.length - 1, gz * gridCols + gx);
    const chunkId = chunks[chunkIdx]!.id;

    let typeId = 0;
    let scale = 10;
    let color = 0;
    const rotY = randomInt(rng, 0, 3) * (Math.PI * 0.5) + randomRange(rng, -0.04, 0.04);

    if (zone === 'downtown') {
      typeId = randomInt(rng, 0, 9);
      scale = randomRange(rng, 14, 34);
      color = varyColorRgba8(rng, 145, 165, 188, 28);
    } else if (zone === 'industrial') {
      typeId = randomInt(rng, 20, BUILDING_ARCHETYPE_COUNT - 1);
      scale = randomRange(rng, 12, 22);
      color = varyColorRgba8(rng, 138, 132, 124, 22);
    } else if (zone === 'park') {
      typeId = randomInt(rng, 10, 14);
      scale = randomRange(rng, 6, 10);
      color = varyColorRgba8(rng, 186, 172, 148, 20);
    } else {
      // Residential & neighborhood commercial
      if (rng() < 0.25) {
        typeId = randomInt(rng, 15, 19);
        scale = randomRange(rng, 10, 18);
        color = varyColorRgba8(rng, 175, 165, 155, 25);
      } else {
        typeId = randomInt(rng, 10, 14);
        scale = randomRange(rng, 7, 13);
        color = varyColorRgba8(rng, 195, 176, 154, 30);
      }
    }

    temp[i] = {
      x,
      y: 0,
      z,
      scale,
      rotY,
      color,
      typeId,
      flags: 1,
      chunkId,
    };
  }

  // Sort contiguously by (chunkId, typeId)
  temp.sort((a, b) => (a.chunkId !== b.chunkId ? a.chunkId - b.chunkId : a.typeId - b.typeId));

  // Reset chunk building slices
  for (let i = 0; i < chunks.length; i++) {
    chunks[i]!.buildingStart = 0;
    chunks[i]!.buildingCount = 0;
  }

  // Write SoA + packed WGSL Float32Array
  let currentChunkId = -1;
  for (let i = 0; i < count; i++) {
    const b = temp[i]!;
    if (b.chunkId !== currentChunkId) {
      currentChunkId = b.chunkId;
      const chunk = chunks[currentChunkId];
      if (chunk) {
        chunk.buildingStart = i;
      }
    }
    const chunk = chunks[b.chunkId];
    if (chunk) {
      chunk.buildingCount++;
    }

    const p3 = i * 3;
    store.positions[p3] = b.x;
    store.positions[p3 + 1] = b.y;
    store.positions[p3 + 2] = b.z;
    store.rotations[i] = b.rotY;
    store.scales[i] = b.scale;
    store.colors[i] = b.color;
    store.typeIds[i] = b.typeId;
    store.flags[i] = b.flags;
    store.chunkIds[i] = b.chunkId;

    const base = i * INSTANCE_FLOATS;
    store.packed[base] = b.x;
    store.packed[base + 1] = b.y;
    store.packed[base + 2] = b.z;
    store.packed[base + 3] = b.scale;
    store.packed[base + 4] = b.rotY;
    store.packed[base + 5] = u32ToF32Bits(b.color);
    store.packed[base + 6] = b.typeId;
    store.packed[base + 7] = b.flags;
  }

  store.count = count;
  return store;
}
