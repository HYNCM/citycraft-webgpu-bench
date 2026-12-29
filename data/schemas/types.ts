/**
 * Shared data schemas, SoA TypedArray stores, and benchmark report types
 * for citycraft-webgpu-bench.
 */

export type WorkloadProfile = 'small' | 'target' | 'extreme' | 'quick' | 'soak';

export type QualityTier = 'standard' | 'realistic-game';

export type ScenarioKind =
  | 'render'
  | 'compute'
  | 'allocation'
  | 'upload'
  | 'streaming'
  | 'integrated';

export type V13CapacityStatus =
  | 'capacity-found'
  | 'safe-cap-reached'
  | 'resource-cap-reached'
  | 'unstable'
  | 'incomplete'
  | 'invalid';

export type GpuResourceCategory =
  | 'geometry'
  | 'instance'
  | 'compute'
  | 'texture'
  | 'readback'
  | 'streaming'
  | 'other';

export interface PhaseTiming {
  startedAtMs: number;
  endedAtMs: number;
  configuredDurationMs: number;
  actualDurationMs: number;
  activeSamplingDurationMs: number;
  pausedDurationMs: number;
  excludedDurationMs: number;
  sampleCount: number;
  validSampleCount: number;
  droppedSampleCount: number;
}

export interface RawFrameSample {
  frameId: number;
  timestampMs: number;
  frameIntervalMs: number;
  cpuMainWorkMs: number | null;
  cpuCommandEncodeMs: number | null;
  cpuSubmitCallMs: number | null;
  gpuPassDurationMs: number | null;
  isValid: boolean;
  invalidReason?: string;
}

export interface GpuPassSample {
  sampleId: number;
  passName: string;
  durationMs: number | null;
  queryValid: boolean;
  failureReason?: string;
}

export interface GpuPassTimingStats {
  passName: string;
  sampleCount: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
}

export interface GpuQueryLifecycleStats {
  supported: boolean;
  resolvedCount: number;
  validSampleCount: number;
  droppedRingFullCount: number;
  readbackErrorCount: number;
}

export interface AnomalyRecord {
  code: string;
  severity: 'warning' | 'error';
  scope: string;
  message: string;
  details?: Record<string, unknown>;
}

export type ScenarioId =
  | '00-device-baseline'
  | '01-draw-submit'
  | '02-building-density'
  | '03-vegetation-density'
  | '04-road-network'
  | '05-vehicle-compute'
  | '06-pedestrian-crowd'
  | '07-chunk-streaming'
  | '08-integrated-city';

export interface WorkloadCounts {
  buildings: number;
  trees: number;
  roadSegments: number;
  vehicles: number;
  regionalTrafficAgents: number;
  pedestrians: number;
  chunks: number;
}

export interface ScenarioRunConfig {
  scenarioId: ScenarioId;
  profile: WorkloadProfile;
  seed: number;
  resolution: [number, number];
  warmupSeconds: number;
  durationSeconds: number;
  repeats: number;
  qualityTier?: QualityTier;
  counts?: Partial<WorkloadCounts>;
  scenarioOptions?: Record<string, unknown>;
}

/**
 * WGSL-aligned packed instance layout:
 * 8 floats (32 bytes) per instance:
 * [0] x, [1] y, [2] z, [3] scale,
 * [4] rotY, [5] colorPackedF32, [6] typeIdF32, [7] flagsF32
 */
export const INSTANCE_FLOATS = 8;
export const INSTANCE_BYTE_STRIDE = 32;

export interface InstanceStore {
  positions: Float32Array;
  rotations: Float32Array;
  scales: Float32Array;
  colors: Uint32Array;
  typeIds: Uint16Array;
  flags: Uint32Array;
  chunkIds: Uint16Array;
  packed: Float32Array;
  count: number;
  capacity: number;
}

/**
 * WGSL-aligned packed vehicle layout:
 * 8 floats (32 bytes) per vehicle:
 * [0] x, [1] y, [2] z, [3] heading,
 * [4] vx, [5] vy, [6] vz, [7] speed
 */
export const VEHICLE_FLOATS = 8;
export const VEHICLE_BYTE_STRIDE = 32;

export interface VehicleStore {
  positions: Float32Array;
  velocities: Float32Array;
  roadIds: Uint32Array;
  progress: Float32Array;
  speeds: Float32Array;
  headings: Float32Array;
  packed: Float32Array;
  count: number;
  capacity: number;
}

/**
 * WGSL-aligned packed pedestrian layout:
 * 8 floats (32 bytes) per pedestrian:
 * [0] x, [1] y, [2] z, [3] heading,
 * [4] phase, [5] speed, [6] colorPackedF32, [7] stateF32
 */
export const PEDESTRIAN_FLOATS = 8;
export const PEDESTRIAN_BYTE_STRIDE = 32;

export interface PedestrianStore {
  positions: Float32Array;
  velocities: Float32Array;
  headings: Float32Array;
  phases: Float32Array;
  states: Uint8Array;
  colors: Uint32Array;
  packed: Float32Array;
  count: number;
  capacity: number;
}

export type RoadClass = 'highway' | 'arterial' | 'collector' | 'local';

export interface RoadSegmentData {
  id: number;
  start: [number, number, number];
  end: [number, number, number];
  width: number;
  lanes: number;
  roadClass: RoadClass;
  chunkId: number;
  startNodeId: number;
  endNodeId: number;
}

export interface RoadIntersectionData {
  id: number;
  position: [number, number, number];
  radius: number;
  connectedSegmentIds: number[];
  chunkId: number;
}

export interface RoadNetworkData {
  segments: RoadSegmentData[];
  intersections: RoadIntersectionData[];
  segmentCount: number;
  intersectionCount: number;
  chunkSizeMeters: number;
}

export interface Aabb3D {
  min: [number, number, number];
  max: [number, number, number];
}

export interface ChunkMetadata {
  id: number;
  gridX: number;
  gridZ: number;
  bounds: Aabb3D;
  center: [number, number, number];
  buildingStart: number;
  buildingCount: number;
  treeStart: number;
  treeCount: number;
  roadSegmentIds: number[];
  dirty: boolean;
}

export interface CityLayoutData {
  seed: number;
  worldSizeMeters: number;
  chunkSizeMeters: number;
  gridCols: number;
  gridRows: number;
  chunks: ChunkMetadata[];
  buildings: InstanceStore;
  trees: InstanceStore;
  roadNetwork: RoadNetworkData;
  vehicles: VehicleStore;
  pedestrians: PedestrianStore;
}

export interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array | Uint32Array;
  bounds: Aabb3D;
  vertexCount: number;
  indexCount: number;
  triangleCount: number;
}

export type PlatformType = 'windows' | 'macos' | 'linux' | 'unknown';

export interface DeviceReport {
  platform: PlatformType;
  osVersion: string;
  browser: string;
  browserVersion: string;
  adapterInfo: Record<string, string>;
  features: string[];
  limits: Record<string, number>;
  deviceCreationMs: number;
  timestampQuery: boolean;
  webgpuAvailable: boolean;
  error?: string;
}

export interface ErrorCounts {
  deviceLost: number;
  validationErrors: number;
  shaderErrors: number;
  allocationErrors: number;
}

export type MemoryBudgetLevel = 'ok' | 'warning' | 'critical';

export interface MemorySnapshot {
  estimatedGpuBytes: number;
  gpuBufferBytes: number;
  gpuTextureBytes: number;
  cpuTypedArrayBytes: number;
  jsHeapUsedBytes: number | null;
  activeBufferCount: number;
  activeTextureCount: number;
  resourcesCreated: number;
  resourcesDestroyed: number;
  budgetLevel: MemoryBudgetLevel;
}

export interface CounterSnapshot {
  drawCalls: number;
  triangles: number;
  vertices: number;
  instancesSubmitted: number;
  instancesVisible: number;
  pipelineSwitches: number;
  bindGroupSets: number;
  commandBuffers: number;
  computeDispatches: number;
  bufferUploadBytes: number;
  readbackBytes: number;
  chunksLoaded: number;
  chunksVisible: number;
}

export interface FrameStats {
  sampleCount: number;
  fpsAvg: number;
  frameTimeAvgMs: number;
  frameTimeStdDevMs: number;
  frameTimeP50Ms: number;
  frameTimeP95Ms: number;
  frameTimeP99Ms: number;
  frameTimeMinMs: number;
  frameTimeMaxMs: number;
  worst1PercentAvgMs: number;
  longFrameCount: number;
  cpuMainAvgMs: number;
  cpuMainP95Ms: number;
  gpuFrameAvgMs: number | null;
  gpuFrameP95Ms: number | null;
  gpuTimingAvailable: boolean;
}

export interface MetricsSnapshot {
  timestampMs: number;
  frameIndex: number;
  frameTimeMs: number;
  cpuMainMs: number;
  gpuFrameMs: number | null;
  counters: CounterSnapshot;
  memory: MemorySnapshot;
  errors: ErrorCounts;
}

export interface BenchmarkReportV1 {
  schemaVersion: 1;
  runId: string;
  timestamp: string;
  device: {
    platform: PlatformType;
    cpu: string;
    gpu: string;
    memoryGB: number;
    browser: string;
    browserVersion: string;
    osVersion: string;
  };
  scenario: {
    id: ScenarioId;
    profile: WorkloadProfile;
    seed: number;
    resolution: [number, number];
    durationSeconds: number;
    qualityTier?: QualityTier;
  };
  workload: {
    buildings: number;
    trees: number;
    roadSegments: number;
    vehicles: number;
    pedestrians: number;
    drawCalls: number;
    triangles: number;
  };
  metrics: {
    fpsAvg: number;
    frameTimeP50Ms: number;
    frameTimeP95Ms: number;
    frameTimeP99Ms: number;
    cpuMainP95Ms: number;
    gpuFrameP95Ms: number | null;
    gpuTimingAvailable: boolean;
    estimatedGpuBytes: number;
    bufferUploadBytesPerSecond: number;
  };
  errors: ErrorCounts;
  phaseTiming?: PhaseTiming;
  cpuBreakdown?: {
    mainWorkP95Ms: number;
    commandEncodeP95Ms: number;
    submitCallP95Ms: number;
    workerMs: number;
    longTaskCount: number;
  };
  gpuPassStats?: GpuPassTimingStats[];
  gpuQueryStats?: GpuQueryLifecycleStats;
  rawFrameSamples?: RawFrameSample[];
  gpuPassSamples?: GpuPassSample[];
}
