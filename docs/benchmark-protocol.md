# Benchmark Protocol (`citycraft-webgpu-bench`)

> **Scope**: Reproducible desktop WebGPU stress-test protocol for Windows (GTX 1650 Ti 4GB) and macOS (Apple Silicon M1 16GB).
> **Supported Browsers**: Desktop Chrome Stable and Edge Stable only. Safari, Firefox, and mobile browsers are out of scope.
> **Graphics API**: WebGPU + WGSL only. No WebGL / WebGL2 fallback is permitted.

---

## 1. Pre-Test Environment Setup

### 1.1 Platform A — Windows (GTX 1650 Ti 4GB)

1. **Power & Thermal State**
   - Connect AC power adapter (never run official benchmarks on battery).
   - Set Windows Power Mode to **Best performance** / **High performance** (and vendor control center to Performance/Turbo if applicable).
   - Record the laptop's exact **GPU TGP** (Total Graphics Power) and cooling mode, as GTX 1650 Ti Laptop variants differ in TGP and thermal headroom.
   - Ensure adequate ventilation; allow the system to reach thermal equilibrium before long/soak runs, and note ambient/thermal throttling if observed.

2. **GPU Assignment Verification (Dual-GPU Laptops)**
   - Do **not** assume `requestAdapter({ powerPreference: "high-performance" })` or Device Manager presence guarantees the NVIDIA GPU is used.
   - Open Windows **Graphics Settings** (`System > Display > Graphics`) and assign Chrome/Edge to **High performance (NVIDIA GeForce GTX 1650 Ti)**.
   - Launch the browser and open `chrome://gpu` (or `edge://gpu`) to confirm the active WebGPU/ANGLE/Dawn adapter is the NVIDIA GTX 1650 Ti, not integrated graphics.
   - Cross-check `device-report.json` (`adapterInfo`) after running Scenario 00.

3. **Display & Resolution**
   - Set display or canvas render target to **1920 × 1080** (1080p).
   - Keep OS scaling and browser zoom at **100%** (or record exact logical/physical pixel dimensions if DPI scaling is active).

### 1.2 Platform B — macOS (Apple M1 16GB)

1. **Power & Thermal State**
   - Connect AC power adapter. For MacBook Pro / MacBook Air, record battery level and power source state.
   - Disable **Low Power Mode** in macOS System Settings (`Battery`).
   - Record exact hardware model (e.g., MacBook Pro 13-inch M1 2020, Mac mini M1) and complete macOS version + Build number.

2. **Display & Resolution**
   - Use a **1920 × 1080** external display or fix the canvas logical/physical render resolution to **1920 × 1080** consistently across runs.
   - Keep browser zoom at **100%**.

3. **Unified Memory Hygiene**
   - Close memory-heavy background applications (IDEs, Docker, VMs, extra browser tabs) before benchmarking, as M1 16GB unified memory is shared across macOS, the browser, and the GPU.

---

## 2. Browser & Secure Context Verification

1. **Browser Version Discipline**
   - Use **Chrome Stable** or **Edge Stable**. Record the exact browser name and full version string.
   - Do **not** mix different major browser versions when comparing Windows vs. macOS results; align major browser versions for cross-platform comparisons.
   - Close unnecessary tabs and extensions (or run in a clean browser profile / guest profile) to avoid background timer/GC interference.

2. **Secure Context**
   - WebGPU requires a secure context:
     - Local development: `http://localhost` or `http://127.0.0.1` (via `pnpm dev` / `pnpm preview`).
     - LAN / remote hosting: **HTTPS** is mandatory.
   - Confirm `navigator.gpu` is present. If unavailable, the test is **blocked**—never fall back to WebGL.

3. **Baseline Check (Scenario 00)**
   - Run **Scenario 00 (`00-device-baseline`)** before any stress scenario.
   - Export `device-report.json` and verify:
     - `webgpuAvailable === true`
     - Expected GPU adapter is selected
     - `features` (including whether `timestamp-query` is supported) and `limits` are recorded
     - Zero `device.lost` and zero `uncapturederror` events

---

## 3. Execution, Warmup, Sampling & Repeat Rules

### 3.1 Standard Scenario Run Rules

Every benchmark run (Scenarios 01–08) must use a **fixed random seed** (e.g., `20261229`) and explicit configuration so workloads are 100% reproducible.

| Phase | Duration / Count | Rules |
|---|---|---|
| **Warmup** | **10 seconds** | Mandatory before every timed run. Allows shader/pipeline compilation, cache stabilization, and initial buffer uploads to settle. **Excluded** from recorded metrics. |
| **Sampling** | **60 seconds** | Fixed sampling window immediately following warmup. Collect per-frame timings, submission counts, upload/readback bytes, and error counts. |
| **Repeats** | **≥ 3 runs** | Repeat each scenario configuration at least 3 times. Report P50 / P95 / P99, mean, standard deviation, and worst 1% frame count across runs. |

### 3.2 Escalation Strategy

- Test scenarios in progressive tiers (`small` → `target` → `extreme`) to identify the exact scale where frame times begin to grow non-linearly.
- If **Week 1 / P0** baseline scenarios fail or exhibit instability, pause scale escalation and resolve driver, pipeline, or buffer issues first.

### 3.3 30-Minute Soak Test Rules (Scenario 08 — Integrated City)

1. Run **Scenario 08 (`08-integrated-city`)** at the `target` profile (5 km × 5 km, 400 chunks, 30,000 buildings, 100,000 trees, 10,000 road segments, 300 close vehicles, 2,000 regional traffic agents, 150 visible pedestrians, 1920 × 1080).
2. Execute the standard 5.5-minute camera trajectory loop continuously for **≥ 30 minutes**:
   - 30s high-altitude overview
   - 60s low-altitude city flythrough
   - 60s dense commercial street view
   - 60s large park view
   - 60s complex intersection view
   - 60s rapid cross-district flight
3. Sample and record a metrics summary **every 1 minute**.
4. **Pass / Fail Criteria**:
   - `deviceLost === 0`
   - `validationErrors === 0`
   - No unbounded growth in estimated GPU buffer/texture bytes or CPU memory
   - Stable steady-state frame rate (target ≥ 30 FPS, P95 frame time ≤ 33.3 ms, CPU main-thread P95 ≤ 8 ms) without progressive thermal/resource degradation.

---

## 4. GPU Timing & Measurement Caveats

1. **Never Fake GPU Time**
   - Request `timestamp-query` **only** if `adapter.features.has("timestamp-query")` is `true`.
   - When `timestamp-query` is available, resolve queries asynchronously via a **Ring Buffer** of readback buffers so `mapAsync()` never stalls the render loop.
   - When `timestamp-query` is **unavailable** on the browser/driver:
     - Set `gpuTimingAvailable: false` and `gpuFrameP95Ms: null` (or `"unavailable"` in reports).
     - **NEVER** wrap `queue.submit()` with `performance.now()` and report that as GPU execution time.

2. **CPU vs. GPU Parallelism**
   - CPU main-thread frame work and GPU execution run in parallel pipelines. **Do not** add CPU time and GPU time together to compute total frame time.
   - Always report **Frame Time distribution (P50 / P95 / P99)** alongside **CPU Main Thread P95** and **GPU Frame P95** (when available), rather than relying on instantaneous FPS alone.

3. **Memory Accounting**
   - WebGPU does not expose a reliable cross-platform API for remaining physical VRAM.
   - Tracked `estimatedGpuBytes` represents **application-known GPU buffer and texture allocations**, not actual OS/driver VRAM usage. Never label it as physical VRAM remaining.

4. **Device Lost & Validation Errors**
   - Any `device.lost` event or `uncapturederror` (validation, out-of-memory, shader compile) invalidates the benchmark run and must be recorded as a failure—do not silently recover and continue.

---

## 5. Result Directory & Naming Convention

Store all exported artifacts under `docs/results/` (or project `results/` root) using the following hierarchy:

```text
results/
  <YYYY-MM-DD>/
    <platform>-<gpu>-<browser>-<version>/
      device-report.json
      scenario-02-buildings-target.json
      scenario-03-vegetation-target.json
      scenario-08-integrated-city-run-01.json
      summary.csv
      summary.md
```

Example:
- `results/2026-12-29/windows-1650ti-chrome-131/device-report.json`
- `results/2026-12-29/macos-m1-chrome-131/device-report.json`

See [docs/results/README.md](./results/README.md) for full JSON schema and CSV/Markdown formatting rules.
