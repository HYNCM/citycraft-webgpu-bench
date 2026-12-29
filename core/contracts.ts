import type {
  CounterSnapshot,
  DeviceReport,
  ErrorCounts,
  GpuPassSample,
  GpuPassTimingStats,
  GpuQueryLifecycleStats,
  MemorySnapshot,
  ScenarioId,
  ScenarioRunConfig,
} from '../data/schemas/types.js';

export interface IGpuContext {
  readonly adapter: GPUAdapter;
  readonly device: GPUDevice;
  readonly canvas: HTMLCanvasElement;
  readonly context: GPUCanvasContext;
  readonly presentationFormat: GPUTextureFormat;
  readonly timestampQuerySupported: boolean;
  readonly features: ReadonlySet<string>;
  readonly limits: GPUSupportedLimits;
  readonly deviceReport: DeviceReport;
  resize(width: number, height: number): void;
  getCurrentTexture(): GPUTexture;
  dispose(): void;
}

export type GpuResourceKind = 'buffer' | 'texture' | 'sampler' | 'query-set';

export interface GpuResourceRecord {
  id: number;
  kind: GpuResourceKind;
  label: string;
  owner: string;
  estimatedBytes: number;
  usage: number;
  createdFrame: number;
  lastUsedFrame: number;
}

export interface IGpuResourceRegistry {
  registerBuffer(
    buffer: GPUBuffer,
    owner: string,
    label?: string,
    frameIndex?: number,
  ): number;
  registerTexture(
    texture: GPUTexture,
    owner: string,
    estimatedBytes: number,
    label?: string,
    frameIndex?: number,
  ): number;
  touch(id: number, frameIndex: number): void;
  unregister(id: number): void;
  destroyBuffer(buffer: GPUBuffer): void;
  destroyTexture(texture: GPUTexture): void;
  destroyByOwner(owner: string): number;
  getMemorySnapshot(): MemorySnapshot;
  listRecords(): readonly GpuResourceRecord[];
  disposeAll(): void;
}

export interface IGpuBufferPool {
  acquire(
    byteLength: number,
    usage: GPUBufferUsageFlags,
    owner: string,
    label?: string,
  ): GPUBuffer;
  release(buffer: GPUBuffer): void;
  trimUnused(maxIdleFrames: number, currentFrame: number): number;
  dispose(): void;
}

export interface IPipelineCache {
  getOrCreateRenderPipeline(
    key: string,
    create: () => GPURenderPipeline,
  ): GPURenderPipeline;
  getOrCreateComputePipeline(
    key: string,
    create: () => GPUComputePipeline,
  ): GPUComputePipeline;
  has(key: string): boolean;
  clear(): void;
}

export interface IBindGroupCache {
  getOrCreate(key: string, create: () => GPUBindGroup): GPUBindGroup;
  invalidate(key: string): void;
  clear(): void;
}

export interface IGpuErrorMonitor {
  getCounts(): ErrorCounts;
  getRecentErrors(): readonly string[];
  isDeviceLost(): boolean;
  recordShaderError(message: string): void;
  recordAllocationError(message: string): void;
  reset(): void;
  dispose(): void;
}

export interface IGpuTimer {
  readonly available: boolean;
  beginFrame(encoder: GPUCommandEncoder): void;
  endFrame(encoder: GPUCommandEncoder): void;
  getPassTimestampWrites(
    passName: string,
  ): GPURenderPassTimestampWrites | GPUComputePassTimestampWrites | undefined;
  pollResults(): void;
  getLastFrameGpuMs(): number | null;
  consumeLastFrameGpuMs?(): number | null;
  getPassStats?(): GpuPassTimingStats[];
  getQueryLifecycleStats?(): GpuQueryLifecycleStats;
  getRawPassSamples?(): readonly GpuPassSample[];
  dispose(): void;
}

export interface ICounterTracker {
  beginFrame(): void;
  recordDraw(triangleCount: number, instanceCount?: number, vertexCount?: number): void;
  recordPipelineSwitch(): void;
  recordBindGroupSet(): void;
  recordCommandBuffer(): void;
  recordComputeDispatch(): void;
  recordBufferUpload(bytes: number): void;
  recordReadback(bytes: number): void;
  setSceneCounts(
    visibleInstances: number,
    chunksLoaded: number,
    chunksVisible: number,
  ): void;
  getSnapshot(): CounterSnapshot;
}

export interface ScenarioWorkloadStats {
  buildings: number;
  trees: number;
  roadSegments: number;
  vehicles: number;
  pedestrians: number;
  chunksTotal: number;
  chunksLoaded: number;
  chunksVisible: number;
  instancesVisible: number;
}

export interface ScenarioInitContext {
  gpu: IGpuContext;
  resources: IGpuResourceRegistry;
  bufferPool: IGpuBufferPool;
  pipelines: IPipelineCache;
  bindGroups: IBindGroupCache;
  errors: IGpuErrorMonitor;
  gpuTimer: IGpuTimer;
  counters: ICounterTracker;
  config: ScenarioRunConfig;
}

export interface ScenarioFrameContext {
  frameIndex: number;
  timeSeconds: number;
  deltaSeconds: number;
  width: number;
  height: number;
  encoder: GPUCommandEncoder;
  colorView: GPUTextureView;
  gpu: IGpuContext;
  counters: ICounterTracker;
  gpuTimer: IGpuTimer;
}

export interface BenchmarkScenario {
  readonly id: ScenarioId;
  readonly name: string;
  readonly description: string;
  readonly defaultOptions: Readonly<Record<string, unknown>>;
  init(ctx: ScenarioInitContext): Promise<void> | void;
  update(ctx: ScenarioFrameContext): void;
  render(ctx: ScenarioFrameContext): void;
  getWorkloadStats(): ScenarioWorkloadStats;
  dispose(): void;
}
