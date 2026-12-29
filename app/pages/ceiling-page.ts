import {
  ALL_CEILING_PROBES,
  CEILING_PROBE_META,
  extractHardwareLimitsSummary,
  type CeilingCriterion,
  type CeilingProbeConfig,
  type CeilingProbeId,
  type CeilingProbeResult,
  type CeilingStatus,
  type CeilingStepMeasurement,
  type CityArchetypeId,
} from '../../benchmarks/index.js';
import { triggerBrowserDownload } from '../../metrics/index.js';
import type { QualityTier } from '../../data/schemas/types.js';
import {
  escapeHtml,
  formatBytes,
  formatMs,
  type AppState,
} from '../app-state.js';

export interface CeilingPageCallbacks {
  onStartProbe: () => void;
  onStopProbe: () => void;
  onUpdateConfig: (patch: Partial<CeilingProbeConfig>) => void;
  onSelectChartProbe: (probeId: CeilingProbeId) => void;
  onNotify: (message: string, type?: 'info' | 'success' | 'warn' | 'error') => void;
}

function formatCeilingStatusBadge(status: CeilingStatus | 'pending'): {
  text: string;
  badgeClass: string;
} {
  switch (status) {
    case 'confirmed':
      return { text: 'CAPACITY-FOUND · 实测拐点', badgeClass: 'badge badge-green' };
    case 'unstable':
      return { text: 'UNSTABLE · 复验波动', badgeClass: 'badge badge-yellow' };
    case 'safe-cap-reached':
      return { text: 'SAFE-CAP · 达安全上限', badgeClass: 'badge badge-cyan' };
    case 'error-stopped':
      return { text: 'ERROR-STOPPED · 触及限制', badgeClass: 'badge badge-red' };
    case 'not-reached':
      return { text: 'NOT-REACHED · 最低档未达标', badgeClass: 'badge badge-yellow' };
    case 'aborted':
      return { text: 'ABORTED · 已中止', badgeClass: 'badge badge-yellow' };
    case 'pending':
      return { text: '待探测', badgeClass: 'badge' };
  }
}

function formatMeasuredNumber(probeId: CeilingProbeId, val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '--';
  if (probeId === 'max-city-scale') return `${val.toFixed(2)}×`;
  if (probeId === 'max-gpu-buffer-pool') return `${Math.round(val)} MB`;
  return Math.round(val).toLocaleString('en-US');
}

function formatRawNumber(probeId: CeilingProbeId, val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '--';
  if (probeId === 'max-city-scale') return val.toFixed(2);
  return Math.round(val).toLocaleString('en-US');
}

function buildScalingCurveSvg(
  probeId: CeilingProbeId,
  steps: readonly CeilingStepMeasurement[],
  targetFps: 30 | 60,
  measuredMax: number | null,
): string {
  if (steps.length === 0) {
    return `<div class="empty-note">暂无曲线数据：点击「开始上限探测」或选择已探测卡片查看缩放曲线。</div>`;
  }
  if (probeId === 'max-gpu-buffer-pool') {
    const maxMb = Math.max(128, ...steps.map((s) => s.value));
    const bars = steps
      .map((s, idx) => {
        const w = 640;
        const h = 190;
        const padL = 48;
        const padR = 20;
        const bw = Math.max(12, Math.min(40, (w - padL - padR) / steps.length - 6));
        const x = padL + idx * ((w - padL - padR) / steps.length) + 4;
        const barH = Math.max(4, (s.value / maxMb) * 130);
        const y = h - 30 - barH;
        const fill = s.passed ? '#42d7e8' : '#ff727c';
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${barH.toFixed(1)}" rx="3" fill="${fill}" />
          <text x="${(x + bw / 2).toFixed(1)}" y="${(y - 4).toFixed(1)}" text-anchor="middle" fill="#cfe0f2" font-size="9">${s.value}</text>`;
      })
      .join('');
    return `
      <svg viewBox="0 0 640 190" width="100%" class="ceiling-svg" role="img" aria-label="GPU Buffer Pool Allocation">
        <rect x="0" y="0" width="640" height="190" rx="8" fill="#0b121c" stroke="#243244" />
        <text x="14" y="18" fill="#e6f0fa" font-size="11" font-weight="600">安全可分配 Storage Buffer 累积进度 (MB)</text>
        <line x1="48" y1="160" x2="620" y2="160" stroke="#243244" />
        ${bars}
      </svg>`;
  }

  const w = 640;
  const h = 210;
  const padL = 48;
  const padR = 24;
  const padT = 28;
  const padB = 34;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const budgetMs = 1000 / targetFps;

  const sorted = [...steps]
    .filter((s) => s.frameTimeP95Ms !== null)
    .sort((a, b) => a.value - b.value);
  if (sorted.length === 0) {
    return `<div class="empty-note">暂无渲染曲线数据（当前为非渲染类探测或尚无有效样本）。</div>`;
  }
  const maxMs = Math.max(
    budgetMs * 1.25,
    ...sorted.map((s) => Math.max(s.frameTimeP95Ms ?? 0, s.gpuFrameP95Ms ?? 0)),
  );
  const minVal = sorted[0]!.value;
  const maxVal = Math.max(minVal + 1e-6, sorted[sorted.length - 1]!.value);

  const toX = (v: number) =>
    sorted.length === 1 ? padL + plotW * 0.5 : padL + ((v - minVal) / (maxVal - minVal)) * plotW;
  const toY = (ms: number) => padT + plotH - Math.min(1, Math.max(0, ms / maxMs)) * plotH;

  const framePts = sorted
    .map((s) => `${toX(s.value).toFixed(1)},${toY(s.frameTimeP95Ms ?? 0).toFixed(1)}`)
    .join(' ');
  const gpuSteps = sorted.filter((s) => s.gpuFrameP95Ms !== null);
  const gpuPts = gpuSteps
    .map((s) => `${toX(s.value).toFixed(1)},${toY(s.gpuFrameP95Ms!).toFixed(1)}`)
    .join(' ');

  const budgetY = toY(budgetMs);
  const ceilingX = measuredMax !== null ? toX(measuredMax) : null;

  return `
    <svg viewBox="0 0 ${w} ${h}" width="100%" class="ceiling-svg" role="img" aria-label="Scaling Curve">
      <rect x="0" y="0" width="${w}" height="${h}" rx="8" fill="#0b121c" stroke="#243244" />
      <text x="14" y="18" fill="#e6f0fa" font-size="11" font-weight="600">${escapeHtml(CEILING_PROBE_META[probeId].title)} · 负载 vs 帧时间 (ms)</text>
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="#243244" />
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#243244" />
      <line x1="${padL}" y1="${budgetY.toFixed(1)}" x2="${w - padR}" y2="${budgetY.toFixed(1)}" stroke="#f3c969" stroke-width="1.3" stroke-dasharray="5,4" />
      <text x="${w - padR}" y="${(budgetY - 4).toFixed(1)}" text-anchor="end" fill="#f3c969" font-size="10">Budget ${budgetMs.toFixed(1)} ms (${targetFps} FPS)</text>
      ${
        ceilingX !== null
          ? `<line x1="${ceilingX.toFixed(1)}" y1="${padT}" x2="${ceilingX.toFixed(1)}" y2="${padT + plotH}" stroke="#55d69e" stroke-width="1.3" stroke-dasharray="4,3" />
             <text x="${Math.min(w - padR - 4, ceilingX + 4).toFixed(1)}" y="${padT + 11}" fill="#55d69e" font-size="10">上限 ${formatMeasuredNumber(probeId, measuredMax)}</text>`
          : ''
      }
      ${sorted.length > 1 ? `<polyline fill="none" stroke="#5d9cff" stroke-width="2" points="${framePts}" />` : ''}
      ${gpuSteps.length > 1 ? `<polyline fill="none" stroke="#42d7e8" stroke-width="2" points="${gpuPts}" />` : ''}
      ${sorted
        .map((s) => {
          const cx = toX(s.value).toFixed(1);
          const cy = toY(s.frameTimeP95Ms ?? 0).toFixed(1);
          const dotColor = s.passed ? '#5d9cff' : '#ff727c';
          return `<circle cx="${cx}" cy="${cy}" r="3.5" fill="${dotColor}" />`;
        })
        .join('')}
      ${gpuSteps
        .map((s) => {
          const cx = toX(s.value).toFixed(1);
          const cy = toY(s.gpuFrameP95Ms!).toFixed(1);
          return `<circle cx="${cx}" cy="${cy}" r="3" fill="#42d7e8" />`;
        })
        .join('')}
      <text x="${padL}" y="${h - 10}" fill="#8ea4bf" font-size="10">${escapeHtml(sorted[0]!.displayValue)}</text>
      <text x="${w - padR}" y="${h - 10}" text-anchor="end" fill="#8ea4bf" font-size="10">${escapeHtml(sorted[sorted.length - 1]!.displayValue)}</text>
      <text x="${w - padR}" y="18" text-anchor="end" fill="#8ea4bf" font-size="10">蓝=Frame P95 · 青=GPU P95</text>
    </svg>`;
}

export class CeilingPage {
  private readonly container: HTMLElement;
  private readonly callbacks: CeilingPageCallbacks;
  private canvasSlot: HTMLElement | null = null;
  private lastStructuralKey = '';

  constructor(container: HTMLElement, callbacks: CeilingPageCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  getCanvasSlot(): HTMLElement | null {
    return this.canvasSlot;
  }

  private buildStructuralKey(state: AppState): string {
    const stepCounts = Object.entries(state.ceilingLiveSteps)
      .map(([k, v]) => `${k}:${v?.length ?? 0}`)
      .join(',');
    return [
      state.webgpuAvailable ? '1' : '0',
      state.running ? '1' : '0',
      state.ceilingRunning ? '1' : '0',
      state.ceilingCurrentProbeId ?? '',
      state.ceilingProgressPct,
      state.ceilingLogs.length,
      stepCounts,
      state.ceilingReport?.reportId ?? '',
      state.selectedCeilingChartProbe,
      state.ceilingConfig.targetFps,
      state.ceilingConfig.qualityTier,
      state.ceilingConfig.criterion,
      state.ceilingConfig.maxGpuMemoryCapMb,
      state.ceilingConfig.archetype,
      state.ceilingConfig.probes.join(','),
    ].join('|');
  }

  private updateLiveKpis(state: AppState): void {
    const snap = state.latestSnapshot;
    const setText = (id: string, val: string) => {
      const el = this.container.querySelector(id);
      if (el) el.textContent = val;
    };
    setText(
      '#ceil-kpi-fps',
      snap && snap.frameTimeMs > 0 ? (1000 / snap.frameTimeMs).toFixed(1) : '--',
    );
    setText('#ceil-kpi-frame', snap ? formatMs(snap.frameTimeMs, 1) : '--');
    setText(
      '#ceil-kpi-gpu',
      snap && snap.gpuFrameMs !== null ? formatMs(snap.gpuFrameMs, 2) : '--',
    );
    setText(
      '#ceil-kpi-mem',
      snap ? formatBytes(snap.memory.estimatedGpuBytes) : '--',
    );
  }

  render(state: AppState): void {
    const structuralKey = this.buildStructuralKey(state);
    if (structuralKey === this.lastStructuralKey && this.container.firstElementChild) {
      this.updateLiveKpis(state);
      return;
    }
    this.lastStructuralKey = structuralKey;

    const dev = state.deviceReport;
    const limits = dev ? extractHardwareLimitsSummary(dev) : null;
    const cfg = state.ceilingConfig;
    const report = state.ceilingReport;
    const running = state.ceilingRunning;

    const resultMap = new Map<CeilingProbeId, CeilingProbeResult>();
    if (report) {
      for (const r of report.results) {
        resultMap.set(r.id, r);
      }
    }

    const selectedId = state.selectedCeilingChartProbe;
    const selectedResult = resultMap.get(selectedId) ?? null;
    const activeSteps =
      (running ? state.ceilingLiveSteps[selectedId] : undefined) ??
      selectedResult?.steps ??
      state.ceilingLiveSteps[selectedId] ??
      [];

    const snap = state.latestSnapshot;

    this.container.innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">设备资源上限探测</h1>
          <p class="page-desc">通过指数倍增 + 二分细化搜索，实测本机 WebGPU 各维度稳定承载极限与 80% 安全预算。</p>
        </div>
        <div class="page-actions">
          <button
            type="button"
            class="btn btn-primary"
            data-testid="btn-start-ceiling"
            data-action="start-ceiling"
            ${!state.webgpuAvailable || running || state.running ? 'disabled' : ''}
          >
            ${running ? '探测进行中...' : '▶ 开始上限探测'}
          </button>
          <button
            type="button"
            class="btn btn-danger"
            data-testid="btn-stop-ceiling"
            data-action="stop-ceiling"
            ${running ? '' : 'disabled'}
          >
            ■ 停止
          </button>
          <button
            type="button"
            class="btn btn-ghost"
            data-testid="btn-export-ceiling-json"
            data-action="export-ceiling-json"
            ${report ? '' : 'disabled'}
          >
            ↓ 导出 JSON
          </button>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">硬件声明上限 · WebGPU Adapter/Device Limits</h3>
            <span class="card-subtitle">驱动暴露的硬性资源上限（非性能帧率上限）</span>
          </div>
        </div>
        <div class="grid-5">
          <div class="kpi-card">
            <span class="kpi-label">单 Buffer 上限</span>
            <span class="kpi-value tabular-nums">${limits ? formatBytes(limits.maxBufferSizeBytes) : '--'}</span>
            <span class="kpi-sub">maxBufferSize</span>
          </div>
          <div class="kpi-card">
            <span class="kpi-label">Storage 绑定上限</span>
            <span class="kpi-value tabular-nums">${limits ? formatBytes(limits.maxStorageBufferBindingSizeBytes) : '--'}</span>
            <span class="kpi-sub tabular-nums">理论 32B 实例 ≤ ${limits ? limits.theoreticalMaxInstances32B.toLocaleString('en-US') : '--'}</span>
          </div>
          <div class="kpi-card">
            <span class="kpi-label">最大 2D 纹理</span>
            <span class="kpi-value tabular-nums">${limits ? `${limits.maxTextureDimension2D} px` : '--'}</span>
            <span class="kpi-sub tabular-nums">Layers ≤ ${limits ? limits.maxTextureArrayLayers : '--'}</span>
          </div>
          <div class="kpi-card">
            <span class="kpi-label">Compute Workgroup</span>
            <span class="kpi-value tabular-nums">${limits ? `${limits.maxComputeWorkgroupSizeX} / ${limits.maxComputeInvocationsPerWorkgroup}` : '--'}</span>
            <span class="kpi-sub">SizeX / Invocations</span>
          </div>
          <div class="kpi-card">
            <span class="kpi-label">Timestamp Query</span>
            <span class="kpi-value">${limits ? (limits.timestampQuerySupported ? 'Supported' : 'Unavailable') : '--'}</span>
            <span class="kpi-sub">决定是否可突破 VSync 测 GPU 极限</span>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">探测配置</h3>
            <span class="card-subtitle">建议高刷或 60Hz VSync 设备优先保持「硬件 GPU P95」判据以真实探出显卡拐点</span>
          </div>
        </div>
        <div class="grid-4" style="margin-bottom: 12px;">
          <div class="form-group">
            <label class="form-label" for="ceil-fps">目标帧率门槛</label>
            <select id="ceil-fps" class="form-select" ${running ? 'disabled' : ''}>
              <option value="30" ${cfg.targetFps === 30 ? 'selected' : ''}>30 FPS (≤ 33.3 ms)</option>
              <option value="60" ${cfg.targetFps === 60 ? 'selected' : ''}>60 FPS (≤ 16.7 ms)</option>
            </select>
          </div>
          <div class="form-group">
            <label class="form-label" for="ceil-criterion">拐点判定准则</label>
            <select id="ceil-criterion" class="form-select" ${running ? 'disabled' : ''}>
              <option value="auto-gpu-or-frame" ${cfg.criterion === 'auto-gpu-or-frame' ? 'selected' : ''}>优先硬件 GPU P95（突破 VSync）</option>
              <option value="frame-p95-only" ${cfg.criterion === 'frame-p95-only' ? 'selected' : ''}>仅帧时间 Frame P95</option>
            </select>
          </div>
          <div class="form-group">
            <label class="form-label" for="ceil-mem-cap">安全缓冲池上限</label>
            <select id="ceil-mem-cap" class="form-select" ${running ? 'disabled' : ''}>
              <option value="512" ${cfg.maxGpuMemoryCapMb === 512 ? 'selected' : ''}>512 MB</option>
              <option value="1024" ${cfg.maxGpuMemoryCapMb === 1024 ? 'selected' : ''}>1024 MB (1 GB)</option>
              <option value="2048" ${cfg.maxGpuMemoryCapMb === 2048 ? 'selected' : ''}>2048 MB (2 GB)</option>
            </select>
          </div>
          <div class="form-group">
            <label class="form-label" for="ceil-archetype">综合城市模板</label>
            <select id="ceil-archetype" class="form-select" ${running ? 'disabled' : ''}>
              <option value="compact" ${cfg.archetype === 'compact' ? 'selected' : ''}>Compact-Dense</option>
              <option value="balanced" ${cfg.archetype === 'balanced' ? 'selected' : ''}>Balanced-City</option>
              <option value="sprawl" ${cfg.archetype === 'sprawl' ? 'selected' : ''}>Sprawling-LowDensity</option>
            </select>
          </div>
        </div>
        <div class="toggle-row" style="margin-bottom: 12px;">
          <div>
            <div style="font-weight:600; font-size:13px; display:flex; align-items:center; gap:8px;">
              <span>真实游戏画质档（高面数建筑 LOD0 + 2048² 实时阴影 Pass + 4K 贴图集）</span>
              <span class="badge ${cfg.qualityTier === 'realistic-game' ? 'badge-cyan' : ''}">${cfg.qualityTier === 'realistic-game' ? 'REALISTIC GAME' : 'STANDARD'}</span>
            </div>
            <div style="font-size:11.5px; color:var(--text-muted);">同步作用于最大建筑、最大植被与综合城市场景极限倍率探测，逼近真实游戏引擎顶点、阴影与 4K 贴图负载。</div>
          </div>
          <input id="ceil-realistic-game" data-testid="toggle-ceiling-quality-tier" type="checkbox" ${cfg.qualityTier === 'realistic-game' ? 'checked' : ''} ${running ? 'disabled' : ''} />
        </div>
        <div class="probe-checkbox-grid">
          ${ALL_CEILING_PROBES.map((pid) => {
            const checked = cfg.probes.includes(pid);
            return `
              <label class="probe-check-item">
                <input type="checkbox" data-probe-toggle="${pid}" ${checked ? 'checked' : ''} ${running ? 'disabled' : ''} />
                <span>${escapeHtml(CEILING_PROBE_META[pid].title)}</span>
              </label>`;
          }).join('')}
        </div>
      </div>

      ${
        running || state.ceilingLogs.length > 0
          ? `
        <div class="grid-2">
          <div class="card">
            <div class="card-head">
              <div>
                <h3 class="card-title">探测进度与实时渲染</h3>
                <span class="card-subtitle">${state.ceilingCurrentProbeId ? escapeHtml(CEILING_PROBE_META[state.ceilingCurrentProbeId].title) : (running ? '准备中...' : '探测已结束')} · ${state.ceilingProgressPct}%</span>
              </div>
              <span class="badge ${running ? 'badge-cyan' : 'badge-green'}">${running ? 'PROBING' : 'DONE'}</span>
            </div>
            <div class="progress-track" style="margin-bottom:12px;">
              <div class="progress-fill" style="width:${state.ceilingProgressPct}%;"></div>
            </div>
            <div id="ceiling-canvas-slot" class="viewport-slot" style="min-height:220px;"></div>
            <div class="grid-4" style="margin-top:10px;">
              <div class="kpi-card">
                <span class="kpi-label">实时 FPS</span>
                <span id="ceil-kpi-fps" class="kpi-value tabular-nums">${snap && snap.frameTimeMs > 0 ? (1000 / snap.frameTimeMs).toFixed(1) : '--'}</span>
              </div>
              <div class="kpi-card">
                <span class="kpi-label">Frame</span>
                <span id="ceil-kpi-frame" class="kpi-value tabular-nums">${snap ? formatMs(snap.frameTimeMs, 1) : '--'}</span>
              </div>
              <div class="kpi-card">
                <span class="kpi-label">GPU Frame</span>
                <span id="ceil-kpi-gpu" class="kpi-value tabular-nums">${snap && snap.gpuFrameMs !== null ? formatMs(snap.gpuFrameMs, 2) : '--'}</span>
              </div>
              <div class="kpi-card">
                <span class="kpi-label">Est. GPU</span>
                <span id="ceil-kpi-mem" class="kpi-value tabular-nums">${snap ? formatBytes(snap.memory.estimatedGpuBytes) : '--'}</span>
              </div>
            </div>
          </div>

          <div class="card" style="min-width:0; overflow:hidden;">
            <div class="card-head">
              <h3 class="card-title">探测日志</h3>
              <span class="card-subtitle">${state.ceilingLogs.length} 条</span>
            </div>
            <div id="ceiling-log-box" class="log-box" style="height:310px; max-height:310px;">
              ${state.ceilingLogs
                .slice(-120)
                .map(
                  (l) =>
                    `<div class="log-line log-level-${l.level}"><span class="log-time">[${l.time}]</span> <span>${escapeHtml(l.message)}</span></div>`,
                )
                .join('')}
            </div>
          </div>
        </div>`
          : ''
      }

      <div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">实测资源上限汇总</h3>
            <span class="card-subtitle">点击任意卡片可在下方查看对应的负载缩放曲线与步进明细</span>
          </div>
          ${(report?.config.qualityTier ?? cfg.qualityTier) === 'realistic-game' ? '<span class="badge badge-cyan">真实游戏画质档</span>' : '<span class="badge">标准基准档</span>'}
        </div>
        <div class="grid-3">
          ${ALL_CEILING_PROBES.map((pid) => {
            const meta = CEILING_PROBE_META[pid];
            const res = resultMap.get(pid);
            const liveSteps = state.ceilingLiveSteps[pid];
            const st = formatCeilingStatusBadge(res?.status ?? 'pending');
            const isSelected = selectedId === pid;
            return `
              <button
                type="button"
                class="ceiling-card ${isSelected ? 'selected' : ''}"
                data-select-chart="${pid}"
                data-testid="ceiling-card-${pid}"
              >
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px;">
                  <strong style="font-size:13px;">${escapeHtml(meta.title)}</strong>
                  <span class="${st.badgeClass}">${st.text}</span>
                </div>
                <div class="ceiling-card-value tabular-nums">
                  ${res ? `${formatRawNumber(pid, res.measuredMax)} <small>${escapeHtml(meta.unit)}</small>` : liveSteps?.length ? `探测中 (${liveSteps.length} 步)` : '--'}
                </div>
                <div class="ceiling-card-sub tabular-nums">
                  ${
                    res && res.recommendedSafe !== null
                      ? `80% 安全预算: ${formatRawNumber(pid, res.recommendedSafe)} ${escapeHtml(meta.unit)}`
                      : escapeHtml(meta.description)
                  }
                </div>
                ${
                  res && res.peakGpuP95Ms !== null
                    ? `<div class="ceiling-card-meta tabular-nums">峰值 GPU P95: ${res.peakGpuP95Ms.toFixed(2)} ms · Frame P95: ${res.peakFrameP95Ms?.toFixed(2) ?? '--'} ms</div>`
                    : ''
                }
              </button>`;
          }).join('')}
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">负载缩放曲线与步进明细 · ${escapeHtml(CEILING_PROBE_META[selectedId].title)}</h3>
            <span class="card-subtitle">${selectedResult ? escapeHtml(selectedResult.summary) : '显示当前选中维度的指数倍增与二分细化实测步骤'}</span>
          </div>
        </div>
        <div class="ceiling-chart-wrap" style="margin-bottom:14px;">
          ${buildScalingCurveSvg(
            selectedId,
            activeSteps,
            cfg.targetFps,
            selectedResult?.measuredMax ?? null,
          )}
        </div>
        <div class="table-wrap">
          <table class="lab-table">
            <thead>
              <tr>
                <th>#</th>
                <th>阶段</th>
                <th class="num">测试负载</th>
                <th class="num">FPS Avg</th>
                <th class="num">Frame P95</th>
                <th class="num">CPU P95</th>
                <th class="num">GPU P95</th>
                <th class="num">Est. GPU</th>
                <th>判定</th>
                <th>停止原因</th>
              </tr>
            </thead>
            <tbody class="tabular-nums">
              ${
                activeSteps.length === 0
                  ? '<tr><td colspan="10" style="text-align:center; color:var(--text-muted);">暂无步进数据</td></tr>'
                  : activeSteps
                      .map(
                        (s) => `
                  <tr>
                    <td>${s.stepIndex}</td>
                    <td><span class="badge">${s.phase === 'exponential' ? '指数递增' : s.phase === 'verify' ? '复验轮' : '二分细化'}</span></td>
                    <td class="num">${escapeHtml(s.displayValue)}</td>
                    <td class="num">${s.fpsAvg !== null && s.fpsAvg > 0 ? s.fpsAvg.toFixed(1) : 'N/A'}</td>
                    <td class="num">${s.frameTimeP95Ms !== null && s.frameTimeP95Ms > 0 ? formatMs(s.frameTimeP95Ms) : 'N/A'}</td>
                    <td class="num">${s.cpuMainP95Ms !== null && s.cpuMainP95Ms > 0 ? formatMs(s.cpuMainP95Ms) : 'N/A'}</td>
                    <td class="num">${s.gpuFrameP95Ms !== null ? formatMs(s.gpuFrameP95Ms) : 'N/A'}</td>
                    <td class="num">${formatBytes(s.estimatedGpuBytes)}</td>
                    <td><span class="badge ${s.passed ? 'badge-green' : 'badge-red'}">${s.passed ? 'PASS' : 'FAIL'}</span></td>
                    <td>${s.stopReason ? escapeHtml(s.stopReason) : s.notApplicableReason ? escapeHtml(s.notApplicableReason) : '--'}</td>
                  </tr>`,
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
        <div class="notice" style="margin-top:14px;">
          安全说明：<code>max-gpu-buffer-pool</code> 使用标准 <code>device.pushErrorScope('out-of-memory')</code> 在您设定的安全上限内逐块验证可分配 Storage Buffer 余量，并在结束后立即销毁全部测试 Buffer（仅统计应用内 <code>Tracked GPU Resource Bytes</code>，不等同于系统物理显存总量）。
        </div>
        ${
          report?.environment && report.environment.validation.status !== 'valid'
            ? `<div class="notice" style="margin-top:10px; border-color:rgba(243,201,105,0.4);">
                环境校验 (<code>${escapeHtml(report.environment.validation.status.toUpperCase())}</code>)：${report.environment.validation.issues.map((i) => escapeHtml(i.message)).join('；')}
              </div>`
            : ''
        }
        ${
          report?.anomalies && report.anomalies.length > 0
            ? `<div class="notice" style="margin-top:10px; border-color:rgba(255,114,124,0.4);">
                异常检测 (${report.anomalies.length} 项)：${report.anomalies.map((a) => escapeHtml(a.message)).join('；')}
              </div>`
            : ''
        }
      </div>
    `;

    this.canvasSlot = this.container.querySelector('#ceiling-canvas-slot');
    const logEl = this.container.querySelector<HTMLElement>('#ceiling-log-box');
    if (logEl) {
      logEl.scrollTop = logEl.scrollHeight;
    }
    this.bindEvents(state);
  }

  private bindEvents(state: AppState): void {
    this.container
      .querySelector('[data-action="start-ceiling"]')
      ?.addEventListener('click', () => this.callbacks.onStartProbe());
    this.container
      .querySelector('[data-action="stop-ceiling"]')
      ?.addEventListener('click', () => this.callbacks.onStopProbe());
    this.container
      .querySelector('[data-action="export-ceiling-json"]')
      ?.addEventListener('click', () => {
        if (!state.ceilingReport) return;
        triggerBrowserDownload(
          `citycraft-ceiling-${state.ceilingReport.reportId.slice(0, 8)}.json`,
          JSON.stringify(state.ceilingReport, null, 2),
          'application/json',
        );
        this.callbacks.onNotify('已导出资源上限探测报告 JSON', 'success');
      });

    this.container.querySelector('#ceil-fps')?.addEventListener('change', (e) => {
      const val = Number((e.target as HTMLSelectElement).value) === 60 ? 60 : 30;
      this.callbacks.onUpdateConfig({ targetFps: val });
    });
    this.container.querySelector('#ceil-criterion')?.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value as CeilingCriterion;
      this.callbacks.onUpdateConfig({ criterion: val });
    });
    this.container.querySelector('#ceil-mem-cap')?.addEventListener('change', (e) => {
      const val = Number((e.target as HTMLSelectElement).value) || 1024;
      this.callbacks.onUpdateConfig({ maxGpuMemoryCapMb: val });
    });
    this.container.querySelector('#ceil-archetype')?.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value as CityArchetypeId;
      this.callbacks.onUpdateConfig({ archetype: val });
    });
    this.container
      .querySelector<HTMLInputElement>('#ceil-realistic-game')
      ?.addEventListener('change', (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        const qualityTier: QualityTier = checked ? 'realistic-game' : 'standard';
        this.callbacks.onUpdateConfig({ qualityTier });
      });

    this.container
      .querySelectorAll<HTMLInputElement>('[data-probe-toggle]')
      .forEach((cb) => {
        cb.addEventListener('change', () => {
          const checked = Array.from(
            this.container.querySelectorAll<HTMLInputElement>('[data-probe-toggle]:checked'),
          ).map((el) => el.getAttribute('data-probe-toggle') as CeilingProbeId);
          if (checked.length === 0) {
            cb.checked = true;
            this.callbacks.onNotify('请至少保留一项探测维度', 'warn');
            return;
          }
          this.callbacks.onUpdateConfig({ probes: checked });
        });
      });

    this.container
      .querySelectorAll<HTMLElement>('[data-select-chart]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-select-chart') as CeilingProbeId;
          if (id) this.callbacks.onSelectChartProbe(id);
        });
      });
  }
}
