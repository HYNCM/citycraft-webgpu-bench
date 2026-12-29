#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const RESULTS_DIR = path.join(PROJECT_ROOT, 'docs', 'results', 'latest');
const SCREENSHOTS_DIR = path.join(RESULTS_DIR, 'screenshots');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
const ARTIFACT_DIR = process.env.CITYCRAFT_ARTIFACT_DIR || process.env.ARTIFACT_DIR || null;

const SCREENSHOT_META = [
  {
    file: '01-overview-ready.png',
    title: '01 · 评估总览 (Overview Ready)',
    caption: 'WebGPU 真实 Preflight 就绪态、设备信息摘要与 11 阶段评估流程概览。',
  },
  {
    file: '02-runner-live.png',
    title: '02 · 自动化测试实时运行 (Runner Live)',
    caption: '真实 WebGPU 3D 渲染视口、实时 KPI 卡片、Frame Time 波形曲线与运行日志。',
  },
  {
    file: '03-capacity-page.png',
    title: '03 · 城市容量评估 (City Capacity)',
    caption: '30 FPS 推荐运行时预算卡片、各原型容量结果与自适应容量搜索轨迹表。',
  },
  {
    file: '04-diagnosis-page.png',
    title: '04 · 性能瓶颈诊断 (Bottleneck Diagnosis)',
    caption: '基于实测正反证据链与单变量 A/B 对照实验的瓶颈归因与优化建议。',
  },
  {
    file: '05-report-page.png',
    title: '05 · 测试报告与导出 (Report & Exports)',
    caption: '评估 Verdict 徽章、核心汇总 KPI、11 阶段实测表及 JSON/CSV/HTML 导出入口。',
  },
];

fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
fs.mkdirSync(PUBLIC_DIR, { recursive: true });

function runStep(label, command, args) {
  return new Promise((resolve, reject) => {
    console.log(`\n=== [${label}] ${command} ${args.join(' ')} ===`);
    const startMs = Date.now();
    const child = spawn(command, args, {
      cwd: PROJECT_ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      stdout += text;
      process.stdout.write(text);
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
      process.stderr.write(text);
    });

    child.on('error', (err) => {
      reject(new Error(`[${label}] Failed to spawn ${command}: ${err.message}`));
    });

    child.on('close', (code) => {
      const durationMs = Date.now() - startMs;
      if (code !== 0) {
        reject(
          new Error(
            `[${label}] Exited with code ${code} after ${(durationMs / 1000).toFixed(1)}s`,
          ),
        );
        return;
      }
      console.log(`=== [${label}] PASSED in ${(durationMs / 1000).toFixed(1)}s ===`);
      resolve({ stdout, stderr, durationMs });
    });
  });
}

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function extractMarkerJson(text, prefix) {
  const lines = text.split(/\r?\n/);
  let found = null;
  for (const line of lines) {
    const idx = line.indexOf(prefix);
    if (idx !== -1) {
      const raw = line.slice(idx + prefix.length).trim();
      try {
        found = JSON.parse(raw);
      } catch {
        // continue looking
      }
    }
  }
  return found;
}

function extractMarkerFromPlaywrightReport(pwReport, prefix) {
  if (!pwReport || !Array.isArray(pwReport.suites)) {
    return null;
  }
  let found = null;
  const walkSuite = (suite) => {
    if (Array.isArray(suite.specs)) {
      for (const spec of suite.specs) {
        for (const t of spec.tests || []) {
          for (const res of t.results || []) {
            for (const entry of res.stdout || []) {
              const text = typeof entry === 'string' ? entry : entry.text || '';
              const parsed = extractMarkerJson(text, prefix);
              if (parsed) {
                found = parsed;
              }
            }
          }
        }
      }
    }
    if (Array.isArray(suite.suites)) {
      for (const child of suite.suites) {
        walkSuite(child);
      }
    }
  };
  for (const s of pwReport.suites) {
    walkSuite(s);
  }
  return found;
}

function sumErrors(errors) {
  if (!errors) return 0;
  return (
    (errors.deviceLost || 0) +
    (errors.validationErrors || 0) +
    (errors.shaderErrors || 0) +
    (errors.allocationErrors || 0)
  );
}

function csvEscape(value) {
  if (value === null || value === undefined) {
    return '';
  }
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildScenariosCsv(report) {
  const headers = [
    'index',
    'id',
    'name',
    'status',
    'duration_s',
    'fps_avg',
    'p50_ms',
    'p95_ms',
    'p99_ms',
    'cpu_p95_ms',
    'gpu_p95_ms',
    'draw_calls',
    'triangles',
    'est_gpu_mb',
    'errors',
    'note',
  ];
  const lines = [headers.join(',')];
  for (const stage of report.stages || []) {
    const row = [
      stage.index,
      stage.id,
      stage.title,
      stage.status,
      ((stage.durationMs || 0) / 1000).toFixed(2),
      stage.fpsAvg !== null && stage.fpsAvg !== undefined
        ? Number(stage.fpsAvg).toFixed(2)
        : null,
      stage.frameTimeP50Ms !== null && stage.frameTimeP50Ms !== undefined
        ? Number(stage.frameTimeP50Ms).toFixed(3)
        : null,
      stage.frameTimeP95Ms !== null && stage.frameTimeP95Ms !== undefined
        ? Number(stage.frameTimeP95Ms).toFixed(3)
        : null,
      stage.frameTimeP99Ms !== null && stage.frameTimeP99Ms !== undefined
        ? Number(stage.frameTimeP99Ms).toFixed(3)
        : null,
      stage.cpuMainP95Ms !== null && stage.cpuMainP95Ms !== undefined
        ? Number(stage.cpuMainP95Ms).toFixed(3)
        : null,
      stage.gpuTimingAvailable &&
      stage.gpuFrameP95Ms !== null &&
      stage.gpuFrameP95Ms !== undefined
        ? Number(stage.gpuFrameP95Ms).toFixed(3)
        : null,
      stage.drawCalls ?? null,
      stage.triangles ?? null,
      stage.estimatedGpuBytes !== null && stage.estimatedGpuBytes !== undefined
        ? (stage.estimatedGpuBytes / (1024 * 1024)).toFixed(2)
        : null,
      sumErrors(stage.errors),
      Array.isArray(stage.reasons) ? stage.reasons.join('; ') : '',
    ].map(csvEscape);
    lines.push(row.join(','));
  }
  return lines.join('\n') + '\n';
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatNum(val, digits = 1) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) {
    return 'N/A';
  }
  return Number(val).toFixed(digits);
}

function formatInt(val) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) {
    return 'N/A';
  }
  return Math.round(Number(val)).toLocaleString('en-US');
}

function extractGpuLabel(report) {
  const info = report.deviceReport?.adapterInfo || {};
  return (
    info.description ||
    info.device ||
    info.architecture ||
    info.vendor ||
    'WebGPU Adapter'
  );
}

function parseVitestSummary(vitestJson) {
  if (!vitestJson) {
    return {
      success: false,
      numTotalTestSuites: 0,
      numPassedTestSuites: 0,
      numTotalTests: 0,
      numPassedTests: 0,
      numFailedTests: 0,
      files: [],
    };
  }
  const files = (vitestJson.testResults || []).map((tr) => {
    const assertions = tr.assertionResults || [];
    const passed = assertions.filter((a) => a.status === 'passed').length;
    const failed = assertions.filter((a) => a.status === 'failed').length;
    const total = assertions.length;
    const durationMs =
      typeof tr.endTime === 'number' && typeof tr.startTime === 'number'
        ? Math.max(0, tr.endTime - tr.startTime)
        : 0;
    return {
      file: path.relative(PROJECT_ROOT, tr.name || ''),
      status: tr.status || (failed === 0 ? 'passed' : 'failed'),
      total,
      passed,
      failed,
      durationMs,
    };
  });

  return {
    success: Boolean(vitestJson.success),
    numTotalTestSuites: vitestJson.numTotalTestSuites ?? files.length,
    numPassedTestSuites:
      vitestJson.numPassedTestSuites ??
      files.filter((f) => f.failed === 0).length,
    numTotalTests:
      vitestJson.numTotalTests ?? files.reduce((a, f) => a + f.total, 0),
    numPassedTests:
      vitestJson.numPassedTests ?? files.reduce((a, f) => a + f.passed, 0),
    numFailedTests:
      vitestJson.numFailedTests ?? files.reduce((a, f) => a + f.failed, 0),
    files,
  };
}

function parsePlaywrightSummary(pwJson) {
  const specs = [];
  const walk = (suite) => {
    for (const spec of suite.specs || []) {
      const testObj = (spec.tests || [])[0];
      const resultObj = (testObj?.results || [])[0];
      specs.push({
        title: spec.title,
        ok: Boolean(spec.ok),
        status: resultObj?.status || (spec.ok ? 'passed' : 'failed'),
        durationMs: resultObj?.duration || 0,
      });
    }
    for (const child of suite.suites || []) {
      walk(child);
    }
  };
  if (pwJson && Array.isArray(pwJson.suites)) {
    for (const s of pwJson.suites) {
      walk(s);
    }
  }
  const passed = specs.filter((s) => s.ok).length;
  return {
    total: specs.length,
    passed,
    failed: specs.length - passed,
    specs,
  };
}

function buildMarkdownSummary({
  report,
  vitestSummary,
  playwrightSummary,
  overallPass,
}) {
  const gpuLabel = extractGpuLabel(report);
  const sum = report.summary;
  const totalWebGpuErrors =
    (sum.deviceLostCount || 0) +
    (sum.validationErrorCount || 0) +
    (sum.shaderErrorCount || 0) +
    (sum.allocationErrorCount || 0);
  const t30 = report.capacityAssessment.target30Fps;
  const budget = t30.recommendedRuntimeBudget || t30.measuredStable;

  const lines = [];
  lines.push('# CityCraft WebGPU Bench — 自动化评估与验证报告');
  lines.push('');
  lines.push(`- **Overall Automation Gate**: **${overallPass ? 'PASS' : 'FAIL'}**`);
  lines.push(`- **Assessment Verdict**: **${report.verdict.toUpperCase()}** (Status: \`${report.status}\`, Schema \`v${report.schemaVersion}\`, \`isRealMeasurement: ${report.isRealMeasurement}\`)`);
  lines.push(`- **Report ID**: \`${report.reportId}\` · **Run ID**: \`${report.runId}\``);
  lines.push(`- **Profile**: \`${report.testProfile}\` · **Target**: ${report.config.targetFps} FPS · **Resolution**: ${report.config.resolution[0]}×${report.config.resolution[1]} · **Duration**: ${(report.durationMs / 1000).toFixed(2)}s`);
  lines.push(`- **Unit Tests (Vitest)**: ${vitestSummary.numPassedTests}/${vitestSummary.numTotalTests} passed across ${vitestSummary.files.length} files`);
  lines.push(`- **Live WebGPU E2E (Playwright)**: ${playwrightSummary.passed}/${playwrightSummary.total} passed`);
  lines.push(`- **WebGPU Stages**: ${sum.completedStageCount}/${sum.totalStageCount} completed (${sum.failedStageCount} failed, ${sum.warningCount} warnings, ${totalWebGpuErrors} WebGPU errors)`);
  lines.push('');

  lines.push('## Hardware & WebGPU Adapter');
  lines.push('');
  const info = report.deviceReport?.adapterInfo || {};
  lines.push('| Property | Value |');
  lines.push('|---|---|');
  lines.push(`| GPU / Adapter | ${gpuLabel} |`);
  lines.push(`| Vendor / Architecture | ${info.vendor || '—'} / ${info.architecture || '—'} |`);
  lines.push(`| Platform / OS | ${report.deviceReport?.platform || '—'} (${report.deviceReport?.osVersion || '—'}) |`);
  lines.push(`| Browser | ${report.deviceReport?.browser || '—'} ${report.deviceReport?.browserVersion || ''} |`);
  lines.push(`| Timestamp Query | ${report.preflight?.timestampQueryAvailable ? 'Available' : 'Unavailable (GPU timing not fabricated)'} |`);
  lines.push(`| Preflight Status | ${report.preflight?.status?.toUpperCase() || '—'} |`);
  lines.push('');

  lines.push('## City Capacity Assessment');
  lines.push('');
  lines.push(`- **Primary Archetype**: \`${report.capacityAssessment.primaryArchetype}\``);
  lines.push(`- **Capacity Status**: \`${report.capacityAssessment.capacityStatus}\` (${t30.stopReason || ''})`);
  lines.push(`- **Verified / Max Tested Scale**: ${t30.verifiedScaleFactor !== null ? `${t30.verifiedScaleFactor}×` : 'N/A'} / ${t30.maxTestedScaleFactor !== null ? `${t30.maxTestedScaleFactor}×` : 'N/A'}`);
  if (budget) {
    lines.push(`- **Recommended Runtime Budget (30 FPS, ${report.config.safetyMarginPct}% safety margin)**:`);
    lines.push(`  - Buildings: **${formatInt(budget.buildings)}** | Trees: **${formatInt(budget.trees)}** | Road Segments: **${formatInt(budget.roadSegments)}**`);
    lines.push(`  - Active Vehicles: **${formatInt(budget.activeVehicles)}** | Visible Pedestrians: **${formatInt(budget.visiblePedestrians)}** | Regional Traffic: **${formatInt(budget.regionalTrafficAgents)}**`);
    lines.push(`  - Resident Chunks: **${formatInt(budget.residentChunks)}** | Render Scale: **${budget.renderScale}×** | LOD: \`${budget.lodPreset}\``);
  }
  lines.push('');

  lines.push('## Bottleneck Diagnosis');
  lines.push('');
  lines.push(`- **Primary Bottleneck**: \`${report.diagnostics.primaryBottleneck}\` (Confidence: \`${report.diagnostics.confidence}\`)`);
  for (const item of report.diagnostics.items || []) {
    lines.push(`- **[${item.severity.toUpperCase()}] \`${item.category}\`**: ${item.summary}`);
    for (const ev of item.evidence || []) {
      lines.push(`  - Evidence: ${ev}`);
    }
    for (const rec of item.recommendations || []) {
      lines.push(`  - Recommendation: ${rec}`);
    }
  }
  if ((report.diagnostics.limitations || []).length > 0) {
    lines.push('- **Limitations**:');
    for (const lim of report.diagnostics.limitations) {
      lines.push(`  - ${lim}`);
    }
  }
  lines.push('');

  lines.push('## 11-Stage Real WebGPU Measurements');
  lines.push('');
  lines.push('| # | ID | Stage | Status | Duration | FPS Avg | P50 (ms) | P95 (ms) | P99 (ms) | CPU P95 | GPU P95 | Draws | Triangles | Est. GPU (MB) | Errors |');
  lines.push('|---:|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const s of report.stages || []) {
    const gpuStr =
      s.gpuTimingAvailable && s.gpuFrameP95Ms !== null
        ? `${Number(s.gpuFrameP95Ms).toFixed(2)} ms`
        : 'Unavailable';
    const estMb =
      s.estimatedGpuBytes !== null && s.estimatedGpuBytes !== undefined
        ? (s.estimatedGpuBytes / (1024 * 1024)).toFixed(1)
        : 'N/A';
    lines.push(
      `| ${s.index} | \`${s.id}\` | ${s.title} | **${String(s.status).toUpperCase()}** | ${((s.durationMs || 0) / 1000).toFixed(2)}s | ${formatNum(s.fpsAvg, 1)} | ${formatNum(s.frameTimeP50Ms, 2)} | ${formatNum(s.frameTimeP95Ms, 2)} | ${formatNum(s.frameTimeP99Ms, 2)} | ${formatNum(s.cpuMainP95Ms, 2)} | ${gpuStr} | ${formatInt(s.drawCalls)} | ${formatInt(s.triangles)} | ${estMb} | ${sumErrors(s.errors)} |`,
    );
  }
  lines.push('');

  lines.push('## Unit Tests (Vitest)');
  lines.push('');
  lines.push('| Test File | Status | Passed | Failed | Total | Duration |');
  lines.push('|---|---|---:|---:|---:|---:|');
  for (const f of vitestSummary.files) {
    lines.push(
      `| \`${f.file}\` | ${f.failed === 0 ? 'PASS' : 'FAIL'} | ${f.passed} | ${f.failed} | ${f.total} | ${f.durationMs} ms |`,
    );
  }
  lines.push('');

  lines.push('## Captured Screenshots');
  lines.push('');
  for (const shot of SCREENSHOT_META) {
    lines.push(`- \`screenshots/${shot.file}\` — ${shot.title}: ${shot.caption}`);
  }
  lines.push('');

  return lines.join('\n');
}

function buildFpsSvgChart(stages, targetFps) {
  const measured = stages.filter((s) => s.fpsAvg !== null && s.fpsAvg !== undefined);
  const rowH = 28;
  const topPad = 24;
  const bottomPad = 26;
  const labelW = 175;
  const valueW = 70;
  const chartW = 350;
  const width = labelW + chartW + valueW + 16;
  const height = topPad + Math.max(1, measured.length) * rowH + bottomPad;
  const maxFps = Math.max(90, ...measured.map((s) => Number(s.fpsAvg) * 1.15));

  const x30 = labelW + (30 / maxFps) * chartW;
  const x60 = labelW + (60 / maxFps) * chartW;

  const bars = measured
    .map((s, i) => {
      const y = topPad + i * rowH;
      const fps = Number(s.fpsAvg);
      const barW = Math.max(2, Math.min(chartW, (fps / maxFps) * chartW));
      const fill = fps >= targetFps ? '#42d7e8' : '#f3c969';
      return `
        <text x="${labelW - 10}" y="${y + 16}" text-anchor="end" fill="#c7d8ec" font-size="11" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeHtml(s.id)}</text>
        <rect x="${labelW}" y="${y + 4}" width="${chartW}" height="15" rx="4" fill="#0a0f17" stroke="#243244" stroke-width="1"/>
        <rect x="${labelW}" y="${y + 4}" width="${barW.toFixed(1)}" height="15" rx="4" fill="${fill}"/>
        <text x="${labelW + chartW + 8}" y="${y + 16}" fill="#e6f0fa" font-size="11" font-weight="600" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${fps.toFixed(1)} fps</text>
      `;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="FPS Avg by Stage">
      <line x1="${x30.toFixed(1)}" y1="${topPad - 4}" x2="${x30.toFixed(1)}" y2="${height - bottomPad + 4}" stroke="#f3c969" stroke-dasharray="4 4" stroke-width="1.2"/>
      <text x="${x30.toFixed(1)}" y="${topPad - 8}" text-anchor="middle" fill="#f3c969" font-size="10" font-family="ui-monospace, monospace">30 FPS</text>
      <line x1="${x60.toFixed(1)}" y1="${topPad - 4}" x2="${x60.toFixed(1)}" y2="${height - bottomPad + 4}" stroke="#55d69e" stroke-dasharray="4 4" stroke-width="1.2"/>
      <text x="${x60.toFixed(1)}" y="${topPad - 8}" text-anchor="middle" fill="#55d69e" font-size="10" font-family="ui-monospace, monospace">60 FPS</text>
      ${bars}
      <text x="${labelW}" y="${height - 8}" fill="#6c8099" font-size="10" font-family="ui-monospace, monospace">0 FPS</text>
      <text x="${labelW + chartW}" y="${height - 8}" text-anchor="end" fill="#6c8099" font-size="10" font-family="ui-monospace, monospace">${Math.round(maxFps)} FPS</text>
    </svg>
  `;
}

function buildP95SvgChart(stages) {
  const measured = stages.filter(
    (s) => s.frameTimeP95Ms !== null && s.frameTimeP95Ms !== undefined,
  );
  const rowH = 28;
  const topPad = 24;
  const bottomPad = 26;
  const labelW = 175;
  const valueW = 92;
  const chartW = 328;
  const width = labelW + chartW + valueW + 16;
  const height = topPad + Math.max(1, measured.length) * rowH + bottomPad;
  const maxMs = Math.max(
    40,
    ...measured.map((s) =>
      Math.max(Number(s.frameTimeP95Ms || 0), Number(s.cpuMainP95Ms || 0)) * 1.15,
    ),
  );

  const x16 = labelW + (16.67 / maxMs) * chartW;
  const x33 = labelW + (33.33 / maxMs) * chartW;

  const bars = measured
    .map((s, i) => {
      const y = topPad + i * rowH;
      const fMs = Number(s.frameTimeP95Ms || 0);
      const cMs = Number(s.cpuMainP95Ms || 0);
      const gMs =
        s.gpuTimingAvailable && s.gpuFrameP95Ms !== null
          ? Number(s.gpuFrameP95Ms)
          : null;
      const fW = Math.max(2, Math.min(chartW, (fMs / maxMs) * chartW));
      const cW = Math.max(1.5, Math.min(chartW, (cMs / maxMs) * chartW));
      const gW =
        gMs !== null ? Math.max(1.5, Math.min(chartW, (gMs / maxMs) * chartW)) : 0;

      return `
        <text x="${labelW - 10}" y="${y + 16}" text-anchor="end" fill="#c7d8ec" font-size="11" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeHtml(s.id)}</text>
        <rect x="${labelW}" y="${y + 3}" width="${chartW}" height="6" rx="2" fill="#0a0f17"/>
        <rect x="${labelW}" y="${y + 3}" width="${fW.toFixed(1)}" height="6" rx="2" fill="#5d9cff"/>
        <rect x="${labelW}" y="${y + 11}" width="${chartW}" height="5" rx="2" fill="#0a0f17"/>
        <rect x="${labelW}" y="${y + 11}" width="${cW.toFixed(1)}" height="5" rx="2" fill="#a78bfa"/>
        <rect x="${labelW}" y="${y + 18}" width="${chartW}" height="5" rx="2" fill="#0a0f17"/>
        ${gMs !== null ? `<rect x="${labelW}" y="${y + 18}" width="${gW.toFixed(1)}" height="5" rx="2" fill="#55d69e"/>` : ''}
        <text x="${labelW + chartW + 8}" y="${y + 15}" fill="#e6f0fa" font-size="10.5" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${fMs.toFixed(1)} / ${gMs !== null ? gMs.toFixed(2) : 'N/A'} ms</text>
      `;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Frame P95 vs CPU P95 vs GPU P95">
      <line x1="${x16.toFixed(1)}" y1="${topPad - 4}" x2="${x16.toFixed(1)}" y2="${height - bottomPad + 4}" stroke="#55d69e" stroke-dasharray="4 4" stroke-width="1.2"/>
      <text x="${x16.toFixed(1)}" y="${topPad - 8}" text-anchor="middle" fill="#55d69e" font-size="10" font-family="ui-monospace, monospace">16.7ms</text>
      <line x1="${x33.toFixed(1)}" y1="${topPad - 4}" x2="${x33.toFixed(1)}" y2="${height - bottomPad + 4}" stroke="#f3c969" stroke-dasharray="4 4" stroke-width="1.2"/>
      <text x="${x33.toFixed(1)}" y="${topPad - 8}" text-anchor="middle" fill="#f3c969" font-size="10" font-family="ui-monospace, monospace">33.3ms</text>
      ${bars}
      <text x="${labelW}" y="${height - 8}" fill="#5d9cff" font-size="10" font-family="ui-monospace, monospace">■ Frame P95</text>
      <text x="${labelW + 86}" y="${height - 8}" fill="#a78bfa" font-size="10" font-family="ui-monospace, monospace">■ CPU P95</text>
      <text x="${labelW + 162}" y="${height - 8}" fill="#55d69e" font-size="10" font-family="ui-monospace, monospace">■ GPU P95</text>
      <text x="${labelW + chartW}" y="${height - 8}" text-anchor="end" fill="#6c8099" font-size="10" font-family="ui-monospace, monospace">${Math.round(maxMs)} ms</text>
    </svg>
  `;
}

function buildHtmlReport({
  report,
  vitestSummary,
  playwrightSummary,
  overallPass,
}) {
  const gpuLabel = extractGpuLabel(report);
  const info = report.deviceReport?.adapterInfo || {};
  const sum = report.summary;
  const totalWebGpuErrors =
    (sum.deviceLostCount || 0) +
    (sum.validationErrorCount || 0) +
    (sum.shaderErrorCount || 0) +
    (sum.allocationErrorCount || 0);
  const t30 = report.capacityAssessment.target30Fps;
  const budget = t30.recommendedRuntimeBudget || t30.measuredStable;

  const budgetCards = budget
    ? [
        ['建筑数量 · Buildings', formatInt(budget.buildings)],
        ['树木数量 · Trees', formatInt(budget.trees)],
        ['道路段数 · Road Segments', formatInt(budget.roadSegments)],
        ['近景车辆 · Active Vehicles', formatInt(budget.activeVehicles)],
        ['行人数量 · Pedestrians', formatInt(budget.visiblePedestrians)],
        ['区域交通 · Regional Traffic', formatInt(budget.regionalTrafficAgents)],
        ['常驻区块 · Resident Chunks', formatInt(budget.residentChunks)],
        ['缩放 / LOD', `${budget.renderScale}× / ${budget.lodPreset}`],
      ]
        .map(
          ([k, v]) => `
        <div class="kpi">
          <div class="kpi-label">${escapeHtml(k)}</div>
          <div class="kpi-val">${escapeHtml(v)}</div>
        </div>`,
        )
        .join('')
    : '<div class="empty-note">当前目标帧率下未获得稳定容量预算</div>';

  const searchStepRows = (report.capacityAssessment.searchSteps || [])
    .map(
      (s) => `
      <tr>
        <td class="num">#${s.stepIndex}</td>
        <td>${escapeHtml(s.archetypeId)}</td>
        <td><span class="chip">${escapeHtml(s.phase)}</span></td>
        <td class="num">${Number(s.scaleFactor).toFixed(2)}×</td>
        <td class="num">${formatInt(s.counts?.buildings)} / ${formatInt(s.counts?.trees)} / ${formatInt(s.counts?.vehicles)}</td>
        <td class="num strong">${formatNum(s.fpsAvg, 1)}</td>
        <td class="num">${formatNum(s.frameTimeP95Ms, 2)} ms</td>
        <td class="num">${formatNum(s.cpuMainP95Ms, 2)} ms</td>
        <td class="num">${((s.estimatedGpuBytes || 0) / (1024 * 1024)).toFixed(1)} MB</td>
        <td><span class="badge ${s.passed ? 'badge-pass' : 'badge-fail'}">${s.passed ? 'PASS' : 'OVER'}</span></td>
      </tr>`,
    )
    .join('');

  const diagCards = (report.diagnostics.items || [])
    .map(
      (item) => `
      <div class="diag-card">
        <div class="diag-head">
          <span class="badge ${item.severity === 'primary' ? 'badge-fail' : item.severity === 'secondary' ? 'badge-warn' : 'badge-pass'}">${escapeHtml(String(item.severity).toUpperCase())}</span>
          <strong>${escapeHtml(item.category)}</strong>
          <span class="muted">Confidence: ${escapeHtml(String(item.confidence).toUpperCase())}</span>
        </div>
        <p>${escapeHtml(item.summary)}</p>
        ${
          (item.evidence || []).length > 0
            ? `<div class="sub-list"><strong>支持证据 (Evidence)</strong><ul>${item.evidence.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul></div>`
            : ''
        }
        ${
          (item.counterEvidence || []).length > 0
            ? `<div class="sub-list"><strong>反证 / 局限 (Counter-Evidence)</strong><ul>${item.counterEvidence.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul></div>`
            : ''
        }
        ${
          (item.recommendations || []).length > 0
            ? `<div class="sub-list"><strong>优化建议 (Recommendations)</strong><ul>${item.recommendations.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul></div>`
            : ''
        }
      </div>`,
    )
    .join('');

  const expRows = (report.diagnostics.experiments || [])
    .map(
      (exp) => `
      <tr>
        <td>${escapeHtml(exp.name)}</td>
        <td class="mono">${escapeHtml(exp.variableChanged)}: ${escapeHtml(exp.baselineValue)} → ${escapeHtml(exp.experimentValue)}</td>
        <td class="num">${formatNum(exp.baselineFrameTimeP95Ms, 2)} ms</td>
        <td class="num">${formatNum(exp.experimentFrameTimeP95Ms, 2)} ms</td>
        <td class="num">${exp.deltaFrameTimeP95Pct >= 0 ? '+' : ''}${formatNum(exp.deltaFrameTimeP95Pct, 1)}%</td>
        <td><span class="badge ${exp.supportsHypothesis ? 'badge-pass' : 'badge-warn'}">${exp.supportsHypothesis ? '支持假设' : '未显著改善'}</span></td>
      </tr>`,
    )
    .join('');

  const stageRows = (report.stages || [])
    .map((s) => {
      const errs = sumErrors(s.errors);
      const badgeCls =
        s.status === 'passed'
          ? 'badge-pass'
          : s.status === 'warn'
            ? 'badge-warn'
            : 'badge-fail';
      const gpuStr =
        s.gpuTimingAvailable && s.gpuFrameP95Ms !== null
          ? `${Number(s.gpuFrameP95Ms).toFixed(2)} ms`
          : 'Unavailable';
      const estMb =
        s.estimatedGpuBytes !== null && s.estimatedGpuBytes !== undefined
          ? `${(s.estimatedGpuBytes / (1024 * 1024)).toFixed(1)} MB`
          : 'N/A';

      return `
        <tr>
          <td class="num">${s.index}</td>
          <td class="mono accent">${escapeHtml(s.id)}</td>
          <td>${escapeHtml(s.title)}</td>
          <td><span class="badge ${badgeCls}">${escapeHtml(String(s.status).toUpperCase())}</span></td>
          <td class="num">${((s.durationMs || 0) / 1000).toFixed(2)}s</td>
          <td class="num strong">${formatNum(s.fpsAvg, 1)}</td>
          <td class="num">${formatNum(s.frameTimeP50Ms, 2)} / ${formatNum(s.frameTimeP95Ms, 2)} / ${formatNum(s.frameTimeP99Ms, 2)}</td>
          <td class="num">${formatNum(s.cpuMainP95Ms, 2)} ms</td>
          <td class="num">${escapeHtml(gpuStr)}</td>
          <td class="num">${formatInt(s.drawCalls)}</td>
          <td class="num">${formatInt(s.triangles)}</td>
          <td class="num">${escapeHtml(estMb)}</td>
          <td class="num ${errs === 0 ? 'good' : 'bad'}">${errs}</td>
        </tr>`;
    })
    .join('');

  const unitRows = vitestSummary.files
    .map((f) => {
      const rate = f.total > 0 ? `${((f.passed / f.total) * 100).toFixed(0)}%` : '—';
      const badgeCls = f.failed === 0 ? 'badge-pass' : 'badge-fail';
      return `
        <tr>
          <td class="mono">${escapeHtml(f.file)}</td>
          <td><span class="badge ${badgeCls}">${f.failed === 0 ? 'PASS' : 'FAIL'}</span></td>
          <td class="num">${f.passed}</td>
          <td class="num">${f.failed}</td>
          <td class="num">${f.total}</td>
          <td class="num">${rate}</td>
          <td class="num">${f.durationMs} ms</td>
        </tr>`;
    })
    .join('');

  const e2eRows = playwrightSummary.specs
    .map(
      (sp) => `
      <tr>
        <td>${escapeHtml(sp.title)}</td>
        <td><span class="badge ${sp.ok ? 'badge-pass' : 'badge-fail'}">${sp.ok ? 'PASS' : 'FAIL'}</span></td>
        <td class="num">${(sp.durationMs / 1000).toFixed(1)}s</td>
      </tr>`,
    )
    .join('');

  const screenshotCards = SCREENSHOT_META.map(
    (shot) => `
      <figure class="shot-card">
        <img src="./screenshots/${escapeHtml(shot.file)}" alt="${escapeHtml(shot.title)}" />
        <figcaption class="shot-cap">
          <strong>${escapeHtml(shot.title)}</strong>
          ${escapeHtml(shot.caption)}
        </figcaption>
      </figure>`,
  ).join('');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>CityCraft WebGPU Bench — 自动化评估与验证报告</title>
  <style>
    :root {
      --bg: #0a0f17;
      --surface: #0e1621;
      --panel: #111a26;
      --line: #243244;
      --text: #e6f0fa;
      --dim: #b0c4db;
      --muted: #7c93ae;
      --cyan: #42d7e8;
      --blue: #5d9cff;
      --green: #55d69e;
      --yellow: #f3c969;
      --red: #ff727c;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 28px 32px 56px;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      font-variant-numeric: tabular-nums;
      line-height: 1.5;
    }
    .container { max-width: 1420px; margin: 0 auto; display: flex; flex-direction: column; gap: 20px; }
    .banner {
      background: linear-gradient(135deg, #0e1621 0%, #111a26 65%, rgba(66,215,232,0.12) 100%);
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 22px 24px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .banner-top { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 16px; }
    .banner h1 { margin: 0; font-size: 22px; font-weight: 700; }
    .sub { font-size: 12.5px; color: var(--muted); margin-top: 4px; }
    .verdict-pill {
      padding: 7px 16px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 700;
      letter-spacing: 0.05em;
    }
    .verdict-pass { background: rgba(85, 214, 158, 0.14); color: var(--green); border: 1px solid rgba(85, 214, 158, 0.45); }
    .verdict-fail { background: rgba(255, 114, 124, 0.14); color: var(--red); border: 1px solid rgba(255, 114, 124, 0.45); }
    .meta-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      gap: 10px 18px;
      padding-top: 12px;
      border-top: 1px solid var(--line);
      font-size: 12.5px;
    }
    .meta-item span { display: block; color: var(--muted); font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; }
    .meta-item strong { color: var(--text); font-weight: 600; }
    .kpi-strip { display: grid; grid-template-columns: repeat(5, 1fr); gap: 14px; }
    .grid-4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
    .kpi {
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 14px 16px;
    }
    .kpi-label { font-size: 11.5px; color: var(--muted); }
    .kpi-val { font-size: 22px; font-weight: 700; margin-top: 4px; color: var(--text); }
    .kpi-sub { font-size: 11.5px; color: var(--muted); margin-top: 2px; }
    .section {
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 20px 22px;
    }
    .section h2 {
      margin: 0 0 14px;
      font-size: 16px;
      font-weight: 600;
      color: var(--cyan);
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 1px solid var(--line);
      padding-bottom: 8px;
    }
    .section h2 small { color: var(--muted); font-weight: 400; font-size: 12px; }
    .charts-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
    .chart-box {
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 14px 16px;
    }
    .chart-box h3 { margin: 0 0 8px; font-size: 13px; color: var(--dim); font-weight: 600; }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    th, td { padding: 9px 10px; border-bottom: 1px solid var(--line); text-align: left; white-space: nowrap; }
    th { color: var(--muted); font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; background: var(--panel); }
    .num { text-align: right; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .accent { color: var(--cyan); font-weight: 600; }
    .strong { font-weight: 700; }
    .good { color: var(--green); font-weight: 600; }
    .bad { color: var(--red); font-weight: 700; }
    .muted { color: var(--muted); font-size: 12px; }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.04em;
    }
    .badge-pass { background: rgba(85, 214, 158, 0.14); color: var(--green); border: 1px solid rgba(85, 214, 158, 0.4); }
    .badge-warn { background: rgba(243, 201, 105, 0.14); color: var(--yellow); border: 1px solid rgba(243, 201, 105, 0.4); }
    .badge-fail { background: rgba(255, 114, 124, 0.14); color: var(--red); border: 1px solid rgba(255, 114, 124, 0.4); }
    .chip {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 6px;
      background: rgba(66, 215, 232, 0.1);
      color: var(--cyan);
      border: 1px solid rgba(66, 215, 232, 0.25);
    }
    .diag-card {
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 16px;
      margin-bottom: 12px;
    }
    .diag-head { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
    .sub-list { margin-top: 8px; font-size: 12.5px; color: var(--dim); }
    .sub-list ul { margin: 4px 0 0; padding-left: 18px; }
    .gallery { display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; }
    .shot-card {
      margin: 0;
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: 10px;
      overflow: hidden;
    }
    .shot-card img { width: 100%; height: auto; display: block; border-bottom: 1px solid var(--line); }
    .shot-cap { padding: 10px 12px; font-size: 12px; color: var(--muted); }
    .shot-cap strong { display: block; color: var(--text); margin-bottom: 2px; font-size: 12.5px; }
    .empty-note { color: var(--muted); padding: 12px; background: var(--panel); border-radius: 8px; }
    @media (max-width: 1024px) {
      .kpi-strip, .grid-4 { grid-template-columns: repeat(2, 1fr); }
      .charts-grid, .gallery { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <div class="container">
    <header class="banner">
      <div class="banner-top">
        <div>
          <h1>CityCraft WebGPU Bench — 自动化评估与验证报告</h1>
          <div class="sub">
            Pure WebGPU / WGSL · Schema v${escapeHtml(report.schemaVersion)} · isRealMeasurement: ${String(report.isRealMeasurement)} ·
            Report ID: <code>${escapeHtml(report.reportId)}</code> · Generated ${escapeHtml(report.finishedAt)}
          </div>
        </div>
        <div class="verdict-pill ${overallPass ? 'verdict-pass' : 'verdict-fail'}">
          GATE: ${overallPass ? 'PASS' : 'FAIL'} · VERDICT: ${escapeHtml(report.verdict.toUpperCase())}
        </div>
      </div>

      <div class="meta-grid">
        <div class="meta-item"><span>WebGPU Adapter / GPU</span><strong>${escapeHtml(gpuLabel)}</strong></div>
        <div class="meta-item"><span>Vendor / Architecture</span><strong>${escapeHtml(info.vendor || '—')} / ${escapeHtml(info.architecture || '—')}</strong></div>
        <div class="meta-item"><span>Platform / Browser</span><strong>${escapeHtml(report.deviceReport?.platform || '—')} · ${escapeHtml(report.deviceReport?.browser || '—')} ${escapeHtml(report.deviceReport?.browserVersion || '')}</strong></div>
        <div class="meta-item"><span>Timestamp Query</span><strong>${report.preflight?.timestampQueryAvailable ? 'Supported' : 'Unavailable'}</strong></div>
        <div class="meta-item"><span>Profile &amp; Resolution</span><strong>${escapeHtml(report.testProfile)} · ${report.config.resolution[0]}×${report.config.resolution[1]}</strong></div>
        <div class="meta-item"><span>Total Duration</span><strong>${(report.durationMs / 1000).toFixed(2)} s</strong></div>
      </div>
    </header>

    <section class="kpi-strip">
      <div class="kpi">
        <div class="kpi-label">评估结论 (Verdict)</div>
        <div class="kpi-val ${overallPass ? 'good' : 'bad'}">${escapeHtml(report.verdict.toUpperCase())}</div>
        <div class="kpi-sub">Integrity: ${escapeHtml(report.integrity.dataCompleteness.toUpperCase())}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Unit Tests (Vitest)</div>
        <div class="kpi-val good">${vitestSummary.numPassedTests} / ${vitestSummary.numTotalTests}</div>
        <div class="kpi-sub">${vitestSummary.files.length} files</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">E2E Specs (Playwright)</div>
        <div class="kpi-val good">${playwrightSummary.passed} / ${playwrightSummary.total}</div>
        <div class="kpi-sub">Live Chrome WebGPU</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">11 阶段完成度</div>
        <div class="kpi-val good">${sum.completedStageCount} / ${sum.totalStageCount}</div>
        <div class="kpi-sub">FPS P50: ${formatNum(sum.overallFpsP50, 1)} · P95: ${formatNum(sum.overallFrameTimeP95Ms, 2)} ms</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">WebGPU Errors</div>
        <div class="kpi-val ${totalWebGpuErrors === 0 ? 'good' : 'bad'}">${totalWebGpuErrors}</div>
        <div class="kpi-sub">Lost / Val / Shader / Alloc</div>
      </div>
    </section>

    <section class="section">
      <h2>
        <span>城市容量预算 · City Capacity Budget (${escapeHtml(report.capacityAssessment.primaryArchetype)})</span>
        <small>Status: ${escapeHtml(report.capacityAssessment.capacityStatus.toUpperCase())} · Safety Margin ${report.config.safetyMarginPct}%</small>
      </h2>
      <div class="grid-4" style="margin-bottom: 14px;">${budgetCards}</div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th class="num">Step</th>
              <th>原型</th>
              <th>阶段</th>
              <th class="num">倍率</th>
              <th class="num">建筑 / 树木 / 车辆</th>
              <th class="num">FPS Avg</th>
              <th class="num">P95 Frame</th>
              <th class="num">CPU P95</th>
              <th class="num">Est. GPU</th>
              <th>判定</th>
            </tr>
          </thead>
          <tbody>${searchStepRows}</tbody>
        </table>
      </div>
    </section>

    <section class="section">
      <h2>
        <span>性能瓶颈诊断与对照实验 · Bottleneck Evidence</span>
        <small>Primary: ${escapeHtml(report.diagnostics.primaryBottleneck)} · Confidence: ${escapeHtml(report.diagnostics.confidence.toUpperCase())}</small>
      </h2>
      ${diagCards}
      ${
        expRows
          ? `<div class="table-wrap" style="margin-top:12px;">
              <table>
                <thead>
                  <tr>
                    <th>单变量对照实验</th>
                    <th>变量调整</th>
                    <th class="num">基线 P95</th>
                    <th class="num">实验 P95</th>
                    <th class="num">变化幅度</th>
                    <th>结论</th>
                  </tr>
                </thead>
                <tbody>${expRows}</tbody>
              </table>
            </div>`
          : ''
      }
    </section>

    <section class="section">
      <h2>
        <span>性能图表 · Visual Performance Charts</span>
        <small>Inline SVG · Offline Zero-CDN</small>
      </h2>
      <div class="charts-grid">
        <div class="chart-box">
          <h3>FPS Avg by Stage</h3>
          ${buildFpsSvgChart(report.stages || [], report.config.targetFps)}
        </div>
        <div class="chart-box">
          <h3>Frame P95 vs CPU P95 vs GPU P95 (ms)</h3>
          ${buildP95SvgChart(report.stages || [])}
        </div>
      </div>
    </section>

    <section class="section">
      <h2>
        <span>11 阶段实测明细 · Real WebGPU Stage Measurements</span>
        <small>Profile: ${escapeHtml(report.testProfile)} · Resolution: ${report.config.resolution[0]}×${report.config.resolution[1]}</small>
      </h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th class="num">#</th>
              <th>ID</th>
              <th>Stage</th>
              <th>Status</th>
              <th class="num">Duration</th>
              <th class="num">FPS Avg</th>
              <th class="num">P50 / P95 / P99 (ms)</th>
              <th class="num">CPU P95</th>
              <th class="num">GPU P95</th>
              <th class="num">Draws</th>
              <th class="num">Triangles</th>
              <th class="num">Est. GPU</th>
              <th class="num">Errors</th>
            </tr>
          </thead>
          <tbody>${stageRows}</tbody>
        </table>
      </div>
    </section>

    <section class="section">
      <h2>
        <span>单元测试与 E2E 验证 · Vitest &amp; Playwright</span>
        <small>Vitest ${vitestSummary.numPassedTests}/${vitestSummary.numTotalTests} · Playwright ${playwrightSummary.passed}/${playwrightSummary.total}</small>
      </h2>
      <div class="charts-grid">
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Vitest File</th>
                <th>Status</th>
                <th class="num">Pass</th>
                <th class="num">Fail</th>
                <th class="num">Total</th>
                <th class="num">Rate</th>
                <th class="num">Time</th>
              </tr>
            </thead>
            <tbody>${unitRows}</tbody>
          </table>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Playwright Live WebGPU Spec</th>
                <th>Status</th>
                <th class="num">Duration</th>
              </tr>
            </thead>
            <tbody>${e2eRows}</tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="section">
      <h2>
        <span>真实 WebGPU 验证截图 · Captured Screenshots (5)</span>
        <small>1440×900 Live Chrome WebGPU E2E</small>
      </h2>
      <div class="gallery">${screenshotCards}</div>
    </section>
  </div>
</body>
</html>
`;
}

async function main() {
  const binDir = path.join(PROJECT_ROOT, 'node_modules', '.bin');
  const bin = (name) => path.join(binDir, name);

  await runStep('1/4 Typecheck', bin('tsc'), ['--noEmit']);
  await runStep('2/4 Vitest Unit Tests', bin('vitest'), [
    'run',
    '--reporter=default',
    '--reporter=json',
    '--outputFile=docs/results/latest/vitest-results.json',
  ]);
  await runStep('3/4 Production Build (tsc -b)', bin('tsc'), ['-b']);
  await runStep('3/4 Production Build (vite)', bin('vite'), ['build']);
  const e2eRun = await runStep('4/4 Playwright Live WebGPU E2E', bin('playwright'), [
    'test',
  ]);

  const vitestJson = readJsonIfExists(
    path.join(RESULTS_DIR, 'vitest-results.json'),
  );
  const pwJson = readJsonIfExists(
    path.join(RESULTS_DIR, 'playwright-results.json'),
  );

  const vitestSummary = parseVitestSummary(vitestJson);
  const playwrightSummary = parsePlaywrightSummary(pwJson);

  const assessmentReport =
    extractMarkerJson(e2eRun.stdout, 'ASSESSMENT_REPORT_JSON:') ||
    extractMarkerFromPlaywrightReport(pwJson, 'ASSESSMENT_REPORT_JSON:');

  if (!assessmentReport) {
    throw new Error(
      'Failed to parse ASSESSMENT_REPORT_JSON from Playwright E2E output.',
    );
  }

  const totalWebGpuErrors =
    (assessmentReport.summary?.deviceLostCount || 0) +
    (assessmentReport.summary?.validationErrorCount || 0) +
    (assessmentReport.summary?.shaderErrorCount || 0) +
    (assessmentReport.summary?.allocationErrorCount || 0);

  const overallPass =
    vitestSummary.success &&
    vitestSummary.numFailedTests === 0 &&
    playwrightSummary.failed === 0 &&
    playwrightSummary.total >= 2 &&
    assessmentReport.schemaVersion === '1.2.0' &&
    assessmentReport.isRealMeasurement === true &&
    assessmentReport.status === 'completed' &&
    (assessmentReport.verdict === 'pass' ||
      assessmentReport.verdict === 'warn') &&
    totalWebGpuErrors === 0;

  // 1. Write docs/results/latest/report.json & public/latest-assessment-report.json
  const reportJsonStr = JSON.stringify(assessmentReport, null, 2) + '\n';
  fs.writeFileSync(path.join(RESULTS_DIR, 'report.json'), reportJsonStr, 'utf8');
  fs.writeFileSync(
    path.join(PUBLIC_DIR, 'latest-assessment-report.json'),
    reportJsonStr,
    'utf8',
  );

  // 2. Write docs/results/latest/scenarios.csv (16-col CSV)
  fs.writeFileSync(
    path.join(RESULTS_DIR, 'scenarios.csv'),
    buildScenariosCsv(assessmentReport),
    'utf8',
  );

  // 3. Write docs/results/latest/summary.md
  const md = buildMarkdownSummary({
    report: assessmentReport,
    vitestSummary,
    playwrightSummary,
    overallPass,
  });
  fs.writeFileSync(path.join(RESULTS_DIR, 'summary.md'), md, 'utf8');

  // 4. Write docs/results/latest/test-report.html
  const htmlPath = path.join(RESULTS_DIR, 'test-report.html');
  const html = buildHtmlReport({
    report: assessmentReport,
    vitestSummary,
    playwrightSummary,
    overallPass,
  });
  fs.writeFileSync(htmlPath, html, 'utf8');

  // 5. Copy all 5 screenshots into artifact directory
  if (ARTIFACT_DIR) {
    fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
    for (const shot of SCREENSHOT_META) {
      const src = path.join(SCREENSHOTS_DIR, shot.file);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(ARTIFACT_DIR, shot.file));
      } else {
        console.warn(`[run-auto-tests] Missing screenshot: ${src}`);
      }
    }
  }

  console.log('\n=== Auto-Test Suite Summary ===');
  console.log(`Overall Gate     : ${overallPass ? 'PASS' : 'FAIL'}`);
  console.log(`Assessment       : ${assessmentReport.verdict.toUpperCase()} (${assessmentReport.status}, schema v${assessmentReport.schemaVersion})`);
  console.log(
    `Vitest Units     : ${vitestSummary.numPassedTests}/${vitestSummary.numTotalTests} (${vitestSummary.files.length} files)`,
  );
  console.log(
    `Playwright E2E   : ${playwrightSummary.passed}/${playwrightSummary.total}`,
  );
  console.log(
    `WebGPU Stages    : ${assessmentReport.summary.completedStageCount}/${assessmentReport.summary.totalStageCount} (${totalWebGpuErrors} WebGPU errors)`,
  );
  console.log(`Capacity Status  : ${assessmentReport.capacityAssessment.capacityStatus}`);
  console.log(`Primary Bottle.  : ${assessmentReport.diagnostics.primaryBottleneck} (${assessmentReport.diagnostics.confidence})`);
  console.log(`Report JSON      : docs/results/latest/report.json`);
  console.log(`Public JSON      : public/latest-assessment-report.json`);
  console.log(`Scenarios CSV    : docs/results/latest/scenarios.csv`);
  console.log(`Summary MD       : docs/results/latest/summary.md`);
  console.log(`HTML Report      : docs/results/latest/test-report.html`);
  console.log(`Screenshots Dir  : docs/results/latest/screenshots/`);
  if (ARTIFACT_DIR) {
    console.log(`Artifact Dir     : ${ARTIFACT_DIR}`);
  }

  if (!overallPass) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('\n[run-auto-tests] ERROR:', err.message);
  process.exit(1);
});
