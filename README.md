# CityCraft WebGPU Bench

纯 **WebGPU + WGSL** 的一键式城市容量评估与性能瓶颈诊断实验室（无 WebGL 回退、无 React、无 Three.js/Babylon.js）。

A pure **WebGPU + WGSL** one-click city capacity benchmark & bottleneck diagnostic lab (zero WebGL fallback, zero React, zero Three.js/Babylon.js).

## 在线体验 · Live Demo

> **直接访问即可在本地浏览器运行真实 WebGPU 压测（需桌面版 Chrome / Edge）：**  
> **https://hyncm.github.io/citycraft-webgpu-bench/**

所有渲染、WGSL Compute 与指标统计均在**本地浏览器 GPU 上实时执行**，测试数据全部使用固定随机种子在本地程序化生成，**不上传任何设备信息或测试结果**。

---

## 核心特性

- **一键 11 阶段全自动评估**：
  - Stage 0 `Preflight`（WebGPU API / Adapter / Device / `timestamp-query` / 分辨率与 DPR / 页面可见性）
  - Stages 1–9 真实 WebGPU 压测场景（`00-device-baseline` 至 `08-integrated-city`）
  - Stage 10 自适应容量搜索 + 候选规模双轮复验 + 单变量 A/B 瓶颈对照实验
- **3 套城市负载模板（City Workload Archetypes）**：
  - `Compact-Dense`（紧凑高密城区）
  - `Balanced-City`（均衡型中型城市，5km × 5km / 400 Chunks）
  - `Sprawling-LowDensity`（低密度大范围城市）
- **诚实的容量边界与安全余量**：区分 `confirmed` / `at-least` / `not-reached` / `invalid`，并按可配置安全余量（默认 20%）计算 `recommendedRuntimeBudget`。
- **证据化性能瓶颈诊断**：基于实测正反证据链、置信度及单变量对照实验（Draw 合批对照、分辨率缩放对照）；当浏览器不支持 `timestamp-query` 时明确标注 `Unavailable`，绝不伪造 GPU 时间。
- **可暂停、可中止、可导出**：支持运行中随时暂停/恢复（暂停区间不计入统计）或中止并生成部分报告；支持导出 `report.json`（Schema `v1.2.0`）、`scenarios.csv`、离线暗色 `report.html` 与打印 PDF。

---

## 运行环境要求

- **操作系统**：Windows / macOS 桌面环境
- **浏览器**：支持 WebGPU 的桌面版 **Chrome** 或 **Edge**（HTTPS 安全上下文或本地 `localhost`）
- **WebGPU 要求**：必须支持 `navigator.gpu`；若当前浏览器不支持，页面会给出明确阻断提示，不会静默降级至 WebGL。

---

## 本地开发与自动化测试

```bash
# 安装依赖
pnpm install

# 启动开发服务器 (http://127.0.0.1:5173)
pnpm dev

# TypeScript 严格类型检查
pnpm typecheck

# 运行 Vitest 单元测试
pnpm test

# 生产构建
pnpm build

# 运行完整自动化流水线 (typecheck + unit tests + build + Playwright 真实 Chrome WebGPU E2E)
pnpm test:auto
```

---

## 项目结构

```text
citycraft-webgpu-bench/
├── app/                # 6 页实验室 UI（评估总览 / 自动化测试 / 城市容量 / 瓶颈诊断 / 测试报告 / 测试配置）
├── benchmarks/         # v1.2 状态机、城市模板、自适应容量搜索与瓶颈诊断器
├── compute/            # WGSL Compute Kernels（车辆积分、视锥剔除与间接绘制压缩、变换更新）
├── core/               # 原生 WebGPU 上下文、能力采集、资源生命周期登记、Buffer Pool、Pipeline 缓存
├── data/               # 基于 Mulberry32 固定种子的 SoA / 32-byte WGSL 对齐城市数据生成器
├── docs/               # 测试协议、设备矩阵与架构决策模板
├── metrics/            # P50/P95/P99 帧时间统计、异步 Timestamp Query、v1.2 报告导出器
├── renderer/           # 独立 .wgsl 着色器、建筑 PBR / 植被 Cutout / 道路 / 车辆 / 行人 / Chunk 管理器
├── scenarios/          # 00–08 可复现基准压测场景
├── scripts/            # 一键自动化测试与报告生成脚本
├── tests/              # Vitest 单元测试与 Playwright 真实 WebGPU E2E 测试
└── workers/            # CPU SoA 车辆模拟与脏 Chunk 道路几何重建 Web Workers
```

---

## License

[MIT](./LICENSE) © 2026 HYNCM
