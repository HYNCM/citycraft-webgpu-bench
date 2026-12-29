import type { ScenarioId, WorkloadProfile } from '../data/schemas/types.js';

export type ScenarioOptionControl =
  | {
      key: string;
      label: string;
      kind: 'select';
      options: readonly { value: string | number; label: string }[];
    }
  | { key: string; label: string; kind: 'boolean' }
  | { key: string; label: string; kind: 'number'; min?: number; max?: number; step?: number };

export interface WorkloadManifestEntry {
  id: ScenarioId;
  code: string;
  title: string;
  focus: string;
  supportedProfiles: readonly WorkloadProfile[];
  defaultOptions: Readonly<Record<string, unknown>>;
  optionSchema: readonly ScenarioOptionControl[];
  acceptanceNote: string;
}

export const WORKLOAD_MANIFEST: readonly WorkloadManifestEntry[] = [
  {
    id: '00-device-baseline',
    code: '00',
    title: 'Device & WebGPU Baseline',
    focus: 'Adapter info, features, limits, shader compile, clear & triangle baseline, compute sanity.',
    supportedProfiles: ['quick', 'small', 'target'],
    defaultOptions: {
      mode: 'triangle-plus-compute',
      computeCount: 4096,
    },
    optionSchema: [
      {
        key: 'mode',
        label: 'Baseline Mode',
        kind: 'select',
        options: [
          { value: 'triangle-plus-compute', label: 'Triangle + Compute' },
          { value: 'triangle', label: 'Triangle Only' },
          { value: 'empty-clear', label: 'Empty Clear' },
        ],
      },
      {
        key: 'computeCount',
        label: 'Compute Elements',
        kind: 'number',
        min: 64,
        max: 65536,
        step: 64,
      },
    ],
    acceptanceNote: '0 validation errors, 0 device lost, valid device-report.json.',
  },
  {
    id: '01-draw-submit',
    code: '01',
    title: 'Draw Submission & State Switches',
    focus: 'CPU encode/submit overhead across draw counts, pipeline switches, and bind group sets.',
    supportedProfiles: ['quick', 'small', 'target', 'extreme'],
    defaultOptions: {
      drawCount: 100,
      instanceCount: 1000,
      batching: 'by-material',
      multiPipeline: false,
      multiBindGroup: false,
    },
    optionSchema: [
      {
        key: 'drawCount',
        label: 'Draw Count',
        kind: 'select',
        options: [
          { value: 1, label: '1' },
          { value: 10, label: '10' },
          { value: 50, label: '50' },
          { value: 100, label: '100' },
          { value: 500, label: '500' },
        ],
      },
      {
        key: 'instanceCount',
        label: 'Instance Count',
        kind: 'select',
        options: [
          { value: 1, label: '1' },
          { value: 1000, label: '1,000' },
          { value: 10000, label: '10,000' },
          { value: 30000, label: '30,000' },
        ],
      },
      {
        key: 'batching',
        label: 'Batching',
        kind: 'select',
        options: [
          { value: 'single', label: 'Single' },
          { value: 'by-material', label: 'By Material' },
          { value: 'by-chunk', label: 'By Chunk' },
        ],
      },
      {
        key: 'multiPipeline',
        label: 'Multi-Pipeline Switches',
        kind: 'boolean',
      },
      {
        key: 'multiBindGroup',
        label: 'Multi-BindGroup Switches',
        kind: 'boolean',
      },
    ],
    acceptanceNote: 'Identify CPU submission inflection point.',
  },
  {
    id: '02-building-density',
    code: '02',
    title: 'Building Density',
    focus: 'Instanced buildings (5k-60k), PBR materials, LOD tiers, CPU/GPU culling.',
    supportedProfiles: ['quick', 'small', 'target', 'extreme'],
    defaultOptions: {
      grouping: 'by-archetype',
      material: 'pbr',
      culling: 'gpu-compact-indirect',
      useLod: true,
    },
    optionSchema: [
      {
        key: 'grouping',
        label: 'Grouping',
        kind: 'select',
        options: [
          { value: 'single-archetype', label: 'Single Archetype' },
          { value: 'by-archetype', label: 'By Archetype' },
          { value: 'by-material', label: 'By Material' },
        ],
      },
      {
        key: 'material',
        label: 'Material',
        kind: 'select',
        options: [
          { value: 'basic', label: 'Basic' },
          { value: 'pbr', label: 'PBR' },
        ],
      },
      {
        key: 'culling',
        label: 'Culling',
        kind: 'select',
        options: [
          { value: 'none', label: 'None' },
          { value: 'cpu-chunk', label: 'CPU Chunk' },
          { value: 'gpu-compact-indirect', label: 'GPU Compact Indirect' },
        ],
      },
      {
        key: 'useLod',
        label: 'Enable LOD',
        kind: 'boolean',
      },
    ],
    acceptanceNote: '30,000 buildings within target frame budget.',
  },
  {
    id: '03-vegetation-density',
    code: '03',
    title: 'Vegetation Density',
    focus: 'Instanced trees (10k-200k), opaque vs alpha-cutout overdraw, LOD & GPU compaction.',
    supportedProfiles: ['quick', 'small', 'target', 'extreme'],
    defaultOptions: {
      shaderMode: 'alpha-cutout',
      speciesBatching: 'multi',
      culling: 'gpu-compact-indirect',
      lodNearDist: 250,
      lodMidDist: 900,
    },
    optionSchema: [
      {
        key: 'shaderMode',
        label: 'Shader Mode',
        kind: 'select',
        options: [
          { value: 'opaque', label: 'Opaque' },
          { value: 'alpha-cutout', label: 'Alpha Cutout' },
        ],
      },
      {
        key: 'speciesBatching',
        label: 'Species Batching',
        kind: 'select',
        options: [
          { value: 'single', label: 'Single' },
          { value: 'multi', label: 'Multi' },
        ],
      },
      {
        key: 'culling',
        label: 'Culling',
        kind: 'select',
        options: [
          { value: 'none', label: 'None' },
          { value: 'cpu-chunk', label: 'CPU Chunk' },
          { value: 'gpu-compact-indirect', label: 'GPU Compact Indirect' },
        ],
      },
      {
        key: 'lodNearDist',
        label: 'LOD Near Distance (m)',
        kind: 'number',
        min: 50,
        max: 1000,
        step: 50,
      },
      {
        key: 'lodMidDist',
        label: 'LOD Mid Distance (m)',
        kind: 'number',
        min: 200,
        max: 2500,
        step: 50,
      },
    ],
    acceptanceNote: '100,000 trees with controlled overdraw and GPU compaction.',
  },
  {
    id: '04-road-network',
    code: '04',
    title: 'Road Network',
    focus: 'Static road geometry batching (naive vs by-material vs by-chunk) and dirty chunk rebuild.',
    supportedProfiles: ['quick', 'small', 'target', 'extreme'],
    defaultOptions: {
      batching: 'by-chunk-256m',
      dirtyEditIntervalSec: 2,
    },
    optionSchema: [
      {
        key: 'batching',
        label: 'Road Batching',
        kind: 'select',
        options: [
          { value: 'per-segment-naive', label: 'Per-Segment Naive' },
          { value: 'by-material', label: 'By Material' },
          { value: 'by-chunk-256m', label: 'By Chunk (256m)' },
        ],
      },
      {
        key: 'dirtyEditIntervalSec',
        label: 'Dirty Edit Interval (s)',
        kind: 'number',
        min: 0,
        max: 30,
        step: 0.5,
      },
    ],
    acceptanceNote: 'Draw count must not scale linearly with road segment count.',
  },
  {
    id: '05-vehicle-compute',
    code: '05',
    title: 'Vehicle Compute',
    focus: 'CPU SoA Worker update vs WGSL Compute storage-buffer update without full readback.',
    supportedProfiles: ['quick', 'small', 'target', 'extreme'],
    defaultOptions: {
      path: 'gpu-compute',
      workgroupSize: 64,
      sampledReadback: true,
    },
    optionSchema: [
      {
        key: 'path',
        label: 'Simulation Path',
        kind: 'select',
        options: [
          { value: 'gpu-compute', label: 'GPU Compute' },
          { value: 'cpu-worker', label: 'CPU Worker' },
        ],
      },
      {
        key: 'workgroupSize',
        label: 'Workgroup Size',
        kind: 'select',
        options: [
          { value: 64, label: '64' },
          { value: 128, label: '128' },
          { value: 256, label: '256' },
        ],
      },
      {
        key: 'sampledReadback',
        label: 'Sampled Readback',
        kind: 'boolean',
      },
    ],
    acceptanceNote: 'GPU path avoids per-frame full-buffer readback.',
  },
  {
    id: '06-pedestrian-crowd',
    code: '06',
    title: 'Pedestrian Crowd',
    focus: 'Instanced low-poly pedestrians with vertex-stage procedural gait vs billboards.',
    supportedProfiles: ['quick', 'small', 'target', 'extreme'],
    defaultOptions: {
      representation: 'lowpoly-gpu-gait',
      batchByAnimState: true,
    },
    optionSchema: [
      {
        key: 'representation',
        label: 'Representation',
        kind: 'select',
        options: [
          { value: 'lowpoly-gpu-gait', label: 'Low-Poly GPU Gait' },
          { value: 'billboard', label: 'Billboard' },
        ],
      },
      {
        key: 'batchByAnimState',
        label: 'Batch By Anim State',
        kind: 'boolean',
      },
    ],
    acceptanceNote: '150+ visible pedestrians with minimal CPU animation cost.',
  },
  {
    id: '07-chunk-streaming',
    code: '07',
    title: 'Chunk Streaming & Residency',
    focus: '5km x 5km 20x20 chunk residency, LRU eviction, duplicate load & frame spike tracking.',
    supportedProfiles: ['quick', 'small', 'target', 'extreme'],
    defaultOptions: {
      route: 'revisit-loop',
      maxResidentChunks: 64,
    },
    optionSchema: [
      {
        key: 'route',
        label: 'Camera Route',
        kind: 'select',
        options: [
          { value: 'overview', label: 'Overview' },
          { value: 'arterial-fly', label: 'Arterial Fly' },
          { value: 'fast-sweep', label: 'Fast Sweep' },
          { value: 'boundary-bounce', label: 'Boundary Bounce' },
          { value: 'zoom-cycle', label: 'Zoom Cycle' },
          { value: 'revisit-loop', label: 'Revisit Loop' },
        ],
      },
      {
        key: 'maxResidentChunks',
        label: 'Max Resident Chunks',
        kind: 'number',
        min: 16,
        max: 400,
        step: 8,
      },
    ],
    acceptanceNote: 'Unloading releases GPU buffers only; logical city data preserved.',
  },
  {
    id: '08-integrated-city',
    code: '08',
    title: 'Integrated City & 30-min Soak',
    focus: 'Combined city workload with 330s multi-phase camera loop and 30-min soak stability.',
    supportedProfiles: ['quick', 'small', 'target', 'extreme', 'soak'],
    defaultOptions: {
      maxResidentChunks: 80,
      workgroupSize: 64,
      usePbrTextures: true,
      sampledReadback: true,
    },
    optionSchema: [
      {
        key: 'maxResidentChunks',
        label: 'Max Resident Chunks',
        kind: 'number',
        min: 16,
        max: 400,
        step: 8,
      },
      {
        key: 'workgroupSize',
        label: 'Workgroup Size',
        kind: 'select',
        options: [
          { value: 64, label: '64' },
          { value: 128, label: '128' },
          { value: 256, label: '256' },
        ],
      },
      {
        key: 'usePbrTextures',
        label: 'Use PBR Textures',
        kind: 'boolean',
      },
      {
        key: 'sampledReadback',
        label: 'Sampled Readback',
        kind: 'boolean',
      },
    ],
    acceptanceNote: '1080p >=30 FPS, P95 <=33.3ms, CPU P95 <=8ms, 0 errors, no unbounded memory growth.',
  },
];

export function getManifestEntry(id: ScenarioId): WorkloadManifestEntry | undefined {
  return WORKLOAD_MANIFEST.find((entry) => entry.id === id);
}
