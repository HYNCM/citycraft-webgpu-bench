# CityCraft WebGPU Bench

纯 **WebGPU + WGSL** 的城市容量评估、资源上限探测与性能瓶颈诊断实验室（无 WebGL 回退、无 React、无 Three.js/Babylon.js）。

A pure **WebGPU + WGSL** city capacity benchmark, resource ceiling prober, and bottleneck diagnostic lab (zero WebGL fallback, zero React, zero Three.js/Babylon.js).

## 在线体验 · Live Demo

> **直接访问即可在本地浏览器运行真实 WebGPU 压测（需桌面版 Chrome / Edge）：**  
> **https://hyncm.github.io/citycraft-webgpu-bench/**

所有渲染、WGSL Compute 与指标统计均在**本地浏览器 GPU 上实时执行**，测试数据全部使用固定随机种子在本地程序化生成，**不上传任何设备信息或测试结果**。

---

## 快速使用说明（3 步上手）

1. **检查运行环境**
   - 使用桌面版 **Chrome / Edge（113+）** 打开页面。
   - 确认页面左下角「WebGPU 运行状态」显示绿灯（可见当前 GPU 与 `TS: On`）。
   - 笔记本建议**插电**并关闭省电模式；测试期间请**保持浏览器窗口在前台**，勿最小化或切换标签页。
2. **选择测试模式**（也可点击页面右上角 **`? 使用说明`** 随时查看内置指南）
   - **自动化测试（11 阶段一键评估）**：适合全面评估设备能否承载目标城市规模，并输出瓶颈归因与 A/B 对照实验。
   - **资源上限（6 维极限探测）**：适合快速摸清当前设备在 6 个独立维度的硬上限、性能拐点与 **80% 安全预算**。
3. **查看结论与导出报告**
   - 在「城市容量」「瓶颈诊断」「测试报告」或「资源上限」页面查看实测曲线与分 Pass GPU 耗时。
   - 一键导出 `report.json`（Schema `v1.3.0`）、离线暗色 `report.html`、`scenarios.csv` 及原始逐帧/Pass 采样 CSV。

---

## 两大测试模式与配置说明

### 1. 自动化测试（11 阶段一键评估）
- **Stage 0 `Preflight`**：检查 WebGPU API / Adapter / Device / `timestamp-query` / 分辨率与 DPR / 页面可见性。
- **Stages 1–9 独立微基准**：覆盖 Draw Submit、建筑 PBR 密度、Alpha-Cutout 植被密度、道路重建、WGSL Compute 车辆、CPU Worker、综合城市等真实 WebGPU 场景（`00-device-baseline` 至 `08-integrated-city`）。
- **Stage 10 自适应容量搜索与瓶颈对照**：搜索目标帧率下的最大稳定城市规模，执行多轮候选复验，并运行单变量 A/B 对照实验定位主要瓶颈。

### 2. 资源上限探测（6 维极限搜索）
通过 **指数倍增 → 二分细化 → 3 轮候选复验**，实测以下 6 个维度的性能拐点与 80% 安全预算：
- `max-buildings`：最大建筑实例上限（栋）
- `max-trees`：最大植被实例上限（株）
- `max-draw-calls`：最大 Draw Call 提交上限（Draws）
- `max-compute-agents`：最大 GPU Compute 车辆代理上限（辆）
- `max-city-scale`：综合城市场景极限倍率（`×`）
- `max-gpu-buffer-pool`：安全可分配 GPU Buffer 上限（MB，受 `out-of-memory` ErrorScope 保护并在结束后立即释放）

### 3. 关键配置项
- **画质档位**：
  - `标准基准档 (standard)`：轻量几何体与标准贴图，适合横向对比底层提交与剔除吞吐。
  - `真实游戏画质档 (realistic-game)`：启用高面数建筑/植被 LOD0、2048² `depth32float` 实时阴影 Pass（3×3 PCF）与 4K（13 级 Mipmap）PBR 贴图集。
- **目标帧率与 VSync 容差**：
  - 硬件 **`GPU P95` 严格判定**：`60 FPS ≤ 16.7 ms`、`30 FPS ≤ 33.3 ms`。
  - **`Frame P95` VSync 容差**：`60 FPS ≤ 17.5 ms`、`30 FPS ≤ 34.3 ms`，避免 60Hz/120Hz 刷新周期与计时精度量化导致提前截断。
- **拐点判定准则**：推荐保持 **优先硬件 GPU P95**，以利用 `timestamp-query` 在 VSync 屏幕上测出显卡真实算力极限。
- **3 套城市模板**：`Compact-Dense`（紧凑高密）、`Balanced-City`（均衡中型）、`Sprawling-LowDensity`（低密广域）。

---

## 注意事项与常见问题

- **为什么不能切后台或最小化？** 浏览器在页面不可见时会降低 `requestAnimationFrame` 频率，导致采样无效并触发异常告警。
- **为什么 macOS 报告显示 `10.15.7`？** 这是 Chrome 的 User-Agent Reduction 冻结策略（`OS_UA_VERSION_FROZEN`），不影响 Apple Metal-3 实测精度。
- **显存数字 `Est. GPU / Tracked GPU Bytes` 是物理显存吗？** 不是，它仅统计当前 WebGPU 上下文内已追踪的 Buffer/Texture 占用，不等同于系统物理显存总量。
- **WebGPU 不可用怎么办？** 请使用桌面版 Chrome / Edge（113+）并开启硬件加速，在 HTTPS 或 `localhost` 下访问；本工具坚持纯 WebGPU，不回退到 WebGL。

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
├── app/                # 实验室 UI（总览 / 自动化测试 / 资源上限 / 城市容量 / 瓶颈诊断 / 测试报告 / 测试配置 / 使用说明）
├── benchmarks/         # 状态机、城市模板、资源上限探测器、自适应容量搜索与瓶颈诊断器
├── compute/            # WGSL Compute Kernels（车辆积分、视锥剔除与间接绘制压缩、变换更新）
├── core/               # 原生 WebGPU 上下文、环境采样、资源生命周期登记、Buffer Pool、Pipeline 缓存
├── data/               # 基于 Mulberry32 固定种子的 SoA / 32-byte WGSL 对齐城市数据生成器
├── docs/               # 测试协议、设备矩阵与架构决策模板
├── metrics/            # P50/P95/P99 帧时间统计、异步 Timestamp Query、v1.3 报告导出与异常检测
├── renderer/           # 独立 .wgsl 着色器、阴影系统、建筑 PBR / 植被 / 道路 / 车辆 / 行人渲染器
├── scenarios/          # 00–08 可复现基准压测场景
├── scripts/            # 一键自动化测试与报告生成脚本
├── tests/              # Vitest 单元测试与 Playwright 真实 WebGPU E2E 测试
└── workers/            # CPU SoA 车辆模拟与脏 Chunk 道路几何重建 Web Workers
```

---

## License

[MIT](./LICENSE) © 2026 HYNCM
