import { describe, expect, it, vi } from 'vitest';
import type { DeviceReport } from '../../data/schemas/types.js';
import {
  BenchmarkSampler,
  buildBenchmarkReportV1,
  buildMemorySnapshot,
  buildSummaryCsv,
  buildSummaryMarkdown,
  CounterTracker,
  CpuTimer,
  createGpuTimer,
  diffAgainstBaseline,
  evaluateMemoryBudget,
  FrameTimingStore,
  GIB,
  loadBaselineReport,
  NullGpuTimer,
  saveBaselineReport,
  serializeDeviceReport,
} from '../../metrics/index.js';
import {
  createScenarioRunConfig,
  DEFAULT_PROFILE_PRESETS,
  WORKLOAD_MANIFEST,
} from '../../benchmarks/index.js';

function makeDeviceReport(overrides: Partial<DeviceReport> = {}): DeviceReport {
  return {
    platform: 'macos',
    osVersion: '15.0',
    browser: 'Chrome',
    browserVersion: '132.0',
    adapterInfo: {
      vendor: 'apple',
      architecture: 'metal-3',
      device: 'Apple M1',
      description: 'Apple M1',
    },
    features: ['timestamp-query'],
    limits: { maxBufferSize: 1024 * 1024 * 1024 },
    deviceCreationMs: 12.5,
    timestampQuery: true,
    webgpuAvailable: true,
    ...overrides,
  };
}

describe('FrameTimingStore', () => {
  it('computes P50, P95, P99, stddev, worst 1% FPS, and longFrameCount accurately', () => {
    const store = new FrameTimingStore(256);
    // Record 100 samples: 1..98 at 10ms..19.7ms, plus 2 long frames (40ms, 50ms)
    for (let i = 1; i <= 98; i++) {
      store.record(10 + i * 0.1, 2.0, null);
    }
    store.record(40.0, 5.0, null);
    store.record(50.0, 6.0, null);

    const stats = store.computeStats();
    expect(stats.sampleCount).toBe(100);
    expect(stats.longFrameCount).toBe(2);
    expect(stats.frameTimeMinMs).toBeCloseTo(10.1, 5);
    expect(stats.frameTimeMaxMs).toBeCloseTo(50.0, 5);
    expect(stats.frameTimeP50Ms).toBeCloseTo(15.0, 5);
    expect(stats.frameTimeP95Ms).toBeCloseTo(19.5, 5);
    expect(stats.frameTimeP99Ms).toBeCloseTo(40.0, 5);
    expect(stats.worst1PercentAvgMs).toBeCloseTo(50.0, 5);
    expect(stats.worst1PercentFps).toBeCloseTo(20.0, 5);
    expect(stats.frameTimeStdDevMs).toBeGreaterThan(4.0);
    expect(stats.fpsAvg).toBeCloseTo(1000 / stats.frameTimeAvgMs, 5);
    expect(stats.gpuTimingAvailable).toBe(false);
    expect(stats.gpuFrameP95Ms).toBeNull();
  });

  it('handles ring overwrite without losing accurate longFrameCount', () => {
    const store = new FrameTimingStore(4);
    store.record(40, 2, null); // long
    store.record(10, 2, null);
    store.record(10, 2, null);
    store.record(10, 2, null);
    expect(store.computeStats().longFrameCount).toBe(1);

    // Overwrite the first 40ms sample with 10ms
    store.record(10, 2, null);
    expect(store.getSampleCount()).toBe(4);
    expect(store.computeStats().longFrameCount).toBe(0);
  });

  it('returns zeroed stats and null GPU fields when empty', () => {
    const store = new FrameTimingStore(16);
    const stats = store.computeStats();
    expect(stats.sampleCount).toBe(0);
    expect(stats.fpsAvg).toBe(0);
    expect(stats.gpuFrameAvgMs).toBeNull();
    expect(stats.gpuFrameP95Ms).toBeNull();
    expect(stats.gpuTimingAvailable).toBe(false);
  });
});

describe('GPU Timing', () => {
  it('returns NullGpuTimer with available=false and null GPU ms when timestamp-query is unsupported', () => {
    const mockDevice = {
      features: new Set<string>(),
    } as unknown as GPUDevice;

    const timer = createGpuTimer(mockDevice);
    expect(timer).toBeInstanceOf(NullGpuTimer);
    expect(timer.available).toBe(false);
    expect(timer.getPassTimestampWrites('main')).toBeUndefined();
    expect(timer.getLastFrameGpuMs()).toBeNull();

    const fakeEncoder = {} as GPUCommandEncoder;
    timer.beginFrame(fakeEncoder);
    timer.endFrame(fakeEncoder);
    timer.pollResults();
    expect(timer.getLastFrameGpuMs()).toBeNull();
    timer.dispose();
  });

  it('uses 4-slot ring buffer and async mapAsync when timestamp-query is supported', async () => {
    const timestampData = new BigInt64Array([1_000_000n, 3_500_000n]); // 2.5 ms
    const createdBuffers: Array<{ destroy: ReturnType<typeof vi.fn>; unmap: ReturnType<typeof vi.fn> }> = [];

    const mockDevice = {
      features: new Set<string>(['timestamp-query']),
      createQuerySet: vi.fn(() => ({ destroy: vi.fn() })),
      createBuffer: vi.fn(() => {
        const buf = {
          mapAsync: vi.fn(() => Promise.resolve()),
          getMappedRange: vi.fn(() => timestampData.buffer),
          unmap: vi.fn(),
          destroy: vi.fn(),
        };
        createdBuffers.push(buf);
        return buf;
      }),
    } as unknown as GPUDevice;

    const mockEncoder = {
      resolveQuerySet: vi.fn(),
      copyBufferToBuffer: vi.fn(),
    } as unknown as GPUCommandEncoder;

    // Ensure GPUMapMode global exists in Node test env
    if (typeof globalThis.GPUMapMode === 'undefined') {
      (globalThis as Record<string, unknown>).GPUMapMode = { READ: 1, WRITE: 2 };
    }
    if (typeof globalThis.GPUBufferUsage === 'undefined') {
      (globalThis as Record<string, unknown>).GPUBufferUsage = {
        MAP_READ: 1,
        COPY_DST: 8,
        COPY_SRC: 4,
        QUERY_RESOLVE: 512,
      };
    }

    const timer = createGpuTimer(mockDevice);
    expect(timer.available).toBe(true);
    // 1 resolve buffer + 4 readback ring buffers = 5 buffers
    expect(createdBuffers.length).toBe(5);

    timer.beginFrame(mockEncoder);
    const writes = timer.getPassTimestampWrites('buildings');
    expect(writes).toBeDefined();
    expect(writes?.beginningOfPassWriteIndex).toBe(0);
    expect(writes?.endOfPassWriteIndex).toBe(1);
    timer.endFrame(mockEncoder);
    timer.pollResults();

    // Flush microtask queue for async mapAsync
    await Promise.resolve();
    await Promise.resolve();

    expect(timer.getLastFrameGpuMs()).toBeCloseTo(2.5, 5);
    timer.dispose();
  });
});

describe('CounterTracker & CpuTimer', () => {
  it('resets per-frame counters and computes windowed averages', () => {
    const tracker = new CounterTracker(3);

    tracker.beginFrame();
    tracker.recordDraw(100, 10, 300);
    tracker.recordPipelineSwitch();
    tracker.recordBufferUpload(1024);
    tracker.setSceneCounts(10, 4, 2);
    tracker.endFrame();

    tracker.beginFrame();
    tracker.recordDraw(200, 20, 600);
    tracker.recordBindGroupSet();
    tracker.recordBufferUpload(2048);
    tracker.endFrame();

    const avg = tracker.getWindowedAverages();
    expect(avg.drawCalls).toBeCloseTo(1, 5);
    expect(avg.triangles).toBeCloseTo((1000 + 4000) / 2, 5);
    expect(avg.bufferUploadBytes).toBeCloseTo(1536, 5);

    tracker.beginFrame();
    const fresh = tracker.getSnapshot();
    expect(fresh.drawCalls).toBe(0);
    expect(fresh.triangles).toBe(0);
  });

  it('multiplies triangleCount and vertexCount by instanceCount exactly once', () => {
    const tracker = new CounterTracker(2);
    tracker.beginFrame();
    tracker.recordDraw(12, 30000, 24);
    tracker.endFrame();

    const snap = tracker.getSnapshot();
    expect(snap.drawCalls).toBe(1);
    expect(snap.triangles).toBe(360000);
    expect(snap.vertices).toBe(720000);
    expect(snap.instancesSubmitted).toBe(30000);
  });

  it('tracks CPU main frame and window average', () => {
    const cpu = new CpuTimer(4);
    cpu.recordMainFrameMs(4);
    cpu.recordMainFrameMs(6);
    cpu.recordSceneBuildMs(120);
    const snap = cpu.getSnapshot();
    expect(snap.mainThreadWorkMs).toBe(6);
    expect(snap.windowAvgMainMs).toBeCloseTo(5, 5);
    expect(snap.sceneBuildMs).toBe(120);
  });
});

describe('Memory Estimator', () => {
  it('evaluates GTX 1650 Ti thresholds (warn >2.0GB, critical >2.5GB)', () => {
    expect(evaluateMemoryBudget(1.9 * GIB, 'gtx-1650-ti').level).toBe('ok');
    expect(evaluateMemoryBudget(2.0 * GIB, 'gtx-1650-ti').level).toBe('ok');
    expect(evaluateMemoryBudget(2.1 * GIB, 'gtx-1650-ti').level).toBe('warning');
    expect(evaluateMemoryBudget(2.6 * GIB, 'gtx-1650-ti').level).toBe('critical');
  });

  it('evaluates Apple M1 16GB thresholds (warn >1.5GB, critical >2.0GB)', () => {
    expect(evaluateMemoryBudget(1.4 * GIB, 'm1-16gb').level).toBe('ok');
    expect(evaluateMemoryBudget(1.6 * GIB, 'm1-16gb').level).toBe('warning');
    expect(evaluateMemoryBudget(2.1 * GIB, 'm1-16gb').level).toBe('critical');
  });

  it('builds MemorySnapshot with estimatedGpuBytes and budgetLevel', () => {
    const snap = buildMemorySnapshot({
      gpuBufferBytes: 1.2 * GIB,
      gpuTextureBytes: 0.5 * GIB,
      cpuTypedArrayBytes: 128 * 1024 * 1024,
      activeBufferCount: 20,
      activeTextureCount: 4,
      resourcesCreated: 30,
      resourcesDestroyed: 6,
      profile: 'm1-16gb',
    });
    expect(snap.estimatedGpuBytes).toBeCloseTo(1.7 * GIB, 0);
    expect(snap.budgetLevel).toBe('warning');
  });
});

describe('BenchmarkSampler', () => {
  it('transitions warmup -> sampling -> repeat -> completed and emits 1-min soak checkpoints', () => {
    const sampler = new BenchmarkSampler({
      warmupSeconds: 2,
      durationSeconds: 120,
      repeats: 2,
      checkpointIntervalSeconds: 60,
    });

    const tracker = new CounterTracker(10);
    const errors = { deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 };
    const mem = buildMemorySnapshot({
      gpuBufferBytes: 100_000_000,
      gpuTextureBytes: 50_000_000,
      cpuTypedArrayBytes: 10_000_000,
      activeBufferCount: 5,
      activeTextureCount: 2,
      resourcesCreated: 7,
      resourcesDestroyed: 0,
    });

    sampler.start(0);
    expect(sampler.getPhase()).toBe('warmup');

    // Warmup frame at t=1000ms (should not be recorded)
    tracker.beginFrame();
    tracker.recordDraw(500, 10, 1000);
    sampler.recordFrame({
      nowMs: 1000,
      frameTimeMs: 99, // intentionally large warmup spike
      cpuMainMs: 50,
      gpuFrameMs: null,
      counters: tracker.getSnapshot(),
      memory: mem,
      errors,
    });
    expect(sampler.getPhase()).toBe('warmup');

    // Advance to t=2000ms (enters sampling) -> t=62000ms (1st checkpoint) -> t=122000ms (repeat 1 done)
    const times = [2000, 32000, 62000, 92000, 122000];
    for (const t of times) {
      sampler.recordFrame({
        nowMs: t,
        frameTimeMs: 16.6,
        cpuMainMs: 3.2,
        gpuFrameMs: null,
        counters: tracker.getSnapshot(),
        memory: mem,
        errors,
      });
    }

    expect(sampler.getCompletedRepeats().length).toBe(1);
    const repeat0 = sampler.getCompletedRepeats()[0];
    expect(repeat0.frameStats.frameTimeMaxMs).toBeCloseTo(16.6, 5); // warmup 99ms excluded
    expect(repeat0.checkpoints.length).toBe(2);
    expect(sampler.getPhase()).toBe('warmup'); // repeat 2 started in warmup

    // Complete repeat 2: warmup at 122s..124s, sampling 124s..244s
    for (const t of [124000, 184000, 244000]) {
      sampler.recordFrame({
        nowMs: t,
        frameTimeMs: 16.6,
        cpuMainMs: 3.2,
        gpuFrameMs: null,
        counters: tracker.getSnapshot(),
        memory: mem,
        errors,
      });
    }
    expect(sampler.getPhase()).toBe('completed');
    expect(sampler.getCompletedRepeats().length).toBe(2);
  });
});

describe('Report Builders, CSV, Markdown, and Baseline Diff', () => {
  it('builds BenchmarkReportV1, CSV, Markdown, and localStorage baseline diff', () => {
    const deviceReport = makeDeviceReport({ timestampQuery: false });
    const config = createScenarioRunConfig('02-building-density', 'target');
    const store = new FrameTimingStore(64);
    store.record(16.0, 4.0, null);
    store.record(20.0, 5.0, null);

    const repeatResult = {
      repeatIndex: 0,
      durationSeconds: 60,
      frameStats: store.computeStats(),
      peakEstimatedGpuBytes: 512 * 1024 * 1024,
      finalMemory: buildMemorySnapshot({
        gpuBufferBytes: 400 * 1024 * 1024,
        gpuTextureBytes: 112 * 1024 * 1024,
        cpuTypedArrayBytes: 64 * 1024 * 1024,
        activeBufferCount: 12,
        activeTextureCount: 4,
        resourcesCreated: 12,
        resourcesDestroyed: 0,
      }),
      totalBufferUploadBytes: 60_000_000,
      bufferUploadBytesPerSecond: 1_000_000,
      avgDrawCalls: 42,
      avgTriangles: 1_200_000,
      errors: { deviceLost: 0, validationErrors: 0, shaderErrors: 0, allocationErrors: 0 },
      checkpoints: [],
    };

    const report = buildBenchmarkReportV1({
      runId: 'run-001',
      timestamp: '2026-12-29T10:30:00.000Z',
      deviceReport,
      cpuName: 'Apple M1',
      memoryGB: 16,
      config,
      workload: {
        buildings: 30000,
        trees: 0,
        roadSegments: 0,
        vehicles: 0,
        pedestrians: 0,
        chunksTotal: 400,
        chunksLoaded: 400,
        chunksVisible: 120,
        instancesVisible: 18000,
      },
      repeatResult,
    });

    expect(report.schemaVersion).toBe(1);
    expect(report.metrics.gpuTimingAvailable).toBe(false);
    expect(report.metrics.gpuFrameP95Ms).toBeNull();
    expect(report.workload.buildings).toBe(30000);

    const deviceJson = JSON.parse(serializeDeviceReport(deviceReport)) as DeviceReport;
    expect(deviceJson.platform).toBe('macos');

    const csv = buildSummaryCsv([report]);
    const csvLines = csv.split('\n');
    expect(csvLines.length).toBe(2);
    expect(csvLines[0]).toContain('schemaVersion,runId,timestamp');
    expect(csvLines[1]).toContain('02-building-density,target');

    // Mock Storage for localStorage baseline diff
    const storageMap = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v);
      },
      removeItem: (k: string) => {
        storageMap.delete(k);
      },
      clear: () => storageMap.clear(),
      key: () => null,
      length: 0,
    } as Storage;

    expect(saveBaselineReport(report, mockStorage)).toBe(true);
    const loaded = loadBaselineReport(report.device, report.scenario.id, report.scenario.profile, mockStorage);
    expect(loaded?.runId).toBe('run-001');

    const regressedReport = {
      ...report,
      runId: 'run-002',
      metrics: {
        ...report.metrics,
        fpsAvg: report.metrics.fpsAvg * 0.75,
        frameTimeP95Ms: report.metrics.frameTimeP95Ms * 1.35,
      },
    };
    const diff = diffAgainstBaseline(regressedReport, report);
    expect(diff.regressed).toBe(true);
    expect(diff.frameTimeP95Ms.percentChange).toBeCloseTo(35, 5);

    const md = buildSummaryMarkdown([report, regressedReport], [diff]);
    expect(md).toContain('# CityCraft WebGPU Benchmark Summary');
    expect(md).toContain('REGRESSED');
  });
});

describe('Profiles & Workload Manifest', () => {
  it('defines all 5 profile presets and all 9 scenarios 00-08', () => {
    expect(Object.keys(DEFAULT_PROFILE_PRESETS).sort()).toEqual([
      'extreme',
      'quick',
      'small',
      'soak',
      'target',
    ]);
    expect(DEFAULT_PROFILE_PRESETS.target.counts.buildings).toBe(30000);
    expect(DEFAULT_PROFILE_PRESETS.target.counts.trees).toBe(100000);
    expect(DEFAULT_PROFILE_PRESETS.soak.durationSeconds).toBe(1800);
    expect(WORKLOAD_MANIFEST.length).toBe(9);
    expect(WORKLOAD_MANIFEST[0].id).toBe('00-device-baseline');
    expect(WORKLOAD_MANIFEST[8].id).toBe('08-integrated-city');
  });
});
