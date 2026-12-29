struct RoadUniforms {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  params: vec4<f32>, // x: fogDensity, y: ambient, z: unused, w: unused
};

@group(0) @binding(0) var<uniform> frame: RoadUniforms;
@group(1) @binding(0) var roadSampler: sampler;
@group(1) @binding(1) var roadTex: texture_2d<f32>;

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

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let tex = textureSample(roadTex, roadSampler, in.uv).rgb;
  let sunDir = normalize(vec3<f32>(0.55, 0.78, 0.30));
  let ndotl = max(dot(normalize(in.worldNormal), sunDir), 0.0);
  let lit = tex * (frame.params.y + (1.0 - frame.params.y) * ndotl);

  let dist = distance(frame.cameraPos.xyz, in.worldPos);
  let fog = 1.0 - exp(-dist * frame.params.x);
  let fogColor = vec3<f32>(0.68, 0.77, 0.88);
  return vec4<f32>(mix(lit, fogColor, clamp(fog, 0.0, 0.85)), 1.0);
}
