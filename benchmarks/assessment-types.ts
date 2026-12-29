import type { EnvironmentReport } from '../core/environment-profiler.js';
import type {
  AnomalyRecord,
  BenchmarkReportV1,
  DeviceReport,
  ErrorCounts,
  GpuPassSample,
  MemoryBudgetLevel,
  QualityTier,
  RawFrameSample,
  ScenarioId,
  WorkloadCounts,
} from '../data/schemas/types.js';

export type BenchmarkState =
  | 'idle'
  | 'preflight'
  | 'blocked'
  | 'initializing'
  | 'warmup'
  | 'running'
  | 'cooldown'
  | 'paused'
  | 'stopping'
  | 'aggregating'
  | 'generating-report'
  | 'completed'
  | 'cancelled'
  | 'failed';

export type CityArchetypeId = 'compact' | 'balanced' | 'sprawl';

export type TestModePreset = 'quick' | 'standard' | 'full' | 'custom';

export type AssessmentVerdict = 'pass' | 'warn' | 'fail' | 'incomplete' | 'invalid';

export type CapacityStatus = 'confirmed' | 'at-least' | 'not-reached' | 'unstable' | 'invalid';

export type BottleneckCategory =
  | 'cpu-submission'
  | 'gpu-vertex-geometry'
  | 'gpu-fragment-overdraw'
  | 'gpu-compute'
  | 'upload-sync'
  | 'memory-pressure'
  | 'chunk-streaming'
  | 'unknown'
  | 'mixed';

export type BottleneckConfidence = 'low' | 'medium' | 'high';

export type LodPreset = 'high' | 'balanced' | 'performance';

export interface CityArchetypeSpec {
  id: CityArchetypeId;
  name: string;
  label: string;
  description: string;
  version: string;
  worldSizeMeters: number;
  chunkSizeMeters: number;
  lodPreset: LodPreset;
  baseCounts: WorkloadCounts;
  pressureProfile: string;
}

export interface AssessmentConfig {
  mode: TestModePreset;
  primaryArchetype: CityArchetypeId;
  archetypes: CityArchetypeId[];
  resolution: [number, number];
  seed: number;
  warmupSeconds: number;
  sampleSeconds: number;
  repeatCount: number;
  cooldownMs: number;
  targetFps: 30 | 60;
  qualityTier: QualityTier;
  include60FpsSearch: boolean;
  safetyMarginPct: number;
  maxSearchSteps: number;
  scenarioIds?: ScenarioId[];
  soakDurationSeconds?: number;
  userProvidedHardwareNotes?: string | null;
}

export interface PreflightCheckItem {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
  value?: string | number | boolean | null;
}

export interface PreflightResult {
  status: 'ready' | 'warning' | 'blocked';
  checks: PreflightCheckItem[];
  webgpuAvailable: boolean;
  timestampQueryAvailable: boolean;
  adapterInfoAvailability: 'available' | 'restricted' | 'unavailable';
  resolution: [number, number];
  devicePixelRatio: number;
  visibilityState: string;
  checkedAt: string;
}

export type AssessmentStageId =
  | 'preflight'
  | ScenarioId
  | 'capacity-search-verify';

export interface AssessmentStageMeta {
  index: number;
  id: AssessmentStageId;
  title: string;
  description: string;
  scenarioId?: ScenarioId;
}

export type AssessmentStageStatus =
  | 'pending'
  | 'running'
  | 'passed'
  | 'warn'
  | 'failed'
  | 'skipped'
  | 'incomplete';

export interface AssessmentStageRecord {
  index: number;
  id: AssessmentStageId;
  title: string;
  scenarioId?: ScenarioId;
  status: AssessmentStageStatus;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number;
  report: BenchmarkReportV1 | null;
  fpsAvg: number | null;
  frameTimeP50Ms: number | null;
  frameTimeP95Ms: number | null;
  frameTimeP99Ms: number | null;
  cpuMainP95Ms: number | null;
  gpuFrameP95Ms: number | null;
  gpuTimingAvailable: boolean;
  estimatedGpuBytes: number | null;
  drawCalls: number | null;
  triangles: number | null;
  errors: ErrorCounts;
  reasons: string[];
}

export interface CapacityBudget {
  buildings: number;
  trees: number;
  roadSegments: number;
  activeVehicles: number;
  visiblePedestrians: number;
  regionalTrafficAgents: number;
  residentChunks: number;
  renderScale: number;
  lodPreset: LodPreset;
}

export interface CapacitySearchStep {
  stepIndex: number;
  archetypeId: CityArchetypeId;
  phase: 'coarse' | 'refine' | 'verify-1' | 'verify-2' | 'verify-3';
  scaleFactor: number;
  counts: WorkloadCounts;
  targetFps: number;
  frameTimeP95BudgetMs: number;
  fpsAvg: number;
  frameTimeP50Ms: number;
  frameTimeP95Ms: number;
  frameTimeP99Ms: number;
  cpuMainP95Ms: number;
  gpuFrameP95Ms: number | null;
  estimatedGpuBytes: number;
  memoryBudgetLevel: MemoryBudgetLevel;
  errors: ErrorCounts;
  passed: boolean;
  stopReason?: string;
}

export interface FpsTierRecommendation {
  targetFps: 30 | 60;
  frameTimeP95BudgetMs: number;
  status: CapacityStatus;
  measuredStable: CapacityBudget | null;
  recommendedRuntimeBudget: CapacityBudget | null;
  maxTestedScaleFactor: number | null;
  verifiedScaleFactor: number | null;
  stopReason: string;
}

export interface CapacityAssessment {
  primaryArchetype: CityArchetypeId;
  archetypes: CityArchetypeSpec[];
  capacityStatus: CapacityStatus;
  target30Fps: FpsTierRecommendation;
  target60Fps: FpsTierRecommendation | null;
  searchSteps: CapacitySearchStep[];
  byArchetype: Partial<Record<CityArchetypeId, FpsTierRecommendation>>;
}

export interface BottleneckExperiment {
  id: string;
  name: string;
  scenarioId: ScenarioId;
  hypothesis: string;
  variableChanged: string;
  baselineValue: string;
  experimentValue: string;
  baselineFpsAvg: number;
  experimentFpsAvg: number;
  baselineFrameTimeP95Ms: number;
  experimentFrameTimeP95Ms: number;
  baselineCpuMainP95Ms: number;
  experimentCpuMainP95Ms: number;
  baselineGpuFrameP95Ms: number | null;
  experimentGpuFrameP95Ms: number | null;
  deltaFrameTimeP95Pct: number;
  supportsHypothesis: boolean;
}

export interface BottleneckItem {
  category: BottleneckCategory;
  severity: 'primary' | 'secondary' | 'minor';
  confidence: BottleneckConfidence;
  summary: string;
  evidence: string[];
  counterEvidence: string[];
  experimentIds: string[];
  recommendations: string[];
}

export interface DiagnosticsReport {
  primaryBottleneck: BottleneckCategory;
  confidence: BottleneckConfidence;
  items: BottleneckItem[];
  experiments: BottleneckExperiment[];
  limitations: string[];
}

export interface IntegrityReport {
  visibilityInterrupted: boolean;
  visibilityInterruptionCount: number;
  backgroundThrottlingDetected: boolean;
  throttledFrameCount: number;
  pausedDurationMs: number;
  pauseCount: number;
  thermalState: 'unknown';
  powerSource: 'unknown';
  dataCompleteness: 'complete' | 'partial';
  notes: string[];
}

export interface AssessmentSummaryStats {
  overallFpsP50: number | null;
  overallFrameTimeP95Ms: number | null;
  overallFrameTimeP99Ms: number | null;
  estimatedGpuResourceBytesPeak: number | null;
  deviceLostCount: number;
  validationErrorCount: number;
  shaderErrorCount: number;
  allocationErrorCount: number;
  completedStageCount: number;
  totalStageCount: number;
  failedStageCount: number;
  warningCount: number;
}

export interface AssessmentReportV1 {
  schemaVersion: '1.2.0' | '1.3.0';
  isRealMeasurement: true;
  reportId: string;
  runId: string;
  status: 'completed' | 'cancelled' | 'failed' | 'blocked';
  testProfile: TestModePreset;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  verdict: AssessmentVerdict;
  deviceReport: DeviceReport;
  environment?: EnvironmentReport;
  preflight: PreflightResult;
  config: AssessmentConfig;
  stages: AssessmentStageRecord[];
  capacityAssessment: CapacityAssessment;
  diagnostics: DiagnosticsReport;
  integrity: IntegrityReport;
  timingIntegrity?: {
    configuredDurationMs: number;
    actualDurationMs: number;
    totalValidFrames: number;
    totalDroppedFrames: number;
    stagesWithDurationMismatch: number;
  };
  anomalies?: AnomalyRecord[];
  resourceUsage?: {
    trackedGpuBytesPeak: number;
    note: string;
  };
  rawSamples?: {
    available: boolean;
    frameSampleCount: number;
    gpuPassSampleCount: number;
    frameSamples: RawFrameSample[];
    gpuPassSamples: GpuPassSample[];
  };
  summary: AssessmentSummaryStats;
}

export const ASSESSMENT_STAGES: readonly AssessmentStageMeta[] = [
  {
    index: 0,
    id: 'preflight',
    title: '00 · Preflight 环境检查',
    description: 'WebGPU API、Adapter/Device、Timestamp Query、分辨率与可见性检查。',
  },
  {
    index: 1,
    id: '00-device-baseline',
    scenarioId: '00-device-baseline',
    title: '01 · Device & Render Baseline',
    description: '空场景、基础三角形与 Baseline Compute 开销校准。',
  },
  {
    index: 2,
    id: '01-draw-submit',
    scenarioId: '01-draw-submit',
    title: '02 · Draw Submission & State Switches',
    description: 'Draw Call 提交与管线/绑定组切换开销探测。',
  },
  {
    index: 3,
    id: '02-building-density',
    scenarioId: '02-building-density',
    title: '03 · Building Density',
    description: '建筑实例化、PBR 材质、LOD 与 GPU 剔除压测。',
  },
  {
    index: 4,
    id: '03-vegetation-density',
    scenarioId: '03-vegetation-density',
    title: '04 · Vegetation Density',
    description: '植被实例化、Alpha Cutout Overdraw 与 LOD 压测。',
  },
  {
    index: 5,
    id: '04-road-network',
    scenarioId: '04-road-network',
    title: '05 · Road Network',
    description: '道路静态几何按 Chunk 合批与局部更新探测。',
  },
  {
    index: 6,
    id: '05-vehicle-compute',
    scenarioId: '05-vehicle-compute',
    title: '06 · Vehicle Compute',
    description: 'WGSL Compute 车辆更新与采样回读开销探测。',
  },
  {
    index: 7,
    id: '06-pedestrian-crowd',
    scenarioId: '06-pedestrian-crowd',
    title: '07 · Pedestrian Crowd',
    description: '低模行人 GPU 步态动画与实例化群体探测。',
  },
  {
    index: 8,
    id: '07-chunk-streaming',
    scenarioId: '07-chunk-streaming',
    title: '08 · Chunk Streaming & Residency',
    description: '多 Chunk 驻留、LRU 淘汰与流式切换毛刺探测。',
  },
  {
    index: 9,
    id: '08-integrated-city',
    scenarioId: '08-integrated-city',
    title: '09 · Integrated City',
    description: '全子系统联合城市负载运行与综合基线采集。',
  },
  {
    index: 10,
    id: 'capacity-search-verify',
    scenarioId: '08-integrated-city',
    title: '10 · Capacity Search & Bottleneck Verify',
    description: '自适应容量搜索、候选两轮复验与单变量瓶颈对照实验。',
  },
] as const;

export const DEFAULT_ASSESSMENT_CONFIGS: Record<TestModePreset, AssessmentConfig> = {
  quick: {
    mode: 'quick',
    primaryArchetype: 'balanced',
    archetypes: ['balanced', 'compact', 'sprawl'],
    resolution: [1920, 1080],
    seed: 20261229,
    warmupSeconds: 0.6,
    sampleSeconds: 1.2,
    repeatCount: 1,
    cooldownMs: 120,
    targetFps: 30,
    qualityTier: 'standard',
    include60FpsSearch: false,
    safetyMarginPct: 20,
    maxSearchSteps: 5,
  },
  standard: {
    mode: 'standard',
    primaryArchetype: 'balanced',
    archetypes: ['balanced', 'compact', 'sprawl'],
    resolution: [1920, 1080],
    seed: 20261229,
    warmupSeconds: 2.0,
    sampleSeconds: 5.0,
    repeatCount: 2,
    cooldownMs: 250,
    targetFps: 30,
    qualityTier: 'standard',
    include60FpsSearch: true,
    safetyMarginPct: 20,
    maxSearchSteps: 7,
  },
  full: {
    mode: 'full',
    primaryArchetype: 'balanced',
    archetypes: ['balanced', 'compact', 'sprawl'],
    resolution: [1920, 1080],
    seed: 20261229,
    warmupSeconds: 5.0,
    sampleSeconds: 15.0,
    repeatCount: 3,
    cooldownMs: 400,
    targetFps: 30,
    qualityTier: 'standard',
    include60FpsSearch: true,
    safetyMarginPct: 20,
    maxSearchSteps: 9,
    soakDurationSeconds: 120,
  },
  custom: {
    mode: 'custom',
    primaryArchetype: 'balanced',
    archetypes: ['balanced'],
    resolution: [1920, 1080],
    seed: 20261229,
    warmupSeconds: 1.0,
    sampleSeconds: 3.0,
    repeatCount: 1,
    cooldownMs: 150,
    targetFps: 30,
    qualityTier: 'standard',
    include60FpsSearch: false,
    safetyMarginPct: 20,
    maxSearchSteps: 6,
  },
};
