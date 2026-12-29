import type { BenchmarkScenario } from '../core/contracts.js';
import type { ScenarioId, WorkloadProfile } from '../data/schemas/types.js';
import { createDeviceBaselineScenario } from './00-device-baseline/index.js';
import { createDrawSubmitScenario } from './01-draw-submit/index.js';
import { createBuildingDensityScenario } from './02-building-density/index.js';
import { createVegetationDensityScenario } from './03-vegetation-density/index.js';
import { createRoadNetworkScenario } from './04-road-network/index.js';
import { createVehicleComputeScenario } from './05-vehicle-compute/index.js';
import { createPedestrianCrowdScenario } from './06-pedestrian-crowd/index.js';
import { createChunkStreamingScenario } from './07-chunk-streaming/index.js';
import { createIntegratedCityScenario } from './08-integrated-city/index.js';

export type ScenarioFactory = () => BenchmarkScenario;

export interface ScenarioDescriptor {
  id: ScenarioId;
  name: string;
  description: string;
  supportedProfiles: readonly WorkloadProfile[];
  create: ScenarioFactory;
}

export interface IScenarioRegistry {
  register(descriptor: ScenarioDescriptor): void;
  get(id: ScenarioId): ScenarioDescriptor | undefined;
  has(id: ScenarioId): boolean;
  list(): readonly ScenarioDescriptor[];
  create(id: ScenarioId): BenchmarkScenario;
}

export class ScenarioRegistry implements IScenarioRegistry {
  private readonly descriptors = new Map<ScenarioId, ScenarioDescriptor>();

  register(descriptor: ScenarioDescriptor): void {
    this.descriptors.set(descriptor.id, descriptor);
  }

  get(id: ScenarioId): ScenarioDescriptor | undefined {
    return this.descriptors.get(id);
  }

  has(id: ScenarioId): boolean {
    return this.descriptors.has(id);
  }

  list(): readonly ScenarioDescriptor[] {
    return Array.from(this.descriptors.values());
  }

  create(id: ScenarioId): BenchmarkScenario {
    const descriptor = this.descriptors.get(id);
    if (!descriptor) {
      throw new Error(`Scenario "${id}" is not registered.`);
    }
    return descriptor.create();
  }
}

export const scenarioRegistry = new ScenarioRegistry();

const ALL_PROFILES: readonly WorkloadProfile[] = [
  'quick',
  'small',
  'target',
  'extreme',
  'soak',
];

const STANDARD_PROFILES: readonly WorkloadProfile[] = [
  'quick',
  'small',
  'target',
  'extreme',
];

scenarioRegistry.register({
  id: '00-device-baseline',
  name: '00 · Device Baseline',
  description:
    'WebGPU capability probe, empty pass, minimal triangle, and baseline compute verification.',
  supportedProfiles: STANDARD_PROFILES,
  create: createDeviceBaselineScenario,
});

scenarioRegistry.register({
  id: '01-draw-submit',
  name: '01 · Draw & Submit',
  description:
    'Draw call count & CPU submission overhead across single, by-material, and by-chunk batching.',
  supportedProfiles: STANDARD_PROFILES,
  create: createDrawSubmitScenario,
});

scenarioRegistry.register({
  id: '02-building-density',
  name: '02 · Building Density',
  description:
    'Instanced building rendering with archetype grouping, PBR vs basic shading, and CPU/GPU culling.',
  supportedProfiles: STANDARD_PROFILES,
  create: createBuildingDensityScenario,
});

scenarioRegistry.register({
  id: '03-vegetation-density',
  name: '03 · Vegetation Density',
  description:
    'Large-scale instanced foliage with alpha cutout, species batching, LOD, and culling.',
  supportedProfiles: STANDARD_PROFILES,
  create: createVegetationDensityScenario,
});

scenarioRegistry.register({
  id: '04-road-network',
  name: '04 · Road Network',
  description:
    'Road segment geometry batching (per-segment naive, by-material, by-256m-chunk) & dirty rebuild.',
  supportedProfiles: STANDARD_PROFILES,
  create: createRoadNetworkScenario,
});

scenarioRegistry.register({
  id: '05-vehicle-compute',
  name: '05 · Vehicle Compute',
  description:
    'Compares CPU Worker SoA vehicle integration against GPU Compute storage integration.',
  supportedProfiles: STANDARD_PROFILES,
  create: createVehicleComputeScenario,
});

scenarioRegistry.register({
  id: '06-pedestrian-crowd',
  name: '06 · Pedestrian Crowd',
  description:
    'Evaluates near-field pedestrian scale (50–5000), low-poly GPU gait vs billboard, and state batching.',
  supportedProfiles: STANDARD_PROFILES,
  create: createPedestrianCrowdScenario,
});

scenarioRegistry.register({
  id: '07-chunk-streaming',
  name: '07 · Chunk Streaming',
  description:
    'Stresses 5km×5km 400-chunk dynamic residency, LRU eviction, and GPU buffer lifecycle across 6 routes.',
  supportedProfiles: ALL_PROFILES,
  create: createChunkStreamingScenario,
});

scenarioRegistry.register({
  id: '08-integrated-city',
  name: '08 · Integrated City',
  description:
    'Full 5km×5km integrated city workload with 330s 6-phase loop and 30-minute soak stability.',
  supportedProfiles: ALL_PROFILES,
  create: createIntegratedCityScenario,
});
