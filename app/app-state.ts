import {
  ASSESSMENT_STAGES,
  DEFAULT_ASSESSMENT_CONFIGS,
  type AssessmentConfig,
  type AssessmentReportV1,
  type AssessmentStageRecord,
  type AssessmentStageStatus,
  type AssessmentVerdict,
  type BenchmarkState,
  type BottleneckCategory,
  type CapacityStatus,
  type CityArchetypeId,
  type PreflightResult,
  type TestModePreset,
} from '../benchmarks/assessment-types.js';
import {
  DEFAULT_CEILING_CONFIG,
  type CeilingProbeConfig,
  type CeilingProbeId,
  type CeilingStepMeasurement,
  type ResourceCeilingReport,
} from '../benchmarks/resource-ceiling.js';
import type {
  BenchmarkReportV1,
  DeviceReport,
  ErrorCounts,
  MetricsSnapshot,
  QualityTier,
  ScenarioId,
  WorkloadCounts,
  WorkloadProfile,
} from '../data/schemas/types.js';
import type {
  BaselineDiff,
  SuiteRunRecord,
  SuiteRunSummary,
} from '../metrics/index.js';

export type PageId =
  | 'overview'
  | 'runner'
  | 'ceiling'
  | 'capacity'
  | 'diagnosis'
  | 'report'
  | 'settings'
  | 'guide';

export interface LogEntry {
  time: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface AppState {
  activePage: PageId;
  benchmarkState: BenchmarkState;
  webgpuAvailable: boolean;
  webgpuError: string | null;
  deviceReport: DeviceReport | null;
  deviceModalOpen: boolean;

  preflight: PreflightResult | null;
  config: AssessmentConfig;

  stages: AssessmentStageRecord[];
  currentStageIndex: number;
  progressPct: number;
  startedAtMs: number | null;
  elapsedMs: number;
  estimatedRemainingMs: number | null;

  latestSnapshot: MetricsSnapshot | null;
  frameTimeHistory: number[];
  errorCounts: ErrorCounts;
  recentErrors: string[];
  logs: LogEntry[];

  assessmentReport: AssessmentReportV1 | null;

  // Resource Ceiling Prober state
  ceilingRunning: boolean;
  ceilingConfig: CeilingProbeConfig;
  ceilingCurrentProbeId: CeilingProbeId | null;
  ceilingProgressPct: number;
  ceilingLogs: LogEntry[];
  ceilingLiveSteps: Partial<Record<CeilingProbeId, CeilingStepMeasurement[]>>;
  ceilingReport: ResourceCeilingReport | null;
  selectedCeilingChartProbe: CeilingProbeId;

  // Legacy compatibility fields for unimported app/panels/*.ts
  deviceDetailsExpanded: boolean;
  running: boolean;
  suiteRunning: boolean;
  suiteProgress: {
    completed: number;
    total: number;
    currentScenarioId: ScenarioId | null;
  } | null;
  lastReport: BenchmarkReportV1 | null;
  reports: BenchmarkReportV1[];
  baselineDiff: BaselineDiff | null;
  suiteSummary: SuiteRunSummary | null;
  scenarioResults: Partial<Record<ScenarioId, SuiteRunRecord>>;
  expandedResultScenarioId: ScenarioId | null;
  selectedProfile: WorkloadProfile;
  selectedScenarioId: ScenarioId;
  scenarioOptions: Record<string, unknown>;
  seed: number;
  repeats: number;
  warmupSeconds: number;
  durationSeconds: number;
  counts: WorkloadCounts;
}

export type AppStateListener = (state: AppState) => void;

const MAX_HISTORY_SAMPLES = 180;
const MAX_LOG_ENTRIES = 300;

function formatLogTime(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function createInitialStages(): AssessmentStageRecord[] {
  return ASSESSMENT_STAGES.map((meta) => ({
    index: meta.index,
    id: meta.id,
    title: meta.title,
    scenarioId: meta.scenarioId,
    status: 'pending',
    startedAt: null,
    finishedAt: null,
    durationMs: 0,
    report: null,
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
    errors: {
      deviceLost: 0,
      validationErrors: 0,
      shaderErrors: 0,
      allocationErrors: 0,
    },
    reasons: [],
  }));
}

function cloneConfig(cfg: AssessmentConfig): AssessmentConfig {
  return {
    ...cfg,
    archetypes: [...cfg.archetypes],
    resolution: [cfg.resolution[0], cfg.resolution[1]],
    scenarioIds: cfg.scenarioIds ? [...cfg.scenarioIds] : undefined,
  };
}

export class AppStateStore {
  private state: AppState;
  private readonly listeners = new Set<AppStateListener>();

  constructor() {
    this.state = {
      activePage: 'overview',
      benchmarkState: 'idle',
      webgpuAvailable: true,
      webgpuError: null,
      deviceReport: null,
      deviceModalOpen: false,

      preflight: null,
      config: cloneConfig(DEFAULT_ASSESSMENT_CONFIGS.standard),

      stages: createInitialStages(),
      currentStageIndex: -1,
      progressPct: 0,
      startedAtMs: null,
      elapsedMs: 0,
      estimatedRemainingMs: null,

      latestSnapshot: null,
      frameTimeHistory: [],
      errorCounts: {
        deviceLost: 0,
        validationErrors: 0,
        shaderErrors: 0,
        allocationErrors: 0,
      },
      recentErrors: [],
      logs: [],

      assessmentReport: null,

      ceilingRunning: false,
      ceilingConfig: {
        ...DEFAULT_CEILING_CONFIG,
        resolution: [DEFAULT_CEILING_CONFIG.resolution[0], DEFAULT_CEILING_CONFIG.resolution[1]],
        probes: [...DEFAULT_CEILING_CONFIG.probes],
      },
      ceilingCurrentProbeId: null,
      ceilingProgressPct: 0,
      ceilingLogs: [],
      ceilingLiveSteps: {},
      ceilingReport: null,
      selectedCeilingChartProbe: 'max-buildings',

      deviceDetailsExpanded: false,
      running: false,
      suiteRunning: false,
      suiteProgress: null,
      lastReport: null,
      reports: [],
      baselineDiff: null,
      suiteSummary: null,
      scenarioResults: {},
      expandedResultScenarioId: null,
      selectedProfile: 'quick',
      selectedScenarioId: '00-device-baseline',
      scenarioOptions: {},
      seed: DEFAULT_ASSESSMENT_CONFIGS.standard.seed,
      repeats: DEFAULT_ASSESSMENT_CONFIGS.standard.repeatCount,
      warmupSeconds: DEFAULT_ASSESSMENT_CONFIGS.standard.warmupSeconds,
      durationSeconds: DEFAULT_ASSESSMENT_CONFIGS.standard.sampleSeconds,
      counts: {
        buildings: 0,
        trees: 0,
        roadSegments: 0,
        vehicles: 0,
        regionalTrafficAgents: 0,
        pedestrians: 0,
        chunks: 0,
      },
    };
  }

  subscribe(listener: AppStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  getState(): AppState {
    return this.state;
  }

  setPage(page: PageId): void {
    if (this.state.activePage === page) {
      return;
    }
    this.state = { ...this.state, activePage: page };
    this.emit();
  }

  setDeviceReport(
    deviceReport: DeviceReport,
    available: boolean,
    error: string | null = null,
  ): void {
    this.state = {
      ...this.state,
      deviceReport,
      webgpuAvailable: available,
      webgpuError: error,
      benchmarkState: available ? this.state.benchmarkState : 'blocked',
    };
    this.emit();
  }

  setDeviceModalOpen(open: boolean): void {
    this.state = { ...this.state, deviceModalOpen: open };
    this.emit();
  }

  setPreflight(preflight: PreflightResult): void {
    this.state = {
      ...this.state,
      preflight,
      benchmarkState:
        preflight.status === 'blocked' ? 'blocked' : this.state.benchmarkState,
    };
    this.emit();
  }

  setBenchmarkState(benchmarkState: BenchmarkState): void {
    const startedAtMs =
      benchmarkState === 'preflight' || benchmarkState === 'initializing'
        ? this.state.startedAtMs ?? performance.now()
        : benchmarkState === 'idle'
          ? null
          : this.state.startedAtMs;

    this.state = {
      ...this.state,
      benchmarkState,
      startedAtMs,
    };
    this.emit();
  }

  setProgress(
    progressPct: number,
    currentStageIndex: number,
    elapsedMs: number,
    estimatedRemainingMs: number | null,
  ): void {
    this.state = {
      ...this.state,
      progressPct: Math.max(0, Math.min(100, progressPct)),
      currentStageIndex,
      elapsedMs,
      estimatedRemainingMs,
    };
    this.emit();
  }

  updateStage(record: AssessmentStageRecord): void {
    const nextStages = this.state.stages.map((s) =>
      s.index === record.index ? record : s,
    );
    const completed = nextStages.filter(
      (s) =>
        s.status === 'passed' ||
        s.status === 'warn' ||
        s.status === 'failed' ||
        s.status === 'skipped' ||
        s.status === 'incomplete',
    ).length;
    const progressPct = Math.round((completed / nextStages.length) * 100);
    const elapsedMs =
      this.state.startedAtMs !== null
        ? Math.max(0, performance.now() - this.state.startedAtMs)
        : this.state.elapsedMs;

    this.state = {
      ...this.state,
      stages: nextStages,
      progressPct,
      elapsedMs,
    };
    this.emit();
  }

  setStages(stages: AssessmentStageRecord[]): void {
    this.state = { ...this.state, stages: [...stages] };
    this.emit();
  }

  recordMetrics(snapshot: MetricsSnapshot): void {
    const history =
      this.state.frameTimeHistory.length >= MAX_HISTORY_SAMPLES
        ? [
            ...this.state.frameTimeHistory.slice(
              this.state.frameTimeHistory.length - MAX_HISTORY_SAMPLES + 1,
            ),
            snapshot.frameTimeMs,
          ]
        : [...this.state.frameTimeHistory, snapshot.frameTimeMs];

    const elapsedMs =
      this.state.startedAtMs !== null
        ? Math.max(0, performance.now() - this.state.startedAtMs)
        : this.state.elapsedMs;

    this.state = {
      ...this.state,
      latestSnapshot: snapshot,
      frameTimeHistory: history,
      errorCounts: { ...snapshot.errors },
      elapsedMs,
    };
    this.emit();
  }

  setErrorCounts(errorCounts: ErrorCounts, recentErrors?: string[]): void {
    this.state = {
      ...this.state,
      errorCounts: { ...errorCounts },
      recentErrors: recentErrors ? [...recentErrors] : this.state.recentErrors,
    };
    this.emit();
  }

  addLog(level: 'info' | 'warn' | 'error', message: string): void {
    const entry: LogEntry = {
      time: formatLogTime(),
      level,
      message,
    };
    const nextLogs =
      this.state.logs.length >= MAX_LOG_ENTRIES
        ? [
            ...this.state.logs.slice(
              this.state.logs.length - MAX_LOG_ENTRIES + 1,
            ),
            entry,
          ]
        : [...this.state.logs, entry];

    this.state = { ...this.state, logs: nextLogs };
    this.emit();
  }

  setAssessmentReport(assessmentReport: AssessmentReportV1 | null): void {
    this.state = {
      ...this.state,
      assessmentReport,
      stages: assessmentReport
        ? [...assessmentReport.stages]
        : this.state.stages,
    };
    this.emit();
  }

  setModePreset(mode: TestModePreset): void {
    const preset = DEFAULT_ASSESSMENT_CONFIGS[mode];
    this.state = {
      ...this.state,
      config: {
        ...cloneConfig(preset),
        primaryArchetype: this.state.config.primaryArchetype,
        qualityTier: this.state.config.qualityTier,
        userProvidedHardwareNotes: this.state.config.userProvidedHardwareNotes,
      },
    };
    this.emit();
  }

  updateConfig(patch: Partial<AssessmentConfig>): void {
    this.state = {
      ...this.state,
      config: {
        ...this.state.config,
        ...patch,
        archetypes: patch.archetypes
          ? [...patch.archetypes]
          : this.state.config.archetypes,
        resolution: patch.resolution
          ? [patch.resolution[0], patch.resolution[1]]
          : this.state.config.resolution,
      },
    };
    this.emit();
  }

  resetRunState(): void {
    this.state = {
      ...this.state,
      benchmarkState: this.state.webgpuAvailable ? 'idle' : 'blocked',
      stages: createInitialStages(),
      currentStageIndex: -1,
      progressPct: 0,
      startedAtMs: null,
      elapsedMs: 0,
      estimatedRemainingMs: null,
      latestSnapshot: null,
      frameTimeHistory: [],
      logs: [],
    };
    this.emit();
  }

  setCeilingConfig(patch: Partial<CeilingProbeConfig>): void {
    this.state = {
      ...this.state,
      ceilingConfig: {
        ...this.state.ceilingConfig,
        ...patch,
        resolution: patch.resolution
          ? [patch.resolution[0], patch.resolution[1]]
          : this.state.ceilingConfig.resolution,
        probes: patch.probes
          ? [...patch.probes]
          : this.state.ceilingConfig.probes,
      },
    };
    this.emit();
  }

  setCeilingRunning(running: boolean, currentProbeId: CeilingProbeId | null = null, progressPct?: number): void {
    this.state = {
      ...this.state,
      ceilingRunning: running,
      ceilingCurrentProbeId: currentProbeId,
      ceilingProgressPct:
        progressPct !== undefined ? progressPct : running ? this.state.ceilingProgressPct : 100,
    };
    this.emit();
  }

  resetCeilingRunState(): void {
    this.state = {
      ...this.state,
      ceilingRunning: true,
      ceilingCurrentProbeId: null,
      ceilingProgressPct: 0,
      ceilingLogs: [],
      ceilingLiveSteps: {},
    };
    this.emit();
  }

  recordCeilingStep(probeId: CeilingProbeId, step: CeilingStepMeasurement): void {
    const existing = this.state.ceilingLiveSteps[probeId] ?? [];
    this.state = {
      ...this.state,
      ceilingLiveSteps: {
        ...this.state.ceilingLiveSteps,
        [probeId]: [...existing, step],
      },
      selectedCeilingChartProbe: probeId,
    };
    this.emit();
  }

  addCeilingLog(level: LogEntry['level'], message: string): void {
    const entry: LogEntry = { time: formatLogTime(), level, message };
    const next = [...this.state.ceilingLogs, entry];
    if (next.length > MAX_LOG_ENTRIES) {
      next.splice(0, next.length - MAX_LOG_ENTRIES);
    }
    this.state = { ...this.state, ceilingLogs: next };
    this.emit();
  }

  setCeilingReport(report: ResourceCeilingReport): void {
    const firstId = report.results[0]?.id ?? this.state.selectedCeilingChartProbe;
    this.state = {
      ...this.state,
      ceilingReport: report,
      selectedCeilingChartProbe: firstId,
    };
    this.emit();
  }

  setSelectedCeilingChartProbe(probeId: CeilingProbeId): void {
    if (this.state.selectedCeilingChartProbe === probeId) return;
    this.state = { ...this.state, selectedCeilingChartProbe: probeId };
    this.emit();
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '--';
  }
  return Math.round(value).toLocaleString('en-US');
}

export function formatMs(
  ms: number | null | undefined,
  digits = 2,
): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) {
    return '--';
  }
  return `${ms.toFixed(digits)} ms`;
}

export function formatGpuTime(
  ms: number | null | undefined,
  available: boolean,
): string {
  if (!available || ms === null || ms === undefined || !Number.isFinite(ms)) {
    return 'Unavailable';
  }
  return `${ms.toFixed(2)} ms`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) {
    return '--';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) {
    return '--';
  }
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function formatStateLabel(state: BenchmarkState): {
  text: string;
  pillClass: string;
} {
  switch (state) {
    case 'idle':
      return { text: '待命 · Ready', pillClass: 'status-idle' };
    case 'preflight':
      return { text: '测试前检查 · Preflight', pillClass: 'status-running' };
    case 'blocked':
      return { text: '已阻塞 · Blocked', pillClass: 'status-error' };
    case 'initializing':
      return { text: '初始化 · Initializing', pillClass: 'status-running' };
    case 'warmup':
      return { text: '预热中 · Warmup', pillClass: 'status-running' };
    case 'running':
      return { text: '运行中 · Running', pillClass: 'status-running' };
    case 'cooldown':
      return { text: '冷却中 · Cooldown', pillClass: 'status-running' };
    case 'paused':
      return { text: '已暂停 · Paused', pillClass: 'status-paused' };
    case 'stopping':
      return { text: '正在停止 · Stopping', pillClass: 'status-paused' };
    case 'aggregating':
      return { text: '汇总分析 · Aggregating', pillClass: 'status-running' };
    case 'generating-report':
      return { text: '生成报告 · Reporting', pillClass: 'status-running' };
    case 'completed':
      return { text: '已完成 · Completed', pillClass: 'status-completed' };
    case 'cancelled':
      return { text: '已中止 · Cancelled', pillClass: 'status-cancelled' };
    case 'failed':
      return { text: '失败 · Failed', pillClass: 'status-error' };
  }
}

export function formatStageStatusBadge(status: AssessmentStageStatus): {
  text: string;
  badgeClass: string;
} {
  switch (status) {
    case 'pending':
      return { text: '待执行', badgeClass: 'badge' };
    case 'running':
      return { text: '执行中', badgeClass: 'badge badge-cyan' };
    case 'passed':
      return { text: '通过', badgeClass: 'badge badge-green' };
    case 'warn':
      return { text: '警告', badgeClass: 'badge badge-yellow' };
    case 'failed':
      return { text: '失败', badgeClass: 'badge badge-red' };
    case 'skipped':
      return { text: '已跳过', badgeClass: 'badge' };
    case 'incomplete':
      return { text: '未完成', badgeClass: 'badge badge-yellow' };
  }
}

export function formatQualityTierLabel(tier?: QualityTier): string {
  return tier === 'realistic-game'
    ? '真实游戏画质档 (LOD0 + 2048² 阴影 + 4K 贴图)'
    : '标准基准档';
}

export function formatArchetypeName(id: CityArchetypeId): string {
  switch (id) {
    case 'compact':
      return 'Compact-Dense (高密度核心区)';
    case 'balanced':
      return 'Balanced-City (均衡型城市)';
    case 'sprawl':
      return 'Sprawling-LowDensity (广域低密区)';
  }
}

export function formatBottleneckName(category: BottleneckCategory): string {
  switch (category) {
    case 'cpu-submission':
      return 'CPU 提交瓶颈 (Draw/State)';
    case 'gpu-vertex-geometry':
      return 'GPU 顶点/几何瓶颈';
    case 'gpu-fragment-overdraw':
      return 'GPU 像素/Overdraw 瓶颈';
    case 'gpu-compute':
      return 'GPU Compute 瓶颈';
    case 'upload-sync':
      return '数据上传与同步瓶颈';
    case 'memory-pressure':
      return '显存资源压力';
    case 'chunk-streaming':
      return 'Chunk 流式驻留毛刺';
    case 'mixed':
      return '复合型瓶颈 (Mixed)';
    case 'unknown':
      return '暂未明确 / 需进一步探测';
  }
}

export function formatVerdictBadge(verdict: AssessmentVerdict): {
  text: string;
  badgeClass: string;
} {
  switch (verdict) {
    case 'pass':
      return { text: 'PASS · 评估通过', badgeClass: 'badge badge-green' };
    case 'warn':
      return { text: 'WARN · 存在警告', badgeClass: 'badge badge-yellow' };
    case 'fail':
      return { text: 'FAIL · 存在失败项', badgeClass: 'badge badge-red' };
    case 'incomplete':
      return { text: 'INCOMPLETE · 部分报告', badgeClass: 'badge badge-yellow' };
    case 'invalid':
      return { text: 'INVALID · 数据无效', badgeClass: 'badge badge-red' };
  }
}

export function formatCapacityStatusPill(status: CapacityStatus): {
  text: string;
  badgeClass: string;
} {
  switch (status) {
    case 'confirmed':
      return { text: 'CONFIRMED · 已收敛确认', badgeClass: 'badge badge-green' };
    case 'unstable':
      return { text: 'UNSTABLE · 复验波动', badgeClass: 'badge badge-yellow' };
    case 'at-least':
      return { text: 'AT-LEAST · 达到测试上限', badgeClass: 'badge badge-cyan' };
    case 'not-reached':
      return { text: 'NOT-REACHED · 未达标', badgeClass: 'badge badge-yellow' };
    case 'invalid':
      return { text: 'INVALID · 无效', badgeClass: 'badge badge-red' };
  }
}
