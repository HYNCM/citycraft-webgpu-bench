import type {
  AnomalyRecord,
  GpuQueryLifecycleStats,
  PhaseTiming,
} from '../data/schemas/types.js';

export interface RepeatAnomalyInput {
  scope: string;
  phaseTiming?: PhaseTiming;
  frameTimeP95Ms: number | null;
  frameTimeP99Ms: number | null;
  gpuQueryStats?: GpuQueryLifecycleStats;
  minValidSamples?: number;
  aborted?: boolean;
}

export interface CeilingStepLike {
  stepIndex: number;
  phase: string;
  value: number;
  displayValue: string;
  frameTimeP95Ms: number | null;
  gpuFrameP95Ms: number | null;
  passed: boolean;
}

export function detectRepeatAnomalies(input: RepeatAnomalyInput): AnomalyRecord[] {
  const anomalies: AnomalyRecord[] = [];
  const minSamples = input.minValidSamples ?? 15;

  if (input.phaseTiming) {
    const pt = input.phaseTiming;
    if (!input.aborted && pt.validSampleCount < minSamples) {
      anomalies.push({
        code: 'INSUFFICIENT_SAMPLES',
        severity: 'warning',
        scope: input.scope,
        message: `${input.scope} 有效采样帧数仅 ${pt.validSampleCount} 帧（低于推荐阈值 ${minSamples} 帧），分位数置信度受限。`,
        details: { validSampleCount: pt.validSampleCount, minSamples },
      });
    }

    if (pt.droppedSampleCount > 0) {
      anomalies.push({
        code: 'BACKGROUND_THROTTLING',
        severity: 'warning',
        scope: input.scope,
        message: `${input.scope} 检测到 ${pt.droppedSampleCount} 个异常帧间隔（>250ms 或后台隐藏）已从有效统计中剔除并保留原始记录。`,
        details: { droppedSampleCount: pt.droppedSampleCount },
      });
    }

    if (!input.aborted && pt.configuredDurationMs > 0) {
      const ratio =
        Math.abs(pt.actualDurationMs - pt.configuredDurationMs) /
        pt.configuredDurationMs;
      if (ratio > 0.35) {
        anomalies.push({
          code: 'DURATION_MISMATCH',
          severity: 'warning',
          scope: input.scope,
          message: `${input.scope} 实际采样时长 ${(pt.actualDurationMs / 1000).toFixed(2)}s 与配置 ${(pt.configuredDurationMs / 1000).toFixed(2)}s 偏差 ${(ratio * 100).toFixed(0)}%。`,
          details: {
            configuredDurationMs: pt.configuredDurationMs,
            actualDurationMs: pt.actualDurationMs,
          },
        });
      }
    }
  }

  if (
    input.frameTimeP95Ms !== null &&
    input.frameTimeP99Ms !== null &&
    input.frameTimeP95Ms > 0 &&
    input.frameTimeP99Ms > input.frameTimeP95Ms * 2.0 &&
    input.frameTimeP99Ms > 30
  ) {
    anomalies.push({
      code: 'FRAME_SPIKE_OUTLIER',
      severity: 'warning',
      scope: input.scope,
      message: `${input.scope} 存在明显长帧尖峰：P99=${input.frameTimeP99Ms.toFixed(2)}ms 超过 P95 (${input.frameTimeP95Ms.toFixed(2)}ms) 的 2 倍。`,
      details: {
        frameTimeP95Ms: input.frameTimeP95Ms,
        frameTimeP99Ms: input.frameTimeP99Ms,
      },
    });
  }

  if (input.gpuQueryStats && input.gpuQueryStats.supported) {
    const qs = input.gpuQueryStats;
    if (qs.resolvedCount > 0 && qs.validSampleCount === 0) {
      anomalies.push({
        code: 'GPU_QUERY_DROPPED',
        severity: 'warning',
        scope: input.scope,
        message: `${input.scope} 已解析 ${qs.resolvedCount} 次 Timestamp Query，但有效样本为 0（读回错误 ${qs.readbackErrorCount} 次 / 环满丢弃 ${qs.droppedRingFullCount} 次）。`,
        details: { ...qs },
      });
    } else if (
      qs.resolvedCount > 4 &&
      qs.droppedRingFullCount > qs.resolvedCount * 0.5
    ) {
      anomalies.push({
        code: 'GPU_QUERY_DROPPED',
        severity: 'warning',
        scope: input.scope,
        message: `${input.scope} GPU Timestamp 读回环满丢弃率偏高（${qs.droppedRingFullCount}/${qs.resolvedCount}）。`,
        details: { ...qs },
      });
    }
  }

  return anomalies;
}

export function detectCeilingScalingAnomalies(
  probeId: string,
  steps: readonly CeilingStepLike[],
): AnomalyRecord[] {
  const anomalies: AnomalyRecord[] = [];
  const expSteps = steps
    .filter((s) => s.phase === 'exponential' && s.frameTimeP95Ms !== null)
    .sort((a, b) => a.value - b.value);

  for (let i = 0; i < expSteps.length - 1; i++) {
    const cur = expSteps[i]!;
    const next = expSteps[i + 1]!;
    const curMs = cur.gpuFrameP95Ms ?? cur.frameTimeP95Ms ?? 0;
    const nextMs = next.gpuFrameP95Ms ?? next.frameTimeP95Ms ?? 0;
    if (curMs > 12 && nextMs > 0 && nextMs < curMs * 0.65) {
      anomalies.push({
        code: 'NON_MONOTONIC_SCALING',
        severity: 'warning',
        scope: probeId,
        message: `${probeId} 存在非单调缩放波动：负载 ${cur.displayValue} (${curMs.toFixed(2)}ms) 高于更高负载 ${next.displayValue} (${nextMs.toFixed(2)}ms)，建议复验确认是否受 GC/后台波动影响。`,
        details: {
          lowerLoad: cur.value,
          lowerMs: curMs,
          higherLoad: next.value,
          higherMs: nextMs,
        },
      });
    }
  }

  return anomalies;
}
