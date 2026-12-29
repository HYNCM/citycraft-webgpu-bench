import type { AppState } from '../app-state.js';

export interface GuidePageCallbacks {
  onGoToPage: (page: 'overview' | 'runner' | 'ceiling' | 'settings') => void;
}

export class GuidePage {
  private readonly container: HTMLElement;
  private readonly callbacks: GuidePageCallbacks;
  private mounted = false;

  constructor(container: HTMLElement, callbacks: GuidePageCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  private ensureMounted(): void {
    if (this.mounted) {
      return;
    }
    this.mounted = true;

    this.container.innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">使用说明与操作指南</h1>
          <p class="page-desc">帮助首次使用者快速完成环境检查、运行基准评估或资源上限探测，并正确解读测试报告。</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-ghost" data-guide-nav="settings">⚙ 调整测试配置</button>
          <button type="button" class="btn btn-ghost" data-guide-nav="ceiling">⚡ 去测资源上限</button>
          <button type="button" class="btn btn-primary" data-guide-nav="runner">▶ 去跑一键评估</button>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">3 步快速开始</h3>
            <span class="card-subtitle">纯本地浏览器 GPU 实测，所有数据均在本地生成，不上传任何设备或测试信息</span>
          </div>
          <span class="badge badge-cyan">QUICK START</span>
        </div>
        <div class="grid-3">
          <div class="card-subtle">
            <div class="guide-step-head">
              <span class="guide-step-num">1</span>
              <strong>检查运行环境</strong>
            </div>
            <ul class="guide-list">
              <li>使用桌面版 <strong>Chrome / Edge (113+)</strong> 打开页面。</li>
              <li>确认左下角 <strong>WebGPU 运行状态</strong> 为绿灯（显示当前 GPU 与 <code>TS: On</code>）。</li>
              <li>笔记本电脑建议<strong>插电</strong>并关闭省电模式；测试期间保持浏览器窗口在前台，勿最小化或切换标签页。</li>
            </ul>
          </div>
          <div class="card-subtle">
            <div class="guide-step-head">
              <span class="guide-step-num">2</span>
              <strong>选择测试模式与档位</strong>
            </div>
            <ul class="guide-list">
              <li>想测<strong>综合城市推荐规模与瓶颈归因</strong>：去「自动化测试」运行 11 阶段一键评估。</li>
              <li>想测<strong>单项硬件极限（建筑/植被/Draw/Compute/显存池）</strong>：去「资源上限」直接探测。</li>
              <li>如需贴近真实 3D 游戏负载，开启<strong>「真实游戏画质档」</strong>，并按需选择 30 FPS 或 60 FPS 目标门槛。</li>
            </ul>
          </div>
          <div class="card-subtle">
            <div class="guide-step-head">
              <span class="guide-step-num">3</span>
              <strong>查看安全预算与导出报告</strong>
            </div>
            <ul class="guide-list">
              <li>评估完成后在「城市容量」「瓶颈诊断」「测试报告」查看 <strong>80% 安全预算</strong>与瓶颈证据链。</li>
              <li>资源上限探测可在「资源上限」页面点击任意维度卡片查看负载缩放曲线与分 Pass 耗时。</li>
              <li>支持一键导出 <code>report.json</code>（v1.3.0）、离线暗色 <code>report.html</code>、<code>scenarios.csv</code> 及原始帧采样 CSV。</li>
            </ul>
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <div>
              <h3 class="card-title">模式 A：自动化测试（11 阶段一键评估）</h3>
              <span class="card-subtitle">适合：评估设备能否稳定运行目标城市规模，并定位性能瓶颈</span>
            </div>
            <span class="badge badge-blue">FULL BENCH</span>
          </div>
          <div class="kv-list">
            <div class="kv-row">
              <span class="kv-key">测试内容</span>
              <span class="kv-val">Stage 0 环境预检 + Stage 1–9 独立微基准 + Stage 10 容量搜索与 A/B 对照</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">典型耗时</span>
              <span class="kv-val">Quick 约 30–60 秒 · Standard 约 2–3 分钟</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">核心输出</span>
              <span class="kv-val">30 / 60 FPS 推荐建筑/植被/车辆/行人预算 + 瓶颈归因结论</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">运行控制</span>
              <span class="kv-val">支持随时暂停/恢复（暂停区间不计入统计）或中止生成部分报告</span>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <div>
              <h3 class="card-title">模式 B：资源上限（6 维极限探测）</h3>
              <span class="card-subtitle">适合：摸清当前设备在各维度的硬上限、性能拐点与安全预算</span>
            </div>
            <span class="badge badge-green">CEILING PROBE</span>
          </div>
          <div class="kv-list">
            <div class="kv-row">
              <span class="kv-key">6 大探测维度</span>
              <span class="kv-val">最大建筑 / 最大植被 / Draw Call / Compute 代理 / 城市倍率 / GPU Buffer 池</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">搜索算法</span>
              <span class="kv-val">指数倍增试探 → 二分细化定位拐点 → 3 轮候选复验验证稳定性</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">安全保护</span>
              <span class="kv-val">Buffer 池探测在 <code>out-of-memory</code> ErrorScope 保护下运行并立即释放</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">核心输出</span>
              <span class="kv-val">实测极限值、80% 安全预算、首败点与实时缩放曲线</span>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">关键配置与画质档位说明</h3>
            <span class="card-subtitle">可在「测试配置」或「资源上限」页面随时调整</span>
          </div>
        </div>
        <div class="grid-2">
          <div class="kv-list">
            <div class="kv-row">
              <span class="kv-key">标准基准档 (standard)</span>
              <span class="kv-val">轻量几何体 + 标准纹理，适合横向对比底层提交与剔除吞吐</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">真实游戏画质档 (realistic-game)</span>
              <span class="kv-val">启用高面数 LOD0 模型 + 2048² 实时阴影 Pass + 4K (13 级 Mipmap) PBR 贴图集</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">目标帧率与 VSync 容差</span>
              <span class="kv-val">硬件 GPU P95 严格 ≤ 16.7 / 33.3 ms；Frame P95 容差 ≤ 17.5 / 34.3 ms 避免刷新率量化误判</span>
            </div>
          </div>
          <div class="kv-list">
            <div class="kv-row">
              <span class="kv-key">拐点判定准则（推荐默认）</span>
              <span class="kv-val"><strong>优先硬件 GPU P95</strong>：借助 <code>timestamp-query</code> 在 VSync 屏幕上也能真实测出显卡极限</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">3 套城市模板</span>
              <span class="kv-val"><code>Compact-Dense</code>（高密）/ <code>Balanced-City</code>（均衡）/ <code>Sprawling</code>（低密广域）</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">安全缓冲池上限</span>
              <span class="kv-val">可选 512 / 1024 / 2048 MB，控制显存池探测的最大分配总量以防驱动卡死</span>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">指标与状态标签速查</h3>
            <span class="card-subtitle">读懂报告里的每一项数字与徽章含义</span>
          </div>
        </div>
        <div class="table-wrap" style="margin-bottom: 14px;">
          <table class="lab-table">
            <thead>
              <tr>
                <th>名称 / 标签</th>
                <th>含义说明</th>
                <th>参考建议</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td class="mono">GPU P95</td>
                <td>95% 帧的硬件 GPU 实际渲染/计算耗时（依赖 <code>timestamp-query</code>）</td>
                <td>最能真实反映显卡负载；60 FPS 门槛为 ≤ 16.7 ms，30 FPS 为 ≤ 33.3 ms</td>
              </tr>
              <tr>
                <td class="mono">Frame P95</td>
                <td>95% 帧的端到端帧间隔（受显示器 VSync 刷新周期影响，如 60Hz=16.7ms / 120Hz=8.3ms）</td>
                <td>已内置 VSync 量化容差（≤ 17.5 ms / ≤ 34.3 ms），不与硬件 GPU P95 混淆</td>
              </tr>
              <tr>
                <td class="mono">Est. GPU / Tracked GPU Bytes</td>
                <td>应用内已追踪的 WebGPU Buffer 与 Texture 内存峰值估算</td>
                <td>仅代表当前 WebGPU 上下文资源占用，<strong>不等同于系统物理显存总量</strong></td>
              </tr>
              <tr>
                <td><span class="badge badge-green">CAPACITY-FOUND</span></td>
                <td>成功测出性能拐点并通过 3 轮复验，<code>measuredMax</code> 与 80% 安全预算可信度高</td>
                <td>实际项目建议按 <strong>80% 安全预算</strong>规划同屏资源上限</td>
              </tr>
              <tr>
                <td><span class="badge badge-cyan">SAFE-CAP</span></td>
                <td>达到安全探测上限仍满足帧率预算，尚未触及性能拐点</td>
                <td>说明该维度在本机仍有充足余量，非瓶颈所在</td>
              </tr>
              <tr>
                <td><span class="badge badge-yellow">UNSTABLE</span></td>
                <td>候选阈值在 3 轮复验中波动较大或出现个别不达标</td>
                <td>可能存在后台抢占、温控降频或临界抖动，建议取更保守档位重测</td>
              </tr>
              <tr>
                <td><span class="badge badge-yellow">NOT-REACHED</span> / <span class="badge badge-red">ERROR-STOPPED</span></td>
                <td>最低起步档即未达到目标帧率，或探测过程中触发 GPU/OOM 限制</td>
                <td>可尝试切换至 30 FPS、关闭真实游戏画质档或降低分辨率后再测</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="notice">
          导出文件说明：<code>report.json</code> 包含完整结构化数据（Schema <code>v1.3.0</code>）；<code>report.html</code> 可直接离线打开分享；<code>frame-samples.csv</code> 与 <code>gpu-pass-samples.csv</code> 提供原始逐帧及分 Pass 采样用于深度分析。
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">常见问题与注意事项（FAQ）</h3>
            <span class="card-subtitle">排查异常环境与结果解读疑问</span>
          </div>
        </div>
        <div class="grid-2">
          <div class="guide-faq-item">
            <div class="guide-faq-q">1. 提示「WebGPU 不可用」怎么办？</div>
            <p class="guide-faq-a">请确认使用最新版桌面 Chrome / Edge（113+），并在浏览器设置中开启「使用图形加速/硬件加速」。本工具坚持纯 WebGPU，不会静默回退到 WebGL。</p>
          </div>
          <div class="guide-faq-item">
            <div class="guide-faq-q">2. 为什么报告里 macOS 版本显示为 10.15.7？</div>
            <p class="guide-faq-a">这是 Chrome 浏览器 User-Agent Reduction 隐私机制对 macOS 版本号的固定冻结值（<code>OS_UA_VERSION_FROZEN</code>），并非系统版本识别错误，不影响 Metal-3 实测精度。</p>
          </div>
          <div class="guide-faq-item">
            <div class="guide-faq-q">3. 为什么测试时不能切到后台或最小化窗口？</div>
            <p class="guide-faq-a">浏览器在页面隐藏或最小化时会主动限制 <code>requestAnimationFrame</code> 帧率并挂起 GPU 调度，导致采样失真并被异常检测器标记为无效样本。</p>
          </div>
          <div class="guide-faq-item">
            <div class="guide-faq-q">4. 安全可分配 GPU Buffer 上限会卡死电脑吗？</div>
            <p class="guide-faq-a">不会。探测在您设定的安全上限（512 / 1024 / 2048 MB）内逐块申请并受 <code>out-of-memory</code> ErrorScope 保护，每轮结束后会立即销毁全部测试 Buffer。</p>
          </div>
        </div>
      </div>
    `;

    this.container
      .querySelectorAll<HTMLElement>('[data-guide-nav]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = btn.getAttribute('data-guide-nav') as
            | 'overview'
            | 'runner'
            | 'ceiling'
            | 'settings'
            | null;
          if (target) {
            this.callbacks.onGoToPage(target);
          }
        });
      });
  }

  render(_state: AppState): void {
    this.ensureMounted();
  }
}
