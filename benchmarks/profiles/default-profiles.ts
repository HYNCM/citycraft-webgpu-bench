import type {
  ScenarioId,
  ScenarioRunConfig,
  WorkloadCounts,
  WorkloadProfile,
} from '../../data/schemas/types.js';

export interface ProfilePreset {
  profile: WorkloadProfile;
  label: string;
  description: string;
  counts: WorkloadCounts;
  warmupSeconds: number;
  durationSeconds: number;
  repeats: number;
  resolution: [number, number];
  seed: number;
}

export const DEFAULT_SEED = 20261229;
export const DEFAULT_RESOLUTION: [number, number] = [1920, 1080];

export const DEFAULT_PROFILE_PRESETS: Record<WorkloadProfile, ProfilePreset> = {
  quick: {
    profile: 'quick',
    label: 'Quick Smoke',
    description: 'Fast validation pass for local development and CI smoke checks.',
    counts: {
      buildings: 1000,
      trees: 2000,
      roadSegments: 200,
      vehicles: 50,
      regionalTrafficAgents: 200,
      pedestrians: 25,
      chunks: 9,
    },
    warmupSeconds: 2,
    durationSeconds: 5,
    repeats: 1,
    resolution: DEFAULT_RESOLUTION,
    seed: DEFAULT_SEED,
  },
  small: {
    profile: 'small',
    label: 'Small (Baseline)',
    description: 'Baseline city stress tier (5k buildings, 10k trees, 1k roads, 25 chunks).',
    counts: {
      buildings: 5000,
      trees: 10000,
      roadSegments: 1000,
      vehicles: 100,
      regionalTrafficAgents: 1000,
      pedestrians: 50,
      chunks: 25,
    },
    warmupSeconds: 10,
    durationSeconds: 60,
    repeats: 3,
    resolution: DEFAULT_RESOLUTION,
    seed: DEFAULT_SEED,
  },
  target: {
    profile: 'target',
    label: 'Target (1080p >=30fps)',
    description: 'Primary acceptance tier (30k buildings, 100k trees, 10k roads, 400 chunks).',
    counts: {
      buildings: 30000,
      trees: 100000,
      roadSegments: 10000,
      vehicles: 300,
      regionalTrafficAgents: 2000,
      pedestrians: 150,
      chunks: 400,
    },
    warmupSeconds: 10,
    durationSeconds: 60,
    repeats: 3,
    resolution: DEFAULT_RESOLUTION,
    seed: DEFAULT_SEED,
  },
  extreme: {
    profile: 'extreme',
    label: 'Extreme (Inflection)',
    description: 'Maximum stress tier to locate nonlinear scaling cliffs (60k buildings, 200k trees).',
    counts: {
      buildings: 60000,
      trees: 200000,
      roadSegments: 20000,
      vehicles: 1000,
      regionalTrafficAgents: 10000,
      pedestrians: 500,
      chunks: 900,
    },
    warmupSeconds: 10,
    durationSeconds: 60,
    repeats: 3,
    resolution: DEFAULT_RESOLUTION,
    seed: DEFAULT_SEED,
  },
  soak: {
    profile: 'soak',
    label: 'Soak (30-min Stability)',
    description: '30-minute continuous integrated city run at target scale with 1-min checkpoints.',
    counts: {
      buildings: 30000,
      trees: 100000,
      roadSegments: 10000,
      vehicles: 300,
      regionalTrafficAgents: 2000,
      pedestrians: 150,
      chunks: 400,
    },
    warmupSeconds: 10,
    durationSeconds: 1800,
    repeats: 1,
    resolution: DEFAULT_RESOLUTION,
    seed: DEFAULT_SEED,
  },
};

export function getProfilePreset(profile: WorkloadProfile): ProfilePreset {
  return DEFAULT_PROFILE_PRESETS[profile];
}

export function createScenarioRunConfig(
  scenarioId: ScenarioId,
  profile: WorkloadProfile,
  overrides: Partial<Omit<ScenarioRunConfig, 'scenarioId' | 'profile'>> = {},
): ScenarioRunConfig {
  const preset = DEFAULT_PROFILE_PRESETS[profile];
  return {
    scenarioId,
    profile,
    seed: overrides.seed ?? preset.seed,
    resolution: overrides.resolution ?? [preset.resolution[0], preset.resolution[1]],
    warmupSeconds: overrides.warmupSeconds ?? preset.warmupSeconds,
    durationSeconds: overrides.durationSeconds ?? preset.durationSeconds,
    repeats: overrides.repeats ?? preset.repeats,
    counts: {
      ...preset.counts,
      ...(overrides.counts ?? {}),
    },
    scenarioOptions: overrides.scenarioOptions,
  };
}
