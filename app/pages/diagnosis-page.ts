import {
  escapeHtml,
  formatBottleneckName,
  formatMs,
  type AppState,
} from '../app-state.js';
import type { BottleneckExperiment } from '../../benchmarks/assessment-types.js';

export interface DiagnosisPageCallbacks {
  onGoToRunner: () => void;
}

export class DiagnosisPage {
  private readonly container: HTMLElement;
  private readonly callbacks: DiagnosisPageCallbacks;

  constructor(container: HTMLElement, callbacks: DiagnosisPageCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  render(state: AppState): void {
    const report = state.assessmentReport;
    if (!report) {
      this.container.innerHTML = `
        <div class="page-head">
          <div>
            <h1 class="page-title">性能瓶颈诊断</h1>
            <p class="page-desc">基于多场景指标与单变量对照实验的证据链归因分析。</p>
          </div>
        </div>
        <div class="empty-state">
          <h3>暂无诊断报告</h3>
          <p>请先运行自动化评估，系统将自动执行单变量对照实验并生成瓶颈证据链。</p>
          <button type="button" class="btn btn-primary" data-action="go-runner">前往自动化测试</button>
        </div>
      `;
      this.container
        .querySelector('[data-action="go-runner"]')
        ?.addEventListener('click', () => this.callbacks.onGoToRunner());
      return;
    }

    const diag = report.diagnostics;
    const expMap = new Map<string, BottleneckExperiment>();
    for (const exp of diag.experiments) {
      expMap.set(exp.id, exp);
    }

    const timestampAvailable = report.deviceReport.timestampQuery;
    const allRecommendations = Array.from(
      new Set(diag.items.flatMap((item) => item.recommendations)),
    );

    this.container.innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">性能瓶颈诊断</h1>
          <p class="page-desc">主瓶颈判定与单变量对照实验验证结果（绝不无依据猜测）。</p>
        </div>
      </div>

      ${
        !timestampAvailable
          ? `<div class="card" style="border-color: rgba(243,201,105,0.45); background: var(--yellow-dim);">
              <div class="card-head" style="margin-bottom:6px;">
                <h3 class="card-title" style="color:var(--yellow);">Timestamp Query 不可用诚实声明</h3>
                <span class="badge badge-yellow">GPU Timing: Unavailable</span>
              </div>
              <p style="margin:0; font-size:13px; color:#fce8b2;">
                当前浏览器或设备未启用 <code>timestamp-query</code> 特性，GPU Pass 耗时字段统一标记为 <code>Unavailable</code>，本页归因仅依据真实 Frame Time、CPU Main 耗时、Counter 统计与单变量对照实验。
              </p>
            </div>`
          : ''
      }

      <div class="grid-4">
        <div class="kpi-card">
          <span class="kpi-label">主要性能瓶颈</span>
          <span class="kpi-value" style="font-size:17px;">${escapeHtml(formatBottleneckName(diag.primaryBottleneck))}</span>
          <span class="kpi-sub">Primary Bottleneck</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">归因置信度</span>
          <span class="kpi-value">${escapeHtml(diag.confidence.toUpperCase())}</span>
          <span class="kpi-sub">${timestampAvailable ? '含 GPU Timestamp 证据' : '无 GPU Timestamp，基于 CPU/对照实验'}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">识别瓶颈项</span>
          <span class="kpi-value tabular-nums">${diag.items.length}</span>
          <span class="kpi-sub">附正反证据链</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">对照实验数</span>
          <span class="kpi-value tabular-nums">${diag.experiments.length}</span>
          <span class="kpi-sub">单变量 A/B 实测</span>
        </div>
      </div>

      <div style="display:flex; flex-direction:column; gap:16px;">
        ${
          diag.items.length === 0
            ? '<div class="card">未检测到显著性能瓶颈。</div>'
            : diag.items
                .map((item) => {
                  const sevCls =
                    item.severity === 'primary'
                      ? 'badge-red'
                      : item.severity === 'secondary'
                        ? 'badge-yellow'
                        : 'badge-blue';
                  const linkedExps = item.experimentIds
                    .map((id) => expMap.get(id))
                    .filter((e): e is BottleneckExperiment => Boolean(e));

                  return `
                    <div class="card">
                      <div class="card-head">
                        <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                          <span class="badge ${sevCls}">${escapeHtml(item.severity.toUpperCase())}</span>
                          <h3 class="card-title">${escapeHtml(formatBottleneckName(item.category))}</h3>
                        </div>
                        <span class="badge badge-cyan">置信度: ${escapeHtml(item.confidence.toUpperCase())}</span>
                      </div>
                      <p style="margin:0 0 14px; color:var(--text-dim);">${escapeHtml(item.summary)}</p>

                      <div class="grid-2">
                        <div class="card-subtle">
                          <div class="form-label" style="margin-bottom:8px; color:var(--green);">支持证据 (Evidence)</div>
                          ${
                            item.evidence.length === 0
                              ? '<div style="color:var(--text-muted);">无</div>'
                              : `<ul style="margin:0; padding-left:18px; color:var(--text-dim);">${item.evidence.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>`
                          }
                        </div>
                        <div class="card-subtle">
                          <div class="form-label" style="margin-bottom:8px; color:var(--yellow);">反证 / 限制 (Counter Evidence)</div>
                          ${
                            item.counterEvidence.length === 0
                              ? '<div style="color:var(--text-muted);">暂无反证</div>'
                              : `<ul style="margin:0; padding-left:18px; color:var(--text-dim);">${item.counterEvidence.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>`
                          }
                        </div>
                      </div>

                      ${
                        linkedExps.length > 0
                          ? `
                            <div style="margin-top:14px;">
                              <div class="form-label" style="margin-bottom:8px;">关联单变量对照实验</div>
                              <div class="table-wrap">
                                <table class="lab-table">
                                  <thead>
                                    <tr>
                                      <th>实验名称</th>
                                      <th>变量调整</th>
                                      <th>基线 P95</th>
                                      <th>实验 P95</th>
                                      <th>变化幅度</th>
                                      <th>结论</th>
                                    </tr>
                                  </thead>
                                  <tbody class="tabular-nums">
                                    ${linkedExps
                                      .map(
                                        (exp) => `
                                        <tr>
                                          <td>${escapeHtml(exp.name)}</td>
                                          <td>${escapeHtml(exp.variableChanged)}: ${escapeHtml(exp.baselineValue)} → ${escapeHtml(exp.experimentValue)}</td>
                                          <td>${formatMs(exp.baselineFrameTimeP95Ms)}</td>
                                          <td>${formatMs(exp.experimentFrameTimeP95Ms)}</td>
                                          <td>${exp.deltaFrameTimeP95Pct >= 0 ? '+' : ''}${exp.deltaFrameTimeP95Pct.toFixed(1)}%</td>
                                          <td><span class="badge ${exp.supportsHypothesis ? 'badge-green' : 'badge-yellow'}">${exp.supportsHypothesis ? '支持假设' : '未显著改善'}</span></td>
                                        </tr>
                                      `,
                                      )
                                      .join('')}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          `
                          : ''
                      }
                    </div>
                  `;
                })
                .join('')
        }
      </div>

      <div class="card">
        <div class="card-head">
          <h3 class="card-title">优化优先级建议</h3>
          <span class="card-subtitle">基于已验证瓶颈的工程优化路径</span>
        </div>
        ${
          allRecommendations.length === 0
            ? '<div style="color:var(--text-muted);">暂无额外优化建议。</div>'
            : `<ol style="margin:0; padding-left:20px; display:flex; flex-direction:column; gap:6px; color:var(--text-dim);">
                ${allRecommendations.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}
              </ol>`
        }
      </div>
    `;
  }
}
