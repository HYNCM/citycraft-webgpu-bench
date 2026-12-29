struct FrameUniforms {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  params: vec4<f32>, // x: useIndirectIndex (>0.5), y: time, z: unused, w: unused
};

struct InstanceData {
  posScale: vec4<f32>,          // x, y, z, scale
  rotColorTypeFlags: vec4<f32>, // rotY, colorPackedF32, typeIdF32, flagsF32
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<storage, read> instances: array<InstanceData>;
@group(1) @binding(1) var<storage, read> visibleIndices: array<u32>;

struct VsIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldNormal: vec3<f32>,
  @location(1) color: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

fn unpackRgba8(packedF32: f32) -> vec3<f32> {
  let packed = bitcast<u32>(packedF32);
  let r = f32(packed & 0xFFu) / 255.0;
  let g = f32((packed >> 8u) & 0xFFu) / 255.0;
  let b = f32((packed >> 16u) & 0xFFu) / 255.0;
  return vec3<f32>(r, g, b);
}

@vertex
fn vs_main(in: VsIn, @builtin(instance_index) instanceIdx: u32) -> VsOut {
  let resolvedIdx = select(instanceIdx, visibleIndices[instanceIdx], frame.params.x > 0.5);
  let inst = instances[resolvedIdx];

  let scale = inst.posScale.w;
  let rotY = inst.rotColorTypeFlags.x;
  let c = cos(rotY);
  let s = sin(rotY);

  let scaled = in.position * scale;
  let rotated = vec3<f32>(
    scaled.x * c - scaled.z * s,
    scaled.y,
    scaled.x * s + scaled.z * c
  );
  let worldPos = rotated + inst.posScale.xyz;

  let worldNormal = normalize(vec3<f32>(
    in.normal.x * c - in.normal.z * s,
    in.normal.y,
    in.normal.x * s + in.normal.z * c
  ));

  var out: VsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.worldNormal = worldNormal;
  out.color = unpackRgba8(inst.rotColorTypeFlags.y);
  out.uv = in.uv;
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let sunDir = normalize(vec3<f32>(0.55, 0.78, 0.30));
  let ndotl = max(dot(normalize(in.worldNormal), sunDir), 0.0);
  let lighting = 0.28 + 0.72 * ndotl;
  return vec4<f32>(in.color * lighting, 1.0);
}
