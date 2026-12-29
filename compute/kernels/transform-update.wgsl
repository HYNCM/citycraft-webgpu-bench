// Batch GPU instance transform/animation update kernel.
// Operates on 32-byte stride InstancePacked storage buffer (INSTANCE_FLOATS = 8).

override WORKGROUP_SIZE: u32 = 64u;

struct InstancePacked {
  x: f32,
  y: f32,
  z: f32,
  scale: f32,
  rotY: f32,
  colorPackedF32: f32,
  typeIdF32: f32,
  flagsF32: f32,
}

struct TransformParams {
  dt: f32,
  timeSeconds: f32,
  instanceCount: u32,
  rotationSpeed: f32,
  bobAmplitude: f32,
  bobFrequency: f32,
  _pad0: u32,
  _pad1: u32,
}

@group(0) @binding(0) var<uniform> params: TransformParams;
@group(0) @binding(1) var<storage, read_write> instances: array<InstancePacked>;

const TAU: f32 = 6.28318530718;

@compute @workgroup_size(WORKGROUP_SIZE)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= params.instanceCount) {
    return;
  }

  var inst = instances[idx];
  let phase = f32(idx) * 0.137;
  let nextRot = inst.rotY + params.rotationSpeed * params.dt;
  inst.rotY = nextRot - floor(nextRot / TAU) * TAU;

  if (params.bobAmplitude != 0.0) {
    inst.y = inst.y + sin(params.timeSeconds * params.bobFrequency + phase) * params.bobAmplitude * params.dt;
  }

  instances[idx] = inst;
}
