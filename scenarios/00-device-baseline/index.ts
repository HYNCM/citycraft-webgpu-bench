import { runBaselineComputeCheck, type BaselineComputeResult } from '../../compute/index.js';
import type {
  BenchmarkScenario,
  IGpuResourceRegistry,
  ScenarioFrameContext,
  ScenarioInitContext,
  ScenarioWorkloadStats,
} from '../../core/contracts.js';
import { triangleWgsl } from '../../renderer/index.js';

export type BaselineMode = 'empty-clear' | 'triangle' | 'triangle-plus-compute';

export interface DeviceBaselineCustomStats {
  mode: BaselineMode;
  shaderCompileAndPipelineMs: number;
  computeVerified: boolean | null;
  computeMaxError: number | null;
  computeElapsedMs: number | null;
}

const OWNER = 'scenario-00-device-baseline';

function parseBaselineMode(raw: unknown): BaselineMode {
  if (raw === 'empty-clear' || raw === 'triangle' || raw === 'triangle-plus-compute') {
    return raw;
  }
  return 'triangle-plus-compute';
}

export class DeviceBaselineScenario implements BenchmarkScenario {
  readonly id = '00-device-baseline' as const;
  readonly name = 'Device Baseline';
  readonly description =
    'Verifies WebGPU device health via empty clear, triangle draw, and compute readback while measuring initial shader/pipeline compile time.';
  readonly defaultOptions: Readonly<Record<string, unknown>> = {
    mode: 'triangle-plus-compute',
    computeCount: 256,
  };

  private resources: IGpuResourceRegistry | null = null;
  private pipeline: GPURenderPipeline | null = null;
  private mode: BaselineMode = 'triangle-plus-compute';
  private shaderCompileAndPipelineMs = 0;
  private computeResult: BaselineComputeResult | null = null;
  private disposed = false;

  async init(ctx: ScenarioInitContext): Promise<void> {
    this.disposed = false;
    this.resources = ctx.resources;
    this.mode = parseBaselineMode(ctx.config.scenarioOptions?.mode);
    const rawCount = ctx.config.scenarioOptions?.computeCount;
    const computeCount =
      typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount > 0
        ? Math.floor(rawCount)
        : 256;

    this.shaderCompileAndPipelineMs = 0;
    this.computeResult = null;
    this.pipeline = null;

    if (this.mode === 'triangle' || this.mode === 'triangle-plus-compute') {
      const startMs = performance.now();
      const format = ctx.gpu.presentationFormat;
      this.pipeline = ctx.pipelines.getOrCreateRenderPipeline(
        `baseline-triangle:${format}`,
        () => {
          const module = ctx.gpu.device.createShaderModule({
            label: 'baseline-triangle-shader',
            code: triangleWgsl,
          });
          return ctx.gpu.device.createRenderPipeline({
            label: 'baseline-triangle-pipeline',
            layout: 'auto',
            vertex: {
              module,
              entryPoint: 'vs_main',
            },
            fragment: {
              module,
              entryPoint: 'fs_main',
              targets: [{ format }],
            },
            primitive: { topology: 'triangle-list' },
          });
        },
      );
      this.shaderCompileAndPipelineMs = performance.now() - startMs;
    }

    if (this.mode === 'triangle-plus-compute') {
      this.computeResult = await runBaselineComputeCheck(
        ctx.gpu.device,
        ctx.resources,
        computeCount,
      );
      if (!this.computeResult.passed) {
        ctx.errors.recordShaderError(
          `Baseline compute verification failed (maxError=${this.computeResult.maxError})`,
        );
      }
    }
  }

  update(ctx: ScenarioFrameContext): void {
    const visible = this.mode === 'empty-clear' ? 0 : 1;
    ctx.counters.setSceneCounts(visible, 0, 0);
  }

  render(ctx: ScenarioFrameContext): void {
    if (this.disposed) return;

    const timestampWrites = ctx.gpuTimer.getPassTimestampWrites(
      'baseline-render',
    ) as GPURenderPassTimestampWrites | undefined;

    const pass = ctx.encoder.beginRenderPass({
      label: 'baseline-render-pass',
      colorAttachments: [
        {
          view: ctx.colorView,
          clearValue: { r: 0.06, g: 0.08, b: 0.12, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      timestampWrites,
    });

    if (this.mode !== 'empty-clear' && this.pipeline) {
      pass.setPipeline(this.pipeline);
      ctx.counters.recordPipelineSwitch();
      pass.draw(3, 1, 0, 0);
      ctx.counters.recordDraw(1, 1, 3);
    }

    pass.end();
  }

  getWorkloadStats(): ScenarioWorkloadStats & DeviceBaselineCustomStats {
    return {
      buildings: 0,
      trees: 0,
      roadSegments: 0,
      vehicles: 0,
      pedestrians: 0,
      chunksTotal: 0,
      chunksLoaded: 0,
      chunksVisible: 0,
      instancesVisible: this.mode === 'empty-clear' ? 0 : 1,
      mode: this.mode,
      shaderCompileAndPipelineMs: this.shaderCompileAndPipelineMs,
      computeVerified: this.computeResult ? this.computeResult.passed : null,
      computeMaxError: this.computeResult ? this.computeResult.maxError : null,
      computeElapsedMs: this.computeResult ? this.computeResult.elapsedMs : null,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resources?.destroyByOwner(OWNER);
    this.pipeline = null;
    this.resources = null;
  }
}

export function createDeviceBaselineScenario(): BenchmarkScenario {
  return new DeviceBaselineScenario();
}
