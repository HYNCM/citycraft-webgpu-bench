import type {
  ChunkMetadata,
  MeshData,
  RoadClass,
  RoadIntersectionData,
  RoadNetworkData,
  RoadSegmentData,
} from '../schemas/types.js';
import { createRng } from '../seeds.js';
import { computeBounds } from './geometry.js';

const ROAD_CLASSES: readonly RoadClass[] = ['highway', 'arterial', 'collector', 'local'];

function roadClassWidth(rc: RoadClass): { width: number; lanes: number } {
  switch (rc) {
    case 'highway':
      return { width: 18, lanes: 4 };
    case 'arterial':
      return { width: 14, lanes: 4 };
    case 'collector':
      return { width: 10, lanes: 2 };
    case 'local':
      return { width: 7, lanes: 2 };
  }
}

/**
 * Generate a deterministic hierarchical grid road network with `segmentCount` segments
 * and intersection nodes, mapping each segment to its spatial chunk.
 */
export function generateRoadNetwork(
  seed: number,
  segmentCount: number,
  chunks: ChunkMetadata[],
  worldSizeMeters: number,
  chunkSizeMeters = 256,
): RoadNetworkData {
  for (let i = 0; i < chunks.length; i++) {
    chunks[i]!.roadSegmentIds = [];
  }

  if (segmentCount <= 0 || chunks.length === 0) {
    return {
      segments: [],
      intersections: [],
      segmentCount: 0,
      intersectionCount: 0,
      chunkSizeMeters,
    };
  }

  const rng = createRng(seed ^ 0x524f4144);
  const firstChunk = chunks[0]!;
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
  const spanX = gridCols * chunkSizeMeters;
  const spanZ = gridRows * chunkSizeMeters;

  const coordToChunkId = (x: number, z: number): number => {
    const gx = Math.max(0, Math.min(gridCols - 1, Math.floor((x - minWorldX) / chunkSizeMeters)));
    const gz = Math.max(0, Math.min(gridRows - 1, Math.floor((z - minWorldZ) / chunkSizeMeters)));
    const idx = Math.min(chunks.length - 1, gz * gridCols + gx);
    return chunks[idx]!.id;
  };

  // Compute grid subdivisions N x N such that 2 * N * (N - 1) >= segmentCount
  let n = Math.max(2, Math.ceil((1 + Math.sqrt(1 + 2 * segmentCount)) * 0.5) + 1);
  while (2 * n * (n - 1) < segmentCount) {
    n++;
  }

  const stepX = spanX / (n - 1);
  const stepZ = spanZ / (n - 1);

  const intersections: RoadIntersectionData[] = new Array(n * n);
  for (let gz = 0; gz < n; gz++) {
    for (let gx = 0; gx < n; gx++) {
      const id = gz * n + gx;
      const jitterX = gx === 0 || gx === n - 1 ? 0 : (rng() - 0.5) * stepX * 0.14;
      const jitterZ = gz === 0 || gz === n - 1 ? 0 : (rng() - 0.5) * stepZ * 0.14;
      const px = minWorldX + gx * stepX + jitterX;
      const pz = minWorldZ + gz * stepZ + jitterZ;
      intersections[id] = {
        id,
        position: [px, 0.04, pz],
        radius: 6,
        connectedSegmentIds: [],
        chunkId: coordToChunkId(px, pz),
      };
    }
  }

  const segments: RoadSegmentData[] = [];
  const pushSegment = (startNodeId: number, endNodeId: number, rc: RoadClass): void => {
    if (segments.length >= segmentCount) return;
    const sNode = intersections[startNodeId]!;
    const eNode = intersections[endNodeId]!;
    const midX = (sNode.position[0] + eNode.position[0]) * 0.5;
    const midZ = (sNode.position[2] + eNode.position[2]) * 0.5;
    const chunkId = coordToChunkId(midX, midZ);
    const { width, lanes } = roadClassWidth(rc);
    const id = segments.length;

    segments.push({
      id,
      start: [sNode.position[0], 0.04, sNode.position[2]],
      end: [eNode.position[0], 0.04, eNode.position[2]],
      width,
      lanes,
      roadClass: rc,
      chunkId,
      startNodeId,
      endNodeId,
    });

    sNode.connectedSegmentIds.push(id);
    eNode.connectedSegmentIds.push(id);
    if (width * 0.55 > sNode.radius) sNode.radius = width * 0.55;
    if (width * 0.55 > eNode.radius) eNode.radius = width * 0.55;

    chunks[chunkId]?.roadSegmentIds.push(id);
  };

  // Emit highways/arterials first along major gridlines, then collectors and local streets
  for (let gz = 0; gz < n && segments.length < segmentCount; gz++) {
    for (let gx = 0; gx < n - 1 && segments.length < segmentCount; gx++) {
      const rc: RoadClass =
        gz % 8 === 0
          ? 'highway'
          : gz % 4 === 0
            ? 'arterial'
            : gz % 2 === 0
              ? 'collector'
              : 'local';
      pushSegment(gz * n + gx, gz * n + gx + 1, rc);
    }
  }

  for (let gx = 0; gx < n && segments.length < segmentCount; gx++) {
    for (let gz = 0; gz < n - 1 && segments.length < segmentCount; gz++) {
      const rc: RoadClass =
        gx % 8 === 0
          ? 'highway'
          : gx % 4 === 0
            ? 'arterial'
            : gx % 2 === 0
              ? 'collector'
              : 'local';
      pushSegment(gz * n + gx, (gz + 1) * n + gx, rc);
    }
  }

  // Keep worldSizeMeters referenced for API symmetry
  void worldSizeMeters;

  return {
    segments,
    intersections,
    segmentCount: segments.length,
    intersectionCount: intersections.length,
    chunkSizeMeters,
  };
}

function appendRoadQuad(
  positions: number[],
  normals: number[],
  uvs: number[],
  indices: number[],
  seg: RoadSegmentData,
): void {
  const dx = seg.end[0] - seg.start[0];
  const dz = seg.end[2] - seg.start[2];
  const len = Math.hypot(dx, dz);
  if (len < 1e-4) return;

  const nx = -dz / len;
  const nz = dx / len;
  const hw = seg.width * 0.5;
  const y = seg.start[1];
  const vMax = len / Math.max(1, seg.width);

  const base = positions.length / 3;
  // 4 corners of the road ribbon
  positions.push(
    seg.start[0] - nx * hw, y, seg.start[2] - nz * hw,
    seg.start[0] + nx * hw, y, seg.start[2] + nz * hw,
    seg.end[0] + nx * hw, y, seg.end[2] + nz * hw,
    seg.end[0] - nx * hw, y, seg.end[2] - nz * hw,
  );
  normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
  uvs.push(0, 0, 1, 0, 1, vMax, 0, vMax);
  indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function finalizeMesh(
  positionsArr: number[],
  normalsArr: number[],
  uvsArr: number[],
  indicesArr: number[],
): MeshData {
  const positions = new Float32Array(positionsArr);
  const normals = new Float32Array(normalsArr);
  const uvs = new Float32Array(uvsArr);
  const vertexCount = positions.length / 3;
  const indices =
    vertexCount > 65535 ? new Uint32Array(indicesArr) : new Uint16Array(indicesArr);
  const indexCount = indices.length;
  return {
    positions,
    normals,
    uvs,
    indices,
    bounds: computeBounds(positions),
    vertexCount,
    indexCount,
    triangleCount: Math.floor(indexCount / 3),
  };
}

/**
 * Build a standalone MeshData for a single road segment (used for naive per-segment baseline).
 */
export function buildSegmentMesh(segment: RoadSegmentData): MeshData {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  appendRoadQuad(positions, normals, uvs, indices, segment);
  return finalizeMesh(positions, normals, uvs, indices);
}

/**
 * Merge all road segments grouped by RoadClass material.
 */
export function buildMergedRoadMeshByMaterial(
  network: RoadNetworkData,
): Record<RoadClass, MeshData> {
  const buckets: Record<
    RoadClass,
    { positions: number[]; normals: number[]; uvs: number[]; indices: number[] }
  > = {
    highway: { positions: [], normals: [], uvs: [], indices: [] },
    arterial: { positions: [], normals: [], uvs: [], indices: [] },
    collector: { positions: [], normals: [], uvs: [], indices: [] },
    local: { positions: [], normals: [], uvs: [], indices: [] },
  };

  for (let i = 0; i < network.segments.length; i++) {
    const seg = network.segments[i]!;
    const b = buckets[seg.roadClass];
    appendRoadQuad(b.positions, b.normals, b.uvs, b.indices, seg);
  }

  const out = {} as Record<RoadClass, MeshData>;
  for (const rc of ROAD_CLASSES) {
    const b = buckets[rc];
    out[rc] = finalizeMesh(b.positions, b.normals, b.uvs, b.indices);
  }
  return out;
}

/**
 * Build one merged road MeshData for a specific chunk.
 */
export function buildChunkRoadMesh(
  network: RoadNetworkData,
  chunk: ChunkMetadata,
): MeshData {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < chunk.roadSegmentIds.length; i++) {
    const segId = chunk.roadSegmentIds[i]!;
    const seg = network.segments[segId];
    if (seg) {
      appendRoadQuad(positions, normals, uvs, indices, seg);
    }
  }

  return finalizeMesh(positions, normals, uvs, indices);
}

/**
 * Build merged road MeshData for every chunk that contains at least one road segment.
 */
export function buildChunkRoadMeshes(
  network: RoadNetworkData,
  chunks: ChunkMetadata[],
): Map<number, MeshData> {
  const map = new Map<number, MeshData>();
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]!;
    if (chunk.roadSegmentIds.length > 0) {
      map.set(chunk.id, buildChunkRoadMesh(network, chunk));
      chunk.dirty = false;
    }
  }
  return map;
}

/**
 * Incrementally rebuild ONLY a single dirty chunk's road mesh and clear `chunk.dirty`.
 */
export function rebuildDirtyChunkRoadMesh(
  network: RoadNetworkData,
  chunk: ChunkMetadata,
): MeshData {
  const mesh = buildChunkRoadMesh(network, chunk);
  chunk.dirty = false;
  return mesh;
}
