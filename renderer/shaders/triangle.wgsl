struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) color: vec3<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> VsOut {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(0.0, 0.55),
    vec2<f32>(-0.55, -0.45),
    vec2<f32>(0.55, -0.45)
  );
  var colors = array<vec3<f32>, 3>(
    vec3<f32>(0.95, 0.35, 0.25),
    vec3<f32>(0.25, 0.85, 0.45),
    vec3<f32>(0.25, 0.55, 0.95)
  );

  var out: VsOut;
  out.clipPos = vec4<f32>(positions[vertexIndex], 0.0, 1.0);
  out.color = colors[vertexIndex];
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  return vec4<f32>(in.color, 1.0);
}
