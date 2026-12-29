import type {
  ScenarioId,
  ScenarioRunConfig,
  WorkloadCounts,
  WorkloadProfile,
} from '../schemas/types.js';
import { DEFAULT_SEED } from '../seeds.js';

/**
 * Exact Section 1.2 workload profiles for citycraft-webgpu-bench.
 */
export const WORKLOAD_PROFILES: Readonly<Record<WorkloadProfile, WorkloadCounts>> = {
  quick: {
    buildings: 1_000,
    trees: 2_000,
    roadSegments: 250,
    vehicles: 50,
    regionalTrafficAgents: 200,
    pedestrians: 50,
    chunks: 25,
  },
  small: {
    buildings: 5_000,
    trees: 10_000,
    roadSegments: 1_000,
    vehicles: 100,
    regionalTrafficAgents: 1_000,
    pedestrians: 50,
    chunks: 25,
  },
  target: {
    buildings: 30_000,
    trees: 100_000,
    roadSegments: 10_000,
    vehicles: 300,
    regionalTrafficAgents: 2_000,
    pedestrians: 150,
    chunks: 400,
  },
  extreme: {
    buildings: 60_000,
    trees: 200_000,
    roadSegments: 20_000,
    vehicles: 1_000,
    regionalTrafficAgents: 10_000,
    pedestrians: 500,
    chunks: 900,
  },
  soak: {
    buildings: 30_000,
    trees: 100_000,
    roadSegments: 10_000,
    vehicles: 300,
    regionalTrafficAgents: 2_000,
    pedestrians: 150,
    chunks: 400,
  },
};

export interface ProfileTimingDefaults {
  warmupSeconds: number;
  durationSeconds: number;
  repeats: number;
}

export const PROFILE_TIMINGS: Readonly<Record<WorkloadProfile, ProfileTimingDefaults>> = {
  quick: { warmupSeconds: 1, durationSeconds: 5, repeats: 1 },
  small: { warmupSeconds: 5, durationSeconds: 30, repeats: 3 },
  target: { warmupSeconds: 10, durationSeconds: 60, repeats: 3 },
  extreme: { warmupSeconds: 10, durationSeconds: 60, repeats: 3 },
  soak: { warmupSeconds: 10, durationSeconds: 1800, repeats: 1 },
};

export const DEFAULT_RESOLUTION: readonly [number, number] = [1920, 1080];

/**
 * Resolve workload counts for a given profile with optional partial overrides.
 */
export function getWorkloadCounts(
  profile: WorkloadProfile,
  overrides?: Partial<WorkloadCounts>,
): WorkloadCounts {
  const base = WORKLOAD_PROFILES[profile];
  return {
    buildings: overrides?.buildings ?? base.buildings,
    trees: overrides?.trees ?? base.trees,
    roadSegments: overrides?.roadSegments ?? base.roadSegments,
    vehicles: overrides?.vehicles ?? base.vehicles,
    regionalTrafficAgents: overrides?.regionalTrafficAgents ?? base.regionalTrafficAgents,
    pedestrians: overrides?.pedestrians ?? base.pedestrians,
    chunks: overrides?.chunks ?? base.chunks,
  };
}

/**
 * Build a complete ScenarioRunConfig with sensible defaults for a profile.
 */
export function createScenarioConfig(
  scenarioId: ScenarioId,
  profile: WorkloadProfile = 'target',
  overrides?: Partial<ScenarioRunConfig>,
): ScenarioRunConfig {
  const timing = PROFILE_TIMINGS[profile];
  return {
    scenarioId,
    profile,
    seed: overrides?.seed ?? DEFAULT_SEED,
    resolution: overrides?.resolution ?? [DEFAULT_RESOLUTION[0], DEFAULT_RESOLUTION[1]],
    warmupSeconds: overrides?.warmupSeconds ?? timing.warmupSeconds,
    durationSeconds: overrides?.durationSeconds ?? timing.durationSeconds,
    repeats: overrides?.repeats ?? timing.repeats,
    counts: overrides?.counts,
    scenarioOptions: overrides?.scenarioOptions,
  };
}
