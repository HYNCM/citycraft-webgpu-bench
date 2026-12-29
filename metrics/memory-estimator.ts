import type { MemoryBudgetLevel, MemorySnapshot, PlatformType } from '../data/schemas/types.js';

export const GIB = 1024 * 1024 * 1024;

export type MemoryBudgetProfileId = 'gtx-1650-ti' | 'm1-16gb';

export interface MemoryBudgetThresholds {
  profile: MemoryBudgetProfileId;
  label: string;
  warnBytes: number;
  criticalBytes: number;
  methodologyNote: string;
}

export const MEMORY_BUDGET_THRESHOLDS: Record<MemoryBudgetProfileId, MemoryBudgetThresholds> = {
  'gtx-1650-ti': {
    profile: 'gtx-1650-ti',
    label: 'GTX 1650 Ti (4GB Discrete VRAM)',
    warnBytes: 2.0 * GIB,
    criticalBytes: 2.5 * GIB,
    methodologyNote:
      'Application-tracked GPU buffer/texture estimate only (not OS/driver actual VRAM remaining). Leaves headroom for browser, DWM, and driver.',
  },
  'm1-16gb': {
    profile: 'm1-16gb',
    label: 'Apple M1 (16GB Unified Memory)',
    warnBytes: 1.5 * GIB,
    criticalBytes: 2.0 * GIB,
    methodologyNote:
      'Application-tracked GPU buffer/texture estimate only (unified memory shared with macOS, browser, and CPU; not 16GB dedicated VRAM).',
  },
};

export interface MemoryBudgetEvaluation {
  profile: MemoryBudgetProfileId;
  level: MemoryBudgetLevel;
  estimatedGpuBytes: number;
  warnBytes: number;
  criticalBytes: number;
  utilizationOfCritical: number;
  methodologyNote: string;
}

interface PerformanceMemoryInfo {
  usedJSHeapSize?: number;
  totalJSHeapSize?: number;
  jsHeapSizeLimit?: number;
}

interface PerformanceWithMemory extends Performance {
  memory?: PerformanceMemoryInfo;
}

export function resolveBudgetProfile(platform: PlatformType): MemoryBudgetProfileId {
  return platform === 'macos' ? 'm1-16gb' : 'gtx-1650-ti';
}

export function evaluateMemoryBudget(
  estimatedGpuBytes: number,
  profile: MemoryBudgetProfileId = 'gtx-1650-ti',
): MemoryBudgetEvaluation {
  const thresholds = MEMORY_BUDGET_THRESHOLDS[profile];
  const safeBytes = Number.isFinite(estimatedGpuBytes) && estimatedGpuBytes >= 0 ? estimatedGpuBytes : 0;

  let level: MemoryBudgetLevel = 'ok';
  if (safeBytes > thresholds.criticalBytes) {
    level = 'critical';
  } else if (safeBytes > thresholds.warnBytes) {
    level = 'warning';
  }

  return {
    profile,
    level,
    estimatedGpuBytes: safeBytes,
    warnBytes: thresholds.warnBytes,
    criticalBytes: thresholds.criticalBytes,
    utilizationOfCritical: thresholds.criticalBytes > 0 ? safeBytes / thresholds.criticalBytes : 0,
    methodologyNote: thresholds.methodologyNote,
  };
}

/**
 * Reads Chromium's non-standard `performance.memory.usedJSHeapSize` if available.
 * Clearly labeled as JS Heap only (excludes WebGPU GPU buffers/textures).
 */
export function readJsHeapUsedBytes(): number | null {
  if (typeof performance === 'undefined') {
    return null;
  }
  const mem = (performance as PerformanceWithMemory).memory;
  if (mem && typeof mem.usedJSHeapSize === 'number' && Number.isFinite(mem.usedJSHeapSize)) {
    return mem.usedJSHeapSize;
  }
  return null;
}

export interface MemorySnapshotInput {
  gpuBufferBytes: number;
  gpuTextureBytes: number;
  cpuTypedArrayBytes: number;
  activeBufferCount: number;
  activeTextureCount: number;
  resourcesCreated: number;
  resourcesDestroyed: number;
  profile?: MemoryBudgetProfileId;
}

export function buildMemorySnapshot(input: MemorySnapshotInput): MemorySnapshot {
  const estimatedGpuBytes = Math.max(0, input.gpuBufferBytes) + Math.max(0, input.gpuTextureBytes);
  const evaluation = evaluateMemoryBudget(estimatedGpuBytes, input.profile ?? 'gtx-1650-ti');

  return {
    estimatedGpuBytes,
    gpuBufferBytes: Math.max(0, input.gpuBufferBytes),
    gpuTextureBytes: Math.max(0, input.gpuTextureBytes),
    cpuTypedArrayBytes: Math.max(0, input.cpuTypedArrayBytes),
    jsHeapUsedBytes: readJsHeapUsedBytes(),
    activeBufferCount: input.activeBufferCount,
    activeTextureCount: input.activeTextureCount,
    resourcesCreated: input.resourcesCreated,
    resourcesDestroyed: input.resourcesDestroyed,
    budgetLevel: evaluation.level,
  };
}
