import type { WorkloadCounts } from '../data/schemas/types.js';
import type {
  CapacityBudget,
  CityArchetypeId,
  CityArchetypeSpec,
  LodPreset,
} from './assessment-types.js';

export const CITY_ARCHETYPES: Record<CityArchetypeId, CityArchetypeSpec> = {
  compact: {
    id: 'compact',
    name: 'Compact-Dense',
    label: '紧凑高密度城区',
    description: '较小范围、高建筑与道路密度、较高遮挡与像素/Draw 负载（核心城区/商业区）。',
    version: '1.2.0',
    worldSizeMeters: 3840,
    chunkSizeMeters: 256,
    lodPreset: 'high',
    baseCounts: {
      buildings: 42000,
      trees: 35000,
      roadSegments: 14000,
      vehicles: 400,
      regionalTrafficAgents: 2500,
      pedestrians: 250,
      chunks: 225,
    },
    pressureProfile: '高几何实例化密度与 Draw/Overdraw 压力',
  },
  balanced: {
    id: 'balanced',
    name: 'Balanced-City',
    label: '均衡标准城区',
    description: '中等建筑/道路/植被密度，交通与行人混合，各子系统压力均衡（默认城市基准）。',
    version: '1.2.0',
    worldSizeMeters: 5000,
    chunkSizeMeters: 256,
    lodPreset: 'balanced',
    baseCounts: {
      buildings: 30000,
      trees: 100000,
      roadSegments: 10000,
      vehicles: 300,
      regionalTrafficAgents: 2000,
      pedestrians: 150,
      chunks: 400,
    },
    pressureProfile: '全子系统均衡综合负载',
  },
  sprawl: {
    id: 'sprawl',
    name: 'Sprawling-LowDensity',
    label: '低密度大范围郊区',
    description: '较大范围、低建筑密度、较多植被与 Chunk 数量（郊区/城市扩展区）。',
    version: '1.2.0',
    worldSizeMeters: 6400,
    chunkSizeMeters: 256,
    lodPreset: 'performance',
    baseCounts: {
      buildings: 15000,
      trees: 150000,
      roadSegments: 12000,
      vehicles: 250,
      regionalTrafficAgents: 3000,
      pedestrians: 100,
      chunks: 625,
    },
    pressureProfile: '高 Chunk 驻留、植被 Overdraw 与流式可见性压力',
  },
};

function scaleInt(value: number, factor: number, minWhenPositive = 1): number {
  if (value <= 0 || factor <= 0) {
    return 0;
  }
  return Math.max(minWhenPositive, Math.round(value * factor));
}

function floorMarginInt(value: number, factor: number, minWhenPositive = 1): number {
  if (value <= 0 || factor <= 0) {
    return 0;
  }
  return Math.max(minWhenPositive, Math.floor(value * factor));
}

/**
 * Scales a city archetype's base workload counts proportionally by `scaleFactor`.
 */
export function scaleArchetypeCounts(
  archetypeId: CityArchetypeId,
  scaleFactor: number,
): WorkloadCounts {
  const spec = CITY_ARCHETYPES[archetypeId];
  const safeFactor = Number.isFinite(scaleFactor) ? Math.max(0, scaleFactor) : 0;
  const b = spec.baseCounts;
  return {
    buildings: scaleInt(b.buildings, safeFactor),
    trees: scaleInt(b.trees, safeFactor),
    roadSegments: scaleInt(b.roadSegments, safeFactor),
    vehicles: scaleInt(b.vehicles, safeFactor),
    regionalTrafficAgents: scaleInt(b.regionalTrafficAgents, safeFactor),
    pedestrians: scaleInt(b.pedestrians, safeFactor),
    chunks: scaleInt(b.chunks, safeFactor, 4),
  };
}

/**
 * Applies a conservative safety margin (e.g. 20% => 0.80x) and floors counts
 * to produce a recommended runtime budget.
 */
export function applySafetyMargin(
  counts: WorkloadCounts,
  safetyMarginPct: number,
  lodPreset: LodPreset,
  renderScale = 1.0,
): CapacityBudget {
  const clampedPct = Number.isFinite(safetyMarginPct)
    ? Math.max(0, Math.min(80, safetyMarginPct))
    : 20;
  const factor = (100 - clampedPct) / 100;

  return {
    buildings: floorMarginInt(counts.buildings, factor),
    trees: floorMarginInt(counts.trees, factor),
    roadSegments: floorMarginInt(counts.roadSegments, factor),
    activeVehicles: floorMarginInt(counts.vehicles, factor),
    visiblePedestrians: floorMarginInt(counts.pedestrians, factor),
    regionalTrafficAgents: floorMarginInt(counts.regionalTrafficAgents, factor),
    residentChunks: floorMarginInt(counts.chunks, factor, 1),
    renderScale,
    lodPreset,
  };
}
