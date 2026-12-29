import { buildEnvironmentReport } from '../core/environment-profiler.js';
import type { ErrorCounts } from '../data/schemas/types.js';
import type {
  AssessmentConfig,
  AssessmentReportV1,
  AssessmentStageRecord,
  AssessmentSummaryStats,
  AssessmentVerdict,
  BottleneckCategory,
  CapacityAssessment,
  CapacityBudget,
  CapacityStatus,
  DiagnosticsReport,
  IntegrityReport,
  PreflightResult,
  TestModePreset,
} from '../benchmarks/assessment-types.js';

export const LATEST_ASSESSMENT_STORAGE_KEY = 'citycraft-bench-assessment-v1';

export interface EvaluateAssessmentVerdictInput {
  status: AssessmentReportV1['status'];
  preflight: PreflightResult;
  scenarios: readonly AssessmentStageRecord[];
  integrity: IntegrityReport;
  capacityAssessment: CapacityAssessment;
}

export interface BuildAssessmentReportInput {
  reportId?: string;
  runId: string;
  status: AssessmentReportV1['status'];
  testProfile?: TestModePreset;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  deviceReport: AssessmentReportV1['deviceReport'];
  preflight: PreflightResult;
  config: AssessmentConfig;
  stages: AssessmentStageRecord[];
  capacityAssessment: CapacityAssessment;
  diagnostics: DiagnosticsReport;
  integrity: IntegrityReport;
  verdict?: AssessmentVerdict;
  summary?: AssessmentSummaryStats;
}

export interface AssessmentScreenshot {
  label: string;
  path: string;
  caption?: string;
}

function sumErrorCounts(errors: ErrorCounts): number {
  return (
    errors.deviceLost +
    errors.validationErrors +
    errors.shaderErrors +
    errors.allocationErrors
  );
}

function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return sorted[mid];
}

function createReportId(runId: string): string {
  return `assessment-${runId}`;
}

export function evaluateAssessmentVerdict(
  input: EvaluateAssessmentVerdictInput,
): AssessmentVerdict {
  const { status, preflight, scenarios, integrity, capacityAssessment } = input;

  // 1. Invalid: severe throttling or severe visibility interruption invalidating data
  if (
    integrity.throttledFrameCount >= 10 ||
    integrity.visibilityInterruptionCount >= 3 ||
    (integrity.visibilityInterrupted && integrity.backgroundThrottlingDetected) ||
    capacityAssessment.capacityStatus === 'invalid'
  ) {
    return 'invalid';
  }

  // 2. Fail: run failed/blocked, any WebGPU device/validation/shader/allocation error, or critical stage failed
  const hasAnyError = scenarios.some((stage) => sumErrorCounts(stage.errors) > 0);
  const hasFailedStage = scenarios.some((stage) => stage.status === 'failed');
  if (
    status === 'failed' ||
    status === 'blocked' ||
    preflight.status === 'blocked' ||
    hasAnyError ||
    hasFailedStage
  ) {
    return 'fail';
  }

  // 3. Incomplete: cancelled or partial data completeness
  if (status === 'cancelled' || integrity.dataCompleteness === 'partial') {
    return 'incomplete';
  }

  // 4. Warn: completed with stage warnings, preflight warning, minor visibility interruption, or not-reached capacity
  const hasStageWarning = scenarios.some((stage) => stage.status === 'warn');
  if (
    hasStageWarning ||
    preflight.status === 'warning' ||
    integrity.visibilityInterrupted ||
    integrity.throttledFrameCount > 0 ||
    capacityAssessment.capacityStatus === 'not-reached'
  ) {
    return 'warn';
  }

  // 5. Pass: all stages passed with 0 errors (capacityStatus === 'at-least' also yields 'pass')
  return 'pass';
}

export function buildAssessmentSummaryStats(
  stages: readonly AssessmentStageRecord[],
  preflight: PreflightResult,
): AssessmentSummaryStats {
  const fpsValues: number[] = [];
  const p95Values: number[] = [];
  const p99Values: number[] = [];
  const gpuBytesValues: number[] = [];

  let deviceLostCount = 0;
  let validationErrorCount = 0;
  let shaderErrorCount = 0;
  let allocationErrorCount = 0;
  let completedStageCount = 0;
  let failedStageCount = 0;
  let warningCount = preflight.status === 'warning' ? 1 : 0;

  for (const stage of stages) {
    if (stage.fpsAvg !== null) {
      fpsValues.push(stage.fpsAvg);
    }
    if (stage.frameTimeP95Ms !== null) {
      p95Values.push(stage.frameTimeP95Ms);
    }
    if (stage.frameTimeP99Ms !== null) {
      p99Values.push(stage.frameTimeP99Ms);
    }
    if (stage.estimatedGpuBytes !== null) {
      gpuBytesValues.push(stage.estimatedGpuBytes);
    }

    deviceLostCount += stage.errors.deviceLost;
    validationErrorCount += stage.errors.validationErrors;
    shaderErrorCount += stage.errors.shaderErrors;
    allocationErrorCount += stage.errors.allocationErrors;

    if (stage.status === 'passed' || stage.status === 'warn') {
      completedStageCount++;
    }
    if (stage.status === 'failed') {
      failedStageCount++;
    }
    if (stage.status === 'warn') {
      warningCount++;
    }
  }

  return {
    overallFpsP50: computeMedian(fpsValues),
    overallFrameTimeP95Ms: computeMedian(p95Values),
    overallFrameTimeP99Ms: p99Values.length > 0 ? Math.max(...p99Values) : null,
    estimatedGpuResourceBytesPeak:
      gpuBytesValues.length > 0 ? Math.max(...gpuBytesValues) : null,
    deviceLostCount,
    validationErrorCount,
    shaderErrorCount,
    allocationErrorCount,
    completedStageCount,
    totalStageCount: stages.length,
    failedStageCount,
    warningCount,
  };
}

export function buildAssessmentReportV1(
  input: BuildAssessmentReportInput,
): AssessmentReportV1 {
  const finishedAt = input.finishedAt ?? new Date().toISOString();
  const startedMs = Date.parse(input.startedAt);
  const finishedMs = Date.parse(finishedAt);
  const durationMs =
    input.durationMs ??
    (Number.isFinite(startedMs) && Number.isFinite(finishedMs)
      ? Math.max(0, finishedMs - startedMs)
      : 0);

  const verdict =
    input.verdict ??
    evaluateAssessmentVerdict({
      status: input.status,
      preflight: input.preflight,
      scenarios: input.stages,
      integrity: input.integrity,
      capacityAssessment: input.capacityAssessment,
    });

  const summary =
    input.summary ?? buildAssessmentSummaryStats(input.stages, input.preflight);

  const environment = buildEnvironmentReport(input.deviceReport, {
    deviceLost: summary.deviceLostCount > 0,
  });

  return {
    schemaVersion: '1.3.0',
    isRealMeasurement: true,
    reportId: input.reportId ?? createReportId(input.runId),
    runId: input.runId,
    status: input.status,
    testProfile: input.testProfile ?? input.config.mode,
    startedAt: input.startedAt,
    finishedAt,
    durationMs,
    verdict,
    deviceReport: input.deviceReport,
    environment,
    preflight: input.preflight,
    config: input.config,
    stages: [...input.stages],
    capacityAssessment: input.capacityAssessment,
    diagnostics: input.diagnostics,
    integrity: input.integrity,
    resourceUsage: {
      trackedGpuBytesPeak: summary.estimatedGpuResourceBytesPeak ?? 0,
      note: '仅统计应用内已追踪的 WebGPU Buffer/Texture 估算占用，不等同于系统物理显存总量。',
    },
    summary,
  };
}

export function validateAssessmentReport(report: AssessmentReportV1): {
  valid: boolean;
  issues: string[];
} {
  const issues: string[] = [];
  if (report.schemaVersion !== '1.2.0' && report.schemaVersion !== '1.3.0') {
    issues.push(`Unsupported schemaVersion: ${String(report.schemaVersion)}`);
  }
  if (report.isRealMeasurement !== true) {
    issues.push('isRealMeasurement must be true');
  }
  if (!report.reportId || !report.runId) {
    issues.push('Missing reportId or runId');
  }
  if (!Array.isArray(report.stages) || report.stages.length === 0) {
    issues.push('stages array is empty');
  }
  if (report.environment?.validation?.status === 'invalid') {
    issues.push('Environment validation status is invalid');
  }
  if (
    report.timingIntegrity &&
    report.timingIntegrity.stagesWithDurationMismatch > 0
  ) {
    issues.push(
      `${report.timingIntegrity.stagesWithDurationMismatch} stage(s) had sampling duration mismatch`,
    );
  }
  return {
    valid: issues.length === 0,
    issues,
  };
}

export function buildFrameSamplesCsv(report: AssessmentReportV1): string {
  const headers = [
    'stageId',
    'frameId',
    'timestampMs',
    'frameIntervalMs',
    'cpuMainWorkMs',
    'cpuCommandEncodeMs',
    'cpuSubmitCallMs',
    'gpuPassDurationMs',
    'isValid',
    'invalidReason',
  ];
  const lines: string[] = [headers.join(',')];
  for (const stage of report.stages) {
    const samples = stage.report?.rawFrameSamples ?? [];
    for (const s of samples) {
      lines.push(
        [
          stage.id,
          s.frameId,
          s.timestampMs.toFixed(3),
          s.frameIntervalMs.toFixed(3),
          s.cpuMainWorkMs !== null ? s.cpuMainWorkMs.toFixed(3) : null,
          s.cpuCommandEncodeMs !== null ? s.cpuCommandEncodeMs.toFixed(3) : null,
          s.cpuSubmitCallMs !== null ? s.cpuSubmitCallMs.toFixed(3) : null,
          s.gpuPassDurationMs !== null ? s.gpuPassDurationMs.toFixed(3) : null,
          s.isValid,
          s.invalidReason ?? '',
        ]
          .map(csvEscape)
          .join(','),
      );
    }
  }
  return lines.join('\n');
}

export function buildGpuPassSamplesCsv(report: AssessmentReportV1): string {
  const headers = [
    'stageId',
    'sampleId',
    'passName',
    'durationMs',
    'queryValid',
    'failureReason',
  ];
  const lines: string[] = [headers.join(',')];
  for (const stage of report.stages) {
    const samples = stage.report?.gpuPassSamples ?? [];
    for (const s of samples) {
      lines.push(
        [
          stage.id,
          s.sampleId,
          s.passName,
          s.durationMs !== null ? s.durationMs.toFixed(4) : null,
          s.queryValid,
          s.failureReason ?? '',
        ]
          .map(csvEscape)
          .join(','),
      );
    }
  }
  return lines.join('\n');
}

export function serializeAssessmentReportJson(report: AssessmentReportV1): string {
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

const ASSESSMENT_CSV_HEADERS = [
  'index',
  'id',
  'name',
  'status',
  'duration_s',
  'fps_avg',
  'p50_ms',
  'p95_ms',
  'p99_ms',
  'cpu_p95_ms',
  'gpu_p95_ms',
  'draw_calls',
  'triangles',
  'est_gpu_mb',
  'errors',
  'note',
] as const;

export function buildAssessmentScenariosCsv(report: AssessmentReportV1): string {
  const lines: string[] = [ASSESSMENT_CSV_HEADERS.join(',')];
  for (const stage of report.stages) {
    const row = [
      stage.index,
      stage.id,
      stage.title,
      stage.status,
      (stage.durationMs / 1000).toFixed(2),
      stage.fpsAvg !== null ? stage.fpsAvg.toFixed(2) : null,
      stage.frameTimeP50Ms !== null ? stage.frameTimeP50Ms.toFixed(3) : null,
      stage.frameTimeP95Ms !== null ? stage.frameTimeP95Ms.toFixed(3) : null,
      stage.frameTimeP99Ms !== null ? stage.frameTimeP99Ms.toFixed(3) : null,
      stage.cpuMainP95Ms !== null ? stage.cpuMainP95Ms.toFixed(3) : null,
      stage.gpuTimingAvailable && stage.gpuFrameP95Ms !== null
        ? stage.gpuFrameP95Ms.toFixed(3)
        : null,
      stage.drawCalls,
      stage.triangles,
      stage.estimatedGpuBytes !== null
        ? (stage.estimatedGpuBytes / (1024 * 1024)).toFixed(2)
        : null,
      sumErrorCounts(stage.errors),
      stage.reasons.join('; '),
    ].map(csvEscape);
    lines.push(row.join(','));
  }
  return lines.join('\n');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function extractGpuLabel(report: AssessmentReportV1): string {
  const info = report.deviceReport.adapterInfo;
  return (
    info.description ||
    info.device ||
    info.architecture ||
    info.vendor ||
    'Unknown WebGPU Adapter'
  );
}

function formatNumber(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'N/A';
  }
  return value.toFixed(digits);
}

function formatInt(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'N/A';
  }
  return Math.round(value).toLocaleString('en-US');
}

function formatCapacityStatusLabel(status: CapacityStatus): string {
  switch (status) {
    case 'confirmed':
      return 'CONFIRMED · 已确认上界';
    case 'unstable':
      return 'UNSTABLE · 复验波动';
    case 'at-least':
      return 'AT-LEAST · 至少达到（未触及上限）';
    case 'not-reached':
      return 'NOT-REACHED · 未达标';
    case 'invalid':
      return 'INVALID · 数据无效';
  }
}

function formatVerdictLabel(verdict: AssessmentVerdict): string {
  switch (verdict) {
    case 'pass':
      return 'PASS · 通过';
    case 'warn':
      return 'WARN · 警告';
    case 'fail':
      return 'FAIL · 失败';
    case 'incomplete':
      return 'INCOMPLETE · 未完成';
    case 'invalid':
      return 'INVALID · 无效';
  }
}

function formatBottleneckLabel(category: BottleneckCategory): string {
  const map: Record<BottleneckCategory, string> = {
    'cpu-submission': 'CPU Submission / Draw Dispatch',
    'gpu-vertex-geometry': 'GPU Vertex & Geometry Processing',
    'gpu-fragment-overdraw': 'GPU Fragment & Overdraw',
    'gpu-compute': 'GPU Compute Pass',
    'upload-sync': 'Buffer Upload & CPU-GPU Sync',
    'memory-pressure': 'GPU Memory Pressure',
    'chunk-streaming': 'Chunk Streaming & Residency',
    unknown: 'Unknown / Insufficient Signal',
    mixed: 'Mixed Multi-Subsystem Bottleneck',
  };
  return map[category];
}

function buildBarChartSvg(
  title: string,
  items: readonly { label: string; value: number; color: string }[],
  unit: string,
  referenceLine?: { value: number; label: string; color: string },
): string {
  const width = 640;
  const height = 240;
  const padLeft = 48;
  const padRight = 20;
  const padTop = 28;
  const padBottom = 52;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const maxData = items.reduce((acc, item) => Math.max(acc, item.value), 0);
  const maxVal = Math.max(maxData, referenceLine ? referenceLine.value : 0, 1) * 1.15;

  const barCount = Math.max(items.length, 1);
  const step = plotW / barCount;
  const barW = Math.max(12, Math.min(44, step * 0.62));

  const bars = items
    .map((item, idx) => {
      const barH = Math.max(2, (item.value / maxVal) * plotH);
      const x = padLeft + idx * step + (step - barW) / 2;
      const y = padTop + plotH - barH;
      const shortLabel = item.label.length > 12 ? `${item.label.slice(0, 11)}…` : item.label;
      return `
        <g>
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="4" fill="${item.color}" />
          <text x="${(x + barW / 2).toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle" fill="#dce7f5" font-size="10">${item.value.toFixed(1)}</text>
          <text x="${(x + barW / 2).toFixed(1)}" y="${(padTop + plotH + 16).toFixed(1)}" text-anchor="middle" fill="#8ea4bf" font-size="10">${escapeHtml(shortLabel)}</text>
        </g>`;
    })
    .join('');

  let refSvg = '';
  if (referenceLine && referenceLine.value > 0) {
    const refY = padTop + plotH - (referenceLine.value / maxVal) * plotH;
    refSvg = `
      <line x1="${padLeft}" y1="${refY.toFixed(1)}" x2="${width - padRight}" y2="${refY.toFixed(1)}" stroke="${referenceLine.color}" stroke-width="1.5" stroke-dasharray="5,4" />
      <text x="${width - padRight}" y="${(refY - 5).toFixed(1)}" text-anchor="end" fill="${referenceLine.color}" font-size="10">${escapeHtml(referenceLine.label)}</text>`;
  }

  return `
    <svg viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${escapeHtml(title)}">
      <rect x="0" y="0" width="${width}" height="${height}" rx="10" fill="#0e1621" stroke="#243244" />
      <text x="16" y="20" fill="#e6f0fa" font-size="12" font-weight="600">${escapeHtml(title)} (${escapeHtml(unit)})</text>
      <line x1="${padLeft}" y1="${padTop + plotH}" x2="${width - padRight}" y2="${padTop + plotH}" stroke="#243244" />
      <line x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${padTop + plotH}" stroke="#243244" />
      ${bars}
      ${refSvg}
    </svg>`;
}

function renderBudgetCards(budget: CapacityBudget | null): string {
  if (!budget) {
    return '<div class="empty-note">当前目标帧率下尚未获得稳定容量预算 (No stable budget measured)</div>';
  }
  const cards = [
    ['建筑数量 · Buildings', formatInt(budget.buildings)],
    ['树木数量 · Trees', formatInt(budget.trees)],
    ['道路段数 · Road Segments', formatInt(budget.roadSegments)],
    ['近景车辆 · Active Vehicles', formatInt(budget.activeVehicles)],
    ['行人数量 · Pedestrians', formatInt(budget.visiblePedestrians)],
    ['区域交通 · Regional Agents', formatInt(budget.regionalTrafficAgents)],
    ['常驻区块 · Resident Chunks', formatInt(budget.residentChunks)],
    ['渲染缩放 · Render Scale', `${budget.renderScale.toFixed(2)}x (${escapeHtml(budget.lodPreset)})`],
  ];
  return `<div class="grid-4">${cards
    .map(
      ([label, val]) => `
    <div class="kpi-card">
      <div class="kpi-label">${label}</div>
      <div class="kpi-value">${val}</div>
    </div>`,
    )
    .join('')}</div>`;
}

export function buildAssessmentHtmlReport(
  report: AssessmentReportV1,
  screenshots: readonly AssessmentScreenshot[] = [],
): string {
  const gpuLabel = extractGpuLabel(report);
  const verdictClass = `badge-${report.verdict}`;
  const scenarioStages = report.stages.filter(
    (s) => s.fpsAvg !== null && s.frameTimeP95Ms !== null,
  );

  const fpsChartSvg = buildBarChartSvg(
    '场景平均帧率 · Scenario Avg FPS',
    scenarioStages.map((s) => ({
      label: s.id,
      value: s.fpsAvg ?? 0,
      color: (s.fpsAvg ?? 0) >= report.config.targetFps ? '#42d7e8' : '#f3c969',
    })),
    'FPS',
    {
      value: report.config.targetFps,
      label: `Target ${report.config.targetFps} FPS`,
      color: '#55d69e',
    },
  );

  const p95ChartSvg = buildBarChartSvg(
    '帧时间 P95 · Frame Time P95',
    scenarioStages.map((s) => ({
      label: s.id,
      value: s.frameTimeP95Ms ?? 0,
      color: (s.frameTimeP95Ms ?? 0) <= 1000 / report.config.targetFps ? '#5d9cff' : '#ff727c',
    })),
    'ms',
    {
      value: 1000 / report.config.targetFps,
      label: `Budget ${(1000 / report.config.targetFps).toFixed(1)} ms`,
      color: '#f3c969',
    },
  );

  const primaryTier =
    report.config.targetFps === 60 && report.capacityAssessment.target60Fps
      ? report.capacityAssessment.target60Fps
      : report.capacityAssessment.target30Fps;

  const atLeastNotice =
    report.capacityAssessment.capacityStatus === 'at-least'
      ? `<div class="notice-box"><strong>容量上界说明 · Capacity Bound Note:</strong> 当前测试达到预设最大搜索倍率且仍保持稳定，未触及性能崩溃上限，因此结果为 <code>at-least</code> 下界估计。</div>`
      : '';

  const bottleneckCards =
    report.diagnostics.items.length > 0
      ? report.diagnostics.items
          .map(
            (item) => `
      <div class="diag-card">
        <div class="diag-header">
          <span class="badge badge-${item.severity === 'primary' ? 'fail' : item.severity === 'secondary' ? 'warn' : 'pass'}">${escapeHtml(item.severity.toUpperCase())}</span>
          <strong>${escapeHtml(formatBottleneckLabel(item.category))}</strong>
          <span class="muted">Confidence: ${escapeHtml(item.confidence)}</span>
        </div>
        <p>${escapeHtml(item.summary)}</p>
        ${
          item.evidence.length > 0
            ? `<div class="sub-list"><strong>实测证据 · Evidence</strong><ul>${item.evidence.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul></div>`
            : ''
        }
        ${
          item.counterEvidence.length > 0
            ? `<div class="sub-list"><strong>反证 · Counter-Evidence</strong><ul>${item.counterEvidence.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul></div>`
            : ''
        }
        ${
          item.recommendations.length > 0
            ? `<div class="sub-list"><strong>优化建议 · Recommendations</strong><ul>${item.recommendations.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul></div>`
            : ''
        }
      </div>`,
          )
          .join('')
      : '<div class="empty-note">未检测到显著单一瓶颈 (No dominant bottleneck flagged)</div>';

  const stageRows = report.stages
    .map((s) => {
      const gpuStr =
        s.gpuTimingAvailable && s.gpuFrameP95Ms !== null
          ? `${s.gpuFrameP95Ms.toFixed(2)} ms`
          : 'Unavailable';
      const estMb =
        s.estimatedGpuBytes !== null
          ? `${(s.estimatedGpuBytes / (1024 * 1024)).toFixed(1)} MB`
          : 'N/A';
      const errCount = sumErrorCounts(s.errors);
      return `
      <tr>
        <td>${s.index}</td>
        <td><code>${escapeHtml(s.id)}</code></td>
        <td>${escapeHtml(s.title)}</td>
        <td><span class="badge badge-${s.status === 'passed' ? 'pass' : s.status === 'warn' ? 'warn' : s.status === 'failed' ? 'fail' : 'incomplete'}">${escapeHtml(s.status.toUpperCase())}</span></td>
        <td class="num">${(s.durationMs / 1000).toFixed(2)}s</td>
        <td class="num">${formatNumber(s.fpsAvg, 1)}</td>
        <td class="num">${formatNumber(s.frameTimeP50Ms, 2)}</td>
        <td class="num">${formatNumber(s.frameTimeP95Ms, 2)}</td>
        <td class="num">${formatNumber(s.frameTimeP99Ms, 2)}</td>
        <td class="num">${formatNumber(s.cpuMainP95Ms, 2)}</td>
        <td class="num">${escapeHtml(gpuStr)}</td>
        <td class="num">${formatInt(s.drawCalls)}</td>
        <td class="num">${formatInt(s.triangles)}</td>
        <td class="num">${escapeHtml(estMb)}</td>
        <td class="num">${errCount}</td>
        <td>${escapeHtml(s.reasons.join('; ') || 'OK')}</td>
      </tr>`;
    })
    .join('');

  const screenshotSection =
    screenshots.length > 0
      ? `
    <section class="panel">
      <h2>场景截图 · Captured Screenshots</h2>
      <div class="grid-2">
        ${screenshots
          .map(
            (shot) => `
          <figure class="shot-card">
            <img src="${escapeHtml(shot.path)}" alt="${escapeHtml(shot.label)}" />
            <figcaption><strong>${escapeHtml(shot.label)}</strong>${shot.caption ? ` — ${escapeHtml(shot.caption)}` : ''}</figcaption>
          </figure>`,
          )
          .join('')}
      </div>
    </section>`
      : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>CityCraft WebGPU 城市容量评估报告 · ${escapeHtml(report.runId)}</title>
  <style>
    :root {
      --bg: #0a0f17;
      --panel: #111a26;
      --panel2: #0e1621;
      --line: #243244;
      --text: #e6f0fa;
      --muted: #8ea4bf;
      --cyan: #42d7e8;
      --blue: #5d9cff;
      --green: #55d69e;
      --yellow: #f3c969;
      --red: #ff727c;
      --radius: 12px;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 28px;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      line-height: 1.55;
    }
    .container { max-width: 1440px; margin: 0 auto; display: flex; flex-direction: column; gap: 20px; }
    .hero, .panel {
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: var(--radius);
      padding: 22px 24px;
    }
    .hero-top { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 16px; }
    h1 { margin: 0 0 6px; font-size: 24px; color: var(--text); }
    h2 { margin: 0 0 14px; font-size: 17px; color: var(--cyan); border-bottom: 1px solid var(--line); padding-bottom: 8px; }
    .subtitle { color: var(--muted); font-size: 13px; }
    .badge {
      display: inline-block;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      border: 1px solid currentColor;
    }
    .badge-pass { color: var(--green); background: rgba(85, 214, 158, 0.12); }
    .badge-warn { color: var(--yellow); background: rgba(243, 201, 105, 0.12); }
    .badge-fail, .badge-invalid { color: var(--red); background: rgba(255, 114, 124, 0.12); }
    .badge-incomplete { color: var(--blue); background: rgba(93, 156, 255, 0.12); }
    .grid-4 { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(460px, 1fr)); gap: 16px; }
    .kpi-card {
      background: var(--panel2);
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 14px 16px;
    }
    .kpi-label { font-size: 12px; color: var(--muted); margin-bottom: 6px; }
    .kpi-value { font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--text); }
    .diag-card {
      background: var(--panel2);
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 16px;
      margin-bottom: 12px;
    }
    .diag-header { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
    .sub-list ul { margin: 6px 0 0; padding-left: 20px; color: var(--muted); font-size: 13px; }
    .notice-box {
      margin-top: 12px;
      padding: 12px 14px;
      border-radius: 8px;
      border: 1px solid var(--yellow);
      background: rgba(243, 201, 105, 0.1);
      color: var(--yellow);
      font-size: 13px;
    }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }
    th, td { padding: 9px 10px; border-bottom: 1px solid var(--line); text-align: left; white-space: nowrap; }
    th { color: var(--muted); font-weight: 600; background: var(--panel2); }
    td.num, th.num { text-align: right; }
    code { color: var(--cyan); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    .muted { color: var(--muted); font-size: 12px; }
    .empty-note { color: var(--muted); font-size: 13px; padding: 12px; background: var(--panel2); border-radius: 8px; }
    .shot-card { margin: 0; background: var(--panel2); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
    .shot-card img { width: 100%; display: block; }
    .shot-card figcaption { padding: 10px 12px; font-size: 12px; color: var(--muted); }
  </style>
</head>
<body>
  <div class="container">
    <header class="hero">
      <div class="hero-top">
        <div>
          <h1>CityCraft Bench · WebGPU 城市容量评估报告</h1>
          <div class="subtitle">
            Report ID: <code>${escapeHtml(report.reportId)}</code> · Run ID: <code>${escapeHtml(report.runId)}</code> ·
            Schema v${escapeHtml(report.schemaVersion)} · Real WebGPU Measurement
          </div>
          <div class="subtitle">
            GPU: <strong>${escapeHtml(gpuLabel)}</strong> · ${escapeHtml(report.deviceReport.platform)} ·
            ${escapeHtml(report.deviceReport.browser)} ${escapeHtml(report.deviceReport.browserVersion)} ·
            Profile: <code>${escapeHtml(report.testProfile)}</code> · Target: <strong>${report.config.targetFps} FPS</strong> ·
            Quality: <strong>${report.config.qualityTier === 'realistic-game' ? '真实游戏画质档 (LOD0 + 2048² Shadow + 4K Atlas)' : '标准基准档'}</strong>
          </div>
        </div>
        <div>
          <span class="badge ${verdictClass}">${escapeHtml(formatVerdictLabel(report.verdict))}</span>
        </div>
      </div>
      <div class="grid-4" style="margin-top: 16px;">
        <div class="kpi-card">
          <div class="kpi-label">综合帧率中位数 · Overall FPS P50</div>
          <div class="kpi-value">${formatNumber(report.summary.overallFpsP50, 1)} FPS</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">帧时间 P95 · Frame Time P95</div>
          <div class="kpi-value">${formatNumber(report.summary.overallFrameTimeP95Ms, 2)} ms</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">主要性能瓶颈 · Primary Bottleneck</div>
          <div class="kpi-value" style="font-size:15px;">${escapeHtml(formatBottleneckLabel(report.diagnostics.primaryBottleneck))}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">完成阶段 / 异常 · Stages & Errors</div>
          <div class="kpi-value">${report.summary.completedStageCount}/${report.summary.totalStageCount} · ${report.summary.deviceLostCount + report.summary.validationErrorCount + report.summary.shaderErrorCount + report.summary.allocationErrorCount} err</div>
        </div>
      </div>
    </header>

    <section class="panel">
      <h2>城市容量评估 · City Capacity Assessment (${escapeHtml(report.capacityAssessment.primaryArchetype)})</h2>
      <p class="subtitle">
        容量状态 · Status: <span class="badge badge-${report.capacityAssessment.capacityStatus === 'confirmed' || report.capacityAssessment.capacityStatus === 'at-least' ? 'pass' : 'warn'}">${escapeHtml(formatCapacityStatusLabel(report.capacityAssessment.capacityStatus))}</span>
        · Safety Margin: ${report.config.safetyMarginPct}%
      </p>
      ${renderBudgetCards(primaryTier.recommendedRuntimeBudget ?? primaryTier.measuredStable)}
      ${atLeastNotice}
    </section>

    <section class="panel">
      <h2>性能图表 · Performance Charts</h2>
      <div class="grid-2">
        <div>${fpsChartSvg}</div>
        <div>${p95ChartSvg}</div>
      </div>
    </section>

    <section class="panel">
      <h2>瓶颈诊断 · Bottleneck Diagnosis</h2>
      ${bottleneckCards}
      ${
        report.diagnostics.limitations.length > 0
          ? `<div class="sub-list"><strong>测量局限 · Limitations</strong><ul>${report.diagnostics.limitations.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul></div>`
          : ''
      }
    </section>

    <section class="panel">
      <h2>阶段执行明细 · Scenarios & Stages (${report.stages.length})</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>ID</th>
              <th>名称 · Stage</th>
              <th>状态</th>
              <th class="num">耗时</th>
              <th class="num">FPS Avg</th>
              <th class="num">P50 (ms)</th>
              <th class="num">P95 (ms)</th>
              <th class="num">P99 (ms)</th>
              <th class="num">CPU P95</th>
              <th class="num">GPU P95</th>
              <th class="num">Draws</th>
              <th class="num">Triangles</th>
              <th class="num">Est. GPU</th>
              <th class="num">Errors</th>
              <th>备注 · Note</th>
            </tr>
          </thead>
          <tbody>
            ${stageRows}
          </tbody>
        </table>
      </div>
    </section>

    ${screenshotSection}

    <section class="panel">
      <h2>运行环境与完整性 · Environment & Integrity</h2>
      <div class="grid-4">
        <div class="kpi-card">
          <div class="kpi-label">Preflight 状态</div>
          <div class="kpi-value">${escapeHtml(report.preflight.status.toUpperCase())}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Timestamp Query</div>
          <div class="kpi-value">${report.preflight.timestampQueryAvailable ? 'Available' : 'Unavailable'}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">数据完整性 · Completeness</div>
          <div class="kpi-value">${escapeHtml(report.integrity.dataCompleteness.toUpperCase())}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">节流帧 / 可见性中断</div>
          <div class="kpi-value">${report.integrity.throttledFrameCount} / ${report.integrity.visibilityInterruptionCount}</div>
        </div>
      </div>
      ${
        report.environment
          ? `<p class="subtitle" style="margin-top:12px;">环境校验: <code>${escapeHtml(report.environment.validation.status.toUpperCase())}</code>${
              report.environment.validation.issues.length > 0
                ? ` · ${report.environment.validation.issues.map((i) => escapeHtml(i.code)).join(', ')}`
                : ''
            } · Tracked GPU Peak: <strong>${report.resourceUsage ? `${(report.resourceUsage.trackedGpuBytesPeak / (1024 * 1024)).toFixed(1)} MB` : 'N/A'}</strong></p>`
          : ''
      }
      ${
        report.anomalies && report.anomalies.length > 0
          ? `<div class="notice-box" style="margin-top:12px;"><strong>异常检测 (${report.anomalies.length}):</strong><ul>${report.anomalies
              .slice(0, 8)
              .map((a) => `<li><code>${escapeHtml(a.code)}</code> ${escapeHtml(a.message)}</li>`)
              .join('')}</ul></div>`
          : ''
      }
    </section>
  </div>
</body>
</html>`;
}

export function buildAssessmentMarkdown(report: AssessmentReportV1): string {
  const gpuLabel = extractGpuLabel(report);
  const lines: string[] = [
    '# CityCraft WebGPU 城市容量评估报告 (Assessment Report)',
    '',
    `- **Report ID**: \`${report.reportId}\``,
    `- **Run ID**: \`${report.runId}\``,
    `- **Schema Version**: \`${report.schemaVersion}\` (Real WebGPU Measurement: \`${report.isRealMeasurement}\`)`,
    `- **Verdict**: **${report.verdict.toUpperCase()}** (Run Status: \`${report.status}\`)`,
    `- **Profile**: \`${report.testProfile}\` · Target: **${report.config.targetFps} FPS** · Resolution: ${report.config.resolution[0]}x${report.config.resolution[1]}`,
    `- **Duration**: ${(report.durationMs / 1000).toFixed(2)}s (${report.startedAt} -> ${report.finishedAt})`,
    `- **Device**: ${report.deviceReport.platform} | ${gpuLabel} | ${report.deviceReport.browser} ${report.deviceReport.browserVersion}`,
    `- **Timestamp Query**: ${report.preflight.timestampQueryAvailable ? 'Available' : 'Unavailable (GPU frame timing not measured)'}`,
    '',
    '## Capacity Assessment',
    '',
    `- **Primary Archetype**: \`${report.capacityAssessment.primaryArchetype}\``,
    `- **Capacity Status**: \`${report.capacityAssessment.capacityStatus}\``,
  ];

  if (report.capacityAssessment.capacityStatus === 'at-least') {
    lines.push(
      '- **Bound Note**: `at-least` — 搜索达到预设最大倍率仍稳定运行，未触及性能崩溃上限。',
    );
  }

  const primaryTier =
    report.config.targetFps === 60 && report.capacityAssessment.target60Fps
      ? report.capacityAssessment.target60Fps
      : report.capacityAssessment.target30Fps;
  const budget = primaryTier.recommendedRuntimeBudget ?? primaryTier.measuredStable;
  if (budget) {
    lines.push(
      `- **Recommended Runtime Budget (${primaryTier.targetFps} FPS, ${report.config.safetyMarginPct}% safety margin)**:`,
      `  - Buildings: ${budget.buildings} | Trees: ${budget.trees} | Road Segments: ${budget.roadSegments}`,
      `  - Active Vehicles: ${budget.activeVehicles} | Visible Pedestrians: ${budget.visiblePedestrians} | Regional Traffic: ${budget.regionalTrafficAgents}`,
      `  - Resident Chunks: ${budget.residentChunks} | Render Scale: ${budget.renderScale}x | LOD: ${budget.lodPreset}`,
    );
  }

  lines.push(
    '',
    '## Bottleneck Diagnosis',
    '',
    `- **Primary Bottleneck**: \`${report.diagnostics.primaryBottleneck}\` (Confidence: \`${report.diagnostics.confidence}\`)`,
  );

  for (const item of report.diagnostics.items) {
    lines.push(`- **[${item.severity.toUpperCase()}] ${item.category}**: ${item.summary}`);
    for (const ev of item.evidence) {
      lines.push(`  - Evidence: ${ev}`);
    }
    for (const rec of item.recommendations) {
      lines.push(`  - Recommendation: ${rec}`);
    }
  }

  if (report.diagnostics.limitations.length > 0) {
    lines.push('', '### Limitations', '');
    for (const lim of report.diagnostics.limitations) {
      lines.push(`- ${lim}`);
    }
  }

  lines.push(
    '',
    '## Scenarios',
    '',
    '| # | ID | Stage | Status | Duration (s) | FPS Avg | P50 (ms) | P95 (ms) | P99 (ms) | CPU P95 (ms) | GPU P95 (ms) | Draws | Triangles | Est. GPU (MB) | Errors | Note |',
    '|---:|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|',
  );

  for (const s of report.stages) {
    const gpuStr =
      s.gpuTimingAvailable && s.gpuFrameP95Ms !== null
        ? s.gpuFrameP95Ms.toFixed(2)
        : 'Unavailable';
    const estMb =
      s.estimatedGpuBytes !== null
        ? (s.estimatedGpuBytes / (1024 * 1024)).toFixed(1)
        : 'N/A';
    const errors = sumErrorCounts(s.errors);
    lines.push(
      `| ${s.index} | ${s.id} | ${s.title} | ${s.status.toUpperCase()} | ${(s.durationMs / 1000).toFixed(2)} | ${formatNumber(s.fpsAvg, 1)} | ${formatNumber(s.frameTimeP50Ms, 2)} | ${formatNumber(s.frameTimeP95Ms, 2)} | ${formatNumber(s.frameTimeP99Ms, 2)} | ${formatNumber(s.cpuMainP95Ms, 2)} | ${gpuStr} | ${s.drawCalls ?? 'N/A'} | ${s.triangles ?? 'N/A'} | ${estMb} | ${errors} | ${s.reasons.join('; ') || 'OK'} |`,
    );
  }

  lines.push(
    '',
    '## Integrity',
    '',
    `- **Data Completeness**: \`${report.integrity.dataCompleteness}\``,
    `- **Visibility Interrupted**: ${report.integrity.visibilityInterrupted} (count: ${report.integrity.visibilityInterruptionCount})`,
    `- **Background Throttling**: ${report.integrity.backgroundThrottlingDetected} (throttled frames: ${report.integrity.throttledFrameCount})`,
  );

  return lines.join('\n');
}

export function saveLatestAssessmentReport(
  report: AssessmentReportV1,
  storage: Storage | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): boolean {
  if (!storage) {
    return false;
  }
  try {
    storage.setItem(LATEST_ASSESSMENT_STORAGE_KEY, JSON.stringify(report));
    return true;
  } catch {
    return false;
  }
}

export function loadLatestAssessmentReport(
  storage: Storage | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): AssessmentReportV1 | null {
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(LATEST_ASSESSMENT_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as AssessmentReportV1;
    return parsed &&
      (parsed.schemaVersion === '1.2.0' || parsed.schemaVersion === '1.3.0') &&
      parsed.isRealMeasurement === true &&
      Array.isArray(parsed.stages)
      ? parsed
      : null;
  } catch {
    return null;
  }
}
