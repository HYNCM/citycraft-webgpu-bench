import type { Aabb3D, ChunkMetadata } from '../../data/schemas/types.js';

export const FRUSTUM_PLANE_COUNT = 6;
export const FRUSTUM_FLOATS = 24;

/**
 * Extracts 6 normalized frustum planes (Left, Right, Bottom, Top, Near, Far)
 * from a column-major 4x4 WebGPU view-projection matrix (NDC z in [0, 1]).
 * Each plane is stored as (nx, ny, nz, d) where dot(n, p) + d >= 0 is inside.
 */
export function extractFrustumPlanes(
  viewProj: Float32Array,
  outPlanes: Float32Array = new Float32Array(FRUSTUM_FLOATS),
): Float32Array {
  const m0 = viewProj[0], m4 = viewProj[4], m8 = viewProj[8], m12 = viewProj[12];
  const m1 = viewProj[1], m5 = viewProj[5], m9 = viewProj[9], m13 = viewProj[13];
  const m2 = viewProj[2], m6 = viewProj[6], m10 = viewProj[10], m14 = viewProj[14];
  const m3 = viewProj[3], m7 = viewProj[7], m11 = viewProj[11], m15 = viewProj[15];

  // Left: row3 + row0
  setNormalizedPlane(outPlanes, 0, m3 + m0, m7 + m4, m11 + m8, m15 + m12);
  // Right: row3 - row0
  setNormalizedPlane(outPlanes, 4, m3 - m0, m7 - m4, m11 - m8, m15 - m12);
  // Bottom: row3 + row1
  setNormalizedPlane(outPlanes, 8, m3 + m1, m7 + m5, m11 + m9, m15 + m13);
  // Top: row3 - row1
  setNormalizedPlane(outPlanes, 12, m3 - m1, m7 - m5, m11 - m9, m15 - m13);
  // Near (WebGPU NDC z >= 0): row2
  setNormalizedPlane(outPlanes, 16, m2, m6, m10, m14);
  // Far (WebGPU NDC z <= 1): row3 - row2
  setNormalizedPlane(outPlanes, 20, m3 - m2, m7 - m6, m11 - m10, m15 - m14);

  return outPlanes;
}

function setNormalizedPlane(
  out: Float32Array,
  offset: number,
  nx: number,
  ny: number,
  nz: number,
  d: number,
): void {
  const len = Math.hypot(nx, ny, nz);
  if (len > 1e-8) {
    const inv = 1 / len;
    out[offset] = nx * inv;
    out[offset + 1] = ny * inv;
    out[offset + 2] = nz * inv;
    out[offset + 3] = d * inv;
  } else {
    out[offset] = 0;
    out[offset + 1] = 0;
    out[offset + 2] = 0;
    out[offset + 3] = 0;
  }
}

/**
 * Tests whether a bounding sphere intersects or lies inside the 6 frustum planes.
 */
export function isSphereInFrustum(
  planes: Float32Array,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
): boolean {
  for (let i = 0; i < FRUSTUM_FLOATS; i += 4) {
    const dist =
      planes[i] * cx +
      planes[i + 1] * cy +
      planes[i + 2] * cz +
      planes[i + 3];
    if (dist < -radius) {
      return false;
    }
  }
  return true;
}

/**
 * Tests whether an axis-aligned bounding box intersects or lies inside the 6 frustum planes
 * using the positive-vertex (p-vertex) test. Zero allocations.
 */
export function isAabbInFrustum(
  planes: Float32Array,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): boolean {
  for (let i = 0; i < FRUSTUM_FLOATS; i += 4) {
    const nx = planes[i];
    const ny = planes[i + 1];
    const nz = planes[i + 2];
    const d = planes[i + 3];

    const px = nx >= 0 ? maxX : minX;
    const py = ny >= 0 ? maxY : minY;
    const pz = nz >= 0 ? maxZ : minZ;

    if (nx * px + ny * py + nz * pz + d < 0) {
      return false;
    }
  }
  return true;
}

/**
 * Convenience wrapper for Aabb3D bounds.
 */
export function isAabb3DInFrustum(planes: Float32Array, bounds: Aabb3D): boolean {
  return isAabbInFrustum(
    planes,
    bounds.min[0],
    bounds.min[1],
    bounds.min[2],
    bounds.max[0],
    bounds.max[1],
    bounds.max[2],
  );
}

/**
 * CPU Chunk Culling baseline: populates `outVisibleIds` with visible chunk IDs
 * without allocating new arrays. Returns the number of visible chunks.
 */
export function cullChunksCpu(
  planes: Float32Array,
  chunks: readonly ChunkMetadata[],
  outVisibleIds: number[],
): number {
  outVisibleIds.length = 0;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (isAabb3DInFrustum(planes, chunk.bounds)) {
      outVisibleIds.push(chunk.id);
    }
  }
  return outVisibleIds.length;
}
