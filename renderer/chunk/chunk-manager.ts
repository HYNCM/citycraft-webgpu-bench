import type { ICounterTracker, IGpuResourceRegistry } from '../../core/contracts.js';
import {
  INSTANCE_BYTE_STRIDE,
  INSTANCE_FLOATS,
  type ChunkMetadata,
  type CityLayoutData,
} from '../../data/schemas/types.js';

export interface ChunkManagerOptions {
  chunkSizeMeters?: number;
  gridCols?: number;
  gridRows?: number;
  viewRadiusMeters?: number;
  maxResidentChunks?: number;
}

export interface ChunkGpuResidency {
  readonly chunkId: number;
  readonly owner: string;
  lastUsedFrame: number;
  buildingCount: number;
  treeCount: number;
  roadSegmentCount: number;
  uploadedBytes: number;
  buildingBuffer: GPUBuffer | null;
  treeBuffer: GPUBuffer | null;
}

export interface ChunkManagerStats {
  chunkLoads: number;
  chunkEvictions: number;
  duplicateLoads: number;
  residentChunks: number;
  totalChunks: number;
  loadMs: number;
  lastFrameLoadMs: number;
  totalUploadBytes: number;
}

/**
 * 256m x 256m chunk residency manager (default 20 x 20 = 400 chunks).
 * Loads GPU buffers on demand when chunks enter view radius and evicts
 * distant chunks via LRU cap while preserving logical CityLayoutData.
 */
export class ChunkManager {
  public readonly chunkSizeMeters: number;
  public readonly gridCols: number;
  public readonly gridRows: number;
  public readonly viewRadiusMeters: number;
  public readonly maxResidentChunks: number;

  private readonly resident = new Map<number, ChunkGpuResidency>();
  private readonly loadedHistory = new Set<number>();
  private readonly desiredSet = new Set<number>();
  private readonly evictCandidates: ChunkGpuResidency[] = [];

  private chunkLoads = 0;
  private chunkEvictions = 0;
  private duplicateLoads = 0;
  private totalLoadMs = 0;
  private lastFrameLoadMs = 0;
  private totalUploadBytes = 0;

  constructor(options: ChunkManagerOptions = {}) {
    this.chunkSizeMeters = options.chunkSizeMeters ?? 256;
    this.gridCols = options.gridCols ?? 20;
    this.gridRows = options.gridRows ?? 20;
    this.viewRadiusMeters = options.viewRadiusMeters ?? 900;
    this.maxResidentChunks = options.maxResidentChunks ?? 64;
  }

  public isResident(chunkId: number): boolean {
    return this.resident.has(chunkId);
  }

  public getResidency(chunkId: number): ChunkGpuResidency | undefined {
    return this.resident.get(chunkId);
  }

  public getResidentChunkIds(): number[] {
    return Array.from(this.resident.keys());
  }

  public getStats(): ChunkManagerStats {
    return {
      chunkLoads: this.chunkLoads,
      chunkEvictions: this.chunkEvictions,
      duplicateLoads: this.duplicateLoads,
      residentChunks: this.resident.size,
      totalChunks: this.gridCols * this.gridRows,
      loadMs: this.totalLoadMs,
      lastFrameLoadMs: this.lastFrameLoadMs,
      totalUploadBytes: this.totalUploadBytes,
    };
  }

  public updateResidency(
    cameraX: number,
    cameraZ: number,
    frameIndex: number,
    city: CityLayoutData,
    device: GPUDevice,
    resources: IGpuResourceRegistry,
    counters?: ICounterTracker,
    overrideRadiusMeters?: number,
  ): void {
    const t0 = performance.now();
    const radius = overrideRadiusMeters ?? this.viewRadiusMeters;
    const radiusSq = radius * radius;
    const chunks = city.chunks;

    this.desiredSet.clear();

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const dx = chunk.center[0] - cameraX;
      const dz = chunk.center[2] - cameraZ;
      if (dx * dx + dz * dz <= radiusSq) {
        this.desiredSet.add(chunk.id);
        const existing = this.resident.get(chunk.id);
        if (existing) {
          existing.lastUsedFrame = frameIndex;
        } else {
          this.loadChunk(chunk, frameIndex, city, device, resources, counters);
        }
      }
    }

    // Evict distant chunks if over LRU cap
    if (this.resident.size > this.maxResidentChunks) {
      this.evictCandidates.length = 0;
      for (const entry of this.resident.values()) {
        if (!this.desiredSet.has(entry.chunkId)) {
          this.evictCandidates.push(entry);
        }
      }

      // Oldest lastUsedFrame first
      this.evictCandidates.sort((a, b) => a.lastUsedFrame - b.lastUsedFrame);

      let idx = 0;
      while (
        this.resident.size > this.maxResidentChunks &&
        idx < this.evictCandidates.length
      ) {
        this.evictChunk(this.evictCandidates[idx].chunkId, resources);
        idx++;
      }

      // If still over cap (e.g. radius covers more than maxResidentChunks), evict oldest overall
      if (this.resident.size > this.maxResidentChunks) {
        this.evictCandidates.length = 0;
        for (const entry of this.resident.values()) {
          this.evictCandidates.push(entry);
        }
        this.evictCandidates.sort((a, b) => a.lastUsedFrame - b.lastUsedFrame);
        let j = 0;
        while (
          this.resident.size > this.maxResidentChunks &&
          j < this.evictCandidates.length
        ) {
          this.evictChunk(this.evictCandidates[j].chunkId, resources);
          j++;
        }
      }
    }

    const elapsed = performance.now() - t0;
    this.lastFrameLoadMs = elapsed;
    this.totalLoadMs += elapsed;

    counters?.setSceneCounts(
      0,
      this.resident.size,
      this.desiredSet.size,
    );
  }

  private loadChunk(
    chunk: ChunkMetadata,
    frameIndex: number,
    city: CityLayoutData,
    device: GPUDevice,
    resources: IGpuResourceRegistry,
    counters?: ICounterTracker,
  ): void {
    const owner = `chunk:${chunk.id}`;
    if (this.loadedHistory.has(chunk.id) && this.resident.has(chunk.id)) {
      this.duplicateLoads++;
      return;
    }

    let uploadedBytes = 0;
    let buildingBuffer: GPUBuffer | null = null;
    let treeBuffer: GPUBuffer | null = null;

    if (chunk.buildingCount > 0) {
      const byteLength = chunk.buildingCount * INSTANCE_BYTE_STRIDE;
      buildingBuffer = device.createBuffer({
        label: `chunk-${chunk.id}-buildings`,
        size: Math.max(32, byteLength),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      resources.registerBuffer(
        buildingBuffer,
        owner,
        `chunk-${chunk.id}-buildings`,
        frameIndex,
      );

      const floatOffset = chunk.buildingStart * INSTANCE_FLOATS;
      device.queue.writeBuffer(
        buildingBuffer,
        0,
        city.buildings.packed.buffer,
        city.buildings.packed.byteOffset + floatOffset * 4,
        byteLength,
      );
      uploadedBytes += byteLength;
    }

    if (chunk.treeCount > 0) {
      const byteLength = chunk.treeCount * INSTANCE_BYTE_STRIDE;
      treeBuffer = device.createBuffer({
        label: `chunk-${chunk.id}-trees`,
        size: Math.max(32, byteLength),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      resources.registerBuffer(
        treeBuffer,
        owner,
        `chunk-${chunk.id}-trees`,
        frameIndex,
      );

      const floatOffset = chunk.treeStart * INSTANCE_FLOATS;
      device.queue.writeBuffer(
        treeBuffer,
        0,
        city.trees.packed.buffer,
        city.trees.packed.byteOffset + floatOffset * 4,
        byteLength,
      );
      uploadedBytes += byteLength;
    }

    if (uploadedBytes > 0) {
      counters?.recordBufferUpload(uploadedBytes);
      this.totalUploadBytes += uploadedBytes;
    }

    this.resident.set(chunk.id, {
      chunkId: chunk.id,
      owner,
      lastUsedFrame: frameIndex,
      buildingCount: chunk.buildingCount,
      treeCount: chunk.treeCount,
      roadSegmentCount: chunk.roadSegmentIds.length,
      uploadedBytes,
      buildingBuffer,
      treeBuffer,
    });

    this.loadedHistory.add(chunk.id);
    this.chunkLoads++;
    chunk.dirty = false;
  }

  public evictChunk(chunkId: number, resources: IGpuResourceRegistry): boolean {
    const entry = this.resident.get(chunkId);
    if (!entry) return false;
    resources.destroyByOwner(entry.owner);
    this.resident.delete(chunkId);
    this.chunkEvictions++;
    return true;
  }

  public dispose(resources: IGpuResourceRegistry): void {
    for (const entry of this.resident.values()) {
      resources.destroyByOwner(entry.owner);
    }
    this.resident.clear();
  }
}
