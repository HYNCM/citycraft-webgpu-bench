// Fixed-timestep vehicle integration along road segments.
// Writes directly into a 32-byte stride storage buffer (VEHICLE_FLOATS = 8):
// [x, y, z, heading, vx, vy, vz, speed].

override WORKGROUP_SIZE: u32 = 64u;

struct VehiclePacked {
  x: f32,
  y: f32,
  z: f32,
  heading: f32,
  vx: f32,
  vy: f32,
  vz: f32,
  speed: f32,
}

struct VehicleRoadState {
  roadId: u32,
  progress: f32,
  targetSpeed: f32,
  _pad: u32,
}

struct RoadSegmentGpu {
  startX: f32,
  startY: f32,
  startZ: f32,
  length: f32,
  dirX: f32,
  dirY: f32,
  dirZ: f32,
  nextRoadId: u32,
}

struct SimParams {
  dt: f32,
  vehicleCount: u32,
  segmentCount: u32,
  timeSeconds: f32,
}

@group(0) @binding(0) var<uniform> params: SimParams;
@group(0) @binding(1) var<storage, read_write> vehicles: array<VehiclePacked>;
@group(0) @binding(2) var<storage, read_write> roadStates: array<VehicleRoadState>;
@group(0) @binding(3) var<storage, read> segments: array<RoadSegmentGpu>;

@compute @workgroup_size(WORKGROUP_SIZE)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= params.vehicleCount || params.segmentCount == 0u) {
    return;
  }

  var state = roadStates[idx];
  var v = vehicles[idx];

  let segIdx = state.roadId % params.segmentCount;
  var seg = segments[segIdx];

  // Smoothly approach targetSpeed
  let accel = (state.targetSpeed - v.speed) * min(params.dt * 2.0, 1.0);
  let speed = max(0.0, v.speed + accel);

  let segLen = max(seg.length, 0.001);
  var progress = state.progress + (speed * params.dt) / segLen;

  if (progress >= 1.0) {
    progress = progress - floor(progress);
    state.roadId = seg.nextRoadId % params.segmentCount;
    seg = segments[state.roadId];
  }

  let dist = progress * max(seg.length, 0.001);
  v.x = seg.startX + seg.dirX * dist;
  v.y = seg.startY + seg.dirY * dist;
  v.z = seg.startZ + seg.dirZ * dist;
  v.heading = atan2(seg.dirX, seg.dirZ);
  v.vx = seg.dirX * speed;
  v.vy = seg.dirY * speed;
  v.vz = seg.dirZ * speed;
  v.speed = speed;

  state.progress = progress;
  roadStates[idx] = state;
  vehicles[idx] = v;
}
