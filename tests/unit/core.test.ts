import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BindGroupCache,
  FrameScheduler,
  GpuBufferPool,
  GpuContext,
  GpuErrorMonitor,
  GpuResourceRegistry,
  PipelineCache,
  WebGPUUnavailableError,
  buildDeviceReport,
  buildUnavailableDeviceReport,
  detectBrowser,
  detectPlatform,
  extractAdapterInfo,
  nextPowerOfTwo,
} from '../../core/index.js';

interface MockBuffer extends GPUBuffer {
  destroyed: boolean;
}

interface MockTexture extends GPUTexture {
  destroyed: boolean;
}

function createMockBuffer(size: number, usage: number, label = ''): MockBuffer {
  const buf = {
    size,
    usage,
    label,
    mapState: 'unmapped' as GPUBufferMapState,
    destroyed: false,
    destroy: vi.fn(() => {
      buf.destroyed = true;
    }),
    getMappedRange: vi.fn(),
    mapAsync: vi.fn(),
    unmap: vi.fn(),
  };
  return buf as unknown as MockBuffer;
}

function createMockTexture(
  width: number,
  height: number,
  format: GPUTextureFormat,
  usage: number,
  label = '',
): MockTexture {
  const tex = {
    width,
    height,
    depthOrArrayLayers: 1,
    mipLevelCount: 1,
    sampleCount: 1,
    dimension: '2d' as GPUTextureDimension,
    format,
    usage,
    label,
    destroyed: false,
    createView: vi.fn(() => ({}) as GPUTextureView),
    destroy: vi.fn(() => {
      tex.destroyed = true;
    }),
  };
  return tex as unknown as MockTexture;
}

function createMockDevice(featuresList: string[] = []) {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  let resolveLost!: (info: GPUDeviceLostInfo) => void;
  const lostPromise = new Promise<GPUDeviceLostInfo>((resolve) => {
    resolveLost = resolve;
  });

  const limits = {
    maxTextureDimension2D: 8192,
    maxBufferSize: 268435456,
    maxStorageBufferBindingSize: 134217728,
    minUniformBufferOffsetAlignment: 256,
    minStorageBufferOffsetAlignment: 256,
  } as unknown as GPUSupportedLimits;

  const device = {
    label: 'mock-device',
    features: new Set<string>(featuresList) as unknown as GPUSupportedFeatures,
    limits,
    lost: lostPromise,
    queue: {
      submit: vi.fn(),
      writeBuffer: vi.fn(),
      onSubmittedWorkDone: vi.fn(async () => undefined),
    },
    createBuffer: vi.fn((desc: GPUBufferDescriptor) =>
      createMockBuffer(desc.size, desc.usage, desc.label),
    ),
    createTexture: vi.fn((desc: GPUTextureDescriptor) => {
      const size = desc.size as GPUExtent3DDictStrict;
      return createMockTexture(
        size.width,
        size.height ?? 1,
        desc.format,
        desc.usage,
        desc.label,
      );
    }),
    createShaderModule: vi.fn((desc: GPUShaderModuleDescriptor) => ({
      label: desc.label ?? '',
      getCompilationInfo: vi.fn(async () => ({ messages: [] })),
    })),
    addEventListener: vi.fn((type: string, cb: (event: unknown) => void) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    }),
    removeEventListener: vi.fn((type: string, cb: (event: unknown) => void) => {
      listeners.get(type)?.delete(cb);
    }),
    destroy: vi.fn(),
  } as unknown as GPUDevice;

  const emit = (type: string, event: unknown) => {
    listeners.get(type)?.forEach((cb) => cb(event));
  };

  const triggerLost = (reason: GPUDeviceLostReason, message: string) => {
    resolveLost({ reason, message } as GPUDeviceLostInfo);
  };

  return { device, emit, triggerLost };
}

function createMockAdapter(
  featuresList: string[] = ['timestamp-query'],
  limitsOverrides: Record<string, number> = {},
) {
  const limits = {
    maxTextureDimension2D: 8192,
    maxBufferSize: 268435456,
    maxStorageBufferBindingSize: 134217728,
    minUniformBufferOffsetAlignment: 256,
    ...limitsOverrides,
  } as unknown as GPUSupportedLimits;

  const { device } = createMockDevice(featuresList);

  const adapter = {
    features: new Set<string>(featuresList) as unknown as GPUSupportedFeatures,
    limits,
    info: {
      vendor: 'nvidia',
      architecture: 'turing',
      device: 'GTX 1650 Ti',
      description: 'Mock NVIDIA GTX 1650 Ti',
      isFallbackAdapter: false,
    },
    requestDevice: vi.fn(async (desc?: GPUDeviceDescriptor) => {
      const requested = Array.from(desc?.requiredFeatures ?? []);
      const mock = createMockDevice(requested);
      return mock.device;
    }),
  } as unknown as GPUAdapter;

  return { adapter, device };
}

beforeEach(() => {
  vi.stubGlobal('GPUBufferUsage', {
    MAP_READ: 0x0001,
    MAP_WRITE: 0x0002,
    COPY_SRC: 0x0004,
    COPY_DST: 0x0008,
    INDEX: 0x0010,
    VERTEX: 0x0020,
    UNIFORM: 0x0040,
    STORAGE: 0x0080,
    INDIRECT: 0x0100,
    QUERY_RESOLVE: 0x0200,
  });
  vi.stubGlobal('GPUTextureUsage', {
    COPY_SRC: 0x01,
    COPY_DST: 0x02,
    TEXTURE_BINDING: 0x04,
    STORAGE_BINDING: 0x08,
    RENDER_ATTACHMENT: 0x10,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('gpu-capabilities', () => {
  it('detects platform and browser from user agent', () => {
    const winUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    expect(detectPlatform(winUa)).toEqual({
      platform: 'windows',
      osVersion: 'Windows NT 10.0',
    });
    expect(detectBrowser(winUa)).toEqual({
      browser: 'Chrome',
      browserVersion: '131.0.0.0',
    });

    const macUa =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0';
    expect(detectPlatform(macUa)).toEqual({
      platform: 'macos',
      osVersion: '10.15.7',
    });
    expect(detectBrowser(macUa)).toEqual({
      browser: 'Edge',
      browserVersion: '130.0.0.0',
    });
  });

  it('extracts adapter info safely and builds DeviceReport', () => {
    const { adapter, device } = createMockAdapter(['timestamp-query', 'indirect-first-instance']);
    const info = extractAdapterInfo(adapter);
    expect(info.vendor).toBe('nvidia');
    expect(info.device).toBe('GTX 1650 Ti');
    expect(info.isFallbackAdapter).toBe('false');

    const report = buildDeviceReport({
      adapter,
      device,
      deviceCreationMs: 12.5,
      webgpuAvailable: true,
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0.0.0',
    });

    expect(report.webgpuAvailable).toBe(true);
    expect(report.timestampQuery).toBe(true);
    expect(report.deviceCreationMs).toBe(12.5);
    expect(report.features).toEqual(['indirect-first-instance', 'timestamp-query']);
    expect(report.limits.maxTextureDimension2D).toBe(8192);
  });

  it('builds unavailable device report with error', () => {
    const report = buildUnavailableDeviceReport('navigator.gpu missing', '');
    expect(report.webgpuAvailable).toBe(false);
    expect(report.timestampQuery).toBe(false);
    expect(report.error).toBe('navigator.gpu missing');
  });
});

describe('GpuContext', () => {
  it('throws WebGPUUnavailableError when navigator.gpu is missing', async () => {
    vi.stubGlobal('navigator', {});
    const canvas = { getContext: vi.fn() } as unknown as HTMLCanvasElement;

    await expect(GpuContext.create({ canvas })).rejects.toBeInstanceOf(
      WebGPUUnavailableError,
    );
  });

  it('throws WebGPUUnavailableError when requestAdapter returns null', async () => {
    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter: vi.fn(async () => null),
        getPreferredCanvasFormat: vi.fn(() => 'bgra8unorm'),
      },
    });
    const canvas = { getContext: vi.fn() } as unknown as HTMLCanvasElement;

    await expect(GpuContext.create({ canvas })).rejects.toBeInstanceOf(
      WebGPUUnavailableError,
    );
  });

  it('initializes WebGPU, clamps limits, requests timestamp-query conditionally, and registers depth texture', async () => {
    const { adapter } = createMockAdapter(['timestamp-query']);
    const requestAdapter = vi.fn(async () => adapter);
    vi.stubGlobal('navigator', {
      userAgent: 'Chrome/131.0.0.0',
      gpu: {
        requestAdapter,
        getPreferredCanvasFormat: vi.fn(() => 'bgra8unorm' as GPUTextureFormat),
      },
    });

    const canvasCtx = {
      configure: vi.fn(),
      unconfigure: vi.fn(),
      getCurrentTexture: vi.fn(() => createMockTexture(1280, 720, 'bgra8unorm', 0)),
    } as unknown as GPUCanvasContext;

    const canvas = {
      width: 1280,
      height: 720,
      getContext: vi.fn((type: string) => (type === 'webgpu' ? canvasCtx : null)),
    } as unknown as HTMLCanvasElement;

    const registry = new GpuResourceRegistry();
    const gpu = await GpuContext.create({
      canvas,
      registry,
      requiredLimits: {
        maxBufferSize: 999999999999,
        minUniformBufferOffsetAlignment: 64,
      },
    });

    expect(requestAdapter).toHaveBeenCalledWith({ powerPreference: 'high-performance' });
    expect(adapter.requestDevice).toHaveBeenCalledWith(
      expect.objectContaining({
        requiredFeatures: ['timestamp-query'],
        requiredLimits: {
          maxBufferSize: 268435456,
          minUniformBufferOffsetAlignment: 256,
        },
      }),
    );
    expect(gpu.presentationFormat).toBe('bgra8unorm');
    expect(gpu.timestampQuerySupported).toBe(true);
    expect(canvasCtx.configure).toHaveBeenCalledWith({
      device: gpu.device,
      format: 'bgra8unorm',
      alphaMode: 'opaque',
    });

    const depthTex = gpu.getOrCreateDepthTexture(1280, 720, 'scene-01');
    expect(depthTex.format).toBe('depth24plus');
    expect(registry.getMemorySnapshot().activeTextureCount).toBe(1);
    expect(registry.getMemorySnapshot().gpuTextureBytes).toBe(1280 * 720 * 4);

    gpu.dispose();
    expect(registry.getMemorySnapshot().activeTextureCount).toBe(0);
    expect(registry.getMemorySnapshot().resourcesDestroyed).toBe(1);
  });

  it('does not request timestamp-query when adapter lacks the feature', async () => {
    const { adapter } = createMockAdapter([]);
    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter: vi.fn(async () => adapter),
        getPreferredCanvasFormat: vi.fn(() => 'bgra8unorm' as GPUTextureFormat),
      },
    });

    const canvasCtx = {
      configure: vi.fn(),
      unconfigure: vi.fn(),
      getCurrentTexture: vi.fn(),
    } as unknown as GPUCanvasContext;

    const canvas = {
      width: 800,
      height: 600,
      getContext: vi.fn(() => canvasCtx),
    } as unknown as HTMLCanvasElement;

    const gpu = await GpuContext.create({ canvas });
    expect(adapter.requestDevice).toHaveBeenCalledWith(
      expect.objectContaining({
        requiredFeatures: [],
      }),
    );
    expect(gpu.timestampQuerySupported).toBe(false);
    gpu.dispose();
  });
});

describe('GpuErrorMonitor', () => {
  it('tracks validation, allocation, shader, and device-lost errors with ring log', async () => {
    const { device, emit, triggerLost } = createMockDevice();
    const monitor = new GpuErrorMonitor(device, 3);

    class MockOomError extends Error {
      constructor(message: string) {
        super(message);
        this.name = 'GPUOutOfMemoryError';
      }
    }
    Object.defineProperty(MockOomError.prototype, 'constructor', {
      value: { name: 'GPUOutOfMemoryError' },
    });

    emit('uncapturederror', { error: new Error('Invalid bind group') });
    emit('uncapturederror', { error: new MockOomError('Out of GPU memory') });
    monitor.recordShaderError('main.wgsl:10:2 syntax error');
    monitor.recordAllocationError('Staging buffer allocation failed');

    const counts = monitor.getCounts();
    expect(counts.validationErrors).toBe(1);
    expect(counts.allocationErrors).toBe(2);
    expect(counts.shaderErrors).toBe(1);
    expect(counts.deviceLost).toBe(0);

    // Ring log capacity is 3, so oldest entry was evicted
    expect(monitor.getRecentErrors()).toHaveLength(3);

    triggerLost('destroyed', 'Device was destroyed');
    await Promise.resolve();
    expect(monitor.isDeviceLost()).toBe(true);
    expect(monitor.getCounts().deviceLost).toBe(1);

    monitor.dispose();
  });
});

describe('GpuResourceRegistry', () => {
  it('tracks buffer/texture lifecycle, detects leaks, and destroys by owner', () => {
    const registry = new GpuResourceRegistry();
    const buf1 = createMockBuffer(1024, GPUBufferUsage.VERTEX, 'vtx-1');
    const buf2 = createMockBuffer(2048, GPUBufferUsage.STORAGE, 'sim-1');
    const tex1 = createMockTexture(256, 256, 'rgba8unorm', GPUTextureUsage.TEXTURE_BINDING, 'tex-1');

    const id1 = registry.registerBuffer(buf1, 'buildings', 'vtx-1', 1);
    registry.registerBuffer(buf2, 'vehicles', 'sim-1', 2);
    registry.registerTexture(tex1, 'buildings', 256 * 256 * 4, 'tex-1', 2);

    registry.touch(id1, 5);
    expect(registry.listRecords().find((r) => r.id === id1)?.lastUsedFrame).toBe(5);

    let snap = registry.getMemorySnapshot();
    expect(snap.activeBufferCount).toBe(2);
    expect(snap.activeTextureCount).toBe(1);
    expect(snap.resourcesCreated).toBe(3);
    expect(snap.resourcesDestroyed).toBe(0);
    expect(snap.gpuBufferBytes).toBe(3072);
    expect(snap.gpuTextureBytes).toBe(262144);

    const destroyed = registry.destroyByOwner('buildings');
    expect(destroyed).toBe(2);
    expect(buf1.destroyed).toBe(true);
    expect(tex1.destroyed).toBe(true);
    expect(buf2.destroyed).toBe(false);

    snap = registry.getMemorySnapshot();
    expect(snap.activeBufferCount).toBe(1);
    expect(snap.activeTextureCount).toBe(0);
    expect(snap.resourcesDestroyed).toBe(2);
    expect(snap.gpuBufferBytes).toBe(2048);

    registry.destroyAll();
    expect(buf2.destroyed).toBe(true);
    expect(registry.getMemorySnapshot().activeBufferCount).toBe(0);
    expect(registry.getMemorySnapshot().resourcesDestroyed).toBe(3);
  });
});

describe('GpuBufferPool', () => {
  it('reuses power-of-two bucketed buffers by usage and trims idle buffers', () => {
    expect(nextPowerOfTwo(100)).toBe(128);
    expect(nextPowerOfTwo(256)).toBe(256);

    const { device } = createMockDevice();
    const registry = new GpuResourceRegistry();
    const pool = new GpuBufferPool(device, registry, 64);

    const usageA = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    const usageB = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;

    const b1 = pool.acquire(100, usageA, 'vehicles', 'veh-buf');
    expect(b1.size).toBe(128);
    expect(pool.getStats()).toEqual({
      hits: 0,
      misses: 1,
      pooledCount: 0,
      inUseCount: 1,
    });

    pool.setCurrentFrame(1);
    pool.release(b1);

    // Acquire 120 bytes with same usage -> hits 128-byte bucket
    const b2 = pool.acquire(120, usageA, 'vehicles', 'veh-buf');
    expect(b2).toBe(b1);
    expect(pool.getStats().hits).toBe(1);
    expect(pool.getStats().misses).toBe(1);

    // Acquire 120 bytes with different usage -> misses
    const b3 = pool.acquire(120, usageB, 'camera', 'cam-buf');
    expect(b3).not.toBe(b1);
    expect(pool.getStats().misses).toBe(2);

    pool.setCurrentFrame(2);
    pool.release(b2);
    pool.release(b3);

    // At frame 10 with maxIdleFrames=5, both buffers idle for 8 frames -> trimmed
    const trimmed = pool.trimUnused(5, 10);
    expect(trimmed).toBe(2);
    expect(registry.getMemorySnapshot().activeBufferCount).toBe(0);

    pool.dispose();
  });
});

describe('PipelineCache & BindGroupCache & FrameScheduler', () => {
  it('caches pipelines and logs shader compilation errors', async () => {
    const { device } = createMockDevice();
    const monitor = new GpuErrorMonitor(device);
    const cache = new PipelineCache(monitor);

    const createRender = vi.fn(() => ({}) as GPURenderPipeline);
    const p1 = cache.getOrCreateRenderPipeline('building-pass', createRender);
    const p2 = cache.getOrCreateRenderPipeline('building-pass', createRender);
    expect(p1).toBe(p2);
    expect(createRender).toHaveBeenCalledTimes(1);
    expect(cache.has('building-pass')).toBe(true);

    const badModule = {
      getCompilationInfo: vi.fn(async () => ({
        messages: [{ type: 'error', lineNum: 4, linePos: 7, message: 'unknown type' }],
      })),
    } as unknown as GPUShaderModule;

    const ok = await cache.checkShaderCompilation(badModule, 'bad.wgsl');
    expect(ok).toBe(false);
    expect(monitor.getCounts().shaderErrors).toBe(1);
    expect(monitor.getRecentErrors()[0]).toContain('bad.wgsl:4:7 unknown type');

    const bgCache = new BindGroupCache();
    const createBg = vi.fn(() => ({}) as GPUBindGroup);
    const bg1 = bgCache.getOrCreate('frame-0', createBg);
    const bg2 = bgCache.getOrCreate('frame-0', createBg);
    expect(bg1).toBe(bg2);
    expect(createBg).toHaveBeenCalledTimes(1);
    bgCache.invalidate('frame-0');
    expect(bgCache.has('frame-0')).toBe(false);
  });

  it('runs FrameScheduler with clamped dt and clean start/stop', () => {
    const queued: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      queued.push(cb);
      return queued.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    const frames: Array<{ index: number; time: number; dt: number }> = [];
    const scheduler = new FrameScheduler(
      (index, time, dt) => {
        frames.push({ index, time, dt });
      },
      { maxDeltaSeconds: 0.05 },
    );

    scheduler.start();
    expect(scheduler.isRunning()).toBe(true);

    queued.shift()!(1000);
    queued.shift()!(1500); // 500ms gap -> clamped to 0.05s

    expect(frames).toHaveLength(2);
    expect(frames[0]).toEqual({ index: 0, time: 0, dt: 0 });
    expect(frames[1]).toEqual({ index: 1, time: 0.5, dt: 0.05 });

    scheduler.stop();
    expect(scheduler.isRunning()).toBe(false);
  });
});
