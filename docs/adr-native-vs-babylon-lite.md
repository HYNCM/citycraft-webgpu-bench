# ADR-001: Native WebGPU vs. Babylon Lite Rendering Layer

- **Status**: `Proposed (Pending Stage A & Stage B Benchmark Results)`
- **Date**: `2026-12-29`
- **Project**: `citycraft-webgpu-bench` / CityCraft
- **Decision Scope**: Rendering & scene management architecture for CityCraft production client after PoC benchmarking.

---

## 1. Context

CityCraft must render a 5 km × 5 km urban workload at **1920 × 1080, ≥ 30 FPS (P95 ≤ 33.3 ms)** on baseline hardware (**Windows GTX 1650 Ti 4GB** and **macOS Apple M1 16GB**), including:
- 30,000 building instances
- 100,000 tree instances
- 10,000 road segments
- 300 close vehicles + 2,000 regional traffic agents + 150 visible pedestrians
- 400 spatial chunks (256m × 256m) with 30-minute stability

To avoid conflating engine abstraction overhead with raw GPU capability, evaluation is split into two sequential stages:
1. **Stage A — Native WebGPU Baseline (Mandatory)**: Direct `GPUDevice`, `GPUBuffer`, `GPUTexture`, `GPURenderPipeline`, `GPUComputePipeline`, and WGSL shaders with explicit buffer/bind-group/pass control.
2. **Stage B — Babylon Lite Controlled Comparison (Recommended)**: Re-implement representative scenarios using **Babylon Lite** (`@babylonjs/lite` or locked commit/version) with matching data scale, geometry, materials, and camera trajectories.

> **Architectural Constraint**: Stage B is a **controlled experiment**, not a dual-backend architecture. Once this ADR is finalized, CityCraft will adopt **one** rendering implementation.

---

## 2. Known Capabilities & Gaps of Babylon Lite (To Verify Locally)

Based on Babylon Lite's documented feature set at project inception (must be re-verified against the locked package/commit during Stage B):

| Area | Documented Capability | Known Gap / Caveat |
|---|---|---|
| **API & Design** | WebGPU-only, data-oriented, tree-shakeable | No WebGL fallback (matches CityCraft requirement) |
| **Instancing** | Thin Instances | Must verify per-instance buffer layout & update cost at 30k–100k scale |
| **Shaders** | WGSL `ShaderMaterial` | Must verify custom compute-to-render buffer sharing ergonomics |
| **Culling** | Optional Thin Instance GPU Frustum Culling | Not automatic for all regular meshes; must compare net gain vs. CPU Chunk Culling |
| **Profiling** | GPU Frame Timer | Subject to browser/driver `timestamp-query` support |
| **Threading / Precision** | OffscreenCanvas / Worker Rendering, Floating Origin | Not required for Stage A baseline; evaluate only if needed |
| **Asset & Scene Tooling** | — | No full Asset Manager, no Scene Serialization, no general automatic LOD |

---

## 3. Controlled Comparison Methodology (Stage A vs. Stage B)

To ensure a fair, apples-to-apples comparison, **both** implementations must satisfy all of the following invariants:

1. **Identical Hardware & Browser**: Same physical machine, power/thermal state, OS version, and exact Chrome/Edge Stable version.
2. **Identical Workload & Seed**: Same random seed (`20261229`), same instance counts, same archetype meshes/materials, and same 1920 × 1080 resolution.
3. **Identical Camera & Protocol**: Same camera path, 10s warmup (excluded), 60s sampling window, ≥ 3 repeats (see [benchmark-protocol.md](./benchmark-protocol.md)).
4. **Representative Scenarios to Compare**:
   - Building instancing (`02-building-density`, 30k target)
   - Vegetation instancing (`03-vegetation-density`, 100k target)
   - PBR material + lighting overhead
   - GPU Frustum Culling (Native WGSL Compute vs. Babylon Lite Thin Instance Culling)
   - Frame timing & resource lifecycle stability

*Never compare results across different scene configurations, seeds, or browser versions.*

---

## 4. Decision Criteria & Comparison Matrix

Fill in measured values from Stage A and Stage B before finalizing the decision:

| Criterion | Weight | Stage A: Native WebGPU | Stage B: Babylon Lite | Threshold / Notes |
|---|---:|---|---|---|
| **Frame Time P95 (ms)** | Critical | | | Must remain **≤ 33.3 ms** (≥ 30 FPS) at `target` scale |
| **CPU Main Thread P95 (ms)** | Critical | | | Target **≤ 8.0 ms**; isolate engine wrapper overhead |
| **GPU Frame P95 (ms)** | High | | | Report `unavailable` if `timestamp-query` unsupported |
| **Draw Calls / Pipeline Switches** | High | | | Compare batching & state-change efficiency |
| **Estimated GPU Memory (MB)** | High | | | Must stay within device budget (≤ 2.0 GB 1650 Ti / ≤ 1.5 GB M1) |
| **Buffer Upload / Sync Cost** | Medium | | | Bytes/sec uploaded & dynamic update ergonomics |
| **GPU Culling Net Gain** | Medium | | | Must beat CPU Chunk Culling baseline to justify complexity |
| **Startup / Bundle Size** | Medium | | | Initial load time & tree-shaken JS footprint |
| **Resource Lifecycle & Leaks** | Critical | | | 0 `device.lost`, 0 validation errors, flat 30-min soak trend |
| **Engineering Cost (LOD/Chunk/Compute)** | High | | | Cost of building custom systems vs. working around engine gaps |

---

## 5. Decision Rules

1. **Adopt Native WebGPU** if:
   - Babylon Lite introduces CPU main-thread overhead that pushes `target` city P95 near or above 33.3 ms (or CPU P95 > 8 ms) on either baseline device, **OR**
   - Babylon Lite's lack of general auto-LOD, asset management, or custom compute-to-render buffer sharing requires bypassing the engine so heavily that maintenance cost exceeds a focused native renderer.
2. **Adopt Babylon Lite** if:
   - Babylon Lite meets all P1 acceptance targets (≥ 30 FPS, CPU P95 ≤ 8 ms, within GPU memory budgets, 0 errors in 30-min soak) with negligible overhead compared to Stage A, **AND**
   - Its Thin Instances, GPU Frustum Culling, Floating Origin, and WGSL `ShaderMaterial` measurably accelerate CityCraft development without blocking custom Chunk/HLOD/Compute pipelines.

---

## 6. Final Decision (To Be Completed After Stage B)

- **Selected Option**: `[ Pending Stage A & Stage B Data ]`
- **Primary Rationale**: `[ Summarize measured deltas on GTX 1650 Ti and M1 ]`
- **Accepted Trade-offs**: `[ Document missing capabilities to be built in-house ]`
- **Sign-off**: `[ Engineering / Tech Lead / Date ]`
