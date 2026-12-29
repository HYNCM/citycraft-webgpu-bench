import { describe, expect, it, vi } from 'vitest';
import type {
  BenchmarkReportV1,
  ScenarioId,
  ScenarioRunConfig,
  WorkloadProfile,
} from '../../data/schemas/types.js';
import {
  BenchmarkSuiteRunner,
  type BenchmarkRunner,
  type BenchmarkRunnerCallbacks,
  type BenchmarkRunOutput,
  type SuiteProgressEvent,
  WORKLOAD_MANIFEST,
} from '../../benchmarks/index.js';
import {
  buildSuiteMarkdown,
  buildSuiteSummary,
  evaluateScenarioAcceptance,
  loadLatestSuiteSummary,
  saveLatestSuiteSummary,
  serializeSuiteSummary,
} from '../../metrics/index.js';

function makeReport(
  scenarioId: ScenarioId,
  overrides: {
    profile?: WorkloadProfile;
    fpsAvg?: number;
    frameTimeP95Ms?: number;
    cpuMainP95Ms?: number;
    errors?: Partial<BenchmarkReportV1['errors']>;
  } = {},
): BenchmarkReportV1 {
  const fpsAvg = overrides.fpsAvg ?? 60;
  return {
    schemaVersion: 1,
    runId: `${scenarioId}-run`,
    timestamp: '2026-12-29T12:00:00.000Z',
    device: {
      platform: 'macos',
      cpu: 'Apple M1',
      gpu: 'Apple M1',
      memoryGB: 16,
      browser: 'Chrome',
      browserVersion: '132.0',
      osVersion: '15.0',
    },
    scenario: {
      id: scenarioId,
      profile: overrides.profile ?? 'target',
      seed: 20261229,
      resolution: [1920, 1080],
      durationSeconds: 5,
    },
    workload: {
      buildings: 1000,
      trees: 2000,
      roadSegments: 200,
      vehicles: 50,
      pedestrians: 25,
      drawCalls: 25,
      triangles: 50000,
    },
    metrics: {
      fpsAvg,
      frameTimeP50Ms: 16.0,
      frameTimeP95Ms: overrides.frameTimeP95Ms ?? 18.0,
      frameTimeP99Ms: 21.0,
      cpuMainP95Ms: overrides.cpuMainP95Ms ?? 3.5,
      gpuFrameP95Ms: 8.5,
      gpuTimingAvailable: true,
      estimatedGpuBytes: 128 * 1024 * 1024,
      bufferUploadBytesPerSecond: 1024 * 1024,
    },
    errors: {
      deviceLost: 0,
      validationErrors: 0,
      shaderErrors: 0,
      allocationErrors: 0,
      ...(overrides.errors ?? {}),
    },
  };
}

describe('evaluateScenarioAcceptance', () => {
  it('returns pass when zero errors and within target budgets', () => {
    const res = evaluateScenarioAcceptance(makeReport('02-building-density'));
    expect(res.status).toBe('pass');
    expect(res.zeroErrors).toBe(true);
    expect(res.reasons).toEqual([]);
  });

  it('returns fail when any error count > 0 or fpsAvg <= 0', () => {
    const withValErr = evaluateScenarioAcceptance(
      makeReport('01-draw-submit', { errors: { validationErrors: 2 } }),
    );
    expect(withValErr.status).toBe('fail');
    expect(withValErr.zeroErrors).toBe(false);
    expect(withValErr.reasons[0]).toContain('validationErrors=2');

    const withZeroFps = evaluateScenarioAcceptance(
      makeReport('01-draw-submit', { fpsAvg: 0 }),
    );
    expect(withZeroFps.status).toBe('fail');
    expect(withZeroFps.zeroErrors).toBe(true);
  });

  it('returns warn on non-extreme profiles when FPS < 30, P95 > 33.33, or CPU P95 > 8.0', () => {
    const res = evaluateScenarioAcceptance(
      makeReport('08-integrated-city', {
        profile: 'target',
        fpsAvg: 24,
        frameTimeP95Ms: 41.5,
        cpuMainP95Ms: 9.2,
      }),
    );
    expect(res.status).toBe('warn');
    expect(res.zeroErrors).toBe(true);
    expect(res.reasons.length).toBe(3);
  });

  it('returns pass on extreme profile even with low FPS when zeroErrors is true', () => {
    const res = evaluateScenarioAcceptance(
      makeReport('03-vegetation-density', {
        profile: 'extreme',
        fpsAvg: 18,
        frameTimeP95Ms: 55.0,
        cpuMainP95Ms: 12.0,
      }),
    );
    expect(res.status).toBe('pass');
    expect(res.zeroErrors).toBe(true);
  });
});

describe('Suite Summary, Markdown, and Storage', () => {
  it('builds SuiteRunSummary, Markdown, and handles localStorage safely', () => {
    const r0 = makeReport('00-device-baseline');
    const r1 = makeReport('01-draw-submit', { fpsAvg: 25 });
    const r2 = makeReport('02-building-density', { errors: { shaderErrors: 1 } });

    const summary = buildSuiteSummary({
      suiteId: 'suite-test-01',
      timestamp: '2026-12-29T12:00:00.000Z',
      profile: 'target',
      source: 'unit-test',
      device: r0.device,
      reports: [r0, r1, r2],
      durationSeconds: 12.5,
    });

    expect(summary.schemaVersion).toBe(1);
    expect(summary.counts).toEqual({ total: 3, pass: 1, warn: 1, fail: 1 });
    expect(summary.overallStatus).toBe('fail');

    const json = JSON.parse(serializeSuiteSummary(summary));
    expect(json.suiteId).toBe('suite-test-01');

    const md = buildSuiteMarkdown(summary);
    expect(md).toContain('# CityCraft WebGPU Suite Report');
    expect(md).toContain('suite-test-01');
    expect(md).toContain('00-device-baseline');
    expect(md).toContain('FAIL');

    // Unavailable storage is safe
    expect(saveLatestSuiteSummary(summary, undefined)).toBe(false);
    expect(loadLatestSuiteSummary(undefined)).toBeNull();

    // Mock storage roundtrip
    const map = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
      clear: () => map.clear(),
      key: () => null,
      length: 0,
    } as Storage;

    expect(saveLatestSuiteSummary(summary, mockStorage)).toBe(true);
    expect(map.has('citycraft-bench-latest-suite-v1')).toBe(true);
    const loaded = loadLatestSuiteSummary(mockStorage);
    expect(loaded?.suiteId).toBe('suite-test-01');
    expect(loaded?.records.length).toBe(3);
  });
});

describe('BenchmarkSuiteRunner', () => {
  it('runs selected scenarios sequentially with manifest defaultOptions and emits progress', async () => {
    const configs: ScenarioRunConfig[] = [];
    const mockRunner = {
      isRunning: () => false,
      requestStop: vi.fn(),
      run: vi.fn(
        async (
          config: ScenarioRunConfig,
          callbacks: BenchmarkRunnerCallbacks = {},
        ): Promise<BenchmarkRunOutput> => {
          configs.push(config);
          callbacks.onPhaseChange?.('warmup', 0);
          callbacks.onPhaseChange?.('sampling', 0);
          const report = makeReport(config.scenarioId, { profile: config.profile });
          return { reports: [report], repeats: [], aborted: false };
        },
      ),
    } as unknown as BenchmarkRunner;

    const suiteRunner = new BenchmarkSuiteRunner(mockRunner);
    const events: SuiteProgressEvent[] = [];
    const completedIds: ScenarioId[] = [];

    const summary = await suiteRunner.run(
      {
        suiteId: 'suite-seq-1',
        profile: 'quick',
        source: 'unit-test',
        scenarioIds: ['00-device-baseline', '02-building-density'],
        optionOverrides: {
          '02-building-density': { useLod: false },
        },
      },
      {
        onProgress: (e) => events.push(e),
        onScenarioComplete: (rec) => completedIds.push(rec.scenarioId),
      },
    );

    expect(configs.length).toBe(2);
    expect(configs[0].scenarioOptions).toEqual({
      mode: 'triangle-plus-compute',
      computeCount: 4096,
    });
    expect(configs[1].scenarioOptions).toEqual({
      grouping: 'by-archetype',
      material: 'pbr',
      culling: 'gpu-compact-indirect',
      useLod: false,
    });

    expect(completedIds).toEqual(['00-device-baseline', '02-building-density']);
    expect(events.map((e) => e.type)).toEqual([
      'suite-start',
      'scenario-start',
      'scenario-phase',
      'scenario-phase',
      'scenario-complete',
      'scenario-start',
      'scenario-phase',
      'scenario-phase',
      'scenario-complete',
      'suite-complete',
    ]);
    expect(summary.overallStatus).toBe('pass');
    expect(summary.counts.total).toBe(2);
  });

  it('stops suite execution when requestStop() is called', async () => {
    let suiteRunner!: BenchmarkSuiteRunner;
    const mockRunner = {
      isRunning: () => false,
      requestStop: vi.fn(),
      run: vi.fn(async (config: ScenarioRunConfig): Promise<BenchmarkRunOutput> => {
        if (config.scenarioId === '00-device-baseline') {
          suiteRunner.requestStop();
          return {
            reports: [makeReport(config.scenarioId, { profile: config.profile })],
            repeats: [],
            aborted: true,
          };
        }
        return {
          reports: [makeReport(config.scenarioId, { profile: config.profile })],
          repeats: [],
          aborted: false,
        };
      }),
    } as unknown as BenchmarkRunner;

    suiteRunner = new BenchmarkSuiteRunner(mockRunner);
    const summary = await suiteRunner.run({
      profile: 'quick',
      scenarioIds: ['00-device-baseline', '01-draw-submit', '02-building-density'],
    });

    expect(mockRunner.requestStop).toHaveBeenCalledTimes(1);
    expect(summary.records.map((r) => r.scenarioId)).toEqual(['00-device-baseline']);
  });
});

describe('Manifest optionSchema & defaultOptions alignment', () => {
  it('defines matching optionSchema controls and defaultOptions for all 9 scenarios', () => {
    expect(WORKLOAD_MANIFEST.length).toBe(9);

    for (const entry of WORKLOAD_MANIFEST) {
      expect(entry.optionSchema.length).toBeGreaterThan(0);
      const schemaKeys = entry.optionSchema.map((c) => c.key).sort();
      const defaultKeys = Object.keys(entry.defaultOptions).sort();
      expect(schemaKeys).toEqual(defaultKeys);

      for (const control of entry.optionSchema) {
        const defaultVal = entry.defaultOptions[control.key];
        if (control.kind === 'select') {
          const validValues = control.options.map((o) => o.value);
          expect(validValues).toContain(defaultVal);
        } else if (control.kind === 'boolean') {
          expect(typeof defaultVal).toBe('boolean');
        } else if (control.kind === 'number') {
          expect(typeof defaultVal).toBe('number');
        }
      }
    }
  });
});
