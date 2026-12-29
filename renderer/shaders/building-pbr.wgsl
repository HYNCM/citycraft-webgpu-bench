struct BuildingUniforms {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  sunDir: vec4<f32>,
  params: vec4<f32>, // x: useIndirectIndex (>0.5), y: useTextures (>0.5), z: ambient, w: fogDensity
  lightViewProj: mat4x4<f32>,
  shadowParams: vec4<f32>, // x: enabled (>0.5), y: bias, z: texelSize, w: strength
};

struct InstanceData {
  posScale: vec4<f32>,          // x, y, z, scale
  rotColorTypeFlags: vec4<f32>, // rotY, colorPackedF32, typeIdF32, flagsF32
};

@group(0) @binding(0) var<uniform> frame: BuildingUniforms;
@group(1) @binding(0) var<storage, read> instances: array<InstanceData>;
@group(1) @binding(1) var<storage, read> visibleIndices: array<u32>;
@group(2) @binding(0) var texSampler: sampler;
@group(2) @binding(1) var albedoTex: texture_2d<f32>;
@group(2) @binding(2) var normalTex: texture_2d<f32>;
@group(2) @binding(3) var rmTex: texture_2d<f32>;
@group(3) @binding(0) var shadowSampler: sampler_comparison;
@group(3) @binding(1) var shadowTex: texture_depth_2d;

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
  @location(3) tint: vec3<f32>,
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
  out.worldPos = worldPos;
  out.worldNormal = worldNormal;
  out.uv = in.uv * max(1.0, scale * 0.12);
  out.tint = unpackRgba8(inst.rotColorTypeFlags.y);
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
  let texAlbedo = textureSample(albedoTex, texSampler, in.uv).rgb;
  let texNormal = textureSample(normalTex, texSampler, in.uv).xyz * 2.0 - 1.0;
  let texRm = textureSample(rmTex, texSampler, in.uv);

  let useTex = frame.params.y > 0.5;
  let baseColor = select(in.tint, texAlbedo * mix(vec3<f32>(1.0), in.tint, 0.35), useTex);
  let roughness = select(0.75, texRm.r, useTex);
  let metallic = select(0.05, texRm.g, useTex);

  let N = normalize(in.worldNormal + select(vec3<f32>(0.0), texNormal * 0.18, useTex));
  let L = normalize(frame.sunDir.xyz);
  let V = normalize(frame.cameraPos.xyz - in.worldPos);
  let H = normalize(L + V);

  let ndotl = max(dot(N, L), 0.0);
  let ndoth = max(dot(N, H), 0.0);
  let shininess = mix(96.0, 8.0, roughness);
  let spec = pow(ndoth, shininess) * mix(0.04, 0.65, metallic);

  let shadowFactor = sampleShadowFactor(in.worldPos);
  let ambient = frame.params.z;
  let lit = baseColor * (ambient + (1.0 - ambient) * ndotl * shadowFactor) + vec3<f32>(spec * shadowFactor);

  let dist = distance(frame.cameraPos.xyz, in.worldPos);
  let fog = 1.0 - exp(-dist * frame.params.w);
  let fogColor = vec3<f32>(0.68, 0.77, 0.88);
  let finalColor = mix(lit, fogColor, clamp(fog, 0.0, 0.85));

  return vec4<f32>(finalColor, 1.0);
}
