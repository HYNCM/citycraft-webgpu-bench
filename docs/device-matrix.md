# Device Matrix & Recording Checklist (`citycraft-webgpu-bench`)

> This document defines the target benchmark hardware, conservative GPU memory budget thresholds, environment recording checklist, and standardized results table templates.
> Note: GTX 1650 Ti and Apple M1 are independent platform baselines—do **not** assume performance equivalence between them.

---

## 1. Benchmark Hardware Matrix

### Platform A: Windows Minimum Target Device

| Attribute | Baseline Requirement | Notes |
|---|---|---|
| **GPU** | NVIDIA GeForce GTX 1650 Ti Laptop GPU | Verify browser actually uses NVIDIA GPU (not iGPU) |
| **VRAM** | 4 GB dedicated GDDR6 | Record exact TGP (W) and thermal profile |
| **System RAM** | 16 GB (dual-channel preferred) | Record speed & channel configuration |
| **CPU** | ≥ 4 cores / 8 threads | Record exact CPU model |
| **Storage** | SSD | — |
| **OS** | Windows 10 / 11 | Record exact OS version & Build |
| **Browser** | Chrome Stable or Edge Stable | Record exact version; no Safari/Firefox |
| **Resolution** | 1920 × 1080 | Native or fixed 1080p render target |
| **Power State** | AC plugged in, High Performance mode | Never benchmark on battery |

### Platform B: macOS Baseline Device

| Attribute | Baseline Requirement | Notes |
|---|---|---|
| **SoC** | Apple M1 | — |
| **Memory** | 16 GB Unified Memory | Shared between macOS, browser, and GPU |
| **Device** | MacBook Pro / Mac mini (M1) | Record exact model & year |
| **OS** | macOS | Record exact OS version & Build |
| **Browser** | Chrome Stable or Edge Stable | Record exact version; no Safari/Firefox |
| **Resolution** | 1920 × 1080 | External 1080p display or fixed logical render resolution |
| **Power State** | AC plugged in, Low Power Mode OFF | MacBooks: record battery % & power adapter state |

---

## 2. GPU Memory Budget Thresholds

Because WebGPU does not provide a universal API to query remaining physical VRAM, `estimatedGpuBytes` tracks **application-allocated GPU Buffers and Textures**. These thresholds are conservative initial project guardrails, not WebGPU API guarantees.

| Platform | Target Budget | Yellow Warning | Red Alert | Rationale |
|---|---:|---:|---:|---|
| **Windows — GTX 1650 Ti (4 GB VRAM)** | **≤ 2.0 GB** | **> 2.0 GB** | **> 2.5 GB** | Reserves VRAM headroom for browser compositor, OS desktop, driver overhead, and swapchains. |
| **macOS — Apple M1 (16 GB Unified)** | **≤ 1.5 GB** | **> 1.5 GB** *(alert > 2.0 GB)* | **> 2.0 GB** | Unified memory is shared with macOS, browser processes, and CPU typed arrays; revise only after real pressure testing. |

> **Recording Rule**: On M1, also record browser process memory (when observable) alongside `estimatedGpuBytes`, and explicitly label the measurement scope for each.

---

## 3. Browser / OS / Hardware Recording Checklist

Complete this checklist for **every** test session and store the corresponding `device-report.json` in the run directory:

- [ ] **Platform & Device Model**: Exact laptop/desktop model (and TGP for GTX 1650 Ti).
- [ ] **OS Version & Build**: e.g., `Windows 11 23H2 (Build 22631.xxxx)` or `macOS 15.x (Build xxxxx)`.
- [ ] **GPU Driver / Metal Version**: NVIDIA driver version on Windows; macOS build on M1.
- [ ] **Browser & Exact Version**: `Chrome <major.minor.build.patch>` or `Edge <major.minor.build.patch>`.
- [ ] **Power & Thermal State**: AC connected, High Performance / Low Power Mode OFF, ambient/thermal notes.
- [ ] **Resolution & Scale**: Confirmed `1920 × 1080` render target, `100%` browser zoom.
- [ ] **GPU Verification**: Confirmed `chrome://gpu` / `edge://gpu` and `adapter.info` match target GPU.
- [ ] **`timestamp-query` Support**: Recorded `true` or `false` (never fake GPU time if `false`).
- [ ] **`device-report.json` Exported**: Saved alongside scenario outputs.

---

## 4. Performance Acceptance Targets (Reference)

| Tier | Scope | Key Targets |
|---|---|---|
| **P0** | Scenario 00 & empty/single-batch baselines | 1080p fixed camera, 0 validation errors, 0 `device.lost`, reproducible results |
| **P1** | Scenario 08 Integrated City (`target` profile: 30k buildings, 100k trees, 10k road segments, 300 vehicles, 150 pedestrians) | `1920 × 1080`, steady-state **≥ 30 FPS**, Frame Time **P95 ≤ 33.3 ms**, CPU Main Thread **P95 ≤ 8 ms**, **≥ 30 min** soak, **0** `device.lost`, **0** validation errors, no unbounded resource growth |
| **P2** | Extreme tier & scaling curves | Identify non-linear inflection points; classify bottleneck (CPU-bound / GPU-bound / bandwidth-bound / memory pressure); produce hardware capacity recommendations |

---

## 5. Results Table Templates

### 5.1 Device & Environment Summary

| Field | Platform A (Windows) | Platform B (macOS) |
|---|---|---|
| **Device Model** | | |
| **CPU** | | |
| **GPU / TGP** | | |
| **System / Unified RAM** | | |
| **OS Version & Build** | | |
| **GPU Driver** | | |
| **Browser & Version** | | |
| **`timestamp-query`** | `true` / `false` | `true` / `false` |
| **Power / Thermal Notes** | | |

### 5.2 Scenario Benchmark Results Template

> Record each platform separately. Only compare across platforms when major browser versions are aligned.

| Scenario | Profile | Seed | FPS Avg | Frame P50 (ms) | Frame P95 (ms) | Frame P99 (ms) | CPU Main P95 (ms) | GPU Frame P95 (ms) | Draw Calls | Triangles | Est. GPU Mem (MB) | Errors (Lost/Val) | Status |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| `00-device-baseline` | `default` | — | | | | | | | | | | `0 / 0` | |
| `01-draw-submit` | `target` | `20261229` | | | | | | | | | | `0 / 0` | |
| `02-building-density` | `target` | `20261229` | | | | | | | | | | `0 / 0` | |
| `03-vegetation-density` | `target` | `20261229` | | | | | | | | | | `0 / 0` | |
| `04-road-network` | `target` | `20261229` | | | | | | | | | | `0 / 0` | |
| `05-vehicle-compute` (CPU) | `target` | `20261229` | | | | | | | | | | `0 / 0` | |
| `05-vehicle-compute` (GPU) | `target` | `20261229` | | | | | | | | | | `0 / 0` | |
| `06-pedestrian-crowd` | `target` | `20261229` | | | | | | | | | | `0 / 0` | |
| `07-chunk-streaming` | `target` | `20261229` | | | | | | | | | | `0 / 0` | |
| `08-integrated-city` | `target` | `20261229` | | | | | | | | | | `0 / 0` | |

### 5.3 30-Minute Soak Test Summary Template (`08-integrated-city`)

| Time Window | FPS Avg | Frame P95 (ms) | CPU Main P95 (ms) | GPU Frame P95 (ms) | Est. GPU Mem (MB) | Upload (MB/s) | Errors | Notes |
|---|---:|---:|---:|---:|---:|---:|---|---|
| `00–05 min` | | | | | | | `0` | |
| `05–10 min` | | | | | | | `0` | |
| `10–15 min` | | | | | | | `0` | |
| `15–20 min` | | | | | | | `0` | |
| `20–25 min` | | | | | | | `0` | |
| `25–30 min` | | | | | | | `0` | |
