import {
  escapeHtml,
  type AppState,
} from '../app-state.js';
import type {
  AssessmentConfig,
  CityArchetypeId,
  TestModePreset,
} from '../../benchmarks/assessment-types.js';
import type { QualityTier } from '../../data/schemas/types.js';

export interface SettingsPageCallbacks {
  onSelectMode: (mode: TestModePreset) => void;
  onSaveConfig: (patch: Partial<AssessmentConfig>) => void;
  onNotify: (message: string, type?: 'info' | 'success' | 'warn' | 'error') => void;
}

const ARCHETYPES: Array<{
  id: CityArchetypeId;
  title: string;
  subtitle: string;
  detail: string;
}> = [
  {
    id: 'compact',
    title: 'Compact-Dense',
    subtitle: '高密度核心区 (CBD)',
    detail: '密集高层建筑、高遮挡与高顶点密度，重点考察建筑实例化与剔除效率。',
  },
  {
    id: 'balanced',
    title: 'Balanced-City',
    subtitle: '均衡型城市 (默认)',
    detail: '建筑、植被、道路、车辆与行人均衡分布，反映综合城市运行负载。',
  },
  {
    id: 'sprawl',
    title: 'Sprawling-LowDensity',
    subtitle: '广域低密区 (郊区/生态)',
    detail: '大范围道路网、大量植被与广域 Chunk 驻留，重点考察流式加载与 Overdraw。',
  },
];

export class SettingsPage {
  private readonly container: HTMLElement;
  private readonly callbacks: SettingsPageCallbacks;

  constructor(container: HTMLElement, callbacks: SettingsPageCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  render(state: AppState): void {
    const cfg = state.config;
    const resStr = `${cfg.resolution[0]}x${cfg.resolution[1]}`;

    this.container.innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">测试配置</h1>
          <p class="page-desc">选择城市原型、评估模式、目标帧率、分辨率与采样参数。</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-primary" data-testid="btn-save-settings" data-action="save-settings">保存配置</button>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">城市原型 (City Archetype)</h3>
            <span class="card-subtitle">选择容量搜索与综合场景的主城市负载模型</span>
          </div>
        </div>
        <div class="grid-3">
          ${ARCHETYPES.map(
            (arch) => `
              <button
                type="button"
                class="archetype-card ${cfg.primaryArchetype === arch.id ? 'selected' : ''}"
                data-archetype="${arch.id}"
              >
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
                  <strong>${escapeHtml(arch.title)}</strong>
                  ${cfg.primaryArchetype === arch.id ? '<span class="badge badge-cyan">已选</span>' : ''}
                </div>
                <div style="font-size:12px; color:var(--cyan); margin-bottom:6px;">${escapeHtml(arch.subtitle)}</div>
                <div style="font-size:12px; color:var(--text-dim);">${escapeHtml(arch.detail)}</div>
              </button>
            `,
          ).join('')}
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <h3 class="card-title">核心评估参数</h3>
          </div>
          <div style="display:flex; flex-direction:column; gap:14px;">
            <div class="form-group">
              <label class="form-label" for="cfg-mode">测试模式 (Test Mode)</label>
              <select id="cfg-mode" class="form-select">
                <option value="quick" ${cfg.mode === 'quick' ? 'selected' : ''}>Quick · 快速验证 (~0.6s 预热 / 1.2s 采样)</option>
                <option value="standard" ${cfg.mode === 'standard' ? 'selected' : ''}>Standard · 标准评估 (2s 预热 / 5s 采样 × 2)</option>
                <option value="full" ${cfg.mode === 'full' ? 'selected' : ''}>Full · 完整压测 + Soak (5s 预热 / 15s 采样 × 3)</option>
                <option value="custom" ${cfg.mode === 'custom' ? 'selected' : ''}>Custom · 自定义</option>
              </select>
            </div>

            <div class="grid-2">
              <div class="form-group">
                <label class="form-label" for="cfg-target-fps">目标帧率 (Target FPS)</label>
                <select id="cfg-target-fps" class="form-select">
                  <option value="30" ${cfg.targetFps === 30 ? 'selected' : ''}>30 FPS (P95 ≤ 33.3 ms)</option>
                  <option value="45" disabled>45 FPS (暂未独立测量)</option>
                  <option value="60" ${cfg.targetFps === 60 ? 'selected' : ''}>60 FPS (P95 ≤ 16.7 ms)</option>
                </select>
              </div>

              <div class="form-group">
                <label class="form-label" for="cfg-resolution">渲染分辨率</label>
                <select id="cfg-resolution" class="form-select">
                  <option value="1920x1080" ${resStr === '1920x1080' ? 'selected' : ''}>1920×1080 (1080p)</option>
                  <option value="1280x720" ${resStr === '1280x720' ? 'selected' : ''}>1280×720 (720p)</option>
                  <option value="2560x1440" ${resStr === '2560x1440' ? 'selected' : ''}>2560×1440 (1440p)</option>
                </select>
              </div>
            </div>

            <div class="grid-3">
              <div class="form-group">
                <label class="form-label" for="cfg-safety">安全余量 (%)</label>
                <input id="cfg-safety" type="number" min="0" max="50" step="5" class="form-input tabular-nums" value="${cfg.safetyMarginPct}" />
              </div>
              <div class="form-group">
                <label class="form-label" for="cfg-soak">Soak 时长 (秒)</label>
                <input id="cfg-soak" type="number" min="0" max="600" step="10" class="form-input tabular-nums" value="${cfg.soakDurationSeconds ?? 0}" />
              </div>
              <div class="form-group">
                <label class="form-label" for="cfg-seed">固定随机 Seed</label>
                <input id="cfg-seed" type="number" class="form-input mono tabular-nums" value="${cfg.seed}" />
              </div>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <h3 class="card-title">高级选项与硬件备注</h3>
          </div>
          <div style="display:flex; flex-direction:column; gap:14px;">
            <div class="grid-3">
              <div class="form-group">
                <label class="form-label" for="cfg-warmup">预热 (秒)</label>
                <input id="cfg-warmup" type="number" min="0.2" max="30" step="0.2" class="form-input tabular-nums" value="${cfg.warmupSeconds}" />
              </div>
              <div class="form-group">
                <label class="form-label" for="cfg-sample">采样 (秒)</label>
                <input id="cfg-sample" type="number" min="0.5" max="60" step="0.5" class="form-input tabular-nums" value="${cfg.sampleSeconds}" />
              </div>
              <div class="form-group">
                <label class="form-label" for="cfg-repeats">重复次数</label>
                <input id="cfg-repeats" type="number" min="1" max="5" step="1" class="form-input tabular-nums" value="${cfg.repeatCount}" />
              </div>
            </div>

            <div class="toggle-row">
              <div>
                <div style="font-weight:600; font-size:13px; display:flex; align-items:center; gap:8px;">
                  <span>真实游戏画质档（高面数建筑 LOD0 + 2048² 实时阴影 Pass + 4K 贴图集）</span>
                  <span class="badge ${cfg.qualityTier === 'realistic-game' ? 'badge-cyan' : ''}">${cfg.qualityTier === 'realistic-game' ? 'REALISTIC GAME' : 'STANDARD'}</span>
                </div>
                <div style="font-size:11.5px; color:var(--text-muted);">开启后启用高模建筑 LOD0 (~550 tris/栋)、2048² PCF 实时阴影 Pass 与 4K PBR 贴图集 (~212 MB)，充分压测高端 GPU。</div>
              </div>
              <input id="cfg-realistic-game" data-testid="toggle-quality-tier" type="checkbox" ${cfg.qualityTier === 'realistic-game' ? 'checked' : ''} />
            </div>

            <div class="toggle-row">
              <div>
                <div style="font-weight:600; font-size:13px;">附加 60 FPS 独立容量搜索</div>
                <div style="font-size:11.5px; color:var(--text-muted);">开启后在 30 FPS 评估之外额外执行 60 FPS 容量搜索</div>
              </div>
              <input id="cfg-include-60" type="checkbox" ${cfg.include60FpsSearch ? 'checked' : ''} />
            </div>

            <div class="form-group">
              <label class="form-label" for="cfg-notes">硬件 / 测试环境备注 (可选)</label>
              <input
                id="cfg-notes"
                type="text"
                class="form-input"
                placeholder="例如: MacBook Pro M3 Max · 插电 · 外接 4K 显示器"
                value="${escapeHtml(cfg.userProvidedHardwareNotes ?? '')}"
              />
            </div>
          </div>
        </div>
      </div>
    `;

    this.container.querySelectorAll<HTMLElement>('[data-archetype]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const arch = btn.getAttribute('data-archetype') as CityArchetypeId;
        this.callbacks.onSaveConfig({
          primaryArchetype: arch,
          archetypes: [arch],
        });
      });
    });

    this.container
      .querySelector<HTMLSelectElement>('#cfg-mode')
      ?.addEventListener('change', (e) => {
        const mode = (e.target as HTMLSelectElement).value as TestModePreset;
        this.callbacks.onSelectMode(mode);
      });

    this.container
      .querySelector<HTMLInputElement>('#cfg-realistic-game')
      ?.addEventListener('change', (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        const qualityTier: QualityTier = checked ? 'realistic-game' : 'standard';
        this.callbacks.onSaveConfig({ qualityTier });
      });

    this.container
      .querySelector('[data-action="save-settings"]')
      ?.addEventListener('click', () => {
        const mode = (this.container.querySelector<HTMLSelectElement>('#cfg-mode')?.value ??
          cfg.mode) as TestModePreset;
        const targetFpsVal = Number(
          this.container.querySelector<HTMLSelectElement>('#cfg-target-fps')?.value ?? '30',
        );
        const targetFps: 30 | 60 = targetFpsVal === 60 ? 60 : 30;

        const resVal =
          this.container.querySelector<HTMLSelectElement>('#cfg-resolution')?.value ??
          '1920x1080';
        const [w, h] = resVal.split('x').map((n) => Number(n));

        const safetyMarginPct = Number(
          this.container.querySelector<HTMLInputElement>('#cfg-safety')?.value ?? '20',
        );
        const soakVal = Number(
          this.container.querySelector<HTMLInputElement>('#cfg-soak')?.value ?? '0',
        );
        const seed = Number(
          this.container.querySelector<HTMLInputElement>('#cfg-seed')?.value ?? String(cfg.seed),
        );
        const warmupSeconds = Number(
          this.container.querySelector<HTMLInputElement>('#cfg-warmup')?.value ??
            String(cfg.warmupSeconds),
        );
        const sampleSeconds = Number(
          this.container.querySelector<HTMLInputElement>('#cfg-sample')?.value ??
            String(cfg.sampleSeconds),
        );
        const repeatCount = Number(
          this.container.querySelector<HTMLInputElement>('#cfg-repeats')?.value ??
            String(cfg.repeatCount),
        );
        const include60FpsSearch = Boolean(
          this.container.querySelector<HTMLInputElement>('#cfg-include-60')?.checked,
        );
        const realisticGame = Boolean(
          this.container.querySelector<HTMLInputElement>('#cfg-realistic-game')?.checked,
        );
        const qualityTier: QualityTier = realisticGame ? 'realistic-game' : 'standard';
        const notesRaw =
          this.container.querySelector<HTMLInputElement>('#cfg-notes')?.value.trim() ?? '';

        this.callbacks.onSaveConfig({
          mode,
          targetFps,
          qualityTier,
          resolution: [w || 1920, h || 1080],
          safetyMarginPct: Math.max(0, Math.min(50, safetyMarginPct || 0)),
          soakDurationSeconds: soakVal > 0 ? soakVal : undefined,
          seed: Number.isFinite(seed) ? seed : cfg.seed,
          warmupSeconds: Math.max(0.2, warmupSeconds || 0.6),
          sampleSeconds: Math.max(0.5, sampleSeconds || 1.2),
          repeatCount: Math.max(1, Math.min(5, Math.round(repeatCount || 1))),
          include60FpsSearch,
          userProvidedHardwareNotes: notesRaw.length > 0 ? notesRaw : null,
        });
        this.callbacks.onNotify('测试配置已保存', 'success');
      });
  }
}
