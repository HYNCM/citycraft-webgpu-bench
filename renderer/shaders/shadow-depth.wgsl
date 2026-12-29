struct ShadowUniforms {
  lightViewProj: mat4x4<f32>,
  params: vec4<f32>, // x: useIndirectIndex, y: timeSeconds, z: windStrength, w: unused
};

struct InstanceData {
  posScale: vec4<f32>,          // x, y, z, scale
  rotColorTypeFlags: vec4<f32>, // rotY, colorPackedF32, typeIdF32, flagsF32
};

@group(0) @binding(0) var<uniform> shadow: ShadowUniforms;
@group(1) @binding(0) var<storage, read> instances: array<InstanceData>;
@group(1) @binding(1) var<storage, read> visibleIndices: array<u32>;

struct VsIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

@vertex
fn vs_main(in: VsIn, @builtin(instance_index) instanceIdx: u32) -> @builtin(position) vec4<f32> {
  let resolvedIdx = select(instanceIdx, visibleIndices[instanceIdx], shadow.params.x > 0.5);
  let inst = instances[resolvedIdx];

  let scale = inst.posScale.w;
  let rotY = inst.rotColorTypeFlags.x;
  let c = cos(rotY);
  let s = sin(rotY);

  var localPos = in.position * scale;
  if (shadow.params.z > 0.0) {
    let heightFactor = max(0.0, in.position.y);
    let sway = sin(shadow.params.y * 1.8 + inst.posScale.x * 0.13 + inst.posScale.z * 0.09)
      * shadow.params.z * heightFactor * scale;
    localPos.x += sway;
  }

  let rotated = vec3<f32>(
    localPos.x * c - localPos.z * s,
    localPos.y,
    localPos.x * s + localPos.z * c
  );
  let worldPos = rotated + inst.posScale.xyz;

  return shadow.lightViewProj * vec4<f32>(worldPos, 1.0);
}
