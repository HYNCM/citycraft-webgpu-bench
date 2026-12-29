/**
 * Locally generated procedural GPUTexture assets for CityCraft WebGPU benchmark.
 * Zero network requests. All textures are registered in IGpuResourceRegistry.
 */

import type {
  IBindGroupCache,
  ICounterTracker,
  IGpuResourceRegistry,
  IPipelineCache,
} from '../../core/contracts.js';
import type { MeshData, QualityTier } from '../../data/schemas/types.js';

export interface ProceduralTextureOptions {
  qualityTier?: QualityTier;
}

export interface ProceduralAtlasSizes {
  buildingSize: number;
  foliageSize: number;
  roadSize: number;
}

export function resolveProceduralAtlasSizes(
  maxTextureDimension2D: number,
  qualityTier: QualityTier = 'standard',
): ProceduralAtlasSizes {
  if (qualityTier !== 'realistic-game') {
    return {
      buildingSize: 256,
      foliageSize: 128,
      roadSize: 256,
    };
  }
  const maxDim = Math.max(256, Math.floor(maxTextureDimension2D || 8192));
  return {
    buildingSize: Math.min(4096, maxDim),
    foliageSize: Math.min(1024, maxDim),
    roadSize: Math.min(2048, maxDim),
  };
}

export type BatchStrategy =
  | 'single'
  | 'by-archetype'
  | 'by-material'
  | 'by-chunk'
  | 'naive-per-segment';

export type LodTier = 'lod0' | 'lod1' | 'lod2' | 'auto';

export interface RendererContext {
  device: GPUDevice;
  resources: IGpuResourceRegistry;
  pipelines: IPipelineCache;
  bindGroups: IBindGroupCache;
  colorFormat: GPUTextureFormat;
  depthFormat?: GPUTextureFormat;
}

export interface GpuMeshBuffers {
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexFormat: GPUIndexFormat;
  vertexCount: number;
  indexCount: number;
  triangleCount: number;
}

export const STANDARD_VERTEX_LAYOUT: GPUVertexBufferLayout = {
  arrayStride: 32, // 8 floats: pos(3), normal(3), uv(2)
  attributes: [
    { shaderLocation: 0, offset: 0, format: 'float32x3' },
    { shaderLocation: 1, offset: 12, format: 'float32x3' },
    { shaderLocation: 2, offset: 24, format: 'float32x2' },
  ],
};

export function createRegisteredBuffer(
  device: GPUDevice,
  resources: IGpuResourceRegistry,
  owner: string,
  label: string,
  size: number,
  usage: GPUBufferUsageFlags,
  initialData?: ArrayBufferView,
  counters?: ICounterTracker,
): GPUBuffer {
  const alignedSize = Math.max(16, Math.ceil(size / 4) * 4);
  const buffer = device.createBuffer({
    label,
    size: alignedSize,
    usage,
  });
  resources.registerBuffer(buffer, owner, label);
  if (initialData && initialData.byteLength > 0) {
    device.queue.writeBuffer(
      buffer,
      0,
      initialData.buffer,
      initialData.byteOffset,
      initialData.byteLength,
    );
    counters?.recordBufferUpload(initialData.byteLength);
  }
  return buffer;
}

const TEXTURE_USAGE_VERTEX_DST =
  typeof GPUBufferUsage !== 'undefined'
    ? GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
    : 0x20 | 0x08;
const TEXTURE_USAGE_INDEX_DST =
  typeof GPUBufferUsage !== 'undefined'
    ? GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST
    : 0x10 | 0x08;

export function uploadMeshData(
  device: GPUDevice,
  resources: IGpuResourceRegistry,
  owner: string,
  label: string,
  mesh: MeshData,
  counters?: ICounterTracker,
): GpuMeshBuffers {
  const interleaved = new Float32Array(mesh.vertexCount * 8);
  for (let i = 0; i < mesh.vertexCount; i++) {
    const p = i * 3;
    const u = i * 2;
    const dst = i * 8;
    interleaved[dst] = mesh.positions[p];
    interleaved[dst + 1] = mesh.positions[p + 1];
    interleaved[dst + 2] = mesh.positions[p + 2];
    interleaved[dst + 3] = mesh.normals[p];
    interleaved[dst + 4] = mesh.normals[p + 1];
    interleaved[dst + 5] = mesh.normals[p + 2];
    interleaved[dst + 6] = mesh.uvs[u];
    interleaved[dst + 7] = mesh.uvs[u + 1];
  }

  const vertexBuffer = createRegisteredBuffer(
    device,
    resources,
    owner,
    `${label}-vb`,
    interleaved.byteLength,
    TEXTURE_USAGE_VERTEX_DST,
    interleaved,
    counters,
  );

  const indexFormat: GPUIndexFormat =
    mesh.indices instanceof Uint32Array ? 'uint32' : 'uint16';

  const indexBuffer = createRegisteredBuffer(
    device,
    resources,
    owner,
    `${label}-ib`,
    mesh.indices.byteLength,
    TEXTURE_USAGE_INDEX_DST,
    mesh.indices,
    counters,
  );

  return {
    vertexBuffer,
    indexBuffer,
    indexFormat,
    vertexCount: mesh.vertexCount,
    indexCount: mesh.indexCount,
    triangleCount: mesh.triangleCount,
  };
}

/**
 * Creates a unit box mesh anchored at y = 0..height.
 */
export function createBoxMeshData(
  width = 1,
  height = 1,
  depth = 1,
): MeshData {
  const hw = width * 0.5;
  const hd = depth * 0.5;
  const positions = new Float32Array([
    // +Z
    -hw, 0, hd,   hw, 0, hd,   hw, height, hd,  -hw, height, hd,
    // -Z
     hw, 0, -hd, -hw, 0, -hd, -hw, height, -hd,  hw, height, -hd,
    // +X
     hw, 0, hd,   hw, 0, -hd,  hw, height, -hd,  hw, height, hd,
    // -X
    -hw, 0, -hd, -hw, 0, hd,  -hw, height, hd,  -hw, height, -hd,
    // +Y
    -hw, height, hd, hw, height, hd, hw, height, -hd, -hw, height, -hd,
    // -Y
    -hw, 0, -hd, hw, 0, -hd, hw, 0, hd, -hw, 0, hd,
  ]);
  const normals = new Float32Array([
    0, 0, 1,  0, 0, 1,  0, 0, 1,  0, 0, 1,
    0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
    1, 0, 0,  1, 0, 0,  1, 0, 0,  1, 0, 0,
    -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
    0, 1, 0,  0, 1, 0,  0, 1, 0,  0, 1, 0,
    0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0,
  ]);
  const uvs = new Float32Array([
    0, 0, 1, 0, 1, 1, 0, 1,
    0, 0, 1, 0, 1, 1, 0, 1,
    0, 0, 1, 0, 1, 1, 0, 1,
    0, 0, 1, 0, 1, 1, 0, 1,
    0, 0, 1, 0, 1, 1, 0, 1,
    0, 0, 1, 0, 1, 1, 0, 1,
  ]);
  const indices = new Uint16Array([
    0, 1, 2, 0, 2, 3,
    4, 5, 6, 4, 6, 7,
    8, 9, 10, 8, 10, 11,
    12, 13, 14, 12, 14, 15,
    16, 17, 18, 16, 18, 19,
    20, 21, 22, 20, 22, 23,
  ]);

  return {
    positions,
    normals,
    uvs,
    indices,
    bounds: { min: [-hw, 0, -hd], max: [hw, height, hd] },
    vertexCount: 24,
    indexCount: 36,
    triangleCount: 12,
  };
}

/**
 * Creates a vertical quad mesh anchored at y = 0..height (for billboards).
 */
export function createQuadMeshData(width = 1, height = 1): MeshData {
  const hw = width * 0.5;
  const positions = new Float32Array([
    -hw, 0, 0,
    hw, 0, 0,
    hw, height, 0,
    -hw, height, 0,
  ]);
  const normals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);
  const uvs = new Float32Array([
    0, 1,
    1, 1,
    1, 0,
    0, 0,
  ]);
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
  return {
    positions,
    normals,
    uvs,
    indices,
    bounds: { min: [-hw, 0, 0], max: [hw, height, 0] },
    vertexCount: 4,
    indexCount: 6,
    triangleCount: 2,
  };
}

export interface ProceduralTextureSet {
  qualityTier: QualityTier;
  buildingAtlasSize: number;
  buildingAlbedo: GPUTexture;
  buildingNormal: GPUTexture;
  buildingRoughnessMetallic: GPUTexture;
  foliageLeafMask: GPUTexture;
  roadAsphalt: GPUTexture;
  whiteFallback: GPUTexture;
  linearSampler: GPUSampler;
  repeatSampler: GPUSampler;
  dispose(): void;
}

function hash2D(x: number, y: number, seed: number): number {
  let n = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

const TEXTURE_USAGE_SAMPLED_DST =
  typeof GPUTextureUsage !== 'undefined'
    ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
    : 0x06;

function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

function downsampleRgba2x2(
  src: Uint8Array,
  srcW: number,
  srcH: number,
  dst: Uint8Array,
): void {
  const dstW = Math.max(1, srcW >> 1);
  const dstH = Math.max(1, srcH >> 1);
  for (let y = 0; y < dstH; y++) {
    const sy0 = Math.min(srcH - 1, y * 2);
    const sy1 = Math.min(srcH - 1, sy0 + 1);
    const row0 = sy0 * srcW * 4;
    const row1 = sy1 * srcW * 4;
    const dstRow = y * dstW * 4;
    for (let x = 0; x < dstW; x++) {
      const sx0 = Math.min(srcW - 1, x * 2) * 4;
      const sx1 = Math.min(srcW - 1, x * 2 + 1) * 4;
      const p00 = row0 + sx0;
      const p01 = row0 + sx1;
      const p10 = row1 + sx0;
      const p11 = row1 + sx1;
      const d = dstRow + x * 4;
      dst[d] = (src[p00]! + src[p01]! + src[p10]! + src[p11]!) >> 2;
      dst[d + 1] = (src[p00 + 1]! + src[p01 + 1]! + src[p10 + 1]! + src[p11 + 1]!) >> 2;
      dst[d + 2] = (src[p00 + 2]! + src[p01 + 2]! + src[p10 + 2]! + src[p11 + 2]!) >> 2;
      dst[d + 3] = (src[p00 + 3]! + src[p01 + 3]! + src[p10 + 3]! + src[p11 + 3]!) >> 2;
    }
  }
}

function uploadRgbaTexture(
  device: GPUDevice,
  resources: IGpuResourceRegistry,
  owner: string,
  label: string,
  width: number,
  height: number,
  data: Uint8Array,
  generateMipmaps = false,
): GPUTexture {
  const canMipmap =
    generateMipmaps &&
    width === height &&
    width >= 256 &&
    isPowerOfTwo(width);
  const mipLevelCount = canMipmap ? Math.floor(Math.log2(width)) + 1 : 1;

  const texture = device.createTexture({
    label,
    size: { width, height, depthOrArrayLayers: 1 },
    mipLevelCount,
    format: 'rgba8unorm',
    usage: TEXTURE_USAGE_SAMPLED_DST,
  });

  device.queue.writeTexture(
    { texture, mipLevel: 0 },
    data.buffer,
    { offset: data.byteOffset, bytesPerRow: width * 4, rowsPerImage: height },
    { width, height, depthOrArrayLayers: 1 },
  );

  let totalBytes = width * height * 4;
  if (mipLevelCount > 1) {
    let curW = width;
    let curH = height;
    let srcBuf = data;
    const mipScratchA = new Uint8Array((width >> 1) * (height >> 1) * 4);
    const mipScratchB = new Uint8Array((width >> 2) * (height >> 2) * 4);
    for (let level = 1; level < mipLevelCount; level++) {
      const nextW = Math.max(1, curW >> 1);
      const nextH = Math.max(1, curH >> 1);
      const dstBuf = (level % 2 === 1 ? mipScratchA : mipScratchB).subarray(
        0,
        nextW * nextH * 4,
      );
      downsampleRgba2x2(srcBuf, curW, curH, dstBuf);
      device.queue.writeTexture(
        { texture, mipLevel: level },
        dstBuf.buffer,
        { offset: dstBuf.byteOffset, bytesPerRow: nextW * 4, rowsPerImage: nextH },
        { width: nextW, height: nextH, depthOrArrayLayers: 1 },
      );
      totalBytes += nextW * nextH * 4;
      srcBuf = dstBuf;
      curW = nextW;
      curH = nextH;
    }
  }

  resources.registerTexture(texture, owner, totalBytes, label);
  return texture;
}

function generateFacadeTile(
  tileSize: number,
  albedoOut: Uint8Array,
  normalOut: Uint8Array,
  rmOut: Uint8Array,
): void {
  const cellW = 32;
  const cellH = 32;

  for (let y = 0; y < tileSize; y++) {
    for (let x = 0; x < tileSize; x++) {
      const idx = (y * tileSize + x) * 4;
      const lx = x % cellW;
      const ly = y % cellH;
      const gx = Math.floor(x / cellW);
      const gy = Math.floor(y / cellH);

      const isWindow = lx >= 5 && lx < cellW - 5 && ly >= 6 && ly < cellH - 6;
      const isFrame =
        !isWindow && lx >= 3 && lx < cellW - 3 && ly >= 4 && ly < cellH - 4;
      const noise = hash2D(x, y, 101) * 18 - 9;

      if (isWindow) {
        const lit = hash2D(gx, gy, 42) > 0.65;
        const grad = (ly / cellH) * 28;
        albedoOut[idx] = Math.min(255, Math.max(0, (lit ? 195 : 58) + grad + noise * 0.4));
        albedoOut[idx + 1] = Math.min(255, Math.max(0, (lit ? 205 : 88) + grad + noise * 0.4));
        albedoOut[idx + 2] = Math.min(255, Math.max(0, (lit ? 180 : 124) + grad + noise * 0.4));
        albedoOut[idx + 3] = 255;

        normalOut[idx] = 128;
        normalOut[idx + 1] = 128;
        normalOut[idx + 2] = 255;
        normalOut[idx + 3] = 255;

        rmOut[idx] = 38;
        rmOut[idx + 1] = 210;
        rmOut[idx + 2] = 255;
        rmOut[idx + 3] = 255;
      } else if (isFrame) {
        albedoOut[idx] = 74;
        albedoOut[idx + 1] = 78;
        albedoOut[idx + 2] = 84;
        albedoOut[idx + 3] = 255;

        const nx = lx === 3 ? 96 : lx === cellW - 4 ? 160 : 128;
        const ny = ly === 4 ? 96 : ly === cellH - 5 ? 160 : 128;
        normalOut[idx] = nx;
        normalOut[idx + 1] = ny;
        normalOut[idx + 2] = 240;
        normalOut[idx + 3] = 255;

        rmOut[idx] = 110;
        rmOut[idx + 1] = 160;
        rmOut[idx + 2] = 255;
        rmOut[idx + 3] = 255;
      } else {
        const base = 168 + noise;
        albedoOut[idx] = Math.min(255, Math.max(0, base));
        albedoOut[idx + 1] = Math.min(255, Math.max(0, base - 4));
        albedoOut[idx + 2] = Math.min(255, Math.max(0, base - 10));
        albedoOut[idx + 3] = 255;

        normalOut[idx] = Math.min(255, Math.max(0, 128 + noise * 1.2));
        normalOut[idx + 1] = Math.min(255, Math.max(0, 128 - noise * 1.2));
        normalOut[idx + 2] = 250;
        normalOut[idx + 3] = 255;

        rmOut[idx] = 215;
        rmOut[idx + 1] = 12;
        rmOut[idx + 2] = 255;
        rmOut[idx + 3] = 255;
      }
    }
  }
}

function tileIntoBuffer(
  tile: Uint8Array,
  tileSize: number,
  target: Uint8Array,
  targetSize: number,
  paintExpansionSeams: boolean,
): void {
  const rowBytes = tileSize * 4;
  const fullRowBytes = targetSize * 4;
  const tilesPerAxis = Math.ceil(targetSize / tileSize);

  // Build first strip of height tileSize across full width
  for (let ty = 0; ty < tileSize && ty < targetSize; ty++) {
    const srcRow = tile.subarray(ty * rowBytes, (ty + 1) * rowBytes);
    const dstRowStart = ty * fullRowBytes;
    for (let tx = 0; tx < tilesPerAxis; tx++) {
      const dstOffset = dstRowStart + tx * rowBytes;
      const copyLen = Math.min(rowBytes, fullRowBytes - tx * rowBytes);
      target.set(copyLen === rowBytes ? srcRow : srcRow.subarray(0, copyLen), dstOffset);
    }
  }

  // Stamp the full-width strip vertically
  const stripHeight = Math.min(tileSize, targetSize);
  const stripBytes = stripHeight * fullRowBytes;
  const firstStrip = target.subarray(0, stripBytes);
  for (let ty = 1; ty < tilesPerAxis; ty++) {
    const dstY = ty * tileSize;
    if (dstY >= targetSize) break;
    const rowsLeft = Math.min(stripHeight, targetSize - dstY);
    const bytesToCopy = rowsLeft * fullRowBytes;
    target.set(
      bytesToCopy === stripBytes ? firstStrip : firstStrip.subarray(0, bytesToCopy),
      dstY * fullRowBytes,
    );
  }

  if (paintExpansionSeams) {
    // Subtle architectural expansion joint lines every 512px
    for (let sy = tileSize; sy < targetSize; sy += tileSize) {
      const rowOff = sy * fullRowBytes;
      for (let x = 0; x < targetSize; x++) {
        const p = rowOff + x * 4;
        target[p] = 86;
        target[p + 1] = 90;
        target[p + 2] = 96;
      }
    }
  }
}

let cachedFacadeTile512: {
  albedo: Uint8Array;
  normal: Uint8Array;
  rm: Uint8Array;
} | null = null;

function getFacadeTile512(): {
  albedo: Uint8Array;
  normal: Uint8Array;
  rm: Uint8Array;
} {
  if (!cachedFacadeTile512) {
    const tileBytes = 512 * 512 * 4;
    const albedo = new Uint8Array(tileBytes);
    const normal = new Uint8Array(tileBytes);
    const rm = new Uint8Array(tileBytes);
    generateFacadeTile(512, albedo, normal, rm);
    cachedFacadeTile512 = { albedo, normal, rm };
  }
  return cachedFacadeTile512;
}

/**
 * Generates procedural building facade PBR textures (albedo, normal, roughness/metallic).
 * Uses cached 512x512 tile stamping + sequential single-buffer reuse for 4K (4096x4096) atlases.
 */
export function createBuildingFacadeTextures(
  device: GPUDevice,
  resources: IGpuResourceRegistry,
  owner: string,
  size = 256,
  generateMipmaps = false,
): {
  albedo: GPUTexture;
  normal: GPUTexture;
  roughnessMetallic: GPUTexture;
} {
  if (size <= 512) {
    const pixelCount = size * size;
    const albedoData = new Uint8Array(pixelCount * 4);
    const normalData = new Uint8Array(pixelCount * 4);
    const rmData = new Uint8Array(pixelCount * 4);
    generateFacadeTile(size, albedoData, normalData, rmData);
    return {
      albedo: uploadRgbaTexture(device, resources, owner, 'proc-building-albedo', size, size, albedoData, generateMipmaps),
      normal: uploadRgbaTexture(device, resources, owner, 'proc-building-normal', size, size, normalData, generateMipmaps),
      roughnessMetallic: uploadRgbaTexture(
        device,
        resources,
        owner,
        'proc-building-rm',
        size,
        size,
        rmData,
        generateMipmaps,
      ),
    };
  }

  const tileSize = 512;
  const { albedo: tileAlbedo, normal: tileNormal, rm: tileRm } = getFacadeTile512();
  const scratch = new Uint8Array(size * size * 4);

  tileIntoBuffer(tileAlbedo, tileSize, scratch, size, true);
  const albedo = uploadRgbaTexture(
    device,
    resources,
    owner,
    `proc-building-albedo-${size}`,
    size,
    size,
    scratch,
    generateMipmaps,
  );

  tileIntoBuffer(tileNormal, tileSize, scratch, size, false);
  const normal = uploadRgbaTexture(
    device,
    resources,
    owner,
    `proc-building-normal-${size}`,
    size,
    size,
    scratch,
    generateMipmaps,
  );

  tileIntoBuffer(tileRm, tileSize, scratch, size, false);
  const roughnessMetallic = uploadRgbaTexture(
    device,
    resources,
    owner,
    `proc-building-rm-${size}`,
    size,
    size,
    scratch,
    generateMipmaps,
  );

  return { albedo, normal, roughnessMetallic };
}

/**
 * Generates an alpha-cutout foliage leaf cluster texture (RGBA8).
 */
export function createFoliageLeafTexture(
  device: GPUDevice,
  resources: IGpuResourceRegistry,
  owner: string,
  size = 128,
  generateMipmaps = false,
): GPUTexture {
  const data = new Uint8Array(size * size * 4);
  const half = size * 0.5;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const nx = (x - half) / half;
      const ny = (y - half) / half;
      const dist = Math.hypot(nx, ny);
      const angle = Math.atan2(ny, nx);

      // Multi-lobe leaf silhouette + deterministic micro-jitter
      const lobe = 0.72 + 0.18 * Math.cos(angle * 7.0) + 0.08 * Math.sin(angle * 13.0);
      const jitter = (hash2D(x, y, 777) - 0.5) * 0.14;
      const inside = dist + jitter < lobe;

      const shade = 0.75 + 0.25 * (1.0 - dist) + (hash2D(x, y, 333) - 0.5) * 0.15;
      data[idx] = Math.min(255, Math.max(0, Math.round(62 * shade)));
      data[idx + 1] = Math.min(255, Math.max(0, Math.round(148 * shade)));
      data[idx + 2] = Math.min(255, Math.max(0, Math.round(52 * shade)));
      data[idx + 3] = inside ? 255 : 0;
    }
  }

  return uploadRgbaTexture(device, resources, owner, 'proc-foliage-leaf-mask', size, size, data, generateMipmaps);
}

/**
 * Generates a procedural asphalt + lane marking texture.
 */
export function createRoadTexture(
  device: GPUDevice,
  resources: IGpuResourceRegistry,
  owner: string,
  size = 256,
  generateMipmaps = false,
): GPUTexture {
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const u = x / size;
      const v = y / size;
      const grain = (hash2D(x, y, 909) - 0.5) * 24;

      let r = 46 + grain;
      let g = 48 + grain;
      let b = 52 + grain;

      // Edge solid white lines
      if ((u > 0.04 && u < 0.065) || (u > 0.935 && u < 0.96)) {
        r = 225;
        g = 225;
        b = 220;
      } else if (Math.abs(u - 0.5) < 0.015 && (v % 0.25) < 0.14) {
        // Center dashed yellow line
        r = 232;
        g = 188;
        b = 48;
      }

      data[idx] = Math.min(255, Math.max(0, r));
      data[idx + 1] = Math.min(255, Math.max(0, g));
      data[idx + 2] = Math.min(255, Math.max(0, b));
      data[idx + 3] = 255;
    }
  }

  return uploadRgbaTexture(device, resources, owner, 'proc-road-asphalt', size, size, data, generateMipmaps);
}

export function createDefaultWhiteTexture(
  device: GPUDevice,
  resources: IGpuResourceRegistry,
  owner: string,
): GPUTexture {
  const data = new Uint8Array([255, 255, 255, 255]);
  return uploadRgbaTexture(device, resources, owner, 'proc-white-fallback', 1, 1, data);
}

export function createProceduralTextureSet(
  device: GPUDevice,
  resources: IGpuResourceRegistry,
  owner = 'procedural-textures',
  options: ProceduralTextureOptions = {},
): ProceduralTextureSet {
  const qualityTier: QualityTier =
    options.qualityTier === 'realistic-game' ? 'realistic-game' : 'standard';
  const maxDim = device.limits?.maxTextureDimension2D ?? 8192;
  const sizes = resolveProceduralAtlasSizes(maxDim, qualityTier);

  const enableMips = qualityTier === 'realistic-game';
  const building = createBuildingFacadeTextures(
    device,
    resources,
    owner,
    sizes.buildingSize,
    enableMips,
  );
  const foliageLeafMask = createFoliageLeafTexture(
    device,
    resources,
    owner,
    sizes.foliageSize,
    enableMips,
  );
  const roadAsphalt = createRoadTexture(
    device,
    resources,
    owner,
    sizes.roadSize,
    enableMips,
  );
  const whiteFallback = createDefaultWhiteTexture(device, resources, owner);

  const linearSampler = device.createSampler({
    label: 'proc-linear-clamp',
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
  });

  const repeatSampler = device.createSampler({
    label: 'proc-linear-repeat',
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    addressModeU: 'repeat',
    addressModeV: 'repeat',
    maxAnisotropy: qualityTier === 'realistic-game' ? 4 : 1,
  });

  return {
    qualityTier,
    buildingAtlasSize: sizes.buildingSize,
    buildingAlbedo: building.albedo,
    buildingNormal: building.normal,
    buildingRoughnessMetallic: building.roughnessMetallic,
    foliageLeafMask,
    roadAsphalt,
    whiteFallback,
    linearSampler,
    repeatSampler,
    dispose(): void {
      resources.destroyByOwner(owner);
    },
  };
}
