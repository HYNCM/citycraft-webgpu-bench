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
import { createInstanceStore } from './buildings.js';
import { TREE_SPECIES_COUNT } from './geometry.js';

interface TempTree {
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
 * Generate `count` deterministic trees concentrated in parks & avenues,
 * grouped contiguously by (chunkId, speciesId). Updates `chunk.treeStart`
 * and `chunk.treeCount` on each ChunkMetadata.
 */
export function generateVegetation(
  seed: number,
  count: number,
  chunks: ChunkMetadata[],
  worldSizeMeters: number,
): InstanceStore {
  const store = createInstanceStore(count);
  if (count <= 0 || chunks.length === 0) {
    return store;
  }

  const rng = createRng(seed ^ 0x54524545);
  const firstChunk = chunks[0]!;
  const chunkSize = firstChunk.bounds.max[0] - firstChunk.bounds.min[0];
  const minWorldX = firstChunk.bounds.min[0];
  const minWorldZ = firstChunk.bounds.min[2];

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

  const temp: TempTree[] = new Array(count);

  for (let i = 0; i < count; i++) {
    let x = 0;
    let z = 0;
    let zone = getZoneAt(0, 0, seed, worldSizeMeters);

    // Bias placement toward parks and residential avenues
    for (let attempt = 0; attempt < 5; attempt++) {
      x = minWorldX + rng() * spanX;
      z = minWorldZ + rng() * spanZ;

      // 25% chance to snap near an avenue line (every 256m)
      if (attempt === 0 && rng() < 0.25) {
        const snapX = rng() < 0.5;
        if (snapX) {
          x = Math.round(x / 256) * 256 + (rng() < 0.5 ? -10 : 10) + randomRange(rng, -2, 2);
        } else {
          z = Math.round(z / 256) * 256 + (rng() < 0.5 ? -10 : 10) + randomRange(rng, -2, 2);
        }
        x = Math.max(minWorldX, Math.min(minWorldX + spanX - 0.01, x));
        z = Math.max(minWorldZ, Math.min(minWorldZ + spanZ - 0.01, z));
      }

      zone = getZoneAt(x, z, seed, worldSizeMeters);
      if (zone === 'park' || (zone === 'residential' && rng() < 0.55) || rng() < 0.12) {
        break;
      }
    }

    const gx = Math.max(0, Math.min(gridCols - 1, Math.floor((x - minWorldX) / chunkSize)));
    const gz = Math.max(0, Math.min(gridRows - 1, Math.floor((z - minWorldZ) / chunkSize)));
    const chunkIdx = Math.min(chunks.length - 1, gz * gridCols + gx);
    const chunkId = chunks[chunkIdx]!.id;

    const speciesId = randomInt(rng, 0, TREE_SPECIES_COUNT - 1);
    const scale = randomRange(rng, 6.5, 13.5);
    const rotY = rng() * Math.PI * 2;
    const color =
      speciesId === 1
        ? varyColorRgba8(rng, 44, 96, 52, 22)
        : speciesId === 2
          ? varyColorRgba8(rng, 88, 138, 66, 26)
          : varyColorRgba8(rng, 58, 118, 54, 24);

    temp[i] = {
      x,
      y: 0,
      z,
      scale,
      rotY,
      color,
      typeId: speciesId,
      flags: 1,
      chunkId,
    };
  }

  // Sort contiguously by (chunkId, speciesId)
  temp.sort((a, b) => (a.chunkId !== b.chunkId ? a.chunkId - b.chunkId : a.typeId - b.typeId));

  for (let i = 0; i < chunks.length; i++) {
    chunks[i]!.treeStart = 0;
    chunks[i]!.treeCount = 0;
  }

  let currentChunkId = -1;
  for (let i = 0; i < count; i++) {
    const t = temp[i]!;
    if (t.chunkId !== currentChunkId) {
      currentChunkId = t.chunkId;
      const chunk = chunks[currentChunkId];
      if (chunk) {
        chunk.treeStart = i;
      }
    }
    const chunk = chunks[t.chunkId];
    if (chunk) {
      chunk.treeCount++;
    }

    const p3 = i * 3;
    store.positions[p3] = t.x;
    store.positions[p3 + 1] = t.y;
    store.positions[p3 + 2] = t.z;
    store.rotations[i] = t.rotY;
    store.scales[i] = t.scale;
    store.colors[i] = t.color;
    store.typeIds[i] = t.typeId;
    store.flags[i] = t.flags;
    store.chunkIds[i] = t.chunkId;

    const base = i * INSTANCE_FLOATS;
    store.packed[base] = t.x;
    store.packed[base + 1] = t.y;
    store.packed[base + 2] = t.z;
    store.packed[base + 3] = t.scale;
    store.packed[base + 4] = t.rotY;
    store.packed[base + 5] = u32ToF32Bits(t.color);
    store.packed[base + 6] = t.typeId;
    store.packed[base + 7] = t.flags;
  }

  store.count = count;
  return store;
}
