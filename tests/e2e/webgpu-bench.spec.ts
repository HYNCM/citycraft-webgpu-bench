import { expect, test, type Download, type Page } from '@playwright/test';
import type {
  AssessmentConfig,
  AssessmentReportV1,
  BenchmarkState,
  PreflightResult,
} from '../../benchmarks/assessment-types.js';
import type { DeviceReport, ErrorCounts } from '../../data/schemas/types.js';

const SCREENSHOT_DIR = 'docs/results/latest/screenshots';

interface CityCraftBenchWindowApi {
  goToPage: (
    page: 'overview' | 'runner' | 'capacity' | 'diagnosis' | 'report' | 'settings',
  ) => void;
  startAssessment: (
    overrides?: Partial<AssessmentConfig>,
  ) => Promise<AssessmentReportV1>;
  pauseAssessment: () => void;
  resumeAssessment: () => void;
  stopAssessment: () => void;
  resetAssessment: () => void;
  getState: () => {
    activePage: string;
    benchmarkState: BenchmarkState;
    webgpuAvailable: boolean;
    webgpuError: string | null;
    deviceReport: DeviceReport | null;
    preflight: PreflightResult | null;
    config: AssessmentConfig;
    currentStageIndex: number;
    progressPct: number;
    frameTimeHistory: number[];
    errorCounts: ErrorCounts;
    recentErrors: string[];
    logs: Array<{ time: string; level: string; message: string }>;
    assessmentReport: AssessmentReportV1 | null;
  };
  getAssessmentReport: () => AssessmentReportV1 | null;
  getDeviceReport: () => DeviceReport | null;
  getErrorCounts: () => ErrorCounts;
}

function assertZeroWebGpuErrors(counts: ErrorCounts, label: string): void {
  expect(counts.deviceLost, `${label}: deviceLost`).toBe(0);
  expect(counts.validationErrors, `${label}: validationErrors`).toBe(0);
  expect(counts.shaderErrors, `${label}: shaderErrors`).toBe(0);
  expect(counts.allocationErrors, `${label}: allocationErrors`).toBe(0);
}

async function readDownloadText(download: Download): Promise<string> {
  const stream = await download.createReadStream();
  expect(stream, 'Download stream must exist').not.toBeNull();
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream!) {
    chunks.push(
      typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk,
    );
  }
  const totalLen = chunks.reduce((sum, c) => sum + c.length, 0);
  const combined = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.length;
  }
  return new TextDecoder().decode(combined);
}

async function setupCleanLabPage(page: Page): Promise<{
  consoleErrors: string[];
  pageErrors: string[];
  failedResponses: string[];
}> {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedResponses: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('response', (res) => {
    if (res.status() >= 400) {
      failedResponses.push(`${res.status()} ${res.url()}`);
    }
  });

  // Intercept auto-loaded latest report so initial startup is clean with 0 HTTP 404s
  await page.route('**/latest-assessment-report.json', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: '{}',
    });
  });

  await page.addInitScript(() => {
    try {
      window.localStorage.removeItem('citycraft-bench-assessment-v1');
    } catch {
      // ignore storage errors
    }
  });

  await page.goto('/');

  // Wait for WebGPU device init + Preflight check to finish
  await page.waitForFunction(() => {
    const api = (
      window as unknown as { __CITYCRAFT_BENCH__?: CityCraftBenchWindowApi }
    ).__CITYCRAFT_BENCH__;
    if (!api) return false;
    const st = api.getState();
    return st.deviceReport !== null && st.preflight !== null;
  });

  return { consoleErrors, pageErrors, failedResponses };
}

async function switchToQuickModeViaSettings(page: Page): Promise<void> {
  await page.getByTestId('nav-settings').click();
  const modeSelect = page.locator('#cfg-mode');
  await expect(modeSelect).toBeVisible();
  await modeSelect.selectOption('quick');
  await page.getByTestId('btn-save-settings').click();

  const savedMode = await page.evaluate(() => {
    const api = (
      window as unknown as { __CITYCRAFT_BENCH__: CityCraftBenchWindowApi }
    ).__CITYCRAFT_BENCH__;
    return api.getState().config.mode;
  });
  expect(savedMode).toBe('quick');
}

test.describe('CityCraft WebGPU Capacity Lab E2E', () => {
  test('Overview Preflight + Pause/Resume/Stop Partial Report', async ({
    page,
  }) => {
    const { consoleErrors, pageErrors, failedResponses } =
      await setupCleanLabPage(page);

    // 1. Verify real WebGPU Preflight passed
    const initSnapshot = await page.evaluate(() => {
      const api = (
        window as unknown as { __CITYCRAFT_BENCH__: CityCraftBenchWindowApi }
      ).__CITYCRAFT_BENCH__;
      const st = api.getState();
      return {
        webgpuAvailable: st.webgpuAvailable,
        webgpuError: st.webgpuError,
        preflight: st.preflight,
        deviceReport: st.deviceReport,
        errorCounts: api.getErrorCounts(),
      };
    });

    expect(
      initSnapshot.webgpuAvailable,
      `WebGPU must be available (error: ${initSnapshot.webgpuError})`,
    ).toBe(true);
    expect(initSnapshot.preflight).not.toBeNull();
    expect(initSnapshot.preflight!.webgpuAvailable).toBe(true);
    expect(initSnapshot.preflight!.status).not.toBe('blocked');
    assertZeroWebGpuErrors(initSnapshot.errorCounts, 'overview preflight');

    await expect(page.getByTestId('webgpu-error-banner')).toBeHidden();
    await expect(page.getByTestId('btn-start-assessment')).toBeVisible();
    await expect(page.getByTestId('btn-start-assessment')).toBeEnabled();

    // Capture 01-overview-ready.png
    await page.screenshot({
      path: `${SCREENSHOT_DIR}/01-overview-ready.png`,
    });

    // 2. Select quick mode via Settings, return to Overview, click Start Assessment
    await switchToQuickModeViaSettings(page);
    await page.getByTestId('nav-overview').click();
    await page.getByTestId('btn-start-assessment').click();

    // 3. Wait until Runner shows RUNNING (may transition through initializing/warmup first)
    const stateBadge = page.getByTestId('runner-state-badge');
    await expect(stateBadge).toBeVisible();
    await page.waitForFunction(
      () => {
        const api = (
          window as unknown as { __CITYCRAFT_BENCH__: CityCraftBenchWindowApi }
        ).__CITYCRAFT_BENCH__;
        return api.getState().benchmarkState === 'running';
      },
      undefined,
      { timeout: 30_000 },
    );
    await expect(stateBadge).toContainText(/Running/i);

    // 4. Pause -> verify PAUSED
    const btnPause = page.getByTestId('btn-pause');
    await expect(btnPause).toBeEnabled();
    await btnPause.click();
    await page.waitForFunction(() => {
      const api = (
        window as unknown as { __CITYCRAFT_BENCH__: CityCraftBenchWindowApi }
      ).__CITYCRAFT_BENCH__;
      return api.getState().benchmarkState === 'paused';
    });
    await expect(stateBadge).toContainText(/Paused/i);

    // Wait briefly while paused, then Resume -> verify RUNNING
    await page.waitForTimeout(300);
    await btnPause.click();
    await page.waitForFunction(() => {
      const api = (
        window as unknown as { __CITYCRAFT_BENCH__: CityCraftBenchWindowApi }
      ).__CITYCRAFT_BENCH__;
      return api.getState().benchmarkState === 'running';
    });
    await expect(stateBadge).toContainText(/Running/i);

    // 5. Stop -> verify CANCELLED & honest partial incomplete report with 0 WebGPU errors
    const btnStop = page.getByTestId('btn-stop');
    await expect(btnStop).toBeEnabled();
    await btnStop.click();

    await page.waitForFunction(
      () => {
        const api = (
          window as unknown as { __CITYCRAFT_BENCH__: CityCraftBenchWindowApi }
        ).__CITYCRAFT_BENCH__;
        const st = api.getState();
        return st.benchmarkState === 'cancelled' && st.assessmentReport !== null;
      },
      undefined,
      { timeout: 30_000 },
    );
    await expect(stateBadge).toContainText(/Cancelled/i);

    const stopOutcome = await page.evaluate(() => {
      const api = (
        window as unknown as { __CITYCRAFT_BENCH__: CityCraftBenchWindowApi }
      ).__CITYCRAFT_BENCH__;
      return {
        report: api.getAssessmentReport(),
        errorCounts: api.getErrorCounts(),
      };
    });

    expect(stopOutcome.report).not.toBeNull();
    const partialReport = stopOutcome.report!;
    expect(partialReport.schemaVersion).toBe('1.2.0');
    expect(partialReport.isRealMeasurement).toBe(true);
    expect(partialReport.status).toBe('cancelled');
    expect(partialReport.verdict).toBe('incomplete');
    expect(partialReport.integrity.dataCompleteness).toBe('partial');
    expect(partialReport.integrity.pauseCount).toBeGreaterThanOrEqual(1);
    assertZeroWebGpuErrors(stopOutcome.errorCounts, 'pause/resume/stop live');
    expect(partialReport.summary.deviceLostCount).toBe(0);
    expect(partialReport.summary.validationErrorCount).toBe(0);
    expect(partialReport.summary.shaderErrorCount).toBe(0);
    expect(partialReport.summary.allocationErrorCount).toBe(0);

    expect(
      consoleErrors,
      `Console errors: ${consoleErrors.join('; ')}`,
    ).toEqual([]);
    expect(pageErrors, `Page errors: ${pageErrors.join('; ')}`).toEqual([]);
    expect(
      failedResponses,
      `Failed HTTP responses: ${failedResponses.join('; ')}`,
    ).toEqual([]);
  });

  test('One-Click Real 11-Stage Assessment + Capacity + Diagnosis + Report Exports', async ({
    page,
  }) => {
    const { consoleErrors, pageErrors, failedResponses } =
      await setupCleanLabPage(page);

    // 1. Configure quick mode, open Runner, click Reset, then start full 11-stage assessment
    await switchToQuickModeViaSettings(page);
    await page.getByTestId('nav-runner').click();

    const btnReset = page.getByTestId('btn-reset');
    await expect(btnReset).toBeVisible();
    await expect(btnReset).toBeEnabled();
    await btnReset.click();

    const btnRun = page.getByTestId('btn-run-assessment');
    await expect(btnRun).toBeVisible();
    await expect(btnRun).toBeEnabled();
    await btnRun.click();

    // 2. Capture 02-runner-live.png while actively running a 3D city stage with live KPIs, Frame Time curve & logs
    await page.waitForFunction(
      () => {
        const api = (
          window as unknown as { __CITYCRAFT_BENCH__: CityCraftBenchWindowApi }
        ).__CITYCRAFT_BENCH__;
        const st = api.getState();
        return (
          st.benchmarkState === 'running' &&
          st.currentStageIndex >= 3 &&
          st.frameTimeHistory.length >= 6 &&
          st.logs.length >= 4
        );
      },
      undefined,
      { timeout: 60_000 },
    );
    await expect(page.getByTestId('bench-canvas')).toBeVisible();
    await expect(page.getByTestId('runner-logs')).toBeVisible();
    await page.screenshot({
      path: `${SCREENSHOT_DIR}/02-runner-live.png`,
    });

    // 3. Wait for full 11-stage completion
    await page.waitForFunction(
      () => {
        const api = (
          window as unknown as { __CITYCRAFT_BENCH__: CityCraftBenchWindowApi }
        ).__CITYCRAFT_BENCH__;
        const st = api.getState();
        return st.benchmarkState === 'completed' && st.assessmentReport !== null;
      },
      undefined,
      { timeout: 210_000 },
    );
    await expect(page.getByTestId('runner-state-badge')).toContainText(
      /Completed/i,
    );

    const outcome = await page.evaluate(() => {
      const api = (
        window as unknown as { __CITYCRAFT_BENCH__: CityCraftBenchWindowApi }
      ).__CITYCRAFT_BENCH__;
      return {
        report: api.getAssessmentReport(),
        errorCounts: api.getErrorCounts(),
      };
    });

    expect(outcome.report).not.toBeNull();
    const report = outcome.report!;

    // Validate AssessmentReportV1 schema & real WebGPU measurement fields
    expect(report.schemaVersion).toBe('1.2.0');
    expect(report.isRealMeasurement).toBe(true);
    expect(report.status).toBe('completed');
    expect(['pass', 'warn']).toContain(report.verdict);
    expect(report.stages.length).toBe(11);
    expect(report.summary.completedStageCount).toBe(11);
    expect(report.summary.failedStageCount).toBe(0);
    expect(report.summary.overallFpsP50).not.toBeNull();
    expect(report.summary.overallFpsP50!).toBeGreaterThan(0);
    expect(report.summary.overallFrameTimeP95Ms).not.toBeNull();
    expect(report.summary.overallFrameTimeP95Ms!).toBeGreaterThan(0);

    // Zero WebGPU errors
    assertZeroWebGpuErrors(outcome.errorCounts, 'full 11-stage live');
    expect(report.summary.deviceLostCount).toBe(0);
    expect(report.summary.validationErrorCount).toBe(0);
    expect(report.summary.shaderErrorCount).toBe(0);
    expect(report.summary.allocationErrorCount).toBe(0);

    // Real capacity assessment & bottleneck diagnostics
    expect(report.capacityAssessment.searchSteps.length).toBeGreaterThan(0);
    expect(report.capacityAssessment.target30Fps.targetFps).toBe(30);
    expect(['confirmed', 'at-least', 'not-reached']).toContain(
      report.capacityAssessment.capacityStatus,
    );
    expect(report.diagnostics.experiments.length).toBeGreaterThan(0);
    expect(report.diagnostics.items.length).toBeGreaterThan(0);
    expect(report.integrity.dataCompleteness).toBe('complete');

    // 4. Navigate to 城市容量 -> verify capacity cards & search steps table -> capture 03-capacity-page.png
    await page.getByTestId('nav-capacity').click();
    const capacityPage = page.locator('#page-capacity');
    await expect(capacityPage).toBeVisible();
    await expect(capacityPage.locator('.kpi-card')).toHaveCount(5);
    await expect(capacityPage.getByText('容量搜索轨迹')).toBeVisible();
    const searchRows = capacityPage
      .locator('table.lab-table')
      .nth(1)
      .locator('tbody tr');
    expect(await searchRows.count()).toBe(
      report.capacityAssessment.searchSteps.length,
    );
    await page.screenshot({
      path: `${SCREENSHOT_DIR}/03-capacity-page.png`,
    });

    // 5. Navigate to 瓶颈诊断 -> verify evidence-backed diagnosis items -> capture 04-diagnosis-page.png
    await page.getByTestId('nav-diagnosis').click();
    const diagnosisPage = page.locator('#page-diagnosis');
    await expect(diagnosisPage).toBeVisible();
    await expect(diagnosisPage.locator('.kpi-card')).toHaveCount(4);
    await expect(diagnosisPage.getByText('支持证据 (Evidence)').first()).toBeVisible();
    await expect(diagnosisPage.getByText('优化优先级建议')).toBeVisible();
    await page.screenshot({
      path: `${SCREENSHOT_DIR}/04-diagnosis-page.png`,
    });

    // 6. Navigate to 测试报告 -> verify verdict badge, stats, 11-stage table & download exports -> capture 05-report-page.png
    await page.getByTestId('nav-report').click();
    const reportPage = page.locator('#page-report');
    await expect(reportPage).toBeVisible();
    await expect(page.getByTestId('report-verdict-badge')).toBeVisible();
    await expect(reportPage.locator('.kpi-card')).toHaveCount(4);

    const scenariosTable = page.getByTestId('report-scenarios-table');
    await expect(scenariosTable).toBeVisible();
    await expect(scenariosTable.locator('tbody tr')).toHaveCount(11);

    await page.screenshot({
      path: `${SCREENSHOT_DIR}/05-report-page.png`,
    });

    // Verify downloading report.json
    const jsonDownloadPromise = page.waitForEvent('download');
    await page.getByTestId('btn-export-json').click();
    const jsonDownload = await jsonDownloadPromise;
    expect(jsonDownload.suggestedFilename()).toMatch(
      /^citycraft-assessment-.*\.json$/,
    );
    const jsonContent = await readDownloadText(jsonDownload);
    const parsedJson = JSON.parse(jsonContent) as AssessmentReportV1;
    expect(parsedJson.schemaVersion).toBe('1.2.0');
    expect(parsedJson.isRealMeasurement).toBe(true);
    expect(parsedJson.stages.length).toBe(11);

    // Verify downloading scenarios.csv
    const csvDownloadPromise = page.waitForEvent('download');
    await page.getByTestId('btn-export-csv').click();
    const csvDownload = await csvDownloadPromise;
    expect(csvDownload.suggestedFilename()).toMatch(
      /^citycraft-scenarios-.*\.csv$/,
    );
    const csvContent = await readDownloadText(csvDownload);
    const csvLines = csvContent.trim().split(/\r?\n/);
    expect(csvLines[0]).toBe(
      'index,id,name,status,duration_s,fps_avg,p50_ms,p95_ms,p99_ms,cpu_p95_ms,gpu_p95_ms,draw_calls,triangles,est_gpu_mb,errors,note',
    );
    expect(csvLines.length).toBe(12);

    // Verify downloading report.html
    const htmlDownloadPromise = page.waitForEvent('download');
    await page.getByTestId('btn-export-html').click();
    const htmlDownload = await htmlDownloadPromise;
    expect(htmlDownload.suggestedFilename()).toMatch(
      /^citycraft-report-.*\.html$/,
    );
    const htmlContent = await readDownloadText(htmlDownload);
    expect(htmlContent).toContain('<!DOCTYPE html>');
    expect(htmlContent).toContain('CityCraft');
    expect(htmlContent).toContain('Schema v1.2.0');
    expect(htmlContent).not.toMatch(/<script[^>]+src="https?:\/\//i);
    expect(htmlContent).not.toMatch(/<link[^>]+href="https?:\/\//i);

    // Emit full AssessmentReportV1 JSON marker for scripts/run-auto-tests.mjs
    // eslint-disable-next-line no-console
    console.log(`ASSESSMENT_REPORT_JSON:${JSON.stringify(report)}`);

    expect(
      consoleErrors,
      `Console errors: ${consoleErrors.join('; ')}`,
    ).toEqual([]);
    expect(pageErrors, `Page errors: ${pageErrors.join('; ')}`).toEqual([]);
    expect(
      failedResponses,
      `Failed HTTP responses: ${failedResponses.join('; ')}`,
    ).toEqual([]);
  });
});
