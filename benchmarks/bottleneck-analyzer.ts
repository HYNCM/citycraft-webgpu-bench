import type { MemoryBudgetLevel } from '../data/schemas/types.js';
import type {
  AssessmentStageRecord,
  BottleneckCategory,
  BottleneckConfidence,
  BottleneckExperiment,
  BottleneckItem,
  CapacitySearchStep,
  DiagnosticsReport,
} from './assessment-types.js';

export interface AnalyzeBottlenecksInput {
  stages: readonly AssessmentStageRecord[];
  searchSteps: readonly CapacitySearchStep[];
  experiments: readonly BottleneckExperiment[];
  timestampQueryAvailable: boolean;
  peakGpuBytes: number;
  memoryBudgetLevel: MemoryBudgetLevel;
  targetFps?: 30 | 60;
}

const GPU_BOUND_CATEGORIES: ReadonlySet<BottleneckCategory> = new Set([
  'gpu-vertex-geometry',
  'gpu-fragment-overdraw',
  'gpu-compute',
]);

const NO_TIMESTAMP_LIMITATION =
  'GPU Timestamp Query 不可用，仅依据 CPU 与对照实验给出有限置信度诊断，不直接断言 GPU-bound';

const MEMORY_API_LIMITATION =
  'WebGPU 不提供系统真实显存总量或剩余显存查询接口，内存压力仅基于应用内可追踪 Buffer/Texture 估算';

function capConfidence(
  category: BottleneckCategory,
  raw: BottleneckConfidence,
  timestampQueryAvailable: boolean,
): BottleneckConfidence {
  if (!timestampQueryAvailable && GPU_BOUND_CATEGORIES.has(category) && raw === 'high') {
    return 'medium';
  }
  return raw;
}

function findStage(
  stages: readonly AssessmentStageRecord[],
  id: string,
): AssessmentStageRecord | undefined {
  return stages.find((s) => s.id === id && s.frameTimeP95Ms !== null);
}

interface CandidateScore {
  category: BottleneckCategory;
  score: number;
  confidence: BottleneckConfidence;
  summary: string;
  evidence: string[];
  counterEvidence: string[];
  experimentIds: string[];
  recommendations: string[];
}

/**
 * Produces an evidence-based DiagnosticsReport from real stage measurements
 * and single-variable confirmation experiments. Never fabricates GPU-bound
 * high-confidence claims when timestamp-query is unavailable.
 */
export function analyzeBottlenecks(
  input: AnalyzeBottlenecksInput,
): DiagnosticsReport {
  const {
    stages,
    searchSteps,
    experiments,
    timestampQueryAvailable,
    peakGpuBytes,
    memoryBudgetLevel,
    targetFps = 30,
  } = input;

  const budgetMs = 1000 / targetFps;
  const frameWarnMs = budgetMs * 0.68; // ~22.7ms @30FPS, ~11.3ms @60FPS
  const frameGeomWarnMs = budgetMs * 0.75; // ~25ms @30FPS, ~12.5ms @60FPS
  const gpuFragWarnMs = budgetMs * 0.30; // ~10ms @30FPS, ~5ms @60FPS
  const gpuIntegratedWarnMs = budgetMs * 0.36; // ~12ms @30FPS, ~6ms @60FPS
  const gpuComputeWarnMs = budgetMs * 0.24; // ~8ms @30FPS, ~4ms @60FPS
  const cpuHighThresholdMs = Math.min(8.0, budgetMs * 0.35);

  const shadowPassFindings: Array<{ stageId: string; shadowMs: number; sharePct: number }> = [];
  if (timestampQueryAvailable) {
    for (const st of stages) {
      const passStats = st.report?.gpuPassStats;
      if (!passStats || passStats.length === 0) continue;
      const shadowStat = passStats.find((p) => p.passName === 'shadow-map');
      const totalGpuMs = st.gpuFrameP95Ms ?? passStats.reduce((s, p) => s + p.p95Ms, 0);
      if (shadowStat && totalGpuMs > 0 && shadowStat.p95Ms >= 3.0) {
        const sharePct = (shadowStat.p95Ms / totalGpuMs) * 100;
        if (sharePct >= 25) {
          shadowPassFindings.push({
            stageId: st.id,
            shadowMs: shadowStat.p95Ms,
            sharePct,
          });
        }
      }
    }
  }

  const limitations: string[] = [MEMORY_API_LIMITATION];
  if (!timestampQueryAvailable) {
    limitations.unshift(NO_TIMESTAMP_LIMITATION);
  }

  const measuredStages = stages.filter(
    (s) => s.frameTimeP95Ms !== null && s.status !== 'skipped' && s.status !== 'pending',
  );

  if (measuredStages.length === 0 && searchSteps.length === 0) {
    return {
      primaryBottleneck: 'unknown',
      confidence: 'low',
      items: [
        {
          category: 'unknown',
          severity: 'primary',
          confidence: 'low',
          summary: '缺少有效场景采样数据，无法归因性能瓶颈。',
          evidence: ['无已完成采样的场景阶段或容量搜索记录。'],
          counterEvidence: [],
          experimentIds: [],
          recommendations: ['重新运行至少包含基线与综合城市场景的测试。'],
        },
      ],
      experiments: [...experiments],
      limitations,
    };
  }

  const candidates: CandidateScore[] = [];

  const drawStage = findStage(stages, '01-draw-submit');
  const buildingStage = findStage(stages, '02-building-density');
  const vegStage = findStage(stages, '03-vegetation-density');
  const roadStage = findStage(stages, '04-road-network');
  const vehicleStage = findStage(stages, '05-vehicle-compute');
  const chunkStage = findStage(stages, '07-chunk-streaming');
  const integratedStage = findStage(stages, '08-integrated-city');

  const drawExp = experiments.find((e) => e.scenarioId === '01-draw-submit');
  const resExp = experiments.find(
    (e) => e.scenarioId === '08-integrated-city' && e.variableChanged.toLowerCase().includes('resolution'),
  );

  // 1. Memory / Resource Pressure
  const totalAllocErrors = measuredStages.reduce(
    (sum, s) => sum + s.errors.allocationErrors + s.errors.deviceLost,
    0,
  );
  if (
    memoryBudgetLevel === 'critical' ||
    memoryBudgetLevel === 'warning' ||
    totalAllocErrors > 0
  ) {
    const evidence: string[] = [
      `可追踪 GPU 资源峰值 ${(peakGpuBytes / (1024 * 1024)).toFixed(1)} MB（预算等级: ${memoryBudgetLevel}）`,
    ];
    if (totalAllocErrors > 0) {
      evidence.push(`累计发生 ${totalAllocErrors} 次分配错误或 Device Lost`);
    }
    const memStopStep = searchSteps.find(
      (st) => st.memoryBudgetLevel === 'critical' || st.errors.allocationErrors > 0,
    );
    if (memStopStep) {
      evidence.push(
        `容量搜索步骤 #${memStopStep.stepIndex} (${memStopStep.archetypeId} ${memStopStep.scaleFactor.toFixed(2)}x) 触及资源阈值`,
      );
    }
    candidates.push({
      category: 'memory-pressure',
      score: memoryBudgetLevel === 'critical' || totalAllocErrors > 0 ? 95 : 62,
      confidence: totalAllocErrors > 0 || memoryBudgetLevel === 'critical' ? 'high' : 'medium',
      summary: 'GPU 可追踪资源占用接近或超过预算上限，存在显存/缓冲区分配压力。',
      evidence,
      counterEvidence: [],
      experimentIds: [],
      recommendations: [
        '降低最大驻留 Chunk 数量并缩短 LRU 淘汰窗口。',
        '启用更积极的 Buffer Pool 复用与远景 LOD 降档。',
      ],
    });
  }

  // 2. CPU Main Thread / Draw Submission
  const maxCpuStage = measuredStages.reduce<AssessmentStageRecord | null>((best, cur) => {
    if (cur.cpuMainP95Ms === null) return best;
    if (!best || (best.cpuMainP95Ms ?? 0) < cur.cpuMainP95Ms) return cur;
    return best;
  }, null);

  const highCpuStages = measuredStages.filter((s) => (s.cpuMainP95Ms ?? 0) > cpuHighThresholdMs);
  if (highCpuStages.length > 0 || (drawExp && drawExp.supportsHypothesis)) {
    const evidence: string[] = [];
    const counterEvidence: string[] = [];
    const expIds: string[] = [];
    let score = 0;

    if (maxCpuStage && (maxCpuStage.cpuMainP95Ms ?? 0) > 8.0) {
      evidence.push(
        `${maxCpuStage.id} 主线程 CPU P95 达 ${maxCpuStage.cpuMainP95Ms!.toFixed(2)} ms（超过 8.0 ms 预算）`,
      );
      score += Math.min(55, (maxCpuStage.cpuMainP95Ms! - 6.0) * 6);
    }
    if (drawStage && (drawStage.cpuMainP95Ms ?? 0) > 5.0) {
      evidence.push(
        `01-draw-submit CPU P95=${drawStage.cpuMainP95Ms!.toFixed(2)} ms, DrawCalls=${drawStage.drawCalls ?? 'N/A'}`,
      );
      score += 20;
    }
    if (drawExp) {
      expIds.push(drawExp.id);
      if (drawExp.supportsHypothesis) {
        evidence.push(
          `对照实验「${drawExp.name}」合批后 Frame P95 变化 ${drawExp.deltaFrameTimeP95Pct.toFixed(1)}%`,
        );
        score += 30;
      } else {
        counterEvidence.push(
          `对照实验「${drawExp.name}」合批前后 Frame P95 变化仅 ${drawExp.deltaFrameTimeP95Pct.toFixed(1)}%`,
        );
      }
    }
    if (!timestampQueryAvailable) {
      counterEvidence.push('无 GPU Timestamp 时仅能确认 CPU 提交压力高，不能直接断言 GPU 空闲');
    }

    if (score > 0) {
      candidates.push({
        category: 'cpu-submission',
        score,
        confidence:
          highCpuStages.length > 0 && drawExp?.supportsHypothesis
            ? 'high'
            : highCpuStages.length > 0 || drawExp?.supportsHypothesis
              ? 'medium'
              : 'low',
        summary: '主线程 CPU 逻辑或 WebGPU Draw/BindGroup 提交开销偏高。',
        evidence,
        counterEvidence,
        experimentIds: expIds,
        recommendations: [
          '保持按材质/Chunk 合批与 Indirect Draw，避免逐对象 Draw Call。',
          '减少每帧 BindGroup 与 RenderPipeline 切换次数，将动态更新移入 Compute Shader。',
        ],
      });
    }
  }

  // 3. GPU Fragment / Overdraw
  const vegGpuMs = timestampQueryAvailable ? (vegStage?.gpuFrameP95Ms ?? null) : null;
  const integratedGpuMs = timestampQueryAvailable
    ? (integratedStage?.gpuFrameP95Ms ?? null)
    : null;
  const resGpuDropPct =
    resExp &&
    resExp.baselineGpuFrameP95Ms !== null &&
    resExp.experimentGpuFrameP95Ms !== null &&
    resExp.baselineGpuFrameP95Ms > 0
      ? ((resExp.experimentGpuFrameP95Ms - resExp.baselineGpuFrameP95Ms) /
          resExp.baselineGpuFrameP95Ms) *
        100
      : null;

  if (
    (vegStage && (vegStage.frameTimeP95Ms ?? 0) > frameWarnMs) ||
    (integratedStage && (integratedStage.frameTimeP95Ms ?? 0) > frameWarnMs) ||
    (vegGpuMs !== null && vegGpuMs >= gpuFragWarnMs) ||
    (integratedGpuMs !== null && integratedGpuMs >= gpuIntegratedWarnMs && (resGpuDropPct ?? 0) <= -15) ||
    (resExp && resExp.supportsHypothesis)
  ) {
    const evidence: string[] = [];
    const counterEvidence: string[] = [];
    const expIds: string[] = [];
    let score = 0;

    if (vegStage && ((vegStage.frameTimeP95Ms ?? 0) > frameWarnMs || (vegGpuMs ?? 0) >= gpuFragWarnMs)) {
      evidence.push(
        `03-vegetation-density Frame P95=${vegStage.frameTimeP95Ms!.toFixed(2)} ms（CPU P95=${vegStage.cpuMainP95Ms?.toFixed(2) ?? 'N/A'} ms）`,
      );
      if (vegGpuMs !== null) {
        evidence.push(`03-vegetation-density GPU P95=${vegGpuMs.toFixed(2)} ms`);
      }
      score += (vegGpuMs ?? 0) >= gpuFragWarnMs ? 38 : 30;
    }
    if (integratedGpuMs !== null && integratedGpuMs >= gpuIntegratedWarnMs) {
      evidence.push(`08-integrated-city GPU P95=${integratedGpuMs.toFixed(2)} ms`);
      score += 20;
    }
    if (resExp) {
      expIds.push(resExp.id);
      if (resExp.supportsHypothesis) {
        if (resGpuDropPct !== null && resGpuDropPct <= -15) {
          evidence.push(
            `对照实验「${resExp.name}」降低分辨率后 GPU P95 从 ${resExp.baselineGpuFrameP95Ms!.toFixed(2)} ms 降至 ${resExp.experimentGpuFrameP95Ms!.toFixed(2)} ms（改善 ${Math.abs(resGpuDropPct).toFixed(1)}%）`,
          );
        } else {
          evidence.push(
            `对照实验「${resExp.name}」降低渲染分辨率后 Frame P95 改善 ${Math.abs(resExp.deltaFrameTimeP95Pct).toFixed(1)}%`,
          );
        }
        score += 45;
      } else {
        counterEvidence.push(
          `对照实验「${resExp.name}」降分辨率后 Frame P95 变化 ${resExp.deltaFrameTimeP95Pct.toFixed(1)}%（像素负载非主导）`,
        );
      }
    }

    if (score > 0) {
      const rawConf: BottleneckConfidence =
        resExp?.supportsHypothesis && timestampQueryAvailable
          ? 'high'
          : resExp?.supportsHypothesis ||
              (vegGpuMs ?? 0) >= 10.0 ||
              (vegStage?.gpuFrameP95Ms ?? 0) > 16.7
            ? 'medium'
            : 'low';
      candidates.push({
        category: 'gpu-fragment-overdraw',
        score,
        confidence: capConfidence('gpu-fragment-overdraw', rawConf, timestampQueryAvailable),
        summary: '片元着色与 Alpha-Cutout Overdraw 像素填充负载较高。',
        evidence,
        counterEvidence,
        experimentIds: expIds,
        recommendations: [
          '在远景 LOD 降低植被 Alpha-Cutout 覆盖率或切换为简化不透明片元着色。',
          '必要时启用 0.75x–0.85x 动态渲染分辨率缩放（renderScale）。',
        ],
      });
    }
  }

  // 4. GPU Vertex / Geometry
  const buildingGpuMs = timestampQueryAvailable
    ? (buildingStage?.gpuFrameP95Ms ?? null)
    : null;
  if (
    buildingStage &&
    ((buildingStage.frameTimeP95Ms ?? 0) > frameGeomWarnMs || (buildingGpuMs ?? 0) >= gpuFragWarnMs) &&
    (buildingStage.cpuMainP95Ms ?? 0) < cpuHighThresholdMs
  ) {
    const evidence: string[] = [
      `02-building-density Frame P95=${buildingStage.frameTimeP95Ms!.toFixed(2)} ms，CPU P95=${buildingStage.cpuMainP95Ms?.toFixed(2) ?? 'N/A'} ms，Triangles=${buildingStage.triangles ?? 'N/A'}`,
    ];
    if (buildingGpuMs !== null) {
      evidence.push(`02-building-density GPU P95=${buildingGpuMs.toFixed(2)} ms`);
    }
    for (const sf of shadowPassFindings) {
      evidence.push(
        `${sf.stageId} shadow-map Pass P95=${sf.shadowMs.toFixed(2)} ms（占总 GPU ${sf.sharePct.toFixed(1)}%）`,
      );
    }
    const rawConf: BottleneckConfidence =
      timestampQueryAvailable && (buildingGpuMs ?? 0) > budgetMs * 0.5
        ? 'high'
        : timestampQueryAvailable && (buildingGpuMs ?? 0) >= gpuFragWarnMs
          ? 'medium'
          : 'low';
    candidates.push({
      category: 'gpu-vertex-geometry',
      score: (buildingGpuMs ?? 0) >= gpuFragWarnMs ? 52 : 42,
      confidence: capConfidence('gpu-vertex-geometry', rawConf, timestampQueryAvailable),
      summary: '高实例数量下的顶点变换、几何剔除或阴影 Pass 负载偏高。',
      evidence,
      counterEvidence: timestampQueryAvailable ? [] : ['缺少 GPU Timestamp，无法直接确认顶点阶段占比'],
      experimentIds: [],
      recommendations: [
        '收紧近中景 LOD 切换距离，降低高密度城区建筑顶点数。',
        ...(shadowPassFindings.length > 0
          ? ['限制植被/远景建筑阴影投射距离并在阴影 Pass 使用低模 LOD1/LOD2。']
          : []),
        '确保 GPU 视锥剔除与 Indirect Compaction 处于开启状态。',
      ],
    });
  }

  // 5. GPU Compute
  const vehicleGpuMs = timestampQueryAvailable
    ? (vehicleStage?.gpuFrameP95Ms ?? null)
    : null;
  if (
    vehicleStage &&
    ((vehicleStage.frameTimeP95Ms ?? 0) > frameGeomWarnMs || (vehicleGpuMs ?? 0) >= gpuComputeWarnMs)
  ) {
    const evidence: string[] = [
      `05-vehicle-compute Frame P95=${vehicleStage.frameTimeP95Ms!.toFixed(2)} ms`,
    ];
    if (vehicleGpuMs !== null) {
      evidence.push(`05-vehicle-compute GPU P95=${vehicleGpuMs.toFixed(2)} ms`);
    }
    const rawConf: BottleneckConfidence =
      timestampQueryAvailable && (vehicleGpuMs ?? 0) >= gpuComputeWarnMs ? 'medium' : 'low';
    candidates.push({
      category: 'gpu-compute',
      score: 36,
      confidence: capConfidence('gpu-compute', rawConf, timestampQueryAvailable),
      summary: '车辆 Compute 模拟或队列调度开销偏高。',
      evidence,
      counterEvidence: [],
      experimentIds: [],
      recommendations: [
        '降低远景区域交通代理的每帧更新频率或使用分帧更新。',
      ],
    });
  }

  // 6. Chunk / Streaming Hitch (hard frame spikes)
  if (
    chunkStage &&
    chunkStage.frameTimeP99Ms !== null &&
    chunkStage.frameTimeP95Ms !== null &&
    (chunkStage.frameTimeP99Ms > 45 || chunkStage.frameTimeP99Ms > chunkStage.frameTimeP95Ms * 1.8)
  ) {
    candidates.push({
      category: 'chunk-streaming',
      score: 48,
      confidence: 'medium',
      summary: 'Chunk 流式加载/淘汰过程中出现长帧毛刺（P99 显著高于 P95）。',
      evidence: [
        `07-chunk-streaming P95=${chunkStage.frameTimeP95Ms.toFixed(2)} ms, P99=${chunkStage.frameTimeP99Ms.toFixed(2)} ms`,
      ],
      counterEvidence: [],
      experimentIds: [],
      recommendations: [
        '限制单帧 Chunk 上传字节数与新建 Buffer 数量，平滑流式加载峰值。',
      ],
    });
  }

  // Detect minor P99 tail-latency spikes (e.g. Dirty Chunk road rebuild on main thread under VSync)
  const tailSpikeStages: Array<{ stage: AssessmentStageRecord; deltaMs: number }> = [];
  for (const st of [roadStage, chunkStage]) {
    if (
      st &&
      st.frameTimeP99Ms !== null &&
      st.frameTimeP95Ms !== null &&
      st.frameTimeP99Ms - st.frameTimeP95Ms >= 2.0
    ) {
      tailSpikeStages.push({
        stage: st,
        deltaMs: st.frameTimeP99Ms - st.frameTimeP95Ms,
      });
    }
  }

  // If no bottleneck crossed thresholds (e.g. VSync 60Hz ceiling or comfortable headroom)
  if (candidates.length === 0) {
    const maxP95 = measuredStages.reduce(
      (max, s) => Math.max(max, s.frameTimeP95Ms ?? 0),
      0,
    );
    const maxCpuP95 = measuredStages.reduce(
      (max, s) => Math.max(max, s.cpuMainP95Ms ?? 0),
      0,
    );
    const evidence: string[] = [
      `已测阶段最大 Frame P95 = ${maxP95.toFixed(2)} ms（主线程 CPU P95 峰值 = ${maxCpuP95.toFixed(2)} ms）`,
    ];
    const recommendations: string[] = [
      '如受限于 VSync 60Hz，可在高负载容量搜索档位观察 P95 拐点。',
    ];

    let lowLoadResSensitivity: {
      baseGpuMs: number;
      expGpuMs: number;
      changePct: number;
      expId: string;
    } | null = null;

    if (timestampQueryAvailable) {
      const gpuStages = measuredStages
        .filter((s) => s.gpuFrameP95Ms !== null && s.gpuFrameP95Ms > 0)
        .sort((a, b) => (b.gpuFrameP95Ms ?? 0) - (a.gpuFrameP95Ms ?? 0));

      if (gpuStages.length > 0) {
        const topGpu = gpuStages[0];
        const peakGpuMs = topGpu.gpuFrameP95Ms!;
        const util60 = (peakGpuMs / 16.67) * 100;
        const util30 = (peakGpuMs / 33.33) * 100;
        const estFps = Math.max(1, Math.round(1000 / peakGpuMs));
        evidence.push(
          `硬件 GPU P95 峰值 = ${peakGpuMs.toFixed(2)} ms（${topGpu.id}），占 60 FPS 预算 ${util60.toFixed(1)}% / 30 FPS 预算 ${util30.toFixed(1)}%，理论无锁帧 GPU 吞吐约 ${estFps} FPS`,
        );
        const top3Text = gpuStages
          .slice(0, 3)
          .map((s) => `${s.id} ${s.gpuFrameP95Ms!.toFixed(2)} ms`)
          .join(' > ');
        evidence.push(`GPU 耗时前三阶段：${top3Text}`);
      }

      if (
        resExp &&
        resExp.baselineGpuFrameP95Ms !== null &&
        resExp.experimentGpuFrameP95Ms !== null &&
        resExp.baselineGpuFrameP95Ms > 0
      ) {
        const gpuChangePct =
          ((resExp.experimentGpuFrameP95Ms - resExp.baselineGpuFrameP95Ms) /
            resExp.baselineGpuFrameP95Ms) *
          100;
        const sign = gpuChangePct > 0 ? '+' : '';
        evidence.push(
          `分辨率缩放对照 GPU P95：${resExp.baselineGpuFrameP95Ms.toFixed(2)} ms → ${resExp.experimentGpuFrameP95Ms.toFixed(2)} ms（变化 ${sign}${gpuChangePct.toFixed(1)}%）`,
        );
        if (
          resExp.baselineGpuFrameP95Ms >= 1.5 &&
          resExp.baselineGpuFrameP95Ms < 8.0 &&
          gpuChangePct <= -15
        ) {
          lowLoadResSensitivity = {
            baseGpuMs: resExp.baselineGpuFrameP95Ms,
            expGpuMs: resExp.experimentGpuFrameP95Ms,
            changePct: gpuChangePct,
            expId: resExp.id,
          };
        }
      }
    }

    evidence.push(
      `可追踪 GPU 资源峰值 = ${(peakGpuBytes / (1024 * 1024)).toFixed(1)} MB (${memoryBudgetLevel})`,
    );

    const items: BottleneckItem[] = [
      {
        category: 'unknown',
        severity: 'primary',
        confidence: 'low',
        summary:
          maxP95 <= 18.5
            ? '各阶段帧时间均处于充裕预算内（可能受显示器 VSync/刷新率上限约束），未观察到单一主导瓶颈。'
            : '未检测到指向单一子系统的显著瓶颈特征，建议结合更大规模负载或对照实验进一步确认。',
        evidence,
        counterEvidence: [],
        experimentIds: experiments.map((e) => e.id),
        recommendations,
      },
    ];

    if (lowLoadResSensitivity) {
      items.push({
        category: 'gpu-fragment-overdraw',
        severity: 'minor',
        confidence: 'low',
        summary:
          '低负载像素敏感度观察：当前 GPU 耗时远低于帧预算（未构成瓶颈），但降低分辨率可进一步缩短片元着色时间。',
        evidence: [
          `对照实验「渲染分辨率缩放对照实验」降低分辨率后 GPU P95 从 ${lowLoadResSensitivity.baseGpuMs.toFixed(2)} ms 降至 ${lowLoadResSensitivity.expGpuMs.toFixed(2)} ms（变化 ${lowLoadResSensitivity.changePct.toFixed(1)}%）`,
        ],
        counterEvidence: [
          `基线 GPU P95 仅 ${lowLoadResSensitivity.baseGpuMs.toFixed(2)} ms（< 8.0 ms 门槛），当前帧率受 VSync / 预算余量覆盖，尚未构成实际性能瓶颈`,
        ],
        experimentIds: [lowLoadResSensitivity.expId],
        recommendations: [
          '仅在更高分辨率（2K/4K）或中低端 GPU 上出现帧率压力时，再考虑启用动态 renderScale 或收紧植被 Alpha-Cutout LOD。',
        ],
      });
    }

    if (tailSpikeStages.length > 0) {
      recommendations.push(
        '可将 Dirty Chunk 道路网格重建迁移至 geometry.worker.ts 异步执行，消除 P99 尾延迟毛刺。',
      );
      items.push({
        category: 'chunk-streaming',
        severity: 'minor',
        confidence: 'low',
        summary: '检测到局部几何重建/流式切换引起的轻微 P99 尾延迟毛刺（整体仍满足帧率目标）。',
        evidence: tailSpikeStages.map(
          ({ stage, deltaMs }) =>
            `${stage.id} P99=${stage.frameTimeP99Ms!.toFixed(2)} ms（较 P95 ${stage.frameTimeP95Ms!.toFixed(2)} ms 高出 +${deltaMs.toFixed(2)} ms）`,
        ),
        counterEvidence: ['在当前测试设备上未导致 P95 超标，但在弱单核 CPU 上可能放大为偶发卡顿'],
        experimentIds: [],
        recommendations: [
          '将 Dirty Chunk 道路/区块网格重建迁移至 Web Worker（geometry.worker.ts）异步生成后上传。',
        ],
      });
    }

    return {
      primaryBottleneck: 'unknown',
      confidence: 'low',
      items,
      experiments: [...experiments],
      limitations,
    };
  }

  candidates.sort((a, b) => b.score - a.score);
  const top = candidates[0];
  const second = candidates[1];

  const isMixed =
    second !== undefined && top.score - second.score <= 8 && top.score < 70;

  const items: BottleneckItem[] = candidates.map((c, idx) => ({
    category: c.category,
    severity: idx === 0 ? 'primary' : idx === 1 ? 'secondary' : 'minor',
    confidence: capConfidence(c.category, c.confidence, timestampQueryAvailable),
    summary: c.summary,
    evidence: c.evidence,
    counterEvidence: c.counterEvidence,
    experimentIds: c.experimentIds,
    recommendations: c.recommendations,
  }));

  return {
    primaryBottleneck: isMixed ? 'mixed' : top.category,
    confidence: capConfidence(
      isMixed ? 'mixed' : top.category,
      isMixed ? 'low' : top.confidence,
      timestampQueryAvailable,
    ),
    items,
    experiments: [...experiments],
    limitations,
  };
}
