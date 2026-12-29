import {
  escapeHtml,
  formatBytes,
  formatDuration,
  formatGpuTime,
  formatMs,
  formatNumber,
  formatStageStatusBadge,
  formatStateLabel,
  type AppState,
} from '../app-state.js';

export interface RunnerPageCallbacks {
  onStartAssessment: () => void;
  onPauseAssessment: () => void;
  onResumeAssessment: () => void;
  onStopAssessment: () => void;
  onResetAssessment: () => void;
}

export class RunnerPage {
  private readonly container: HTMLElement;
  private readonly callbacks: RunnerPageCallbacks;
  private mounted = false;
  private lastStagesKey = '';
  private lastLogCount = -1;

  constructor(container: HTMLElement, callbacks: RunnerPageCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  getCanvasSlot(): HTMLElement | null {
    this.ensureMounted();
    return this.container.querySelector('#runner-canvas-slot');
  }

  private ensureMounted(): void {
    if (this.mounted) {
      return;
    }
    this.mounted = true;

    this.container.innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">自动化测试控制台</h1>
          <p class="page-desc">11 阶段全自动基准评估、实时 WebGPU 渲染视口与帧时序遥测。</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-primary" id="btn-run-assessment" data-testid="btn-run-assessment">▶ 开始一键评估</button>
          <button type="button" class="btn btn-warn" id="btn-pause" data-testid="btn-pause" disabled>Ⅱ 暂停</button>
          <button type="button" class="btn btn-danger" id="btn-stop" data-testid="btn-stop" disabled>■ 停止并生成部分报告</button>
          <button type="button" class="btn btn-ghost" id="btn-reset" data-testid="btn-reset">重置</button>
        </div>
      </div>

      <div class="runner-grid">
        <!-- Left Column: Progress + Real-time Metrics -->
        <div style="display:flex; flex-direction:column; gap:18px;">
          <div class="card">
            <div class="card-head">
              <div>
                <h3 class="card-title">执行进度</h3>
                <span class="card-subtitle tabular-nums" id="runner-time-summary">已用时 00:00 · 预计剩余 --</span>
              </div>
              <span id="runner-state-badge" class="status-pill status-idle" data-testid="runner-state-badge">待命 · Ready</span>
            </div>
            <div class="progress-track" style="margin-bottom: 14px;">
              <div id="runner-progress-fill" class="progress-fill" style="width: 0%;"></div>
            </div>
            <div id="runner-stage-list" class="stage-list"></div>
          </div>

          <div class="card">
            <div class="card-head">
              <div>
                <h3 class="card-title">实时性能监控</h3>
                <span class="card-subtitle">UI 节流 ~4Hz 更新，不干扰真实帧渲染</span>
              </div>
              <span class="badge badge-cyan tabular-nums" id="runner-target-badge">Target: 30 FPS (33.3 ms)</span>
            </div>

            <div class="grid-3" style="margin-bottom: 14px;">
              <div class="card-subtle">
                <div class="kpi-label">实时 FPS</div>
                <div class="kpi-value tabular-nums" id="kpi-fps" style="font-size:20px;">--</div>
              </div>
              <div class="card-subtle">
                <div class="kpi-label">Frame Time</div>
                <div class="kpi-value tabular-nums" id="kpi-frametime" style="font-size:20px;">--</div>
              </div>
              <div class="card-subtle">
                <div class="kpi-label">CPU Main</div>
                <div class="kpi-value tabular-nums" id="kpi-cpu" style="font-size:20px;">--</div>
              </div>
              <div class="card-subtle">
                <div class="kpi-label">GPU Time</div>
                <div class="kpi-value tabular-nums" id="kpi-gpu" style="font-size:18px;">Unavailable</div>
              </div>
              <div class="card-subtle">
                <div class="kpi-label">Draw Calls / 三角形</div>
                <div class="kpi-value tabular-nums" id="kpi-draws" style="font-size:17px;">--</div>
              </div>
              <div class="card-subtle">
                <div class="kpi-label">估算 GPU 显存</div>
                <div class="kpi-value tabular-nums" id="kpi-mem" style="font-size:18px;">--</div>
              </div>
            </div>

            <div class="chart-wrap">
              <div style="display:flex; justify-content:space-between; font-size:11.5px; color:var(--text-muted); margin-bottom:6px;">
                <span>Frame Time 实时波形 (ms)</span>
                <span class="tabular-nums" id="chart-target-label">目标预算线: 33.3 ms</span>
              </div>
              <svg id="runner-frametime-svg" class="chart-svg" viewBox="0 0 600 160" preserveAspectRatio="none"></svg>
            </div>
          </div>
        </div>

        <!-- Right Column: Live WebGPU Viewport + Current Scenario + Logs -->
        <div style="display:flex; flex-direction:column; gap:18px;">
          <div class="card">
            <div class="card-head">
              <div>
                <h3 class="card-title">Live WebGPU Viewport</h3>
                <span class="card-subtitle tabular-nums" id="runner-viewport-res">1920×1080</span>
              </div>
              <span class="badge badge-blue" id="runner-viewport-tag">Swapchain Active</span>
            </div>
            <div id="runner-canvas-slot" class="canvas-slot"></div>
          </div>

          <div class="card">
            <div class="card-head">
              <h3 class="card-title">当前测试场景</h3>
              <span class="badge" id="runner-current-stage-badge">等待开始</span>
            </div>
            <div class="kv-list" id="runner-current-scenario-kv">
              <div class="kv-row">
                <span class="kv-key">阶段名称</span>
                <span class="kv-val" id="cur-stage-name">--</span>
              </div>
              <div class="kv-row">
                <span class="kv-key">主城市原型</span>
                <span class="kv-val" id="cur-archetype">--</span>
              </div>
              <div class="kv-row">
                <span class="kv-key">可见实例 / Chunks</span>
                <span class="kv-val tabular-nums" id="cur-instances">--</span>
              </div>
              <div class="kv-row">
                <span class="kv-key">错误计数</span>
                <span class="kv-val tabular-nums" id="cur-errors">0</span>
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-head">
              <h3 class="card-title">运行日志</h3>
              <span class="card-subtitle tabular-nums" id="runner-log-count">0 条</span>
            </div>
            <div id="runner-logs" class="logs-box" data-testid="runner-logs"></div>
          </div>
        </div>
      </div>
    `;

    this.container
      .querySelector('#btn-run-assessment')
      ?.addEventListener('click', () => this.callbacks.onStartAssessment());
    this.container
      .querySelector('#btn-pause')
      ?.addEventListener('click', () => {
        const btn = this.container.querySelector('#btn-pause');
        if (btn?.getAttribute('data-paused') === 'true') {
          this.callbacks.onResumeAssessment();
        } else {
          this.callbacks.onPauseAssessment();
        }
      });
    this.container
      .querySelector('#btn-stop')
      ?.addEventListener('click', () => this.callbacks.onStopAssessment());
    this.container
      .querySelector('#btn-reset')
      ?.addEventListener('click', () => this.callbacks.onResetAssessment());
  }

  render(state: AppState): void {
    this.ensureMounted();

    const stateInfo = formatStateLabel(state.benchmarkState);
    const isRunning =
      state.benchmarkState === 'preflight' ||
      state.benchmarkState === 'initializing' ||
      state.benchmarkState === 'warmup' ||
      state.benchmarkState === 'running' ||
      state.benchmarkState === 'cooldown' ||
      state.benchmarkState === 'aggregating' ||
      state.benchmarkState === 'generating-report';
    const isPaused = state.benchmarkState === 'paused';
    const isActive = isRunning || isPaused;

    const btnRun = this.container.querySelector<HTMLButtonElement>('#btn-run-assessment');
    const btnPause = this.container.querySelector<HTMLButtonElement>('#btn-pause');
    const btnStop = this.container.querySelector<HTMLButtonElement>('#btn-stop');
    const btnReset = this.container.querySelector<HTMLButtonElement>('#btn-reset');

    if (btnRun) {
      btnRun.disabled = !state.webgpuAvailable || isActive;
      btnRun.textContent = isActive ? '评估运行中...' : '▶ 开始一键评估';
    }
    if (btnPause) {
      btnPause.disabled = !isActive;
      btnPause.setAttribute('data-paused', isPaused ? 'true' : 'false');
      btnPause.textContent = isPaused ? '▶ 继续' : 'Ⅱ 暂停';
    }
    if (btnStop) {
      btnStop.disabled = !isActive;
    }
    if (btnReset) {
      btnReset.disabled = isActive;
    }

    const badgeEl = this.container.querySelector('#runner-state-badge');
    if (badgeEl) {
      badgeEl.className = `status-pill ${stateInfo.pillClass}`;
      badgeEl.textContent = stateInfo.text;
    }

    const timeSummary = this.container.querySelector('#runner-time-summary');
    if (timeSummary) {
      const elapsed = formatDuration(state.elapsedMs);
      const rem =
        state.estimatedRemainingMs !== null
          ? formatDuration(state.estimatedRemainingMs)
          : '--';
      timeSummary.textContent = `已用时 ${elapsed} · 预计剩余 ${rem} (${state.progressPct}%)`;
    }

    const progressFill = this.container.querySelector<HTMLElement>('#runner-progress-fill');
    if (progressFill) {
      progressFill.style.width = `${state.progressPct}%`;
    }

    const stagesKey = state.stages
      .map((s) => `${s.index}:${s.status}:${s.fpsAvg ?? ''}:${s.frameTimeP95Ms ?? ''}`)
      .join('|') + `@${state.currentStageIndex}`;
    const stageListEl = this.container.querySelector('#runner-stage-list');
    if (stageListEl && stagesKey !== this.lastStagesKey) {
      this.lastStagesKey = stagesKey;
      stageListEl.innerHTML = state.stages
        .map((stage) => {
          const b = formatStageStatusBadge(stage.status);
          const metric =
            stage.fpsAvg !== null
              ? `${stage.fpsAvg.toFixed(1)} FPS · P95 ${stage.frameTimeP95Ms?.toFixed(1) ?? '--'}ms`
              : stage.status === 'running'
                ? '正在采样...'
                : '待执行';
          return `
            <div class="stage-item ${stage.index === state.currentStageIndex ? 'active' : ''}">
              <div class="stage-item-left">
                <span class="stage-index">#${String(stage.index).padStart(2, '0')}</span>
                <span class="stage-name">${escapeHtml(stage.title)}</span>
              </div>
              <div style="display:flex; align-items:center; gap:8px;">
                <span class="stage-meta tabular-nums">${escapeHtml(metric)}</span>
                <span class="${b.badgeClass}">${b.text}</span>
              </div>
            </div>
          `;
        })
        .join('');
    }

    // Live Metrics (6 KPIs)
    const snap = state.latestSnapshot;
    const fps =
      snap && snap.frameTimeMs > 0 ? (1000 / snap.frameTimeMs).toFixed(1) : '--';
    this.setText('#kpi-fps', fps);
    this.setText('#kpi-frametime', snap ? formatMs(snap.frameTimeMs) : '--');
    this.setText('#kpi-cpu', snap ? formatMs(snap.cpuMainMs) : '--');
    this.setText(
      '#kpi-gpu',
      formatGpuTime(
        snap?.gpuFrameMs ?? null,
        Boolean(state.deviceReport?.timestampQuery),
      ),
    );
    this.setText(
      '#kpi-draws',
      snap
        ? `${formatNumber(snap.counters.drawCalls)} / ${formatNumber(snap.counters.triangles)}`
        : '--',
    );
    this.setText(
      '#kpi-mem',
      snap ? formatBytes(snap.memory.estimatedGpuBytes) : '--',
    );

    const targetMs = 1000 / state.config.targetFps;
    this.setText(
      '#runner-target-badge',
      `Target: ${state.config.targetFps} FPS (${targetMs.toFixed(1)} ms)`,
    );
    this.setText(
      '#chart-target-label',
      `目标预算线: ${targetMs.toFixed(1)} ms`,
    );
    this.renderChart(state.frameTimeHistory, targetMs);

    // Current Scenario Info
    this.setText(
      '#runner-viewport-res',
      `${state.config.resolution[0]}×${state.config.resolution[1]}`,
    );
    const currentStage =
      state.currentStageIndex >= 0
        ? state.stages[state.currentStageIndex]
        : null;
    this.setText(
      '#runner-current-stage-badge',
      currentStage ? `#${String(currentStage.index).padStart(2, '0')}` : '等待开始',
    );
    this.setText('#cur-stage-name', currentStage ? currentStage.title : '--');
    this.setText('#cur-archetype', state.config.primaryArchetype);
    this.setText(
      '#cur-instances',
      snap
        ? `${formatNumber(snap.counters.instancesVisible)} 实例 · ${snap.counters.chunksVisible}/${snap.counters.chunksLoaded} Chunks`
        : '--',
    );
    const totalErrors =
      state.errorCounts.deviceLost +
      state.errorCounts.validationErrors +
      state.errorCounts.shaderErrors +
      state.errorCounts.allocationErrors;
    this.setText('#cur-errors', String(totalErrors));

    // Logs
    this.setText('#runner-log-count', `${state.logs.length} 条`);
    const logsEl = this.container.querySelector('#runner-logs');
    if (logsEl && state.logs.length !== this.lastLogCount) {
      this.lastLogCount = state.logs.length;
      logsEl.innerHTML =
        state.logs.length === 0
          ? '<div style="color:var(--text-muted);">等待启动评估任务...</div>'
          : state.logs
              .map(
                (entry) =>
                  `<div class="log-line log-level-${entry.level}"><span class="log-time">[${escapeHtml(entry.time)}]</span><span>${escapeHtml(entry.message)}</span></div>`,
              )
              .join('');
      logsEl.scrollTop = logsEl.scrollHeight;
    }
  }

  private setText(selector: string, text: string): void {
    const el = this.container.querySelector(selector);
    if (el) {
      el.textContent = text;
    }
  }

  private renderChart(history: number[], targetMs: number): void {
    const svg = this.container.querySelector('#runner-frametime-svg');
    if (!svg) {
      return;
    }
    const w = 600;
    const h = 160;
    const maxVal = Math.max(targetMs * 1.6, ...history, 40);
    const targetY = h - (targetMs / maxVal) * (h - 16) - 8;

    let pathD = '';
    if (history.length > 1) {
      pathD = history
        .map((val, idx) => {
          const x = (idx / Math.max(1, history.length - 1)) * w;
          const y = h - (Math.min(val, maxVal) / maxVal) * (h - 16) - 8;
          return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(' ');
    }

    svg.innerHTML = `
      <line x1="0" y1="${targetY.toFixed(1)}" x2="${w}" y2="${targetY.toFixed(1)}" stroke="#f3c969" stroke-width="1.2" stroke-dasharray="5,4" />
      <text x="6" y="${Math.max(12, targetY - 4).toFixed(1)}" fill="#f3c969" font-size="10" font-family="monospace">${targetMs.toFixed(1)} ms</text>
      ${
        pathD
          ? `<path d="${pathD}" fill="none" stroke="#42d7e8" stroke-width="2" stroke-linejoin="round" />`
          : `<text x="300" y="84" text-anchor="middle" fill="#6c8099" font-size="12">暂无实时帧采样</text>`
      }
    `;
  }
}
