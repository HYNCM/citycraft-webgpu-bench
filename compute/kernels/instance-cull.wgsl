// 6-plane frustum culling + optional LOD distance check.
// Writes per-instance visibility flags and optionally compacts visible indices
// while atomically incrementing IndirectDrawArgs.instanceCount.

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

struct CullUniforms {
  planes: array<vec4<f32>, 6>,
  cameraPos: vec4<f32>, // xyz = camera position, w = maxDistance (<= 0 disables distance check)
  instanceCount: u32,
  baseRadius: f32,
  compactEnabled: u32,
  _pad: u32,
}

struct IndirectDrawArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: u32,
  firstInstance: u32,
}

@group(0) @binding(0) var<uniform> uniforms: CullUniforms;
@group(0) @binding(1) var<storage, read> instances: array<InstancePacked>;
@group(0) @binding(2) var<storage, read_write> visibilityFlags: array<u32>;
@group(0) @binding(3) var<storage, read_write> visibleIndices: array<u32>;
@group(0) @binding(4) var<storage, read_write> indirectArgs: IndirectDrawArgs;

@compute @workgroup_size(WORKGROUP_SIZE)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= uniforms.instanceCount) {
    return;
  }

  let inst = instances[idx];
  let center = vec3<f32>(inst.x, inst.y, inst.z);
  let radius = max(inst.scale, 0.001) * uniforms.baseRadius;

  var visible = true;
  for (var i = 0u; i < 6u; i = i + 1u) {
    let plane = uniforms.planes[i];
    if (dot(plane.xyz, center) + plane.w < -radius) {
      visible = false;
      break;
    }
  }

  if (visible && uniforms.cameraPos.w > 0.0) {
    let dist = distance(center, uniforms.cameraPos.xyz);
    if (dist - radius > uniforms.cameraPos.w) {
      visible = false;
    }
  }

  visibilityFlags[idx] = select(0u, 1u, visible);

  if (visible && uniforms.compactEnabled != 0u) {
    let outSlot = atomicAdd(&indirectArgs.instanceCount, 1u);
    visibleIndices[outSlot] = idx;
  }
}
