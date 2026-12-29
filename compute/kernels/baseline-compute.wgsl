// Minimal WebGPU compute baseline kernel for Scenario 00.
// Computes out[i] = in[i] * 2.0 + 1.0.

@group(0) @binding(0) var<storage, read> inputData: array<f32>;
@group(0) @binding(1) var<storage, read_write> outputData: array<f32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= arrayLength(&outputData)) {
    return;
  }
  outputData[idx] = inputData[idx] * 2.0 + 1.0;
}
