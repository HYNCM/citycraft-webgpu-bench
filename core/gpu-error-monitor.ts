import type { ErrorCounts } from '../data/schemas/types.js';
import type { IGpuErrorMonitor } from './contracts.js';

export class GpuErrorMonitor implements IGpuErrorMonitor {
  private device: GPUDevice | null = null;
  private readonly maxLogEntries: number;
  private readonly log: string[] = [];
  private counts: ErrorCounts = {
    deviceLost: 0,
    validationErrors: 0,
    shaderErrors: 0,
    allocationErrors: 0,
  };
  private lost = false;
  private disposed = false;

  private readonly handleUncapturedError = (event: GPUUncapturedErrorEvent): void => {
    if (this.disposed) {
      return;
    }

    const err = event.error;
    const message = err?.message ?? String(err ?? 'Unknown WebGPU error');
    const errorName = err?.constructor?.name ?? '';

    const isOom =
      (typeof GPUOutOfMemoryError !== 'undefined' && err instanceof GPUOutOfMemoryError) ||
      errorName === 'GPUOutOfMemoryError';

    if (isOom) {
      this.counts.allocationErrors += 1;
      this.pushLog(`[allocation] ${message}`);
      return;
    }

    this.counts.validationErrors += 1;
    this.pushLog(`[validation] ${message}`);
  };

  constructor(device?: GPUDevice, maxLogEntries = 100) {
    this.maxLogEntries = Math.max(1, maxLogEntries);
    if (device) {
      this.attach(device);
    }
  }

  attach(device: GPUDevice): void {
    if (this.disposed) {
      return;
    }
    if (this.device && this.device !== device) {
      this.device.removeEventListener('uncapturederror', this.handleUncapturedError);
    }

    this.device = device;
    device.addEventListener('uncapturederror', this.handleUncapturedError);

    void device.lost.then((info) => {
      if (this.disposed || this.device !== device) {
        return;
      }
      this.lost = true;
      this.counts.deviceLost += 1;
      const reason = info?.reason ?? 'unknown';
      const msg = info?.message ?? 'Device lost';
      this.pushLog(`[device-lost:${reason}] ${msg}`);
    });
  }

  getCounts(): ErrorCounts {
    return { ...this.counts };
  }

  getRecentErrors(): readonly string[] {
    return this.log.slice();
  }

  isDeviceLost(): boolean {
    return this.lost;
  }

  recordShaderError(message: string): void {
    if (this.disposed) {
      return;
    }
    this.counts.shaderErrors += 1;
    this.pushLog(`[shader] ${message}`);
  }

  recordAllocationError(message: string): void {
    if (this.disposed) {
      return;
    }
    this.counts.allocationErrors += 1;
    this.pushLog(`[allocation] ${message}`);
  }

  reset(): void {
    this.counts = {
      deviceLost: 0,
      validationErrors: 0,
      shaderErrors: 0,
      allocationErrors: 0,
    };
    this.log.length = 0;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.device) {
      this.device.removeEventListener('uncapturederror', this.handleUncapturedError);
      this.device = null;
    }
  }

  private pushLog(entry: string): void {
    if (this.log.length >= this.maxLogEntries) {
      this.log.shift();
    }
    this.log.push(entry);
  }
}
