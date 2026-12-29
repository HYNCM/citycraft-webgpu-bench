import { buildEnvironmentReport } from '../../core/index.js';
import {
  escapeHtml,
  formatArchetypeName,
  formatBottleneckName,
  formatNumber,
  formatQualityTierLabel,
  formatStageStatusBadge,
  formatStateLabel,
  type AppState,
} from '../app-state.js';

export interface OverviewPageCallbacks {
  onStartAssessment: () => void;
  onGoToPage: (page: 'runner' | 'ceiling' | 'capacity' | 'diagnosis' | 'report' | 'settings') => void;
  onOpenDeviceModal: () => void;
  onRerunPreflight: () => void;
}

export class OverviewPage {
  private readonly container: HTMLElement;
  private readonly callbacks: OverviewPageCallbacks;

  constructor(container: HTMLElement, callbacks: OverviewPageCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  render(state: AppState): void {
    const stateInfo = formatStateLabel(state.benchmarkState);
    const report = state.assessmentReport;
    const rec = report?.capacityAssessment.target30Fps.recommendedRuntimeBudget ?? null;
    const primaryBottleneck = report
      ? formatBottleneckName(report.diagnostics.primaryBottleneck)
      : '待运行评估';

    const completedStages = state.stages.filter(
      (s) => s.status === 'passed' || s.status === 'warn',
    ).length;

    const adapterName =
      state.deviceReport?.adapterInfo.description ||
      state.deviceReport?.adapterInfo.device ||
      state.deviceReport?.adapterInfo.architecture ||
      (state.webgpuAvailable ? 'WebGPU Adapter Ready' : 'WebGPU Unavailable');

    const timestampQueryText = state.deviceReport?.timestampQuery
      ? '支持 (timestamp-query)'
      : 'Unavailable (不伪造 GPU 时间)';

    const envReport = state.deviceReport
      ? buildEnvironmentReport(state.deviceReport)
      : null;
    const envBadgeClass =
      envReport?.validation.status === 'valid'
        ? 'badge-green'
        : envReport?.validation.status === 'warning'
          ? 'badge-yellow'
          : 'badge-red';

    const isRunning =
      state.benchmarkState === 'preflight' ||
      state.benchmarkState === 'initializing' ||
      state.benchmarkState === 'warmup' ||
      state.benchmarkState === 'running' ||
      state.benchmarkState === 'cooldown' ||
      state.benchmarkState === 'paused' ||
      state.benchmarkState === 'stopping' ||
      state.benchmarkState === 'aggregating' ||
      state.benchmarkState === 'generating-report';

    const recSummary = rec
      ? `${formatNumber(rec.buildings)} 建筑 / ${formatNumber(rec.trees)} 树木`
      : '尚未评估';

    const recSub = rec
      ? `道路 ${formatNumber(rec.roadSegments)} · 车辆 ${formatNumber(rec.activeVehicles)} · 行人 ${formatNumber(rec.visiblePedestrians)}`
      : `原型: ${formatArchetypeName(state.config.primaryArchetype)}`;

    const preflightChecks = state.preflight?.checks ?? [];

    this.container.innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">评估总览</h1>
          <p class="page-desc">WebGPU 城市渲染与计算容量自动化实验室 — 真实硬件实测，零模拟数据。</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-ghost" data-action="go-ceiling">探测资源上限</button>
          <button type="button" class="btn btn-ghost" data-action="go-settings">调整测试配置</button>
          <button
            type="button"
            class="btn btn-primary"
            data-testid="btn-start-assessment"
            data-action="start-assessment"
            ${!state.webgpuAvailable || isRunning ? 'disabled' : ''}
          >
            ${isRunning ? '评估运行中...' : '▶ 开始一键评估'}
          </button>
        </div>
      </div>

      ${
        !state.webgpuAvailable
          ? `<div class="card" style="border-color: rgba(255,114,124,0.45); background: var(--red-dim);">
              <div class="card-head">
                <h3 class="card-title" style="color: var(--red);">WebGPU 环境不可用</h3>
                <span class="badge badge-red">BLOCKED</span>
              </div>
              <p style="margin:0; color:#ffd7db;">${escapeHtml(state.webgpuError ?? '当前浏览器或显卡环境不支持 WebGPU，无法执行真实基准测试。')}</p>
            </div>`
          : ''
      }

      <div class="grid-4">
        <div class="kpi-card">
          <span class="kpi-label">当前评估状态</span>
          <span class="kpi-value">${escapeHtml(stateInfo.text.split(' · ')[0])}</span>
          <span class="kpi-sub">${report ? `最近报告: ${escapeHtml(report.verdict.toUpperCase())} (${escapeHtml(report.finishedAt.slice(0, 19).replace('T', ' '))})` : '尚未生成本次会话报告'}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">目标帧率</span>
          <span class="kpi-value tabular-nums">${state.config.targetFps} FPS</span>
          <span class="kpi-sub tabular-nums">P95 帧时预算 ${(1000 / state.config.targetFps).toFixed(1)} ms · 安全余量 ${state.config.safetyMarginPct}%</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">推荐城市规模</span>
          <span class="kpi-value tabular-nums" style="font-size:19px;">${escapeHtml(recSummary)}</span>
          <span class="kpi-sub tabular-nums">${escapeHtml(recSub)}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">主要性能瓶颈</span>
          <span class="kpi-value" style="font-size:17px;">${escapeHtml(primaryBottleneck)}</span>
          <span class="kpi-sub">${report ? `置信度: ${escapeHtml(report.diagnostics.confidence.toUpperCase())}` : '运行 11 阶段评估后自动归因'}</span>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <div>
              <h3 class="card-title">设备与运行环境</h3>
              <span class="card-subtitle">真实 WebGPU Adapter 与浏览器上下文信息</span>
            </div>
            <button type="button" class="btn btn-sm" data-action="open-device-modal">查看 Limits / Features</button>
          </div>
          <div class="kv-list">
            <div class="kv-row">
              <span class="kv-key">GPU / Adapter</span>
              <span class="kv-val mono">${escapeHtml(adapterName)}</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">平台与浏览器</span>
              <span class="kv-val">${escapeHtml(state.deviceReport?.platform ?? '--')} / ${escapeHtml(state.deviceReport?.browser ?? '--')} ${escapeHtml(state.deviceReport?.browserVersion ?? '')}</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">Timestamp Query</span>
              <span class="kv-val">${escapeHtml(timestampQueryText)}</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">设备错误计数</span>
              <span class="kv-val tabular-nums">
                Lost ${state.errorCounts.deviceLost} · Validation ${state.errorCounts.validationErrors} · Shader ${state.errorCounts.shaderErrors}
              </span>
            </div>
            ${
              envReport
                ? `<div class="kv-row">
                    <span class="kv-key">环境一致性校验</span>
                    <span class="kv-val"><span class="badge ${envBadgeClass}">${envReport.validation.status.toUpperCase()}</span>${
                      envReport.platform.osVersionSource === 'userAgent-frozen'
                        ? ' <span style="font-size:11.5px; color:var(--text-muted);">macOS UA 版本冻结 (10.15.7 已置 null)</span>'
                        : ''
                    }</span>
                  </div>`
                : ''
            }
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <div>
              <h3 class="card-title">测试配置摘要</h3>
              <span class="card-subtitle">当前评估参数与城市原型预设</span>
            </div>
            <button type="button" class="btn btn-sm" data-action="go-settings">修改配置</button>
          </div>
          <div class="kv-list">
            <div class="kv-row">
              <span class="kv-key">主城市原型</span>
              <span class="kv-val">${escapeHtml(formatArchetypeName(state.config.primaryArchetype))}</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">测试模式 / 分辨率</span>
              <span class="kv-val tabular-nums">${escapeHtml(state.config.mode.toUpperCase())} · ${state.config.resolution[0]}×${state.config.resolution[1]}</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">画质档位</span>
              <span class="kv-val">${state.config.qualityTier === 'realistic-game' ? `<span class="badge badge-cyan">${escapeHtml(formatQualityTierLabel(state.config.qualityTier))}</span>` : escapeHtml(formatQualityTierLabel(state.config.qualityTier))}</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">预热 / 采样 / 重复</span>
              <span class="kv-val tabular-nums">${state.config.warmupSeconds}s / ${state.config.sampleSeconds}s × ${state.config.repeatCount}</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">固定 Seed</span>
              <span class="kv-val mono tabular-nums">${state.config.seed}</span>
            </div>
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <div>
              <h3 class="card-title">自动化评估流程</h3>
              <span class="card-subtitle tabular-nums">已完成 ${completedStages} / ${state.stages.length} 阶段</span>
            </div>
            <button type="button" class="btn btn-sm" data-action="go-runner">打开测试控制台</button>
          </div>
          <div class="progress-track" style="margin-bottom: 12px;">
            <div class="progress-fill" style="width: ${state.progressPct}%;"></div>
          </div>
          <div class="stage-list">
            ${state.stages
              .map((stage) => {
                const badge = formatStageStatusBadge(stage.status);
                const metricText =
                  stage.fpsAvg !== null
                    ? `${stage.fpsAvg.toFixed(1)} FPS · P95 ${stage.frameTimeP95Ms?.toFixed(1) ?? '--'}ms`
                    : stage.status === 'running'
                      ? '运行中...'
                      : '待执行';
                return `
                  <div class="stage-item ${stage.index === state.currentStageIndex ? 'active' : ''}">
                    <div class="stage-item-left">
                      <span class="stage-index">#${String(stage.index).padStart(2, '0')}</span>
                      <span class="stage-name">${escapeHtml(stage.title)}</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:8px;">
                      <span class="stage-meta tabular-nums">${escapeHtml(metricText)}</span>
                      <span class="${badge.badgeClass}">${badge.text}</span>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <div>
              <h3 class="card-title">测试前检查 (Preflight)</h3>
              <span class="card-subtitle">${state.preflight ? `状态: ${state.preflight.status.toUpperCase()}` : '正在等待检查...'}</span>
            </div>
            <button type="button" class="btn btn-sm" data-action="rerun-preflight" ${isRunning ? 'disabled' : ''}>重新检查</button>
          </div>
          <div class="stage-list">
            ${
              preflightChecks.length === 0
                ? '<div class="card-subtle">尚未执行 Preflight 检查。</div>'
                : preflightChecks
                    .map((item) => {
                      const cls =
                        item.status === 'pass'
                          ? 'badge-green'
                          : item.status === 'warn'
                            ? 'badge-yellow'
                            : 'badge-red';
                      return `
                        <div class="stage-item">
                          <div class="stage-item-left">
                            <span class="stage-name">${escapeHtml(item.label)}</span>
                          </div>
                          <div style="display:flex; align-items:center; gap:8px;">
                            <span class="stage-meta">${escapeHtml(item.detail)}</span>
                            <span class="badge ${cls}">${item.status.toUpperCase()}</span>
                          </div>
                        </div>
                      `;
                    })
                    .join('')
            }
          </div>
        </div>
      </div>
    `;

    this.container
      .querySelector('[data-action="start-assessment"]')
      ?.addEventListener('click', () => this.callbacks.onStartAssessment());
    this.container
      .querySelectorAll('[data-action="go-ceiling"]')
      .forEach((el) =>
        el.addEventListener('click', () => this.callbacks.onGoToPage('ceiling')),
      );
    this.container
      .querySelectorAll('[data-action="go-settings"]')
      .forEach((el) =>
        el.addEventListener('click', () => this.callbacks.onGoToPage('settings')),
      );
    this.container
      .querySelector('[data-action="go-runner"]')
      ?.addEventListener('click', () => this.callbacks.onGoToPage('runner'));
    this.container
      .querySelector('[data-action="open-device-modal"]')
      ?.addEventListener('click', () => this.callbacks.onOpenDeviceModal());
    this.container
      .querySelector('[data-action="rerun-preflight"]')
      ?.addEventListener('click', () => this.callbacks.onRerunPreflight());
  }
}
