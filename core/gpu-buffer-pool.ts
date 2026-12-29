import type { IGpuBufferPool } from './contracts.js';
import type { GpuResourceRegistry } from './gpu-resource-registry.js';

interface PooledBufferEntry {
  buffer: GPUBuffer;
  bucketKey: string;
  capacity: number;
  usage: GPUBufferUsageFlags;
  inUse: boolean;
  releasedFrame: number;
}

export interface BufferPoolStats {
  hits: number;
  misses: number;
  pooledCount: number;
  inUseCount: number;
}

export function nextPowerOfTwo(value: number): number {
  const clamped = Math.max(1, Math.ceil(value));
  let power = 1;
  while (power < clamped) {
    power *= 2;
  }
  return power;
}

export class GpuBufferPool implements IGpuBufferPool {
  private readonly device: GPUDevice;
  private readonly registry?: GpuResourceRegistry;
  private readonly minBucketBytes: number;

  private readonly freeBuckets = new Map<string, PooledBufferEntry[]>();
  private readonly entriesByBuffer = new Map<GPUBuffer, PooledBufferEntry>();

  private currentFrame = 0;
  private hits = 0;
  private misses = 0;

  constructor(
    device: GPUDevice,
    registry?: GpuResourceRegistry,
    minBucketBytes = 16,
  ) {
    this.device = device;
    this.registry = registry;
    this.minBucketBytes = Math.max(4, nextPowerOfTwo(minBucketBytes));
  }

  setCurrentFrame(frameIndex: number): void {
    this.currentFrame = frameIndex;
  }

  acquire(
    byteLength: number,
    usage: GPUBufferUsageFlags,
    owner: string,
    label?: string,
  ): GPUBuffer {
    const capacity = Math.max(this.minBucketBytes, nextPowerOfTwo(byteLength));
    const bucketKey = `${usage}:${capacity}`;
    const bucket = this.freeBuckets.get(bucketKey);

    if (bucket && bucket.length > 0) {
      const entry = bucket.pop()!;
      entry.inUse = true;
      this.hits += 1;
      this.registry?.touchResource(entry.buffer, this.currentFrame);
      return entry.buffer;
    }

    this.misses += 1;
    const buffer = this.device.createBuffer({
      size: capacity,
      usage,
      label: label ?? `pool:${owner}:${capacity}`,
    });

    this.registry?.registerBuffer(buffer, owner, label, this.currentFrame);

    const entry: PooledBufferEntry = {
      buffer,
      bucketKey,
      capacity,
      usage,
      inUse: true,
      releasedFrame: this.currentFrame,
    };
    this.entriesByBuffer.set(buffer, entry);
    return buffer;
  }

  release(buffer: GPUBuffer): void {
    const entry = this.entriesByBuffer.get(buffer);
    if (!entry || !entry.inUse) {
      return;
    }

    entry.inUse = false;
    entry.releasedFrame = this.currentFrame;

    let bucket = this.freeBuckets.get(entry.bucketKey);
    if (!bucket) {
      bucket = [];
      this.freeBuckets.set(entry.bucketKey, bucket);
    }
    bucket.push(entry);
  }

  trimUnused(maxIdleFrames: number, currentFrame: number): number {
    let trimmed = 0;
    for (const [bucketKey, bucket] of this.freeBuckets.entries()) {
      for (let i = bucket.length - 1; i >= 0; i -= 1) {
        const entry = bucket[i];
        if (currentFrame - entry.releasedFrame > maxIdleFrames) {
          bucket.splice(i, 1);
          this.destroyEntry(entry);
          trimmed += 1;
        }
      }
      if (bucket.length === 0) {
        this.freeBuckets.delete(bucketKey);
      }
    }
    return trimmed;
  }

  getStats(): BufferPoolStats {
    let pooledCount = 0;
    for (const bucket of this.freeBuckets.values()) {
      pooledCount += bucket.length;
    }
    const inUseCount = this.entriesByBuffer.size - pooledCount;
    return {
      hits: this.hits,
      misses: this.misses,
      pooledCount,
      inUseCount,
    };
  }

  dispose(): void {
    const all = Array.from(this.entriesByBuffer.values());
    for (const entry of all) {
      this.destroyEntry(entry);
    }
    this.freeBuckets.clear();
    this.entriesByBuffer.clear();
  }

  private destroyEntry(entry: PooledBufferEntry): void {
    this.entriesByBuffer.delete(entry.buffer);
    if (this.registry) {
      this.registry.destroyBuffer(entry.buffer);
    } else {
      entry.buffer.destroy();
    }
  }
}
