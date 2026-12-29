import type { IGpuTimer } from '../core/contracts.js';

const READBACK_RING_SLOTS = 4;
const MAX_PASSES_PER_FRAME = 16;
const QUERIES_PER_PASS = 2;
const MAX_QUERIES_PER_FRAME = MAX_PASSES_PER_FRAME * QUERIES_PER_PASS;
const QUERY_BYTE_SIZE = 8;
const RESOLVE_BUFFER_SIZE = MAX_QUERIES_PER_FRAME * QUERY_BYTE_SIZE;

type SlotState = 'idle' | 'pending-map' | 'mapping';

interface ReadbackSlot {
  buffer: GPUBuffer;
  state: SlotState;
  queryCount: number;
}

/**
 * Non-blocking WebGPU timestamp-query timer using a 4-slot MAP_READ ring buffer.
 * When `timestamp-query` is unavailable, `available` is `false` and `getLastFrameGpuMs()`
 * always returns `null` (never faked with CPU `performance.now()`).
 */
export class WebGpuTimer implements IGpuTimer {
  readonly available: boolean;

  private readonly querySet: GPUQuerySet | null = null;
  private readonly resolveBuffer: GPUBuffer | null = null;
  private readonly slots: ReadbackSlot[] = [];
  private readonly passNames: string[] = new Array(MAX_PASSES_PER_FRAME);

  private activePassCount = 0;
  private ringHead = 0;
  private lastFrameGpuMs: number | null = null;
  private lastPassBreakdown: Record<string, number> = {};
  private disposed = false;

  constructor(device: GPUDevice) {
    const supported = device.features.has('timestamp-query');
    if (!supported) {
      this.available = false;
      return;
    }

    try {
      this.querySet = device.createQuerySet({
        label: 'gpu-timer-query-set',
        type: 'timestamp',
        count: MAX_QUERIES_PER_FRAME,
      });

      this.resolveBuffer = device.createBuffer({
        label: 'gpu-timer-resolve-buffer',
        size: RESOLVE_BUFFER_SIZE,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });

      for (let i = 0; i < READBACK_RING_SLOTS; i++) {
        const buffer = device.createBuffer({
          label: `gpu-timer-readback-${i}`,
          size: RESOLVE_BUFFER_SIZE,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        });
        this.slots.push({
          buffer,
          state: 'idle',
          queryCount: 0,
        });
      }
      this.available = true;
    } catch {
      this.available = false;
      this.dispose();
    }
  }

  beginFrame(_encoder: GPUCommandEncoder): void {
    this.activePassCount = 0;
  }

  getPassTimestampWrites(
    passName: string,
  ): GPURenderPassTimestampWrites | GPUComputePassTimestampWrites | undefined {
    if (!this.available || this.disposed || !this.querySet) {
      return undefined;
    }
    if (this.activePassCount >= MAX_PASSES_PER_FRAME) {
      return undefined;
    }
    const passIdx = this.activePassCount;
    this.passNames[passIdx] = passName;
    this.activePassCount++;

    const beginningOfPassWriteIndex = passIdx * QUERIES_PER_PASS;
    const endOfPassWriteIndex = beginningOfPassWriteIndex + 1;
    return {
      querySet: this.querySet,
      beginningOfPassWriteIndex,
      endOfPassWriteIndex,
    };
  }

  endFrame(encoder: GPUCommandEncoder): void {
    if (!this.available || this.disposed || !this.querySet || !this.resolveBuffer) {
      return;
    }
    if (this.activePassCount === 0) {
      return;
    }

    const slot = this.slots[this.ringHead];
    if (!slot || slot.state !== 'idle') {
      // All ring slots busy; drop this frame's GPU timestamp sample rather than blocking.
      return;
    }

    const queryCount = this.activePassCount * QUERIES_PER_PASS;
    const byteSize = queryCount * QUERY_BYTE_SIZE;
    encoder.resolveQuerySet(this.querySet, 0, queryCount, this.resolveBuffer, 0);
    encoder.copyBufferToBuffer(this.resolveBuffer, 0, slot.buffer, 0, byteSize);

    slot.queryCount = queryCount;
    slot.state = 'pending-map';
    this.ringHead = (this.ringHead + 1) % READBACK_RING_SLOTS;
  }

  /**
   * Kick off non-blocking async readback for any pending ring slots.
   * Should be called after `device.queue.submit(...)`.
   */
  pollResults(): void {
    if (!this.available || this.disposed) {
      return;
    }

    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (slot.state !== 'pending-map') {
        continue;
      }

      slot.state = 'mapping';
      const queryCount = slot.queryCount;
      const passNamesSnapshot = this.passNames.slice(0, queryCount / QUERIES_PER_PASS);

      slot.buffer
        .mapAsync(GPUMapMode.READ, 0, queryCount * QUERY_BYTE_SIZE)
        .then(() => {
          if (this.disposed) {
            try {
              slot.buffer.unmap();
            } catch {
              // ignore on disposed
            }
            slot.state = 'idle';
            return;
          }

          const mapped = slot.buffer.getMappedRange(0, queryCount * QUERY_BYTE_SIZE);
          const timestamps = new BigInt64Array(mapped);

          let totalMs = 0;
          const breakdown: Record<string, number> = {};
          const passCount = Math.floor(queryCount / QUERIES_PER_PASS);

          for (let p = 0; p < passCount; p++) {
            const startNs = timestamps[p * 2];
            const endNs = timestamps[p * 2 + 1];
            const deltaNs = endNs >= startNs ? Number(endNs - startNs) : 0;
            const ms = deltaNs / 1_000_000;
            if (Number.isFinite(ms) && ms >= 0) {
              totalMs += ms;
              const name = passNamesSnapshot[p] ?? `pass-${p}`;
              breakdown[name] = (breakdown[name] ?? 0) + ms;
            }
          }

          slot.buffer.unmap();
          slot.state = 'idle';
          this.lastFrameGpuMs = totalMs;
          this.lastPassBreakdown = breakdown;
        })
        .catch(() => {
          slot.state = 'idle';
        });
    }
  }

  getLastFrameGpuMs(): number | null {
    return this.available ? this.lastFrameGpuMs : null;
  }

  getLastPassBreakdown(): Readonly<Record<string, number>> {
    return this.lastPassBreakdown;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.querySet?.destroy();
    this.resolveBuffer?.destroy();
    for (const slot of this.slots) {
      slot.buffer.destroy();
    }
    this.slots.length = 0;
    this.lastFrameGpuMs = null;
  }
}

/**
 * Explicit no-op GPU timer for environments without `timestamp-query`.
 */
export class NullGpuTimer implements IGpuTimer {
  readonly available = false;

  beginFrame(_encoder: GPUCommandEncoder): void {}
  endFrame(_encoder: GPUCommandEncoder): void {}
  getPassTimestampWrites(_passName: string): undefined {
    return undefined;
  }
  pollResults(): void {}
  getLastFrameGpuMs(): null {
    return null;
  }
  dispose(): void {}
}

export function createGpuTimer(device: GPUDevice | null | undefined): IGpuTimer {
  if (!device || !device.features.has('timestamp-query')) {
    return new NullGpuTimer();
  }
  return new WebGpuTimer(device);
}
