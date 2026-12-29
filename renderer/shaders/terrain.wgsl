struct TerrainUniforms {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  params: vec4<f32>, // x: worldSize, y: chunkSize, z: fogDensity, w: unused
};

@group(0) @binding(0) var<uniform> frame: TerrainUniforms;

struct VsIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
};

@vertex
fn vs_main(in: VsIn) -> VsOut {
  var out: VsOut;
  out.clipPos = frame.viewProj * vec4<f32>(in.position, 1.0);
  out.worldPos = in.position;
  out.worldNormal = normalize(in.normal);
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let chunkSize = max(1.0, frame.params.y);
  let gx = abs(fract(in.worldPos.x / chunkSize) - 0.5);
  let gz = abs(fract(in.worldPos.z / chunkSize) - 0.5);
  let gridLine = step(0.492, max(gx, gz));

  let baseGrass = vec3<f32>(0.24, 0.34, 0.22);
  let gridColor = vec3<f32>(0.32, 0.42, 0.30);
  let albedo = mix(baseGrass, gridColor, gridLine * 0.45);

  let sunDir = normalize(vec3<f32>(0.55, 0.78, 0.30));
  let ndotl = max(dot(normalize(in.worldNormal), sunDir), 0.0);
  let lit = albedo * (0.42 + 0.58 * ndotl);

  let dist = distance(frame.cameraPos.xyz, in.worldPos);
  let fog = 1.0 - exp(-dist * frame.params.z);
  let fogColor = vec3<f32>(0.68, 0.77, 0.88);
  return vec4<f32>(mix(lit, fogColor, clamp(fog, 0.0, 0.85)), 1.0);
}
