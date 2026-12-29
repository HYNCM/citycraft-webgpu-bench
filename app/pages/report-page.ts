import {
  escapeHtml,
  formatBytes,
  formatDuration,
  formatGpuTime,
  formatMs,
  formatNumber,
  formatQualityTierLabel,
  formatStageStatusBadge,
  formatVerdictBadge,
  type AppState,
} from '../app-state.js';
import {
  buildAssessmentHtmlReport,
  buildAssessmentScenariosCsv,
  buildFrameSamplesCsv,
  buildGpuPassSamplesCsv,
  serializeAssessmentReportJson,
  triggerBrowserDownload,
} from '../../metrics/index.js';

export interface ReportPageCallbacks {
  onGoToRunner: () => void;
  onNotify: (message: string, type?: 'info' | 'success' | 'warn' | 'error') => void;
}

export class ReportPage {
  private readonly container: HTMLElement;
  private readonly callbacks: ReportPageCallbacks;

  constructor(container: HTMLElement, callbacks: ReportPageCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  render(state: AppState): void {
    const report = state.assessmentReport;
    if (!report) {
      this.container.innerHTML = `
        <div class="page-head">
          <div>
            <h1 class="page-title">测试报告与导出</h1>
            <p class="page-desc">结构化实测报告、11 阶段场景记录与离线 HTML/JSON/CSV 导出。</p>
          </div>
        </div>
        <div class="empty-state">
          <h3>暂无可导出的评估报告</h3>
          <p>请先运行一次自动化评估，或停止当前评估以生成部分报告。</p>
          <button type="button" class="btn btn-primary" data-action="go-runner">前往自动化测试</button>
        </div>
      `;
      this.container
        .querySelector('[data-action="go-runner"]')
        ?.addEventListener('click', () => this.callbacks.onGoToRunner());
      return;
    }

    const verdictInfo = formatVerdictBadge(report.verdict);
    const sum = report.summary;
    const integrity = report.integrity;
    const totalErrors =
      sum.deviceLostCount +
      sum.validationErrorCount +
      sum.shaderErrorCount +
      sum.allocationErrorCount;

    this.container.innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">测试报告与导出</h1>
          <p class="page-desc">Report ID: <span class="mono">${escapeHtml(report.reportId)}</span> · Schema v${escapeHtml(report.schemaVersion)}</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn" data-testid="btn-export-json" data-action="export-json">↓ report.json</button>
          <button type="button" class="btn" data-testid="btn-export-csv" data-action="export-csv">↓ scenarios.csv</button>
          <button type="button" class="btn" data-testid="btn-export-frames-csv" data-action="export-frames-csv">↓ frame-samples.csv</button>
          <button type="button" class="btn" data-testid="btn-export-gpu-csv" data-action="export-gpu-csv">↓ gpu-pass-samples.csv</button>
          <button type="button" class="btn btn-primary" data-testid="btn-export-html" data-action="export-html">↓ report.html</button>
          <button type="button" class="btn btn-ghost" data-testid="btn-print" data-action="print">打印 / 导出 PDF</button>
        </div>
      </div>

      <div class="hero-banner">
        <div>
          <div style="display:flex; align-items:center; gap:10px; margin-bottom:6px;">
            <span class="${verdictInfo.badgeClass}" data-testid="report-verdict-badge">${verdictInfo.text}</span>
            <span class="badge badge-blue">isRealMeasurement: ${String(report.isRealMeasurement)}</span>
            <span class="badge">${escapeHtml(report.testProfile.toUpperCase())}</span>
            <span class="badge ${report.config.qualityTier === 'realistic-game' ? 'badge-cyan' : ''}">${escapeHtml(formatQualityTierLabel(report.config.qualityTier))}</span>
          </div>
          <h2 class="hero-title">CityCraft WebGPU 城市容量评估报告</h2>
          <p class="hero-desc">
            运行设备: ${escapeHtml(report.deviceReport.adapterInfo.description || report.deviceReport.adapterInfo.device || 'WebGPU Adapter')} ·
            分辨率 ${report.config.resolution[0]}×${report.config.resolution[1]} ·
            耗时 ${formatDuration(report.durationMs)}
          </p>
        </div>
        <div style="text-align:right;">
          <div class="kpi-label">完成阶段</div>
          <div class="kpi-value tabular-nums">${sum.completedStageCount} / ${sum.totalStageCount}</div>
          <div class="kpi-sub">数据完整性: ${escapeHtml(integrity.dataCompleteness.toUpperCase())}</div>
        </div>
      </div>

      <div class="grid-4">
        <div class="kpi-card">
          <span class="kpi-label">综合 FPS (P50)</span>
          <span class="kpi-value tabular-nums">${sum.overallFpsP50 !== null ? sum.overallFpsP50.toFixed(1) : '--'}</span>
          <span class="kpi-sub">实测中位帧率</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">综合 Frame Time P95 / P99</span>
          <span class="kpi-value tabular-nums" style="font-size:19px;">${formatMs(sum.overallFrameTimeP95Ms)} / ${formatMs(sum.overallFrameTimeP99Ms)}</span>
          <span class="kpi-sub">尾延迟分布</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">估算显存峰值</span>
          <span class="kpi-value tabular-nums">${formatBytes(sum.estimatedGpuResourceBytesPeak)}</span>
          <span class="kpi-sub">GPU Buffer + Texture</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">WebGPU 错误总数</span>
          <span class="kpi-value tabular-nums" style="color:${totalErrors > 0 ? 'var(--red)' : 'var(--green)'};">${totalErrors}</span>
          <span class="kpi-sub tabular-nums">Lost ${sum.deviceLostCount} · Val ${sum.validationErrorCount} · Shader ${sum.shaderErrorCount}</span>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">场景执行记录 (11 阶段)</h3>
            <span class="card-subtitle">各阶段真实采样帧率、P50/P95/P99 帧时、CPU/GPU 耗时与错误统计</span>
          </div>
        </div>
        <div class="table-wrap">
          <table class="lab-table" data-testid="report-scenarios-table">
            <thead>
              <tr>
                <th>#</th>
                <th>阶段名称</th>
                <th>状态</th>
                <th>耗时</th>
                <th>FPS Avg</th>
                <th>P50</th>
                <th>P95</th>
                <th>P99</th>
                <th>CPU P95</th>
                <th>GPU P95</th>
                <th>Draw Calls</th>
                <th>Triangles</th>
                <th>估算显存</th>
              </tr>
            </thead>
            <tbody class="tabular-nums">
              ${report.stages
                .map((s) => {
                  const b = formatStageStatusBadge(s.status);
                  return `
                    <tr>
                      <td>${s.index}</td>
                      <td>${escapeHtml(s.title)}</td>
                      <td><span class="${b.badgeClass}">${b.text}</span></td>
                      <td>${(s.durationMs / 1000).toFixed(1)}s</td>
                      <td>${s.fpsAvg !== null ? s.fpsAvg.toFixed(1) : '--'}</td>
                      <td>${formatMs(s.frameTimeP50Ms)}</td>
                      <td>${formatMs(s.frameTimeP95Ms)}</td>
                      <td>${formatMs(s.frameTimeP99Ms)}</td>
                      <td>${formatMs(s.cpuMainP95Ms)}</td>
                      <td>${formatGpuTime(s.gpuFrameP95Ms, s.gpuTimingAvailable)}</td>
                      <td>${formatNumber(s.drawCalls)}</td>
                      <td>${formatNumber(s.triangles)}</td>
                      <td>${formatBytes(s.estimatedGpuBytes)}</td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h3 class="card-title">报告完整性与元数据</h3>
          <span class="badge">${escapeHtml(report.status.toUpperCase())}</span>
        </div>
        <div class="grid-2">
          <div class="kv-list">
            <div class="kv-row"><span class="kv-key">开始时间</span><span class="kv-val mono">${escapeHtml(report.startedAt)}</span></div>
            <div class="kv-row"><span class="kv-key">结束时间</span><span class="kv-val mono">${escapeHtml(report.finishedAt)}</span></div>
            <div class="kv-row"><span class="kv-key">可见性中断</span><span class="kv-val">${integrity.visibilityInterrupted ? `是 (${integrity.visibilityInterruptionCount} 次)` : '否'}</span></div>
            <div class="kv-row"><span class="kv-key">后台节流帧数</span><span class="kv-val tabular-nums">${integrity.throttledFrameCount}</span></div>
          </div>
          <div class="kv-list">
            <div class="kv-row"><span class="kv-key">暂停次数 / 时长</span><span class="kv-val tabular-nums">${integrity.pauseCount} 次 / ${formatDuration(integrity.pausedDurationMs)}</span></div>
            <div class="kv-row"><span class="kv-key">Seed</span><span class="kv-val mono tabular-nums">${report.config.seed}</span></div>
            <div class="kv-row"><span class="kv-key">硬件备注</span><span class="kv-val">${escapeHtml(report.config.userProvidedHardwareNotes || '无')}</span></div>
            <div class="kv-row"><span class="kv-key">环境校验</span><span class="kv-val">${report.environment ? escapeHtml(`${report.environment.validation.status.toUpperCase()} (${report.environment.validation.issues.length} 项提示)`) : '--'}</span></div>
            <div class="kv-row"><span class="kv-key">异常检测</span><span class="kv-val tabular-nums">${report.anomalies ? `${report.anomalies.length} 项` : '0 项'}</span></div>
            <div class="kv-row"><span class="kv-key">完整性说明</span><span class="kv-val">${escapeHtml(integrity.notes.join('；') || '完整采集，无异常中断')}</span></div>
          </div>
        </div>
      </div>
    `;

    this.container
      .querySelector('[data-action="export-json"]')
      ?.addEventListener('click', () => {
        const json = serializeAssessmentReportJson(report);
        triggerBrowserDownload(
          `citycraft-assessment-${report.reportId}.json`,
          json,
          'application/json;charset=utf-8',
        );
        this.callbacks.onNotify('已导出 report.json', 'success');
      });

    this.container
      .querySelector('[data-action="export-csv"]')
      ?.addEventListener('click', () => {
        const csv = buildAssessmentScenariosCsv(report);
        triggerBrowserDownload(
          `citycraft-scenarios-${report.reportId}.csv`,
          csv,
          'text/csv;charset=utf-8',
        );
        this.callbacks.onNotify('已导出 scenarios.csv', 'success');
      });

    this.container
      .querySelector('[data-action="export-frames-csv"]')
      ?.addEventListener('click', () => {
        const csv = buildFrameSamplesCsv(report);
        triggerBrowserDownload(
          `citycraft-frame-samples-${report.reportId}.csv`,
          csv,
          'text/csv;charset=utf-8',
        );
        this.callbacks.onNotify('已导出 frame-samples.csv', 'success');
      });

    this.container
      .querySelector('[data-action="export-gpu-csv"]')
      ?.addEventListener('click', () => {
        const csv = buildGpuPassSamplesCsv(report);
        triggerBrowserDownload(
          `citycraft-gpu-pass-samples-${report.reportId}.csv`,
          csv,
          'text/csv;charset=utf-8',
        );
        this.callbacks.onNotify('已导出 gpu-pass-samples.csv', 'success');
      });

    this.container
      .querySelector('[data-action="export-html"]')
      ?.addEventListener('click', () => {
        const html = buildAssessmentHtmlReport(report);
        triggerBrowserDownload(
          `citycraft-report-${report.reportId}.html`,
          html,
          'text/html;charset=utf-8',
        );
        this.callbacks.onNotify('已导出离线 report.html', 'success');
      });

    this.container
      .querySelector('[data-action="print"]')
      ?.addEventListener('click', () => {
        window.print();
      });
  }
}
