import type {
  BenchmarkReportV1,
  DeviceReport,
  ErrorCounts,
  GpuPassSample,
  GpuPassTimingStats,
  GpuQueryLifecycleStats,
  ScenarioId,
  ScenarioRunConfig,
  WorkloadProfile,
} from '../data/schemas/types.js';
import type { ScenarioWorkloadStats } from '../core/contracts.js';
import type { CpuTimingSnapshot } from './cpu-timing.js';
import type { RepeatSampleResult } from './sampler.js';

export interface BuildReportInput {
  runId: string;
  timestamp?: string;
  deviceReport: DeviceReport;
  cpuName?: string;
  memoryGB?: number;
  config: ScenarioRunConfig;
  workload: ScenarioWorkloadStats;
  repeatResult: RepeatSampleResult;
  cpuSnapshot?: CpuTimingSnapshot;
  gpuPassStats?: GpuPassTimingStats[];
  gpuQueryStats?: GpuQueryLifecycleStats;
  gpuPassSamples?: readonly GpuPassSample[];
}

function extractGpuName(deviceReport: DeviceReport): string {
  const info = deviceReport.adapterInfo;
  return (
    info.description ||
    info.device ||
    info.architecture ||
    info.vendor ||
    'Unknown WebGPU Adapter'
  );
}

/**
 * Builds an exact Section 7.4 BenchmarkReportV1 object.
 */
export function buildBenchmarkReportV1(input: BuildReportInput): BenchmarkReportV1 {
  const { deviceReport, config, workload, repeatResult } = input;
  const stats = repeatResult.frameStats;

  return {
    schemaVersion: 1,
    runId: input.runId,
    timestamp: input.timestamp ?? new Date().toISOString(),
    device: {
      platform: deviceReport.platform,
      cpu: input.cpuName ?? 'Unknown CPU',
      gpu: extractGpuName(deviceReport),
      memoryGB: input.memoryGB ?? 0,
      browser: deviceReport.browser,
      browserVersion: deviceReport.browserVersion,
      osVersion: deviceReport.osVersion,
    },
    scenario: {
      id: config.scenarioId,
      profile: config.profile,
      seed: config.seed,
      resolution: [config.resolution[0], config.resolution[1]],
      durationSeconds: config.durationSeconds,
      qualityTier: config.qualityTier ?? 'standard',
    },
    workload: {
      buildings: workload.buildings,
      trees: workload.trees,
      roadSegments: workload.roadSegments,
      vehicles: workload.vehicles,
      pedestrians: workload.pedestrians,
      drawCalls: Math.round(repeatResult.avgDrawCalls),
      triangles: Math.round(repeatResult.avgTriangles),
    },
    metrics: {
      fpsAvg: stats.fpsAvg,
      frameTimeP50Ms: stats.frameTimeP50Ms,
      frameTimeP95Ms: stats.frameTimeP95Ms,
      frameTimeP99Ms: stats.frameTimeP99Ms,
      cpuMainP95Ms: stats.cpuMainP95Ms,
      gpuFrameP95Ms: stats.gpuTimingAvailable ? stats.gpuFrameP95Ms : null,
      gpuTimingAvailable: stats.gpuTimingAvailable,
      estimatedGpuBytes: repeatResult.peakEstimatedGpuBytes,
      bufferUploadBytesPerSecond: repeatResult.bufferUploadBytesPerSecond,
    },
    errors: { ...repeatResult.errors },
    ...(repeatResult.phaseTiming ? { phaseTiming: repeatResult.phaseTiming } : {}),
    cpuBreakdown: {
      mainWorkP95Ms: stats.cpuMainP95Ms,
      commandEncodeP95Ms: stats.cpuEncodeP95Ms,
      submitCallP95Ms: stats.cpuSubmitP95Ms,
      workerMs: input.cpuSnapshot?.workerMs ?? 0,
      longTaskCount: input.cpuSnapshot?.longTaskCount ?? 0,
    },
    ...(input.gpuPassStats ? { gpuPassStats: input.gpuPassStats } : {}),
    ...(input.gpuQueryStats ? { gpuQueryStats: input.gpuQueryStats } : {}),
    ...(repeatResult.rawFrameSamples
      ? { rawFrameSamples: [...repeatResult.rawFrameSamples] }
      : {}),
    ...(input.gpuPassSamples
      ? { gpuPassSamples: [...input.gpuPassSamples] }
      : {}),
  };
}

export function serializeDeviceReport(report: DeviceReport): string {
  return JSON.stringify(report, null, 2);
}

export function serializeBenchmarkReport(report: BenchmarkReportV1): string {
  return JSON.stringify(report, null, 2);
}

function csvEscape(value: string | number | boolean | null): string {
  if (value === null) {
    return '';
  }
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const CSV_HEADERS = [
  'schemaVersion',
  'runId',
  'timestamp',
  'platform',
  'gpu',
  'browser',
  'scenarioId',
  'profile',
  'seed',
  'width',
  'height',
  'durationSeconds',
  'buildings',
  'trees',
  'roadSegments',
  'vehicles',
  'pedestrians',
  'drawCalls',
  'triangles',
  'fpsAvg',
  'frameTimeP50Ms',
  'frameTimeP95Ms',
  'frameTimeP99Ms',
  'cpuMainP95Ms',
  'gpuFrameP95Ms',
  'gpuTimingAvailable',
  'estimatedGpuBytes',
  'bufferUploadBytesPerSecond',
  'deviceLost',
  'validationErrors',
  'shaderErrors',
  'allocationErrors',
] as const;

export function buildSummaryCsv(reports: readonly BenchmarkReportV1[]): string {
  const lines: string[] = [CSV_HEADERS.join(',')];
  for (const r of reports) {
    const row = [
      r.schemaVersion,
      r.runId,
      r.timestamp,
      r.device.platform,
      r.device.gpu,
      r.device.browser,
      r.scenario.id,
      r.scenario.profile,
      r.scenario.seed,
      r.scenario.resolution[0],
      r.scenario.resolution[1],
      r.scenario.durationSeconds,
      r.workload.buildings,
      r.workload.trees,
      r.workload.roadSegments,
      r.workload.vehicles,
      r.workload.pedestrians,
      r.workload.drawCalls,
      r.workload.triangles,
      r.metrics.fpsAvg.toFixed(2),
      r.metrics.frameTimeP50Ms.toFixed(3),
      r.metrics.frameTimeP95Ms.toFixed(3),
      r.metrics.frameTimeP99Ms.toFixed(3),
      r.metrics.cpuMainP95Ms.toFixed(3),
      r.metrics.gpuFrameP95Ms !== null ? r.metrics.gpuFrameP95Ms.toFixed(3) : null,
      r.metrics.gpuTimingAvailable,
      r.metrics.estimatedGpuBytes,
      Math.round(r.metrics.bufferUploadBytesPerSecond),
      r.errors.deviceLost,
      r.errors.validationErrors,
      r.errors.shaderErrors,
      r.errors.allocationErrors,
    ].map(csvEscape);
    lines.push(row.join(','));
  }
  return lines.join('\n');
}

function sumErrors(e: ErrorCounts): number {
  return e.deviceLost + e.validationErrors + e.shaderErrors + e.allocationErrors;
}

export interface MetricDelta {
  baseline: number;
  current: number;
  delta: number;
  percentChange: number;
}

export interface BaselineDiff {
  scenarioId: ScenarioId;
  profile: WorkloadProfile;
  baselineRunId: string;
  currentRunId: string;
  fpsAvg: MetricDelta;
  frameTimeP50Ms: MetricDelta;
  frameTimeP95Ms: MetricDelta;
  frameTimeP99Ms: MetricDelta;
  cpuMainP95Ms: MetricDelta;
  gpuFrameP95Ms: MetricDelta | null;
  estimatedGpuBytes: MetricDelta;
  drawCalls: MetricDelta;
  regressed: boolean;
}

function computeDelta(baseline: number, current: number): MetricDelta {
  const delta = current - baseline;
  const percentChange = baseline !== 0 ? (delta / baseline) * 100 : 0;
  return { baseline, current, delta, percentChange };
}

export function diffAgainstBaseline(
  current: BenchmarkReportV1,
  baseline: BenchmarkReportV1,
): BaselineDiff {
  const fpsAvg = computeDelta(baseline.metrics.fpsAvg, current.metrics.fpsAvg);
  const frameTimeP50Ms = computeDelta(
    baseline.metrics.frameTimeP50Ms,
    current.metrics.frameTimeP50Ms,
  );
  const frameTimeP95Ms = computeDelta(
    baseline.metrics.frameTimeP95Ms,
    current.metrics.frameTimeP95Ms,
  );
  const frameTimeP99Ms = computeDelta(
    baseline.metrics.frameTimeP99Ms,
    current.metrics.frameTimeP99Ms,
  );
  const cpuMainP95Ms = computeDelta(
    baseline.metrics.cpuMainP95Ms,
    current.metrics.cpuMainP95Ms,
  );
  const gpuFrameP95Ms =
    baseline.metrics.gpuFrameP95Ms !== null && current.metrics.gpuFrameP95Ms !== null
      ? computeDelta(baseline.metrics.gpuFrameP95Ms, current.metrics.gpuFrameP95Ms)
      : null;
  const estimatedGpuBytes = computeDelta(
    baseline.metrics.estimatedGpuBytes,
    current.metrics.estimatedGpuBytes,
  );
  const drawCalls = computeDelta(baseline.workload.drawCalls, current.workload.drawCalls);

  // Flag regression if P95 frame time worsened by >10% or FPS dropped by >10%
  const regressed =
    frameTimeP95Ms.percentChange > 10 || fpsAvg.percentChange < -10;

  return {
    scenarioId: current.scenario.id,
    profile: current.scenario.profile,
    baselineRunId: baseline.runId,
    currentRunId: current.runId,
    fpsAvg,
    frameTimeP50Ms,
    frameTimeP95Ms,
    frameTimeP99Ms,
    cpuMainP95Ms,
    gpuFrameP95Ms,
    estimatedGpuBytes,
    drawCalls,
    regressed,
  };
}

export function buildSummaryMarkdown(
  reports: readonly BenchmarkReportV1[],
  diffs: readonly BaselineDiff[] = [],
): string {
  const lines: string[] = [
    '# CityCraft WebGPU Benchmark Summary',
    '',
    '| Scenario | Profile | FPS Avg | P50 (ms) | P95 (ms) | P99 (ms) | CPU P95 (ms) | GPU P95 (ms) | Est. GPU (MB) | Draws | Errors |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];

  for (const r of reports) {
    const gpuStr =
      r.metrics.gpuTimingAvailable && r.metrics.gpuFrameP95Ms !== null
        ? r.metrics.gpuFrameP95Ms.toFixed(2)
        : 'unavailable';
    const estMb = (r.metrics.estimatedGpuBytes / (1024 * 1024)).toFixed(1);
    lines.push(
      `| ${r.scenario.id} | ${r.scenario.profile} | ${r.metrics.fpsAvg.toFixed(1)} | ${r.metrics.frameTimeP50Ms.toFixed(2)} | ${r.metrics.frameTimeP95Ms.toFixed(2)} | ${r.metrics.frameTimeP99Ms.toFixed(2)} | ${r.metrics.cpuMainP95Ms.toFixed(2)} | ${gpuStr} | ${estMb} | ${r.workload.drawCalls} | ${sumErrors(r.errors)} |`,
    );
  }

  if (diffs.length > 0) {
    lines.push('', '## Baseline Diff', '');
    lines.push('| Scenario | Profile | FPS Δ% | P95 Δ% | Est. GPU Δ% | Status |');
    lines.push('|---|---|---:|---:|---:|---|');
    for (const d of diffs) {
      const status = d.regressed ? 'REGRESSED' : 'OK';
      lines.push(
        `| ${d.scenarioId} | ${d.profile} | ${d.fpsAvg.percentChange.toFixed(1)}% | ${d.frameTimeP95Ms.percentChange.toFixed(1)}% | ${d.estimatedGpuBytes.percentChange.toFixed(1)}% | ${status} |`,
      );
    }
  }

  return lines.join('\n');
}

const BASELINE_KEY_PREFIX = 'citycraft_webgpu_baseline_v1';

export function makeBaselineKey(
  device: Pick<BenchmarkReportV1['device'], 'platform' | 'gpu' | 'browser'>,
  scenarioId: ScenarioId,
  profile: WorkloadProfile,
): string {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
  return `${BASELINE_KEY_PREFIX}:${clean(device.platform)}:${clean(device.gpu)}:${clean(device.browser)}:${scenarioId}:${profile}`;
}

export function saveBaselineReport(
  report: BenchmarkReportV1,
  storage: Storage | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): boolean {
  if (!storage) {
    return false;
  }
  try {
    const key = makeBaselineKey(report.device, report.scenario.id, report.scenario.profile);
    storage.setItem(key, JSON.stringify(report));
    return true;
  } catch {
    return false;
  }
}

export function loadBaselineReport(
  device: Pick<BenchmarkReportV1['device'], 'platform' | 'gpu' | 'browser'>,
  scenarioId: ScenarioId,
  profile: WorkloadProfile,
  storage: Storage | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): BenchmarkReportV1 | null {
  if (!storage) {
    return null;
  }
  try {
    const key = makeBaselineKey(device, scenarioId, profile);
    const raw = storage.getItem(key);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as BenchmarkReportV1;
    return parsed && parsed.schemaVersion === 1 ? parsed : null;
  } catch {
    return null;
  }
}

export function triggerBrowserDownload(
  filename: string,
  content: string,
  mimeType = 'application/json',
): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    return false;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
  return true;
}

export type AcceptanceStatus = 'pass' | 'warn' | 'fail';

export interface ScenarioEvaluation {
  status: AcceptanceStatus;
  zeroErrors: boolean;
  reasons: string[];
}

export interface SuiteRunRecord {
  scenarioId: ScenarioId;
  report: BenchmarkReportV1;
  evaluation: ScenarioEvaluation;
}

export interface SuiteRunSummary {
  schemaVersion: 1;
  suiteId: string;
  timestamp: string;
  profile: WorkloadProfile;
  source: string;
  durationSeconds: number;
  device: BenchmarkReportV1['device'] | null;
  records: SuiteRunRecord[];
  counts: {
    total: number;
    pass: number;
    warn: number;
    fail: number;
  };
  overallStatus: AcceptanceStatus;
}

export interface BuildSuiteSummaryInput {
  suiteId: string;
  timestamp?: string;
  profile: WorkloadProfile;
  source: string;
  device: BenchmarkReportV1['device'] | null;
  reports: readonly BenchmarkReportV1[];
  durationSeconds: number;
}

export function evaluateScenarioAcceptance(
  report: BenchmarkReportV1,
): ScenarioEvaluation {
  const reasons: string[] = [];
  const totalErrors = sumErrors(report.errors);
  const zeroErrors = totalErrors === 0;

  if (report.errors.deviceLost > 0) {
    reasons.push(`deviceLost=${report.errors.deviceLost}`);
  }
  if (report.errors.validationErrors > 0) {
    reasons.push(`validationErrors=${report.errors.validationErrors}`);
  }
  if (report.errors.shaderErrors > 0) {
    reasons.push(`shaderErrors=${report.errors.shaderErrors}`);
  }
  if (report.errors.allocationErrors > 0) {
    reasons.push(`allocationErrors=${report.errors.allocationErrors}`);
  }
  if (report.metrics.fpsAvg <= 0) {
    reasons.push(`fpsAvg=${report.metrics.fpsAvg.toFixed(2)} <= 0`);
  }

  if (!zeroErrors || report.metrics.fpsAvg <= 0) {
    return {
      status: 'fail',
      zeroErrors,
      reasons,
    };
  }

  if (report.scenario.profile !== 'extreme') {
    if (report.metrics.fpsAvg < 30) {
      reasons.push(`fpsAvg=${report.metrics.fpsAvg.toFixed(2)} < 30`);
    }
    if (report.metrics.frameTimeP95Ms > 33.33) {
      reasons.push(`frameTimeP95Ms=${report.metrics.frameTimeP95Ms.toFixed(2)} > 33.33`);
    }
    if (report.metrics.cpuMainP95Ms > 8.0) {
      reasons.push(`cpuMainP95Ms=${report.metrics.cpuMainP95Ms.toFixed(2)} > 8.0`);
    }
  }

  if (reasons.length > 0) {
    return {
      status: 'warn',
      zeroErrors,
      reasons,
    };
  }

  return {
    status: 'pass',
    zeroErrors,
    reasons: [],
  };
}

export function buildSuiteSummary(input: BuildSuiteSummaryInput): SuiteRunSummary {
  const records: SuiteRunRecord[] = input.reports.map((report) => ({
    scenarioId: report.scenario.id,
    report,
    evaluation: evaluateScenarioAcceptance(report),
  }));

  let pass = 0;
  let warn = 0;
  let fail = 0;
  for (const record of records) {
    if (record.evaluation.status === 'pass') {
      pass++;
    } else if (record.evaluation.status === 'warn') {
      warn++;
    } else {
      fail++;
    }
  }

  const overallStatus: AcceptanceStatus =
    fail > 0 ? 'fail' : warn > 0 ? 'warn' : 'pass';

  return {
    schemaVersion: 1,
    suiteId: input.suiteId,
    timestamp: input.timestamp ?? new Date().toISOString(),
    profile: input.profile,
    source: input.source,
    durationSeconds: input.durationSeconds,
    device: input.device ?? input.reports[0]?.device ?? null,
    records,
    counts: {
      total: records.length,
      pass,
      warn,
      fail,
    },
    overallStatus,
  };
}

export function serializeSuiteSummary(summary: SuiteRunSummary): string {
  return JSON.stringify(summary, null, 2);
}

export function buildSuiteMarkdown(summary: SuiteRunSummary): string {
  const lines: string[] = [
    '# CityCraft WebGPU Suite Report',
    '',
    `- **Suite ID**: ${summary.suiteId}`,
    `- **Timestamp**: ${summary.timestamp}`,
    `- **Profile**: ${summary.profile}`,
    `- **Source**: ${summary.source}`,
    `- **Duration**: ${summary.durationSeconds.toFixed(1)}s`,
    `- **Overall Status**: ${summary.overallStatus.toUpperCase()} (${summary.counts.pass} pass, ${summary.counts.warn} warn, ${summary.counts.fail} fail / ${summary.counts.total} total)`,
  ];

  if (summary.device) {
    lines.push(
      `- **Device**: ${summary.device.platform} | ${summary.device.gpu} | ${summary.device.browser} ${summary.device.browserVersion}`,
    );
  }

  lines.push(
    '',
    '| Scenario | Status | FPS Avg | P50 (ms) | P95 (ms) | P99 (ms) | CPU P95 (ms) | GPU P95 (ms) | Est. GPU (MB) | Draws | Errors | Notes |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|',
  );

  for (const rec of summary.records) {
    const r = rec.report;
    const gpuStr =
      r.metrics.gpuTimingAvailable && r.metrics.gpuFrameP95Ms !== null
        ? r.metrics.gpuFrameP95Ms.toFixed(2)
        : 'unavailable';
    const estMb = (r.metrics.estimatedGpuBytes / (1024 * 1024)).toFixed(1);
    const notes = rec.evaluation.reasons.length > 0 ? rec.evaluation.reasons.join('; ') : 'OK';
    lines.push(
      `| ${r.scenario.id} | ${rec.evaluation.status.toUpperCase()} | ${r.metrics.fpsAvg.toFixed(1)} | ${r.metrics.frameTimeP50Ms.toFixed(2)} | ${r.metrics.frameTimeP95Ms.toFixed(2)} | ${r.metrics.frameTimeP99Ms.toFixed(2)} | ${r.metrics.cpuMainP95Ms.toFixed(2)} | ${gpuStr} | ${estMb} | ${r.workload.drawCalls} | ${sumErrors(r.errors)} | ${notes} |`,
    );
  }

  return lines.join('\n');
}

const LATEST_SUITE_STORAGE_KEY = 'citycraft-bench-latest-suite-v1';

export function saveLatestSuiteSummary(
  summary: SuiteRunSummary,
  storage: Storage | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): boolean {
  if (!storage) {
    return false;
  }
  try {
    storage.setItem(LATEST_SUITE_STORAGE_KEY, JSON.stringify(summary));
    return true;
  } catch {
    return false;
  }
}

export function loadLatestSuiteSummary(
  storage: Storage | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): SuiteRunSummary | null {
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(LATEST_SUITE_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as SuiteRunSummary;
    return parsed && parsed.schemaVersion === 1 && Array.isArray(parsed.records)
      ? parsed
      : null;
  } catch {
    return null;
  }
}
