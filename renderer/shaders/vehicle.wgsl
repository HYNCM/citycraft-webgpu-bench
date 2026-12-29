struct VehicleUniforms {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  params: vec4<f32>, // x: vehicleScale, y: time, z: unused, w: unused
};

struct VehicleData {
  posHeading: vec4<f32>, // x, y, z, heading
  velSpeed: vec4<f32>,   // vx, vy, vz, speed
};

@group(0) @binding(0) var<uniform> frame: VehicleUniforms;
@group(1) @binding(0) var<storage, read> vehicles: array<VehicleData>;

struct VsIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldNormal: vec3<f32>,
  @location(1) color: vec3<f32>,
};

@vertex
fn vs_main(in: VsIn, @builtin(instance_index) instanceIdx: u32) -> VsOut {
  let v = vehicles[instanceIdx];
  let heading = v.posHeading.w;
  let c = cos(heading);
  let s = sin(heading);
  let scale = frame.params.x;

  let scaled = in.position * scale;
  let rotated = vec3<f32>(
    scaled.x * c - scaled.z * s,
    scaled.y,
    scaled.x * s + scaled.z * c
  );
  let worldPos = rotated + v.posHeading.xyz;

  let worldNormal = normalize(vec3<f32>(
    in.normal.x * c - in.normal.z * s,
    in.normal.y,
    in.normal.x * s + in.normal.z * c
  ));

  let speedNorm = clamp(v.velSpeed.w / 25.0, 0.0, 1.0);
  let palette = vec3<f32>(
    0.25 + 0.65 * fract(f32(instanceIdx) * 0.6180339),
    0.35 + 0.45 * speedNorm,
    0.85 - 0.50 * fract(f32(instanceIdx) * 0.381966)
  );

  var out: VsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.worldNormal = worldNormal;
  out.color = palette;
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let sunDir = normalize(vec3<f32>(0.55, 0.78, 0.30));
  let ndotl = max(dot(normalize(in.worldNormal), sunDir), 0.0);
  let lighting = 0.35 + 0.65 * ndotl;
  return vec4<f32>(in.color * lighting, 1.0);
}
