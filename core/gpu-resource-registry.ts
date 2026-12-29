import type { MemoryBudgetLevel, MemorySnapshot } from '../data/schemas/types.js';
import type { GpuResourceKind, GpuResourceRecord, IGpuResourceRegistry } from './contracts.js';

interface InternalResourceEntry {
  record: GpuResourceRecord;
  resource: GPUBuffer | GPUTexture;
  capacity: number;
}

const DEFAULT_WARN_BYTES = 1.5 * 1024 * 1024 * 1024;
const DEFAULT_CRITICAL_BYTES = 2.0 * 1024 * 1024 * 1024;

export class GpuResourceRegistry implements IGpuResourceRegistry {
  private nextId = 1;
  private currentFrame = 0;
  private readonly entriesById = new Map<number, InternalResourceEntry>();
  private readonly idByResource = new Map<GPUBuffer | GPUTexture, number>();

  private gpuBufferBytes = 0;
  private gpuTextureBytes = 0;
  private activeBufferCount = 0;
  private activeTextureCount = 0;
  private resourcesCreated = 0;
  private resourcesDestroyed = 0;

  setCurrentFrame(frameIndex: number): void {
    this.currentFrame = frameIndex;
  }

  registerBuffer(
    buffer: GPUBuffer,
    owner: string,
    label?: string,
    frameIndex?: number,
  ): number {
    const existing = this.idByResource.get(buffer);
    if (existing !== undefined) {
      this.touch(existing, frameIndex ?? this.currentFrame);
      return existing;
    }

    const frame = frameIndex ?? this.currentFrame;
    const size = buffer.size;
    const id = this.nextId++;
    const record: GpuResourceRecord = {
      id,
      kind: 'buffer',
      label: label ?? buffer.label ?? '',
      owner,
      estimatedBytes: size,
      usage: buffer.usage,
      createdFrame: frame,
      lastUsedFrame: frame,
    };

    this.entriesById.set(id, { record, resource: buffer, capacity: size });
    this.idByResource.set(buffer, id);

    this.gpuBufferBytes += size;
    this.activeBufferCount += 1;
    this.resourcesCreated += 1;
    return id;
  }

  registerTexture(
    texture: GPUTexture,
    owner: string,
    estimatedBytes: number,
    label?: string,
    frameIndex?: number,
  ): number {
    const existing = this.idByResource.get(texture);
    if (existing !== undefined) {
      this.touch(existing, frameIndex ?? this.currentFrame);
      return existing;
    }

    const frame = frameIndex ?? this.currentFrame;
    const bytes = Math.max(0, estimatedBytes);
    const id = this.nextId++;
    const record: GpuResourceRecord = {
      id,
      kind: 'texture',
      label: label ?? texture.label ?? '',
      owner,
      estimatedBytes: bytes,
      usage: texture.usage,
      createdFrame: frame,
      lastUsedFrame: frame,
    };

    this.entriesById.set(id, { record, resource: texture, capacity: bytes });
    this.idByResource.set(texture, id);

    this.gpuTextureBytes += bytes;
    this.activeTextureCount += 1;
    this.resourcesCreated += 1;
    return id;
  }

  touch(id: number, frameIndex: number): void {
    const entry = this.entriesById.get(id);
    if (entry) {
      entry.record.lastUsedFrame = frameIndex;
    }
  }

  touchResource(resource: GPUBuffer | GPUTexture, frameIndex: number): void {
    const id = this.idByResource.get(resource);
    if (id !== undefined) {
      this.touch(id, frameIndex);
    }
  }

  unregister(id: number): void {
    const entry = this.entriesById.get(id);
    if (!entry) {
      return;
    }
    this.removeEntry(entry, false);
  }

  destroyBuffer(buffer: GPUBuffer): void {
    const id = this.idByResource.get(buffer);
    if (id !== undefined) {
      const entry = this.entriesById.get(id);
      if (entry) {
        this.removeEntry(entry, true);
        return;
      }
    }
    safeDestroy(buffer);
  }

  destroyTexture(texture: GPUTexture): void {
    const id = this.idByResource.get(texture);
    if (id !== undefined) {
      const entry = this.entriesById.get(id);
      if (entry) {
        this.removeEntry(entry, true);
        return;
      }
    }
    safeDestroy(texture);
  }

  destroyByOwner(owner: string): number {
    let count = 0;
    const toDestroy: InternalResourceEntry[] = [];
    for (const entry of this.entriesById.values()) {
      if (entry.record.owner === owner) {
        toDestroy.push(entry);
      }
    }

    for (const entry of toDestroy) {
      this.removeEntry(entry, true);
      count += 1;
    }
    return count;
  }

  getMemorySnapshot(): MemorySnapshot {
    const estimatedGpuBytes = this.gpuBufferBytes + this.gpuTextureBytes;
    const budgetLevel: MemoryBudgetLevel =
      estimatedGpuBytes >= DEFAULT_CRITICAL_BYTES
        ? 'critical'
        : estimatedGpuBytes >= DEFAULT_WARN_BYTES
          ? 'warning'
          : 'ok';

    const perfMemory = (
      performance as unknown as { memory?: { usedJSHeapSize?: number } }
    ).memory;
    const jsHeapUsedBytes =
      typeof perfMemory?.usedJSHeapSize === 'number'
        ? perfMemory.usedJSHeapSize
        : null;

    return {
      estimatedGpuBytes,
      gpuBufferBytes: this.gpuBufferBytes,
      gpuTextureBytes: this.gpuTextureBytes,
      cpuTypedArrayBytes: 0,
      jsHeapUsedBytes,
      activeBufferCount: this.activeBufferCount,
      activeTextureCount: this.activeTextureCount,
      resourcesCreated: this.resourcesCreated,
      resourcesDestroyed: this.resourcesDestroyed,
      budgetLevel,
    };
  }

  listRecords(): readonly GpuResourceRecord[] {
    const records: GpuResourceRecord[] = [];
    for (const entry of this.entriesById.values()) {
      records.push({ ...entry.record });
    }
    return records;
  }

  disposeAll(): void {
    const allEntries = Array.from(this.entriesById.values());
    for (const entry of allEntries) {
      this.removeEntry(entry, true);
    }
  }

  destroyAll(): void {
    this.disposeAll();
  }

  private removeEntry(entry: InternalResourceEntry, destroyGpuResource: boolean): void {
    const { record, resource } = entry;
    this.entriesById.delete(record.id);
    this.idByResource.delete(resource);

    updateCountersOnRemove(
      record.kind,
      record.estimatedBytes,
      (bytes) => {
        this.gpuBufferBytes = Math.max(0, this.gpuBufferBytes - bytes);
        this.activeBufferCount = Math.max(0, this.activeBufferCount - 1);
      },
      (bytes) => {
        this.gpuTextureBytes = Math.max(0, this.gpuTextureBytes - bytes);
        this.activeTextureCount = Math.max(0, this.activeTextureCount - 1);
      },
    );

    if (destroyGpuResource) {
      safeDestroy(resource);
      this.resourcesDestroyed += 1;
    }
  }
}

function updateCountersOnRemove(
  kind: GpuResourceKind,
  bytes: number,
  onBuffer: (bytes: number) => void,
  onTexture: (bytes: number) => void,
): void {
  if (kind === 'buffer') {
    onBuffer(bytes);
  } else if (kind === 'texture') {
    onTexture(bytes);
  }
}

function safeDestroy(resource: GPUBuffer | GPUTexture): void {
  try {
    resource.destroy();
  } catch {
    // Ignore double-destroy errors from driver/mock
  }
}
