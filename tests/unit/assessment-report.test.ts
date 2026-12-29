import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ASSESSMENT_CONFIGS,
  type AssessmentReportV1,
  type AssessmentStageRecord,
  type CapacityAssessment,
  type DiagnosticsReport,
  type IntegrityReport,
  type PreflightResult,
} from '../../benchmarks/assessment-types.js';
import type { DeviceReport } from '../../data/schemas/types.js';
import {
  buildAssessmentHtmlReport,
  buildAssessmentMarkdown,
  buildAssessmentReportV1,
  buildAssessmentScenariosCsv,
  evaluateAssessmentVerdict,
  LATEST_ASSESSMENT_STORAGE_KEY,
  loadLatestAssessmentReport,
  saveLatestAssessmentReport,
  serializeAssessmentReportJson,
} from '../../metrics/index.js';

function makeDeviceReport(): DeviceReport {
  return {
    platform: 'macos',
    osVersion: '15.2',
    browser: 'Chrome',
    browserVersion: '132.0',
    adapterInfo: {
      vendor: 'apple',
      architecture: 'metal-3',
      device: 'Apple M2 Pro',
      description: 'Apple M2 Pro',
    },
    features: ['timestamp-query'],
    limits: { maxBufferSize: 1024 * 1024 * 1024 },
    deviceCreationMs: 14.2,
    timestampQuery: true,
    webgpuAvailable: true,
  };
}

function makePreflight(
  status: PreflightResult['status'] = 'ready',
): PreflightResult {
  return {
    status,
    checks: [
      {
        id: 'webgpu',
        label: 'WebGPU API',
        status: status === 'blocked' ? 'fail' : 'pass',
        detail: 'Available',
      },
      {
        id: 'timestamp-query',
        label: 'Timestamp Query',
        status: status === 'warning' ? 'warn' : 'pass',
        detail: status === 'warning' ? 'Unavailable' : 'Supported',
      },
    ],
    webgpuAvailable: status !== 'blocked',
    timestampQueryAvailable: status !== 'warning',
    adapterInfoAvailability: 'available',
    resolution: [1920, 1080],
    devicePixelRatio: 2,
    visibilityState: 'visible',
    checkedAt: '2026-12-29T10:00:00.000Z',
  };
}

function makeStage(
  overrides: Partial<AssessmentStageRecord> = {},
): AssessmentStageRecord {
  return {
    index: 1,
    id: '00-device-baseline',
    scenarioId: '00-device-baseline',
    title: '01 · Device & Render Baseline',
    status: 'passed',
    startedAt: '2026-12-29T10:00:01.000Z',
    finishedAt: '2026-12-29T10:00:03.000Z',
    durationMs: 2000,
    report: null,
    fpsAvg: 58.4,
    frameTimeP50Ms: 16.8,
    frameTimeP95Ms: 19.2,
    frameTimeP99Ms: 22.1,
    cpuMainP95Ms: 3.4,
    gpuFrameP95Ms: 11.5,
    gpuTimingAvailable: true,
    estimatedGpuBytes: 128 * 1024 * 1024,
    drawCalls: 240,
    triangles: 450000,
    errors: {
      deviceLost: 0,
      validationErrors: 0,
      shaderErrors: 0,
      allocationErrors: 0,
    },
    reasons: [],
    ...overrides,
  };
}

function makeCapacityAssessment(
  capacityStatus: CapacityAssessment['capacityStatus'] = 'confirmed',
): CapacityAssessment {
  const budget = {
    buildings: 2400,
    trees: 4800,
    roadSegments: 640,
    activeVehicles: 320,
    visiblePedestrians: 1200,
    regionalTrafficAgents: 3000,
    residentChunks: 16,
    renderScale: 1,
    lodPreset: 'balanced' as const,
  };
  return {
    primaryArchetype: 'balanced',
    archetypes: [
      {
        id: 'balanced',
        name: 'Balanced-City',
        label: 'Balanced City',
        description: 'Balanced urban density',
        version: '1.0.0',
        worldSizeMeters: 2000,
        chunkSizeMeters: 250,
        lodPreset: 'balanced',
        baseCounts: {
          buildings: 1200,
          trees: 2400,
          roadSegments: 320,
          vehicles: 160,
          regionalTrafficAgents: 1500,
          pedestrians: 600,
          chunks: 16,
        },
        pressureProfile: 'balanced',
      },
    ],
    capacityStatus,
    target30Fps: {
      targetFps: 30,
      frameTimeP95BudgetMs: 33.33,
      status: capacityStatus,
      measuredStable: budget,
      recommendedRuntimeBudget: {
        ...budget,
        buildings: 1920,
        trees: 3840,
      },
      maxTestedScaleFactor: 2.0,
      verifiedScaleFactor: 2.0,
      stopReason:
        capacityStatus === 'at-least'
          ? 'Reached max search step while still within 30 FPS budget'
          : 'Confirmed stability boundary',
    },
    target60Fps: null,
    searchSteps: [],
    byArchetype: {},
  };
}

function makeDiagnostics(): DiagnosticsReport {
  return {
    primaryBottleneck: 'gpu-fragment-overdraw',
    confidence: 'high',
    items: [
      {
        category: 'gpu-fragment-overdraw',
        severity: 'primary',
        confidence: 'high',
        summary: 'Vegetation alpha cutout overdraw dominates frame time at high density.',
        evidence: ['03-vegetation-density P95=28.4ms vs baseline 11.2ms'],
        counterEvidence: ['CPU main thread P95 remains below 4.0ms'],
        experimentIds: ['exp-alpha-cutout'],
        recommendations: ['Enable alpha-to-coverage or tighten foliage LOD1 distance.'],
      },
    ],
    experiments: [],
    limitations: ['Thermal throttling state is unavailable in WebGPU browser API.'],
  };
}

function makeIntegrity(
  overrides: Partial<IntegrityReport> = {},
): IntegrityReport {
  return {
    visibilityInterrupted: false,
    visibilityInterruptionCount: 0,
    backgroundThrottlingDetected: false,
    throttledFrameCount: 0,
    pausedDurationMs: 0,
    pauseCount: 0,
    thermalState: 'unknown',
    powerSource: 'unknown',
    dataCompleteness: 'complete',
    notes: [],
    ...overrides,
  };
}

function makeFullReport(
  overrides: Partial<Parameters<typeof buildAssessmentReportV1>[0]> = {},
): AssessmentReportV1 {
  return buildAssessmentReportV1({
    runId: 'run-20261229-001',
    status: 'completed',
    startedAt: '2026-12-29T10:00:00.000Z',
    finishedAt: '2026-12-29T10:00:20.000Z',
    deviceReport: makeDeviceReport(),
    preflight: makePreflight('ready'),
    config: DEFAULT_ASSESSMENT_CONFIGS.quick,
    stages: [
      makeStage({
        index: 0,
        id: 'preflight',
        scenarioId: undefined,
        title: '00 · Preflight 环境检查',
        durationMs: 120,
        fpsAvg: null,
        frameTimeP50Ms: null,
        frameTimeP95Ms: null,
        frameTimeP99Ms: null,
        cpuMainP95Ms: null,
        gpuFrameP95Ms: null,
        gpuTimingAvailable: false,
        estimatedGpuBytes: null,
        drawCalls: null,
        triangles: null,
      }),
      makeStage(),
      makeStage({
        index: 4,
        id: '03-vegetation-density',
        scenarioId: '03-vegetation-density',
        title: '04 · Vegetation Density',
        fpsAvg: 34.2,
        frameTimeP50Ms: 26.1,
        frameTimeP95Ms: 31.8,
        frameTimeP99Ms: 34.5,
        cpuMainP95Ms: 3.8,
        gpuFrameP95Ms: 25.4,
        drawCalls: 410,
        triangles: 1250000,
        reasons: ['High overdraw, within 30 FPS budget'],
      }),
    ],
    capacityAssessment: makeCapacityAssessment('confirmed'),
    diagnostics: makeDiagnostics(),
    integrity: makeIntegrity(),
    ...overrides,
  });
}

describe('evaluateAssessmentVerdict', () => {
  it('returns invalid when throttledFrameCount >= 10 or severe visibility interruption', () => {
    expect(
      evaluateAssessmentVerdict({
        status: 'completed',
        preflight: makePreflight('ready'),
        scenarios: [makeStage()],
        integrity: makeIntegrity({ throttledFrameCount: 10 }),
        capacityAssessment: makeCapacityAssessment('confirmed'),
      }),
    ).toBe('invalid');

    expect(
      evaluateAssessmentVerdict({
        status: 'completed',
        preflight: makePreflight('ready'),
        scenarios: [makeStage()],
        integrity: makeIntegrity({ visibilityInterruptionCount: 3 }),
        capacityAssessment: makeCapacityAssessment('confirmed'),
      }),
    ).toBe('invalid');
  });

  it('returns incomplete when cancelled or dataCompleteness is partial', () => {
    expect(
      evaluateAssessmentVerdict({
        status: 'cancelled',
        preflight: makePreflight('ready'),
        scenarios: [makeStage()],
        integrity: makeIntegrity({ dataCompleteness: 'partial' }),
        capacityAssessment: makeCapacityAssessment('confirmed'),
      }),
    ).toBe('incomplete');
  });

  it('returns fail when failed, deviceLost > 0, validationErrors > 0, or stage failed', () => {
    expect(
      evaluateAssessmentVerdict({
        status: 'failed',
        preflight: makePreflight('ready'),
        scenarios: [makeStage()],
        integrity: makeIntegrity(),
        capacityAssessment: makeCapacityAssessment('confirmed'),
      }),
    ).toBe('fail');

    expect(
      evaluateAssessmentVerdict({
        status: 'completed',
        preflight: makePreflight('ready'),
        scenarios: [
          makeStage({
            errors: {
              deviceLost: 1,
              validationErrors: 0,
              shaderErrors: 0,
              allocationErrors: 0,
            },
          }),
        ],
        integrity: makeIntegrity(),
        capacityAssessment: makeCapacityAssessment('confirmed'),
      }),
    ).toBe('fail');

    expect(
      evaluateAssessmentVerdict({
        status: 'completed',
        preflight: makePreflight('ready'),
        scenarios: [
          makeStage({
            errors: {
              deviceLost: 0,
              validationErrors: 2,
              shaderErrors: 0,
              allocationErrors: 0,
            },
          }),
        ],
        integrity: makeIntegrity(),
        capacityAssessment: makeCapacityAssessment('confirmed'),
      }),
    ).toBe('fail');
  });

  it('returns warn when stage warns, preflight warns, or minor visibility interruption occurs', () => {
    expect(
      evaluateAssessmentVerdict({
        status: 'completed',
        preflight: makePreflight('warning'),
        scenarios: [makeStage()],
        integrity: makeIntegrity(),
        capacityAssessment: makeCapacityAssessment('confirmed'),
      }),
    ).toBe('warn');

    expect(
      evaluateAssessmentVerdict({
        status: 'completed',
        preflight: makePreflight('ready'),
        scenarios: [makeStage({ status: 'warn' })],
        integrity: makeIntegrity(),
        capacityAssessment: makeCapacityAssessment('confirmed'),
      }),
    ).toBe('warn');

    expect(
      evaluateAssessmentVerdict({
        status: 'completed',
        preflight: makePreflight('ready'),
        scenarios: [makeStage()],
        integrity: makeIntegrity({
          visibilityInterrupted: true,
          visibilityInterruptionCount: 1,
        }),
        capacityAssessment: makeCapacityAssessment('confirmed'),
      }),
    ).toBe('warn');
  });

  it('returns pass when all stages pass with 0 errors including at-least capacity', () => {
    expect(
      evaluateAssessmentVerdict({
        status: 'completed',
        preflight: makePreflight('ready'),
        scenarios: [makeStage()],
        integrity: makeIntegrity(),
        capacityAssessment: makeCapacityAssessment('at-least'),
      }),
    ).toBe('pass');
  });
});

describe('assessment report serialization & exports', () => {
  it('builds AssessmentReportV1 and serializes valid JSON', () => {
    const report = makeFullReport();
    expect(report.schemaVersion).toBe('1.2.0');
    expect(report.isRealMeasurement).toBe(true);
    expect(report.verdict).toBe('pass');
    expect(report.summary.completedStageCount).toBe(3);
    expect(report.summary.totalStageCount).toBe(3);
    expect(report.summary.overallFpsP50).toBeCloseTo(46.3, 1);

    const json = serializeAssessmentReportJson(report);
    const parsed = JSON.parse(json) as AssessmentReportV1;
    expect(parsed.runId).toBe('run-20261229-001');
    expect(parsed.stages).toHaveLength(3);
  });

  it('generates scenarios CSV with exact required header and escaped values', () => {
    const report = makeFullReport();
    const csv = buildAssessmentScenariosCsv(report);
    const lines = csv.split('\n');
    expect(lines[0]).toBe(
      'index,id,name,status,duration_s,fps_avg,p50_ms,p95_ms,p99_ms,cpu_p95_ms,gpu_p95_ms,draw_calls,triangles,est_gpu_mb,errors,note',
    );
    expect(lines).toHaveLength(4);
    expect(lines[2]).toContain('00-device-baseline,01 · Device & Render Baseline,passed,2.00,58.40');
    expect(lines[3]).toContain('"High overdraw, within 30 FPS budget"');
  });

  it('generates standalone offline dark-theme HTML with zero external CDN links and inline SVG', () => {
    const report = makeFullReport({
      capacityAssessment: makeCapacityAssessment('at-least'),
    });
    const html = buildAssessmentHtmlReport(report, [
      {
        label: '08-integrated-city',
        path: './screenshots/08-integrated-city.png',
        caption: 'Balanced city viewport',
      },
    ]);

    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('#0a0f17');
    expect(html).toContain('#111a26');
    expect(html).toContain('#42d7e8');
    expect(html).toContain('<svg');
    expect(html).toContain('Apple M2 Pro');
    expect(html).toContain('at-least');
    expect(html).toContain('./screenshots/08-integrated-city.png');
    expect(html).not.toMatch(/https?:\/\//i);
  });

  it('generates clean Markdown summary', () => {
    const report = makeFullReport();
    const md = buildAssessmentMarkdown(report);
    expect(md).toContain('# CityCraft WebGPU 城市容量评估报告');
    expect(md).toContain('`run-20261229-001`');
    expect(md).toContain('`gpu-fragment-overdraw`');
    expect(md).toContain('| 4 | 03-vegetation-density |');
  });

  it('persists and loads latest assessment report safely via localStorage', () => {
    const report = makeFullReport();
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    } as unknown as Storage;

    expect(saveLatestAssessmentReport(report, mockStorage)).toBe(true);
    expect(store.has(LATEST_ASSESSMENT_STORAGE_KEY)).toBe(true);

    const loaded = loadLatestAssessmentReport(mockStorage);
    expect(loaded?.runId).toBe(report.runId);
    expect(loaded?.schemaVersion).toBe('1.2.0');

    expect(saveLatestAssessmentReport(report, undefined)).toBe(false);
    expect(loadLatestAssessmentReport(undefined)).toBeNull();

    const throwingStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    } as unknown as Storage;
    expect(saveLatestAssessmentReport(report, throwingStorage)).toBe(false);
    expect(loadLatestAssessmentReport(throwingStorage)).toBeNull();
  });
});
