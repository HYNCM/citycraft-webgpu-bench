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
import type { MeshData } from '../../data/schemas/types.js';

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
    GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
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
    GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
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

function uploadRgbaTexture(
  device: GPUDevice,
  resources: IGpuResourceRegistry,
  owner: string,
  label: string,
  width: number,
  height: number,
  data: Uint8Array,
): GPUTexture {
  const texture = device.createTexture({
    label,
    size: { width, height, depthOrArrayLayers: 1 },
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });

  device.queue.writeTexture(
    { texture },
    data.buffer,
    { offset: data.byteOffset, bytesPerRow: width * 4, rowsPerImage: height },
    { width, height, depthOrArrayLayers: 1 },
  );

  resources.registerTexture(texture, owner, width * height * 4, label);
  return texture;
}

/**
 * Generates procedural building facade PBR textures (albedo, normal, roughness/metallic).
 */
export function createBuildingFacadeTextures(
  device: GPUDevice,
  resources: IGpuResourceRegistry,
  owner: string,
  size = 256,
): {
  albedo: GPUTexture;
  normal: GPUTexture;
  roughnessMetallic: GPUTexture;
} {
  const pixelCount = size * size;
  const albedoData = new Uint8Array(pixelCount * 4);
  const normalData = new Uint8Array(pixelCount * 4);
  const rmData = new Uint8Array(pixelCount * 4);

  const cellW = 32;
  const cellH = 32;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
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
        albedoData[idx] = Math.min(255, Math.max(0, (lit ? 195 : 58) + grad + noise * 0.4));
        albedoData[idx + 1] = Math.min(255, Math.max(0, (lit ? 205 : 88) + grad + noise * 0.4));
        albedoData[idx + 2] = Math.min(255, Math.max(0, (lit ? 180 : 124) + grad + noise * 0.4));
        albedoData[idx + 3] = 255;

        // Smooth recessed glass normal
        normalData[idx] = 128;
        normalData[idx + 1] = 128;
        normalData[idx + 2] = 255;
        normalData[idx + 3] = 255;

        // Low roughness, moderate-high metallic for glass
        rmData[idx] = 38; // roughness ~0.15
        rmData[idx + 1] = 210; // metallic ~0.82
        rmData[idx + 2] = 255;
        rmData[idx + 3] = 255;
      } else if (isFrame) {
        albedoData[idx] = 74;
        albedoData[idx + 1] = 78;
        albedoData[idx + 2] = 84;
        albedoData[idx + 3] = 255;

        // Beveled frame normal
        const nx = lx === 3 ? 96 : lx === cellW - 4 ? 160 : 128;
        const ny = ly === 4 ? 96 : ly === cellH - 5 ? 160 : 128;
        normalData[idx] = nx;
        normalData[idx + 1] = ny;
        normalData[idx + 2] = 240;
        normalData[idx + 3] = 255;

        rmData[idx] = 110;
        rmData[idx + 1] = 160;
        rmData[idx + 2] = 255;
        rmData[idx + 3] = 255;
      } else {
        const base = 168 + noise;
        albedoData[idx] = Math.min(255, Math.max(0, base));
        albedoData[idx + 1] = Math.min(255, Math.max(0, base - 4));
        albedoData[idx + 2] = Math.min(255, Math.max(0, base - 10));
        albedoData[idx + 3] = 255;

        normalData[idx] = Math.min(255, Math.max(0, 128 + noise * 1.2));
        normalData[idx + 1] = Math.min(255, Math.max(0, 128 - noise * 1.2));
        normalData[idx + 2] = 250;
        normalData[idx + 3] = 255;

        // Rough concrete
        rmData[idx] = 215;
        rmData[idx + 1] = 12;
        rmData[idx + 2] = 255;
        rmData[idx + 3] = 255;
      }
    }
  }

  return {
    albedo: uploadRgbaTexture(device, resources, owner, 'proc-building-albedo', size, size, albedoData),
    normal: uploadRgbaTexture(device, resources, owner, 'proc-building-normal', size, size, normalData),
    roughnessMetallic: uploadRgbaTexture(
      device,
      resources,
      owner,
      'proc-building-rm',
      size,
      size,
      rmData,
    ),
  };
}

/**
 * Generates an alpha-cutout foliage leaf cluster texture (RGBA8).
 */
export function createFoliageLeafTexture(
  device: GPUDevice,
  resources: IGpuResourceRegistry,
  owner: string,
  size = 128,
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

  return uploadRgbaTexture(device, resources, owner, 'proc-foliage-leaf-mask', size, size, data);
}

/**
 * Generates a procedural asphalt + lane marking texture.
 */
export function createRoadTexture(
  device: GPUDevice,
  resources: IGpuResourceRegistry,
  owner: string,
  size = 256,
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

  return uploadRgbaTexture(device, resources, owner, 'proc-road-asphalt', size, size, data);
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
): ProceduralTextureSet {
  const building = createBuildingFacadeTextures(device, resources, owner);
  const foliageLeafMask = createFoliageLeafTexture(device, resources, owner);
  const roadAsphalt = createRoadTexture(device, resources, owner);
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
  });

  return {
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
