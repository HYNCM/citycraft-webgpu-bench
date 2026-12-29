struct RoadUniforms {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  params: vec4<f32>, // x: fogDensity, y: ambient, z: unused, w: unused
  lightViewProj: mat4x4<f32>,
  shadowParams: vec4<f32>, // x: enabled (>0.5), y: bias, z: texelSize, w: strength
};

@group(0) @binding(0) var<uniform> frame: RoadUniforms;
@group(1) @binding(0) var roadSampler: sampler;
@group(1) @binding(1) var roadTex: texture_2d<f32>;
@group(2) @binding(0) var shadowSampler: sampler_comparison;
@group(2) @binding(1) var shadowTex: texture_depth_2d;

struct VsIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

@vertex
fn vs_main(in: VsIn) -> VsOut {
  var out: VsOut;
  out.clipPos = frame.viewProj * vec4<f32>(in.position, 1.0);
  out.worldPos = in.position;
  out.worldNormal = normalize(in.normal);
  out.uv = in.uv;
  return out;
}

fn sampleShadowFactor(worldPos: vec3<f32>) -> f32 {
  if (frame.shadowParams.x <= 0.5) {
    return 1.0;
  }
  let lightClip = frame.lightViewProj * vec4<f32>(worldPos, 1.0);
  if (lightClip.w <= 0.0001) {
    return 1.0;
  }
  let ndc = lightClip.xyz / lightClip.w;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let depth = ndc.z;
  let inBounds =
    uv.x >= 0.0 && uv.x <= 1.0 &&
    uv.y >= 0.0 && uv.y <= 1.0 &&
    depth >= 0.0 && depth <= 1.0;
  let bias = frame.shadowParams.y;
  let texel = frame.shadowParams.z;
  var sum = 0.0;
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let offset = vec2<f32>(f32(dx), f32(dy)) * texel;
      sum += textureSampleCompareLevel(shadowTex, shadowSampler, uv + offset, depth - bias);
    }
  }
  let pcf = sum / 9.0;
  let shadowed = mix(1.0 - frame.shadowParams.w, 1.0, pcf);
  return select(1.0, shadowed, inBounds);
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let tex = textureSample(roadTex, roadSampler, in.uv).rgb;
  let sunDir = normalize(vec3<f32>(0.55, 0.78, 0.30));
  let ndotl = max(dot(normalize(in.worldNormal), sunDir), 0.0);
  let shadowFactor = sampleShadowFactor(in.worldPos);
  let lit = tex * (frame.params.y + (1.0 - frame.params.y) * ndotl * shadowFactor);

  let dist = distance(frame.cameraPos.xyz, in.worldPos);
  let fog = 1.0 - exp(-dist * frame.params.x);
  let fogColor = vec3<f32>(0.68, 0.77, 0.88);
  return vec4<f32>(mix(lit, fogColor, clamp(fog, 0.0, 0.85)), 1.0);
}
