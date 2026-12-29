import type { DeviceReport } from '../data/schemas/types.js';
import type { IGpuContext, IGpuResourceRegistry } from './contracts.js';
import { buildDeviceReport } from './gpu-capabilities.js';

export class WebGPUUnavailableError extends Error {
  readonly code = 'WEBGPU_UNAVAILABLE';

  constructor(message = 'WebGPU is not available in this browser or environment.') {
    super(message);
    this.name = 'WebGPUUnavailableError';
  }
}

export interface GpuContextOptions {
  canvas: HTMLCanvasElement;
  powerPreference?: GPUPowerPreference;
  requiredFeatures?: GPUFeatureName[];
  requiredLimits?: Record<string, number>;
  alphaMode?: GPUCanvasAlphaMode;
  registry?: IGpuResourceRegistry;
  label?: string;
}

const DEPTH_BYTES_PER_PIXEL = 4;
const RENDER_ATTACHMENT_USAGE =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.RENDER_ATTACHMENT : 0x10;

function clampRequestedLimits(
  requested: Record<string, number> | undefined,
  adapterLimits: GPUSupportedLimits,
): Record<string, number> | undefined {
  if (!requested) {
    return undefined;
  }

  const adapterRecord = adapterLimits as unknown as Record<string, unknown>;
  const clamped: Record<string, number> = {};
  let hasAny = false;

  for (const [key, value] of Object.entries(requested)) {
    const adapterValue = adapterRecord[key];
    if (typeof adapterValue !== 'number' || !Number.isFinite(value)) {
      continue;
    }
    clamped[key] = key.startsWith('min')
      ? Math.max(value, adapterValue)
      : Math.min(value, adapterValue);
    hasAny = true;
  }

  return hasAny ? clamped : undefined;
}

export class GpuContext implements IGpuContext {
  readonly adapter: GPUAdapter;
  readonly device: GPUDevice;
  readonly canvas: HTMLCanvasElement;
  readonly context: GPUCanvasContext;
  readonly presentationFormat: GPUTextureFormat;
  readonly timestampQuerySupported: boolean;
  readonly features: ReadonlySet<string>;
  readonly limits: GPUSupportedLimits;
  readonly deviceReport: DeviceReport;

  private readonly registry?: IGpuResourceRegistry;
  private readonly alphaMode: GPUCanvasAlphaMode;
  private depthTexture: GPUTexture | null = null;
  private depthWidth = 0;
  private depthHeight = 0;
  private disposed = false;

  private constructor(params: {
    adapter: GPUAdapter;
    device: GPUDevice;
    canvas: HTMLCanvasElement;
    context: GPUCanvasContext;
    presentationFormat: GPUTextureFormat;
    timestampQuerySupported: boolean;
    deviceReport: DeviceReport;
    alphaMode: GPUCanvasAlphaMode;
    registry?: IGpuResourceRegistry;
  }) {
    this.adapter = params.adapter;
    this.device = params.device;
    this.canvas = params.canvas;
    this.context = params.context;
    this.presentationFormat = params.presentationFormat;
    this.timestampQuerySupported = params.timestampQuerySupported;
    this.features = new Set<string>(params.device.features);
    this.limits = params.device.limits;
    this.deviceReport = params.deviceReport;
    this.alphaMode = params.alphaMode;
    this.registry = params.registry;
  }

  static async create(options: GpuContextOptions): Promise<GpuContext> {
    if (typeof navigator === 'undefined' || !navigator.gpu) {
      throw new WebGPUUnavailableError(
        'navigator.gpu is undefined. A WebGPU-capable browser is required.',
      );
    }

    const startMs = performance.now();
    const adapter = await navigator.gpu.requestAdapter({
      powerPreference: options.powerPreference ?? 'high-performance',
    });

    if (!adapter) {
      throw new WebGPUUnavailableError(
        'Failed to acquire a high-performance WebGPU GPUAdapter.',
      );
    }

    const requiredFeatures: GPUFeatureName[] = [];
    const timestampQueryAvailable = adapter.features.has('timestamp-query');
    if (timestampQueryAvailable) {
      requiredFeatures.push('timestamp-query');
    }

    if (options.requiredFeatures) {
      for (const feature of options.requiredFeatures) {
        if (adapter.features.has(feature) && !requiredFeatures.includes(feature)) {
          requiredFeatures.push(feature);
        }
      }
    }

    const requiredLimits = clampRequestedLimits(options.requiredLimits, adapter.limits);

    const device = await adapter.requestDevice({
      label: options.label ?? 'citycraft-webgpu-device',
      requiredFeatures,
      requiredLimits,
    });

    const deviceCreationMs = Math.max(0, performance.now() - startMs);

    const context = options.canvas.getContext('webgpu');
    if (!context) {
      device.destroy();
      throw new WebGPUUnavailableError(
        'Failed to acquire a WebGPU canvas rendering context.',
      );
    }

    const presentationFormat = navigator.gpu.getPreferredCanvasFormat();
    const alphaMode = options.alphaMode ?? 'opaque';
    context.configure({
      device,
      format: presentationFormat,
      alphaMode,
    });

    const timestampQuerySupported = device.features.has('timestamp-query');
    const deviceReport = buildDeviceReport({
      adapter,
      device,
      deviceCreationMs,
      webgpuAvailable: true,
    });

    return new GpuContext({
      adapter,
      device,
      canvas: options.canvas,
      context,
      presentationFormat,
      timestampQuerySupported,
      deviceReport,
      alphaMode,
      registry: options.registry,
    });
  }

  resize(width: number, height: number): void {
    if (this.disposed) {
      return;
    }
    const clampedW = Math.max(1, Math.floor(width));
    const clampedH = Math.max(1, Math.floor(height));

    if (this.canvas.width !== clampedW || this.canvas.height !== clampedH) {
      this.canvas.width = clampedW;
      this.canvas.height = clampedH;
      this.context.configure({
        device: this.device,
        format: this.presentationFormat,
        alphaMode: this.alphaMode,
      });
      this.destroyCachedDepthTexture();
    }
  }

  getCurrentTexture(): GPUTexture {
    return this.context.getCurrentTexture();
  }

  createDepthTexture(
    width: number,
    height: number,
    owner = 'gpu-context',
    label = 'depth24plus',
  ): GPUTexture {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    const texture = this.device.createTexture({
      label,
      size: { width: w, height: h, depthOrArrayLayers: 1 },
      format: 'depth24plus',
      usage: RENDER_ATTACHMENT_USAGE,
    });
    const estimatedBytes = w * h * DEPTH_BYTES_PER_PIXEL;
    this.registry?.registerTexture(texture, owner, estimatedBytes, label);
    return texture;
  }

  getOrCreateDepthTexture(
    width = this.canvas.width,
    height = this.canvas.height,
    owner = 'gpu-context',
  ): GPUTexture {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));

    if (this.depthTexture && this.depthWidth === w && this.depthHeight === h) {
      return this.depthTexture;
    }

    this.destroyCachedDepthTexture();
    this.depthTexture = this.createDepthTexture(w, h, owner, 'canvas-depth24plus');
    this.depthWidth = w;
    this.depthHeight = h;
    return this.depthTexture;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.destroyCachedDepthTexture();
    try {
      this.context.unconfigure();
    } catch {
      // Ignore unconfigure errors on teardown
    }
    this.device.destroy();
  }

  private destroyCachedDepthTexture(): void {
    if (!this.depthTexture) {
      return;
    }
    if (this.registry) {
      this.registry.destroyTexture(this.depthTexture);
    } else {
      this.depthTexture.destroy();
    }
    this.depthTexture = null;
    this.depthWidth = 0;
    this.depthHeight = 0;
  }
}
