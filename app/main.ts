import './styles.css';

import {
  AssessmentRunner,
  loadLatestCeilingReport,
  ResourceCeilingProber,
  runPreflight,
  saveLatestCeilingReport,
  type AssessmentConfig,
  type AssessmentReportV1,
  type BenchmarkState,
  type CeilingProbeConfig,
  type ResourceCeilingReport,
} from '../benchmarks/index.js';
import {
  BindGroupCache,
  buildUnavailableDeviceReport,
  GpuBufferPool,
  GpuContext,
  GpuErrorMonitor,
  GpuResourceRegistry,
  PipelineCache,
} from '../core/index.js';
import type { DeviceReport, ErrorCounts } from '../data/schemas/types.js';
import {
  loadLatestAssessmentReport,
  saveLatestAssessmentReport,
} from '../metrics/index.js';
import {
  AppStateStore,
  escapeHtml,
  formatStateLabel,
  type AppState,
  type PageId,
} from './app-state.js';
import { CapacityPage } from './pages/capacity-page.js';
import { CeilingPage } from './pages/ceiling-page.js';
import { DiagnosisPage } from './pages/diagnosis-page.js';
import { GuidePage } from './pages/guide-page.js';
import { OverviewPage } from './pages/overview-page.js';
import { ReportPage } from './pages/report-page.js';
import { RunnerPage } from './pages/runner-page.js';
import { SettingsPage } from './pages/settings-page.js';

export interface CityCraftBenchApi {
  goToPage(page: PageId): void;
  startAssessment(overrides?: Partial<AssessmentConfig>): Promise<AssessmentReportV1>;
  pauseAssessment(): void;
  resumeAssessment(): void;
  stopAssessment(): void;
  resetAssessment(): void;
  startCeilingProbe(overrides?: Partial<CeilingProbeConfig>): Promise<ResourceCeilingReport>;
  stopCeilingProbe(): void;
  getCeilingReport(): ResourceCeilingReport | null;
  getState(): AppState;
  getAssessmentReport(): AssessmentReportV1 | null;
  getDeviceReport(): DeviceReport | null;
  getErrorCounts(): ErrorCounts;
}

declare global {
  interface Window {
    __CITYCRAFT_BENCH__?: CityCraftBenchApi;
  }
}

const PAGE_TITLES: Record<PageId, string> = {
  overview: '评估总览',
  runner: '自动化测试',
  ceiling: '资源上限',
  capacity: '城市容量',
  diagnosis: '瓶颈诊断',
  report: '测试报告',
  settings: '测试配置',
  guide: '使用说明',
};

function requireElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Required DOM element #${id} not found.`);
  }
  return el as T;
}

function isValidAssessmentReport(data: unknown): data is AssessmentReportV1 {
  if (!data || typeof data !== 'object') {
    return false;
  }
  const candidate = data as Partial<AssessmentReportV1>;
  return (
    (candidate.schemaVersion === '1.2.0' || candidate.schemaVersion === '1.3.0') &&
    candidate.isRealMeasurement === true &&
    Array.isArray(candidate.stages)
  );
}

async function bootstrap(): Promise<void> {
  const store = new AppStateStore();

  const sidebarEl = requireElement<HTMLElement>('sidebar');
  const mobileNavToggleEl = requireElement<HTMLButtonElement>('mobile-nav-toggle');
  const topbarTitleEl = requireElement<HTMLElement>('topbar-page-title');
  const topbarPillEl = requireElement<HTMLElement>('topbar-status-pill');
  const topbarStatusTextEl = requireElement<HTMLElement>('topbar-status-text');
  const errorBannerEl = requireElement<HTMLElement>('webgpu-error-banner');

  const sidebarGpuDotEl = requireElement<HTMLElement>('sidebar-gpu-dot');
  const sidebarGpuMetaEl = requireElement<HTMLElement>('sidebar-gpu-meta');
  const sidebarGpuSubEl = requireElement<HTMLElement>('sidebar-gpu-sub');

  const canvasParkingEl = requireElement<HTMLElement>('canvas-parking');
  const canvas = requireElement<HTMLCanvasElement>('bench-canvas');

  const deviceModalEl = requireElement<HTMLElement>('device-modal');
  const deviceModalBodyEl = requireElement<HTMLElement>('device-modal-body');
  const deviceModalCloseEl = requireElement<HTMLButtonElement>('device-modal-close');
  const toastContainerEl = requireElement<HTMLElement>('toast-container');

  const pageContainers: Record<PageId, HTMLElement> = {
    overview: requireElement<HTMLElement>('page-overview'),
    runner: requireElement<HTMLElement>('page-runner'),
    ceiling: requireElement<HTMLElement>('page-ceiling'),
    capacity: requireElement<HTMLElement>('page-capacity'),
    diagnosis: requireElement<HTMLElement>('page-diagnosis'),
    report: requireElement<HTMLElement>('page-report'),
    settings: requireElement<HTMLElement>('page-settings'),
    guide: requireElement<HTMLElement>('page-guide'),
  };

  let gpuContext: GpuContext | null = null;
  let assessmentRunner: AssessmentRunner | null = null;
  let ceilingProber: ResourceCeilingProber | null = null;
  const resources = new GpuResourceRegistry();
  const errors = new GpuErrorMonitor();

  const showToast = (
    message: string,
    type: 'info' | 'success' | 'warn' | 'error' = 'info',
  ): void => {
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    toastContainerEl.appendChild(toast);
    window.setTimeout(() => {
      toast.remove();
    }, 3200);
  };

  const syncCanvasMount = (page: PageId): void => {
    if (page === 'runner') {
      const slot = runnerPage.getCanvasSlot();
      if (slot && canvas.parentElement !== slot) {
        slot.appendChild(canvas);
      }
    } else if (page === 'ceiling') {
      const slot = ceilingPage.getCanvasSlot();
      if (slot && canvas.parentElement !== slot) {
        slot.appendChild(canvas);
      } else if (!slot && canvas.parentElement !== canvasParkingEl) {
        canvasParkingEl.appendChild(canvas);
      }
    } else if (canvas.parentElement !== canvasParkingEl) {
      canvasParkingEl.appendChild(canvas);
    }
  };

  const goToPage = (page: PageId): void => {
    store.setPage(page);
    sidebarEl.classList.remove('open');
  };

  const runPreflightCheck = (): void => {
    const cfg = store.getState().config;
    const preflight = runPreflight(gpuContext, cfg.resolution);
    store.setPreflight(preflight);
  };

  const startAssessment = async (
    overrides?: Partial<AssessmentConfig>,
  ): Promise<AssessmentReportV1> => {
    if (!assessmentRunner || !gpuContext) {
      const msg = 'WebGPU 不可用，无法执行真实基准评估。';
      showToast(msg, 'error');
      throw new Error(msg);
    }

    const current = assessmentRunner.getState();
    if (
      current !== 'idle' &&
      current !== 'completed' &&
      current !== 'cancelled' &&
      current !== 'failed' &&
      current !== 'blocked'
    ) {
      throw new Error(`Assessment is already running in state "${current}".`);
    }

    if (overrides) {
      store.updateConfig(overrides);
    }
    const config = store.getState().config;

    // Resize swapchain before starting if needed
    gpuContext.resize(config.resolution[0], config.resolution[1]);
    store.resetRunState();
    goToPage('runner');
    store.addLog('info', `启动 11 阶段自动化评估 (${config.mode} · ${config.primaryArchetype} · ${config.resolution[0]}x${config.resolution[1]} · ${config.qualityTier})`);

    let lastMetricsUiMs = 0;

    try {
      const report = await assessmentRunner.start(config, {
        onStateChange: (nextState: BenchmarkState) => {
          store.setBenchmarkState(nextState);
        },
        onStageStart: (stage, index, total) => {
          store.setProgress(
            Math.round((index / Math.max(1, total)) * 100),
            index,
            store.getState().elapsedMs,
            null,
          );
          store.addLog('info', `开始阶段 [${index + 1}/${total}]: ${stage.title}`);
        },
        onStageComplete: (record, index, total) => {
          store.updateStage(record);
          const lvl =
            record.status === 'failed'
              ? 'error'
              : record.status === 'warn'
                ? 'warn'
                : 'info';
          const fpsText =
            record.fpsAvg !== null ? `${record.fpsAvg.toFixed(1)} FPS` : record.status;
          store.addLog(lvl, `完成阶段 [${index + 1}/${total}] ${record.title}: ${fpsText}`);
        },
        onMetrics: (snapshot) => {
          const now = performance.now();
          if (now - lastMetricsUiMs >= 250) {
            lastMetricsUiMs = now;
            store.recordMetrics(snapshot);
          }
        },
        onLog: (msg, level = 'INFO') => {
          const mapped =
            level === 'ERROR' ? 'error' : level === 'WARN' ? 'warn' : 'info';
          store.addLog(mapped, msg);
        },
      });

      store.setErrorCounts(errors.getCounts(), [...errors.getRecentErrors()]);
      store.setAssessmentReport(report);
      saveLatestAssessmentReport(report);
      showToast(`评估完成: ${report.verdict.toUpperCase()}`, 'success');
      return report;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      store.addLog('error', `评估异常终止: ${message}`);
      showToast(`评估失败: ${message}`, 'error');
      throw err;
    }
  };

  const pauseAssessment = (): void => {
    assessmentRunner?.pause();
    store.addLog('warn', '用户暂停了评估');
  };

  const resumeAssessment = (): void => {
    assessmentRunner?.resume();
    store.addLog('info', '恢复评估执行');
  };

  const stopAssessment = (): void => {
    assessmentRunner?.stop();
    store.addLog('warn', '正在停止评估并生成部分报告...');
  };

  const resetAssessment = (): void => {
    store.resetRunState();
    runPreflightCheck();
    showToast('已重置当前评估状态', 'info');
  };

  const startCeilingProbe = async (
    overrides?: Partial<CeilingProbeConfig>,
  ): Promise<ResourceCeilingReport> => {
    if (!ceilingProber || !gpuContext) {
      const msg = 'WebGPU 不可用，无法执行资源上限探测。';
      showToast(msg, 'error');
      throw new Error(msg);
    }
    if (ceilingProber.isRunning()) {
      throw new Error('ResourceCeilingProber is already running.');
    }
    if (overrides) {
      store.setCeilingConfig(overrides);
    }
    const cfg = store.getState().ceilingConfig;
    gpuContext.resize(cfg.resolution[0], cfg.resolution[1]);
    store.resetCeilingRunState();
    goToPage('ceiling');
    store.addCeilingLog(
      'info',
      `启动资源上限探测 (${cfg.probes.length} 项 · 目标 ${cfg.targetFps} FPS · ${cfg.criterion} · ${cfg.qualityTier})`,
    );

    let lastMetricsUiMs = 0;
    try {
      const report = await ceilingProber.start(cfg, {
        onProbeStart: (probeId, index, total) => {
          store.setCeilingRunning(
            true,
            probeId,
            Math.round((index / Math.max(1, total)) * 100),
          );
        },
        onStepComplete: (probeId, step) => {
          store.recordCeilingStep(probeId, step);
          const tag = step.passed ? 'PASS' : 'FAIL';
          store.addCeilingLog(
            step.passed ? 'info' : 'warn',
            `${probeId} [${step.phase}] ${step.displayValue}: ${tag}${step.stopReason ? ` (${step.stopReason})` : ''}`,
          );
        },
        onProbeComplete: (res, index, total) => {
          store.setCeilingRunning(
            true,
            res.id,
            Math.round(((index + 1) / Math.max(1, total)) * 100),
          );
        },
        onMetrics: (snap) => {
          const now = performance.now();
          if (now - lastMetricsUiMs >= 250) {
            lastMetricsUiMs = now;
            store.recordMetrics(snap);
          }
        },
        onLog: (msg, level = 'INFO') => {
          store.addCeilingLog(
            level === 'ERROR' ? 'error' : level === 'WARN' ? 'warn' : 'info',
            msg,
          );
        },
      });

      store.setErrorCounts(errors.getCounts(), [...errors.getRecentErrors()]);
      store.setCeilingReport(report);
      saveLatestCeilingReport(report);
      showToast(
        report.status === 'completed' ? '资源上限探测完成' : '资源上限探测已中止',
        report.status === 'completed' ? 'success' : 'warn',
      );
      return report;
    } finally {
      store.setCeilingRunning(false, null, 100);
    }
  };

  const stopCeilingProbe = (): void => {
    ceilingProber?.stop();
    store.addCeilingLog('warn', '正在中止资源上限探测并释放临时资源...');
  };

  // Instantiate 6 pages
  const overviewPage = new OverviewPage(pageContainers.overview, {
    onStartAssessment: () => {
      void startAssessment().catch(() => {});
    },
    onGoToPage: (page) => goToPage(page),
    onOpenDeviceModal: () => store.setDeviceModalOpen(true),
    onRerunPreflight: () => {
      runPreflightCheck();
      showToast('已重新执行 Preflight 检查', 'info');
    },
  });

  const runnerPage = new RunnerPage(pageContainers.runner, {
    onStartAssessment: () => {
      void startAssessment().catch(() => {});
    },
    onPauseAssessment: () => pauseAssessment(),
    onResumeAssessment: () => resumeAssessment(),
    onStopAssessment: () => stopAssessment(),
    onResetAssessment: () => resetAssessment(),
  });

  const ceilingPage = new CeilingPage(pageContainers.ceiling, {
    onStartProbe: () => {
      void startCeilingProbe().catch(() => {});
    },
    onStopProbe: () => stopCeilingProbe(),
    onUpdateConfig: (patch) => store.setCeilingConfig(patch),
    onSelectChartProbe: (probeId) => store.setSelectedCeilingChartProbe(probeId),
    onNotify: (msg, type) => showToast(msg, type),
  });

  const capacityPage = new CapacityPage(pageContainers.capacity, {
    onGoToRunner: () => goToPage('runner'),
  });

  const diagnosisPage = new DiagnosisPage(pageContainers.diagnosis, {
    onGoToRunner: () => goToPage('runner'),
  });

  const reportPage = new ReportPage(pageContainers.report, {
    onGoToRunner: () => goToPage('runner'),
    onNotify: (msg, type) => showToast(msg, type),
  });

  const settingsPage = new SettingsPage(pageContainers.settings, {
    onSelectMode: (mode) => store.setModePreset(mode),
    onSaveConfig: (patch) => {
      store.updateConfig(patch);
      if (patch.resolution && gpuContext) {
        const isIdle =
          !assessmentRunner ||
          assessmentRunner.getState() === 'idle' ||
          assessmentRunner.getState() === 'completed' ||
          assessmentRunner.getState() === 'cancelled' ||
          assessmentRunner.getState() === 'failed';
        if (isIdle) {
          gpuContext.resize(patch.resolution[0], patch.resolution[1]);
        }
      }
      runPreflightCheck();
    },
    onNotify: (msg, type) => showToast(msg, type),
  });

  const guidePage = new GuidePage(pageContainers.guide, {
    onGoToPage: (page) => goToPage(page),
  });

  const renderDeviceModal = (state: AppState): void => {
    deviceModalEl.classList.toggle('hidden', !state.deviceModalOpen);
    if (!state.deviceModalOpen) {
      return;
    }
    const dev = state.deviceReport;
    if (!dev) {
      deviceModalBodyEl.innerHTML = '<p>暂无设备信息。</p>';
      return;
    }
    const limitEntries = Object.entries(dev.limits);
    deviceModalBodyEl.innerHTML = `
      <div style="margin-bottom:16px;">
        <div class="form-label" style="margin-bottom:8px;">已启用 Features (${dev.features.length})</div>
        <div style="display:flex; flex-wrap:wrap; gap:6px;">
          ${
            dev.features.length === 0
              ? '<span class="badge">无额外扩展特性</span>'
              : dev.features.map((f) => `<span class="badge badge-cyan mono">${escapeHtml(f)}</span>`).join('')
          }
        </div>
      </div>
      <div>
        <div class="form-label" style="margin-bottom:8px;">WebGPU Limits (${limitEntries.length})</div>
        <div class="table-wrap">
          <table class="lab-table">
            <thead>
              <tr><th>Limit</th><th>Value</th></tr>
            </thead>
            <tbody class="mono tabular-nums">
              ${limitEntries
                .map(
                  ([k, v]) =>
                    `<tr><td>${escapeHtml(k)}</td><td>${v.toLocaleString('en-US')}</td></tr>`,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  };

  const renderChrome = (state: AppState): void => {
    // Sidebar nav active state
    document.querySelectorAll<HTMLElement>('.nav-item[data-page]').forEach((btn) => {
      const p = btn.getAttribute('data-page') as PageId;
      btn.classList.toggle('active', p === state.activePage);
    });

    // Page visibility
    (Object.keys(pageContainers) as PageId[]).forEach((pid) => {
      pageContainers[pid].classList.toggle('hidden', pid !== state.activePage);
    });

    // Topbar
    topbarTitleEl.textContent = PAGE_TITLES[state.activePage];
    const stateInfo = formatStateLabel(state.benchmarkState);
    topbarPillEl.className = `status-pill ${stateInfo.pillClass}`;
    topbarStatusTextEl.textContent = stateInfo.text;

    // Sidebar bottom WebGPU box
    const totalErrors =
      state.errorCounts.deviceLost +
      state.errorCounts.validationErrors +
      state.errorCounts.shaderErrors +
      state.errorCounts.allocationErrors;

    if (state.webgpuAvailable && state.deviceReport) {
      sidebarGpuDotEl.className = 'status-indicator ok';
      sidebarGpuMetaEl.textContent =
        state.deviceReport.adapterInfo.description ||
        state.deviceReport.adapterInfo.device ||
        state.deviceReport.adapterInfo.vendor ||
        'WebGPU Device Ready';
      sidebarGpuSubEl.textContent = `Errors: ${totalErrors} · TS: ${state.deviceReport.timestampQuery ? 'On' : 'Unavailable'}`;
      errorBannerEl.classList.add('hidden');
      errorBannerEl.textContent = '';
    } else {
      sidebarGpuDotEl.className = 'status-indicator err';
      sidebarGpuMetaEl.textContent = 'WebGPU Unavailable';
      sidebarGpuSubEl.textContent = `Errors: ${totalErrors} · Blocked`;
      errorBannerEl.classList.remove('hidden');
      errorBannerEl.textContent =
        state.webgpuError ?? 'WebGPU 不可用：请使用支持 WebGPU 的浏览器或硬件环境。';
    }
  };

  const renderActivePage = (state: AppState): void => {
    switch (state.activePage) {
      case 'overview':
        overviewPage.render(state);
        break;
      case 'runner':
        runnerPage.render(state);
        break;
      case 'ceiling':
        ceilingPage.render(state);
        break;
      case 'capacity':
        capacityPage.render(state);
        break;
      case 'diagnosis':
        diagnosisPage.render(state);
        break;
      case 'report':
        reportPage.render(state);
        break;
      case 'settings':
        settingsPage.render(state);
        break;
      case 'guide':
        guidePage.render(state);
        break;
    }
    syncCanvasMount(state.activePage);
  };

  let lastRenderedPage: PageId | null = null;

  store.subscribe((state) => {
    renderChrome(state);
    renderDeviceModal(state);
    renderActivePage(state);
    if (lastRenderedPage !== state.activePage) {
      lastRenderedPage = state.activePage;
      document.getElementById('page-scroll')?.scrollTo({ top: 0 });
    }
  });

  // Nav click bindings
  document.querySelectorAll<HTMLElement>('.nav-item[data-page]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const page = btn.getAttribute('data-page') as PageId;
      if (page) {
        goToPage(page);
      }
    });
  });

  mobileNavToggleEl.addEventListener('click', () => {
    sidebarEl.classList.toggle('open');
  });

  document.getElementById('topbar-guide-btn')?.addEventListener('click', () => {
    goToPage('guide');
  });

  deviceModalCloseEl.addEventListener('click', () => {
    store.setDeviceModalOpen(false);
  });

  deviceModalEl.addEventListener('click', (e) => {
    if (e.target === deviceModalEl) {
      store.setDeviceModalOpen(false);
    }
  });

  // Expose Playwright / Automation API
  window.__CITYCRAFT_BENCH__ = {
    goToPage,
    startAssessment,
    pauseAssessment,
    resumeAssessment,
    stopAssessment,
    resetAssessment,
    startCeilingProbe,
    stopCeilingProbe,
    getCeilingReport: () => store.getState().ceilingReport,
    getState: () => store.getState(),
    getAssessmentReport: () => store.getState().assessmentReport,
    getDeviceReport: () => store.getState().deviceReport,
    getErrorCounts: () => store.getState().errorCounts,
  };

  // Initial render
  renderChrome(store.getState());
  renderActivePage(store.getState());

  // Auto-load latest assessment report from localStorage or ?loadLatest=1 local file
  const cached = loadLatestAssessmentReport();
  if (cached) {
    store.setAssessmentReport(cached);
  } else if (new URLSearchParams(window.location.search).has('loadLatest')) {
    void fetch(`${import.meta.env.BASE_URL}latest-assessment-report.json`, {
      cache: 'no-store',
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: unknown) => {
        if (isValidAssessmentReport(data)) {
          store.setAssessmentReport(data);
        }
      })
      .catch(() => {
        // Silent fallback when no local report file exists
      });
  }

  const cachedCeiling = loadLatestCeilingReport();
  if (cachedCeiling) {
    store.setCeilingReport(cachedCeiling);
  }

  // Strict WebGPU Initialization (ZERO fallback)
  try {
    gpuContext = await GpuContext.create({
      canvas,
      powerPreference: 'high-performance',
      registry: resources,
      label: 'citycraft-webgpu-bench',
    });

    errors.attach(gpuContext.device);

    const bufferPool = new GpuBufferPool(gpuContext.device, resources);
    const pipelines = new PipelineCache(errors);
    const bindGroups = new BindGroupCache();

    const runnerDeps = {
      gpu: gpuContext,
      resources,
      bufferPool,
      pipelines,
      bindGroups,
      errors,
    };
    assessmentRunner = new AssessmentRunner(runnerDeps);
    ceilingProber = new ResourceCeilingProber(runnerDeps);

    const cfg = store.getState().config;
    gpuContext.resize(cfg.resolution[0], cfg.resolution[1]);
    store.setDeviceReport(gpuContext.deviceReport, true, null);
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'WebGPU initialization failed in this environment.';
    const unavailable = buildUnavailableDeviceReport(message);
    store.setDeviceReport(unavailable, false, message);
  }

  runPreflightCheck();
}

void bootstrap();
