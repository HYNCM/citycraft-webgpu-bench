import {
  escapeHtml,
  formatArchetypeName,
  formatBytes,
  formatCapacityStatusPill,
  formatMs,
  formatNumber,
  type AppState,
} from '../app-state.js';

export interface CapacityPageCallbacks {
  onGoToRunner: () => void;
}

export class CapacityPage {
  private readonly container: HTMLElement;
  private readonly callbacks: CapacityPageCallbacks;

  constructor(container: HTMLElement, callbacks: CapacityPageCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  render(state: AppState): void {
    const report = state.assessmentReport;
    if (!report) {
      this.container.innerHTML = `
        <div class="page-head">
          <div>
            <h1 class="page-title">城市容量评估</h1>
            <p class="page-desc">基于真实硬件自适应容量搜索与两轮复验的城市实体上限。</p>
          </div>
        </div>
        <div class="empty-state">
          <h3>暂无容量评估数据</h3>
          <p>请先运行自动化评估，系统将通过真实 WebGPU 帧时搜索得出稳定的城市规模预算。</p>
          <button type="button" class="btn btn-primary" data-action="go-runner">前往自动化测试</button>
        </div>
      `;
      this.container
        .querySelector('[data-action="go-runner"]')
        ?.addEventListener('click', () => this.callbacks.onGoToRunner());
      return;
    }

    const cap = report.capacityAssessment;
    const statusPill = formatCapacityStatusPill(cap.capacityStatus);
    const t30 = cap.target30Fps;
    const t60 = cap.target60Fps;
    const rec = t30.recommendedRuntimeBudget ?? t30.measuredStable;

    const archetypeRows = Object.entries(cap.byArchetype);

    this.container.innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">城市容量评估</h1>
          <p class="page-desc">主原型: ${escapeHtml(formatArchetypeName(cap.primaryArchetype))} · 安全余量 ${report.config.safetyMarginPct}%</p>
        </div>
      </div>

      <div class="hero-banner">
        <div>
          <div style="display:flex; align-items:center; gap:10px; margin-bottom:6px;">
            <span class="${statusPill.badgeClass}">${statusPill.text}</span>
            <span class="badge badge-blue">目标 ${t30.targetFps} FPS (P95 ≤ ${t30.frameTimeP95BudgetMs.toFixed(1)} ms)</span>
          </div>
          <h2 class="hero-title">${escapeHtml(formatArchetypeName(cap.primaryArchetype))} 推荐运行预算</h2>
          <p class="hero-desc">${escapeHtml(t30.stopReason || '已完成自适应容量搜索与稳定性复验。')}</p>
        </div>
        <div style="text-align:right;">
          <div class="kpi-label">已验证倍率 (Verified Scale)</div>
          <div class="kpi-value tabular-nums" style="color:var(--cyan);">
            ${t30.verifiedScaleFactor !== null ? `${t30.verifiedScaleFactor.toFixed(2)}×` : '--'}
          </div>
          <div class="kpi-sub tabular-nums">最高测试倍率: ${t30.maxTestedScaleFactor !== null ? `${t30.maxTestedScaleFactor.toFixed(2)}×` : '--'}</div>
        </div>
      </div>

      <div class="grid-5">
        <div class="kpi-card">
          <span class="kpi-label">建筑数量</span>
          <span class="kpi-value tabular-nums">${rec ? formatNumber(rec.buildings) : '--'}</span>
          <span class="kpi-sub">Instanced PBR + LOD</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">树木数量</span>
          <span class="kpi-value tabular-nums">${rec ? formatNumber(rec.trees) : '--'}</span>
          <span class="kpi-sub">Vegetation + Cutout</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">道路数量</span>
          <span class="kpi-value tabular-nums">${rec ? formatNumber(rec.roadSegments) : '--'}</span>
          <span class="kpi-sub">Chunk Batched Roads</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">近景车辆</span>
          <span class="kpi-value tabular-nums">${rec ? formatNumber(rec.activeVehicles) : '--'}</span>
          <span class="kpi-sub tabular-nums">远景流 ${rec ? formatNumber(rec.regionalTrafficAgents) : '--'}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">行人数量</span>
          <span class="kpi-value tabular-nums">${rec ? formatNumber(rec.visiblePedestrians) : '--'}</span>
          <span class="kpi-sub tabular-nums">驻留 Chunks ${rec ? rec.residentChunks : '--'}</span>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">容量搜索结果</h3>
            <span class="card-subtitle">各城市原型在目标帧率下的实测稳定容量与推荐运行时预算</span>
          </div>
        </div>
        <div class="table-wrap">
          <table class="lab-table">
            <thead>
              <tr>
                <th>城市原型</th>
                <th>状态</th>
                <th>验证倍率</th>
                <th>建筑</th>
                <th>树木</th>
                <th>道路段</th>
                <th>近景车辆</th>
                <th>行人</th>
                <th>推荐 RenderScale / LOD</th>
              </tr>
            </thead>
            <tbody class="tabular-nums">
              ${
                archetypeRows.length === 0
                  ? '<tr><td colspan="9" style="color:var(--text-muted);">暂无原型容量数据</td></tr>'
                  : archetypeRows
                      .map(([archId, tier]) => {
                        if (!tier) {
                          return '';
                        }
                        const pill = formatCapacityStatusPill(tier.status);
                        const budget = tier.recommendedRuntimeBudget ?? tier.measuredStable;
                        return `
                          <tr>
                            <td>${escapeHtml(archId)}</td>
                            <td><span class="${pill.badgeClass}">${escapeHtml(tier.status.toUpperCase())}</span></td>
                            <td>${tier.verifiedScaleFactor !== null ? `${tier.verifiedScaleFactor.toFixed(2)}×` : '--'}</td>
                            <td>${budget ? formatNumber(budget.buildings) : '--'}</td>
                            <td>${budget ? formatNumber(budget.trees) : '--'}</td>
                            <td>${budget ? formatNumber(budget.roadSegments) : '--'}</td>
                            <td>${budget ? formatNumber(budget.activeVehicles) : '--'}</td>
                            <td>${budget ? formatNumber(budget.visiblePedestrians) : '--'}</td>
                            <td>${budget ? `${budget.renderScale.toFixed(2)} / ${escapeHtml(budget.lodPreset)}` : '--'}</td>
                          </tr>
                        `;
                      })
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">容量搜索轨迹</h3>
            <span class="card-subtitle tabular-nums">共记录 ${cap.searchSteps.length} 步真实测量 (coarse → refine → verify)</span>
          </div>
        </div>
        <div class="table-wrap">
          <table class="lab-table">
            <thead>
              <tr>
                <th>Step</th>
                <th>原型</th>
                <th>阶段</th>
                <th>倍率</th>
                <th>建筑 / 树木 / 车辆</th>
                <th>FPS Avg</th>
                <th>P95 Frame</th>
                <th>CPU P95</th>
                <th>估算显存</th>
                <th>判定</th>
              </tr>
            </thead>
            <tbody class="tabular-nums">
              ${
                cap.searchSteps.length === 0
                  ? '<tr><td colspan="10" style="color:var(--text-muted);">未执行容量搜索步骤</td></tr>'
                  : cap.searchSteps
                      .map(
                        (s) => `
                        <tr>
                          <td>#${s.stepIndex}</td>
                          <td>${escapeHtml(s.archetypeId)}</td>
                          <td><span class="badge">${escapeHtml(s.phase)}</span></td>
                          <td>${s.scaleFactor.toFixed(2)}×</td>
                          <td>${formatNumber(s.counts.buildings)} / ${formatNumber(s.counts.trees)} / ${formatNumber(s.counts.vehicles)}</td>
                          <td>${s.fpsAvg.toFixed(1)}</td>
                          <td>${formatMs(s.frameTimeP95Ms)}</td>
                          <td>${formatMs(s.cpuMainP95Ms)}</td>
                          <td>${formatBytes(s.estimatedGpuBytes)}</td>
                          <td>
                            <span class="badge ${s.passed ? 'badge-green' : 'badge-red'}">${s.passed ? 'PASS' : 'OVER'}</span>
                          </td>
                        </tr>
                      `,
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">不同目标帧率下的建议</h3>
            <span class="card-subtitle">严格区分实测档位与未独立测量档位</span>
          </div>
        </div>
        <div class="grid-3">
          <div class="card-subtle">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
              <strong>30 FPS 档位 (≤ 33.3 ms)</strong>
              <span class="${formatCapacityStatusPill(t30.status).badgeClass}">${escapeHtml(t30.status.toUpperCase())}</span>
            </div>
            <div class="kv-list tabular-nums">
              <div class="kv-row"><span class="kv-key">推荐建筑</span><span class="kv-val">${t30.recommendedRuntimeBudget ? formatNumber(t30.recommendedRuntimeBudget.buildings) : '--'}</span></div>
              <div class="kv-row"><span class="kv-key">推荐树木</span><span class="kv-val">${t30.recommendedRuntimeBudget ? formatNumber(t30.recommendedRuntimeBudget.trees) : '--'}</span></div>
              <div class="kv-row"><span class="kv-key">推荐车辆</span><span class="kv-val">${t30.recommendedRuntimeBudget ? formatNumber(t30.recommendedRuntimeBudget.activeVehicles) : '--'}</span></div>
            </div>
          </div>

          <div class="card-subtle">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
              <strong>45 FPS 档位 (≤ 22.2 ms)</strong>
              <span class="badge badge-yellow">未独立测量</span>
            </div>
            <p style="margin:0; font-size:12.5px; color:var(--text-dim);">
              当前流程未对 45 FPS 档位执行独立容量搜索，不进行线性外推；如需该档位数据请在配置中调整目标帧率后实测。
            </p>
          </div>

          <div class="card-subtle">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
              <strong>60 FPS 档位 (≤ 16.7 ms)</strong>
              ${
                t60
                  ? `<span class="${formatCapacityStatusPill(t60.status).badgeClass}">${escapeHtml(t60.status.toUpperCase())}</span>`
                  : '<span class="badge badge-yellow">未独立测量</span>'
              }
            </div>
            ${
              t60
                ? `<div class="kv-list tabular-nums">
                    <div class="kv-row"><span class="kv-key">推荐建筑</span><span class="kv-val">${t60.recommendedRuntimeBudget ? formatNumber(t60.recommendedRuntimeBudget.buildings) : '--'}</span></div>
                    <div class="kv-row"><span class="kv-key">推荐树木</span><span class="kv-val">${t60.recommendedRuntimeBudget ? formatNumber(t60.recommendedRuntimeBudget.trees) : '--'}</span></div>
                    <div class="kv-row"><span class="kv-key">推荐车辆</span><span class="kv-val">${t60.recommendedRuntimeBudget ? formatNumber(t60.recommendedRuntimeBudget.activeVehicles) : '--'}</span></div>
                  </div>`
                : '<p style="margin:0; font-size:12.5px; color:var(--text-dim);">未开启 60 FPS 独立搜索，标为未独立测量。</p>'
            }
          </div>
        </div>
      </div>
    `;
  }
}
