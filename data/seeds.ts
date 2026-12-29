/**
 * Deterministic PRNG (Mulberry32), coordinate hashing, and packed color/bit helpers.
 * All data generation in citycraft-webgpu-bench must be reproducible from `seed`.
 */

export const DEFAULT_SEED = 20261229;

const _bitcastBuf = new ArrayBuffer(4);
const _bitcastU32 = new Uint32Array(_bitcastBuf);
const _bitcastF32 = new Float32Array(_bitcastBuf);

/**
 * Reinterpret a 32-bit unsigned integer as an IEEE-754 float32 bit-pattern.
 */
export function u32ToF32Bits(u: number): number {
  _bitcastU32[0] = u >>> 0;
  return _bitcastF32[0]!;
}

/**
 * Reinterpret an IEEE-754 float32 bit-pattern as a 32-bit unsigned integer.
 */
export function f32ToU32Bits(f: number): number {
  _bitcastF32[0] = f;
  return _bitcastU32[0]! >>> 0;
}

/**
 * Create a deterministic Mulberry32 PRNG returning floats in [0, 1).
 */
export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Stateful convenience wrapper around Mulberry32 PRNG.
 */
export class SeededRng {
  private readonly _next: () => number;

  constructor(seed: number) {
    this._next = createRng(seed);
  }

  next(): number {
    return this._next();
  }

  range(min: number, max: number): number {
    return min + this._next() * (max - min);
  }

  int(minInclusive: number, maxInclusive: number): number {
    return Math.floor(minInclusive + this._next() * (maxInclusive - minInclusive + 1));
  }

  chance(probability: number): boolean {
    return this._next() < probability;
  }

  pick<T>(items: readonly T[]): T {
    const idx = Math.floor(this._next() * items.length);
    return items[Math.min(idx, items.length - 1)]!;
  }
}

/**
 * Deterministic 2D integer/float coordinate hash returning an unsigned 32-bit integer.
 */
export function hashCoords(x: number, z: number, seed = DEFAULT_SEED): number {
  let h = (seed ^ Math.imul(Math.floor(x) | 0, 374761393) ^ Math.imul(Math.floor(z) | 0, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Deterministic 3D coordinate hash returning an unsigned 32-bit integer.
 */
export function hash3D(x: number, y: number, z: number, seed = DEFAULT_SEED): number {
  let h =
    (seed ^
      Math.imul(Math.floor(x) | 0, 374761393) ^
      Math.imul(Math.floor(y) | 0, 668265263) ^
      Math.imul(Math.floor(z) | 0, 2147483647)) >>>
    0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Convert an unsigned 32-bit hash into a float in [0, 1).
 */
export function hashToFloat(hash: number): number {
  return (hash >>> 0) / 4294967296;
}

/**
 * Pack 8-bit RGBA channels into a single little-endian Uint32 (R in lowest byte).
 * Matches WGSL `unpack4x8unorm(u32)`.
 */
export function packRgba8(r: number, g: number, b: number, a = 255): number {
  const rr = Math.max(0, Math.min(255, Math.round(r))) & 0xff;
  const gg = Math.max(0, Math.min(255, Math.round(g))) & 0xff;
  const bb = Math.max(0, Math.min(255, Math.round(b))) & 0xff;
  const aa = Math.max(0, Math.min(255, Math.round(a))) & 0xff;
  return ((aa << 24) | (bb << 16) | (gg << 8) | rr) >>> 0;
}

/**
 * Unpack a little-endian RGBA8 Uint32 into [r, g, b, a] in 0..255.
 */
export function unpackRgba8(packed: number): [number, number, number, number] {
  const u = packed >>> 0;
  return [u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff];
}

export function randomRange(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

export function randomInt(rng: () => number, minInclusive: number, maxInclusive: number): number {
  return Math.floor(minInclusive + rng() * (maxInclusive - minInclusive + 1));
}

/**
 * Generate a deterministic color variation around a base RGB color.
 */
export function varyColorRgba8(
  rng: () => number,
  baseR: number,
  baseG: number,
  baseB: number,
  variance: number,
  alpha = 255,
): number {
  const delta = (rng() * 2 - 1) * variance;
  const r = baseR + delta + (rng() * 2 - 1) * (variance * 0.25);
  const g = baseG + delta + (rng() * 2 - 1) * (variance * 0.25);
  const b = baseB + delta + (rng() * 2 - 1) * (variance * 0.25);
  return packRgba8(r, g, b, alpha);
}

export type ZoneType = 'downtown' | 'residential' | 'industrial' | 'park';

/**
 * Deterministic spatial zoning for a 5km x 5km city centered at (0, 0).
 */
export function getZoneAt(
  x: number,
  z: number,
  seed = DEFAULT_SEED,
  worldSizeMeters = 5000,
): ZoneType {
  const half = worldSizeMeters * 0.5;
  const distNorm = Math.hypot(x, z) / half;

  if (distNorm < 0.22) {
    return 'downtown';
  }

  // Deterministic park patches on a 320m macro-grid
  const cellX = Math.floor((x + half) / 320);
  const cellZ = Math.floor((z + half) / 320);
  const cellHash = hashToFloat(hashCoords(cellX, cellZ, seed ^ 0x9e3779b9));
  if (cellHash < 0.16) {
    return 'park';
  }

  // Outer industrial belt in the +X/-Z and -X/+Z outer quadrants
  if (distNorm > 0.62 && ((x > 0 && z < 0) || (x < 0 && z > 0) || cellHash > 0.78)) {
    return 'industrial';
  }

  return 'residential';
}
