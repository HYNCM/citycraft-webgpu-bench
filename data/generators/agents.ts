import {
  PEDESTRIAN_FLOATS,
  VEHICLE_FLOATS,
  type PedestrianStore,
  type RoadClass,
  type RoadNetworkData,
  type VehicleStore,
} from '../schemas/types.js';
import {
  createRng,
  randomInt,
  randomRange,
  u32ToF32Bits,
  varyColorRgba8,
} from '../seeds.js';

function roadSpeedMps(rc: RoadClass): number {
  switch (rc) {
    case 'highway':
      return 26;
    case 'arterial':
      return 18;
    case 'collector':
      return 13;
    case 'local':
      return 9;
  }
}

export function createVehicleStore(capacity: number): VehicleStore {
  const cap = Math.max(0, Math.floor(capacity));
  return {
    positions: new Float32Array(cap * 3),
    velocities: new Float32Array(cap * 3),
    roadIds: new Uint32Array(cap),
    progress: new Float32Array(cap),
    speeds: new Float32Array(cap),
    headings: new Float32Array(cap),
    packed: new Float32Array(cap * VEHICLE_FLOATS),
    count: 0,
    capacity: cap,
  };
}

/**
 * Generate `count` deterministic vehicles placed on road segments.
 */
export function generateVehicles(
  seed: number,
  count: number,
  roadNetwork: RoadNetworkData,
): VehicleStore {
  const store = createVehicleStore(count);
  const segs = roadNetwork.segments;
  if (count <= 0 || segs.length === 0) {
    return store;
  }

  const rng = createRng(seed ^ 0x56454849);

  for (let i = 0; i < count; i++) {
    const roadId = randomInt(rng, 0, segs.length - 1);
    const seg = segs[roadId]!;
    const p = rng();
    const speed = roadSpeedMps(seg.roadClass) * randomRange(rng, 0.8, 1.2);

    const dx = seg.end[0] - seg.start[0];
    const dy = seg.end[1] - seg.start[1];
    const dz = seg.end[2] - seg.start[2];
    const len = Math.hypot(dx, dz) || 1;
    const invLen = 1 / len;

    const x = seg.start[0] + dx * p;
    const y = seg.start[1] + dy * p;
    const z = seg.start[2] + dz * p;
    const heading = Math.atan2(dx, dz);
    const vx = dx * invLen * speed;
    const vy = 0;
    const vz = dz * invLen * speed;

    const p3 = i * 3;
    store.positions[p3] = x;
    store.positions[p3 + 1] = y;
    store.positions[p3 + 2] = z;
    store.velocities[p3] = vx;
    store.velocities[p3 + 1] = vy;
    store.velocities[p3 + 2] = vz;
    store.roadIds[i] = roadId;
    store.progress[i] = p;
    store.speeds[i] = speed;
    store.headings[i] = heading;

    const base = i * VEHICLE_FLOATS;
    store.packed[base] = x;
    store.packed[base + 1] = y;
    store.packed[base + 2] = z;
    store.packed[base + 3] = heading;
    store.packed[base + 4] = vx;
    store.packed[base + 5] = vy;
    store.packed[base + 6] = vz;
    store.packed[base + 7] = speed;
  }

  store.count = count;
  return store;
}

/**
 * Fixed-timestep CPU SoA vehicle integrator matching `vehicle-integrate.wgsl`.
 */
export function stepVehicleStore(
  store: VehicleStore,
  roadNetwork: RoadNetworkData,
  dtSeconds: number,
): void {
  const segs = roadNetwork.segments;
  const segCount = segs.length;
  if (segCount === 0 || store.count === 0 || dtSeconds <= 0) {
    return;
  }

  for (let i = 0; i < store.count; i++) {
    const seg = segs[store.roadIds[i]! % segCount]!;
    const dx = seg.end[0] - seg.start[0];
    const dy = seg.end[1] - seg.start[1];
    const dz = seg.end[2] - seg.start[2];
    const len = Math.hypot(dx, dz) || 1;
    const invLen = 1 / len;
    const speed = store.speeds[i]!;

    let p = store.progress[i]! + speed * dtSeconds * invLen;
    p = p - Math.floor(p);

    const x = seg.start[0] + dx * p;
    const y = seg.start[1] + dy * p;
    const z = seg.start[2] + dz * p;
    const heading = Math.atan2(dx, dz);
    const vx = dx * invLen * speed;
    const vy = 0;
    const vz = dz * invLen * speed;

    store.progress[i] = p;
    store.headings[i] = heading;

    const p3 = i * 3;
    store.positions[p3] = x;
    store.positions[p3 + 1] = y;
    store.positions[p3 + 2] = z;
    store.velocities[p3] = vx;
    store.velocities[p3 + 1] = vy;
    store.velocities[p3 + 2] = vz;

    const base = i * VEHICLE_FLOATS;
    store.packed[base] = x;
    store.packed[base + 1] = y;
    store.packed[base + 2] = z;
    store.packed[base + 3] = heading;
    store.packed[base + 4] = vx;
    store.packed[base + 5] = vy;
    store.packed[base + 6] = vz;
    store.packed[base + 7] = speed;
  }
}

export function createPedestrianStore(capacity: number): PedestrianStore {
  const cap = Math.max(0, Math.floor(capacity));
  return {
    positions: new Float32Array(cap * 3),
    velocities: new Float32Array(cap * 3),
    headings: new Float32Array(cap),
    phases: new Float32Array(cap),
    states: new Uint8Array(cap),
    colors: new Uint32Array(cap),
    packed: new Float32Array(cap * PEDESTRIAN_FLOATS),
    count: 0,
    capacity: cap,
  };
}

/**
 * Generate `count` deterministic pedestrians along sidewalks & public plazas.
 */
export function generatePedestrians(
  seed: number,
  count: number,
  roadNetwork: RoadNetworkData,
  worldSizeMeters: number,
): PedestrianStore {
  const store = createPedestrianStore(count);
  if (count <= 0) {
    return store;
  }

  const rng = createRng(seed ^ 0x50454453);
  const segs = roadNetwork.segments;
  const half = worldSizeMeters * 0.5;

  for (let i = 0; i < count; i++) {
    let x = 0;
    let z = 0;
    let heading = rng() * Math.PI * 2;

    if (segs.length > 0) {
      const seg = segs[randomInt(rng, 0, segs.length - 1)]!;
      const t = rng();
      const dx = seg.end[0] - seg.start[0];
      const dz = seg.end[2] - seg.start[2];
      const len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len;
      const nz = dx / len;
      const side = rng() < 0.5 ? -1 : 1;
      const offset = seg.width * 0.5 + randomRange(rng, 1.0, 2.8);
      x = seg.start[0] + dx * t + nx * side * offset;
      z = seg.start[2] + dz * t + nz * side * offset;
      heading = Math.atan2(dx, dz) + (rng() < 0.5 ? 0 : Math.PI);
    } else {
      x = randomRange(rng, -half, half);
      z = randomRange(rng, -half, half);
    }

    const state = randomInt(rng, 0, 2); // 0=idle, 1=walk, 2=brisk
    const speed = state === 0 ? 0 : state === 1 ? randomRange(rng, 1.1, 1.5) : randomRange(rng, 1.7, 2.3);
    const phase = rng() * Math.PI * 2;
    const vx = Math.sin(heading) * speed;
    const vz = Math.cos(heading) * speed;
    const color = varyColorRgba8(rng, 150, 140, 165, 75);

    const p3 = i * 3;
    store.positions[p3] = x;
    store.positions[p3 + 1] = 0;
    store.positions[p3 + 2] = z;
    store.velocities[p3] = vx;
    store.velocities[p3 + 1] = 0;
    store.velocities[p3 + 2] = vz;
    store.headings[i] = heading;
    store.phases[i] = phase;
    store.states[i] = state;
    store.colors[i] = color;

    const base = i * PEDESTRIAN_FLOATS;
    store.packed[base] = x;
    store.packed[base + 1] = 0;
    store.packed[base + 2] = z;
    store.packed[base + 3] = heading;
    store.packed[base + 4] = phase;
    store.packed[base + 5] = speed;
    store.packed[base + 6] = u32ToF32Bits(color);
    store.packed[base + 7] = state;
  }

  store.count = count;
  return store;
}
