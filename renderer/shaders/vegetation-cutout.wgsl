struct VegetationUniforms {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  params: vec4<f32>, // x: time, y: alphaCutoff (0 = opaque, 0.5 = cutout), z: windStrength, w: useIndirectIndex
};

struct InstanceData {
  posScale: vec4<f32>,          // x, y, z, scale
  rotColorTypeFlags: vec4<f32>, // rotY, colorPackedF32, typeIdF32, flagsF32
};

@group(0) @binding(0) var<uniform> frame: VegetationUniforms;
@group(1) @binding(0) var<storage, read> instances: array<InstanceData>;
@group(1) @binding(1) var<storage, read> visibleIndices: array<u32>;
@group(2) @binding(0) var leafSampler: sampler;
@group(2) @binding(1) var leafTex: texture_2d<f32>;

struct VsIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldNormal: vec3<f32>,
  @location(1) uv: vec2<f32>,
  @location(2) tint: vec3<f32>,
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
  let resolvedIdx = select(instanceIdx, visibleIndices[instanceIdx], frame.params.w > 0.5);
  let inst = instances[resolvedIdx];

  let scale = inst.posScale.w;
  let rotY = inst.rotColorTypeFlags.x;
  let c = cos(rotY);
  let s = sin(rotY);

  var localPos = in.position * scale;
  let heightFactor = max(0.0, in.position.y);
  let sway = sin(frame.params.x * 1.8 + inst.posScale.x * 0.13 + inst.posScale.z * 0.09)
    * frame.params.z * heightFactor * scale;
  localPos.x += sway;

  let rotated = vec3<f32>(
    localPos.x * c - localPos.z * s,
    localPos.y,
    localPos.x * s + localPos.z * c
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
  out.uv = in.uv;
  out.tint = unpackRgba8(inst.rotColorTypeFlags.y);
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let tex = textureSample(leafTex, leafSampler, in.uv);
  if (frame.params.y > 0.0 && tex.a < frame.params.y) {
    discard;
  }

  let sunDir = normalize(vec3<f32>(0.55, 0.78, 0.30));
  let ndotl = max(dot(normalize(in.worldNormal), sunDir), 0.0);
  let lighting = 0.35 + 0.65 * ndotl;
  let color = tex.rgb * mix(vec3<f32>(1.0), in.tint, 0.45) * lighting;
  return vec4<f32>(color, 1.0);
}
