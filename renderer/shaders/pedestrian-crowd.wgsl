struct PedestrianUniforms {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  params: vec4<f32>, // x: time, y: useBillboard (>0.5), z: gaitAmplitude, w: pedScale
};

struct PedestrianData {
  posHeading: vec4<f32>,           // x, y, z, heading
  phaseSpeedColorState: vec4<f32>, // phase, speed, colorPackedF32, stateF32
};

@group(0) @binding(0) var<uniform> frame: PedestrianUniforms;
@group(1) @binding(0) var<storage, read> pedestrians: array<PedestrianData>;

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

fn unpackRgba8(packedF32: f32) -> vec3<f32> {
  let packed = bitcast<u32>(packedF32);
  let r = f32(packed & 0xFFu) / 255.0;
  let g = f32((packed >> 8u) & 0xFFu) / 255.0;
  let b = f32((packed >> 16u) & 0xFFu) / 255.0;
  return vec3<f32>(r, g, b);
}

@vertex
fn vs_main(in: VsIn, @builtin(instance_index) instanceIdx: u32) -> VsOut {
  let p = pedestrians[instanceIdx];
  let scale = frame.params.w;
  let phase = p.phaseSpeedColorState.x + frame.params.x * max(1.0, p.phaseSpeedColorState.y);

  var localPos = in.position * scale;
  // Procedural vertex-stage gait: bob + stride sway on lower/upper vertices
  let bob = abs(sin(phase)) * frame.params.z;
  let stride = sin(phase) * frame.params.z * 1.4 * select(-1.0, 1.0, in.position.y > 0.5);
  localPos.y += bob;
  localPos.z += stride;

  var worldPos: vec3<f32>;
  var worldNormal: vec3<f32>;

  if (frame.params.y > 0.5) {
    // Camera-facing billboard variant
    let toCam = normalize(vec3<f32>(
      frame.cameraPos.x - p.posHeading.x,
      0.0,
      frame.cameraPos.z - p.posHeading.z
    ));
    let right = vec3<f32>(-toCam.z, 0.0, toCam.x);
    worldPos = p.posHeading.xyz + right * localPos.x + vec3<f32>(0.0, localPos.y, 0.0);
    worldNormal = toCam;
  } else {
    let heading = p.posHeading.w;
    let c = cos(heading);
    let s = sin(heading);
    let rotated = vec3<f32>(
      localPos.x * c - localPos.z * s,
      localPos.y,
      localPos.x * s + localPos.z * c
    );
    worldPos = rotated + p.posHeading.xyz;
    worldNormal = normalize(vec3<f32>(
      in.normal.x * c - in.normal.z * s,
      in.normal.y,
      in.normal.x * s + in.normal.z * c
    ));
  }

  var out: VsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.worldNormal = worldNormal;
  out.color = unpackRgba8(p.phaseSpeedColorState.z);
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let sunDir = normalize(vec3<f32>(0.55, 0.78, 0.30));
  let ndotl = max(dot(normalize(in.worldNormal), sunDir), 0.0);
  let lighting = 0.40 + 0.60 * ndotl;
  return vec4<f32>(in.color * lighting, 1.0);
}
