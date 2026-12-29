import type {
  BenchmarkScenario,
  IGpuResourceRegistry,
  ScenarioFrameContext,
  ScenarioInitContext,
  ScenarioWorkloadStats,
} from '../../core/contracts.js';
import {
  INSTANCE_BYTE_STRIDE,
  createInstanceStore,
  u32ToF32Bits,
} from '../../data/index.js';
import {
  Camera,
  type GpuMeshBuffers,
  STANDARD_VERTEX_LAYOUT,
  basicInstancedWgsl,
  createBoxMeshData,
  createRegisteredBuffer,
  uploadMeshData,
} from '../../renderer/index.js';

export type DrawSubmitBatching = 'single' | 'by-material' | 'by-chunk';

const OWNER = 'scenario-01-draw-submit';
const DEPTH_FORMAT: GPUTextureFormat = 'depth24plus';
const UNIFORM_FLOATS = 24;

function parsePositiveInt(raw: unknown, fallback: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 1) {
    return Math.floor(raw);
  }
  return fallback;
}

function parseBatching(raw: unknown): DrawSubmitBatching {
  if (raw === 'single' || raw === 'by-material' || raw === 'by-chunk') {
    return raw;
  }
  return 'by-material';
}

export class DrawSubmitScenario implements BenchmarkScenario {
  readonly id = '01-draw-submit' as const;
  readonly name = 'Draw Submission & State Overhead';
  readonly description =
    'Stresses CPU draw submission, pipeline switches, and bind group rebinds across configurable draw counts and instance counts.';
  readonly defaultOptions: Readonly<Record<string, unknown>> = {
    drawCount: 100,
    instanceCount: 1000,
    batching: 'by-material',
    multiPipeline: false,
    multiBindGroup: false,
  };

  private resources: IGpuResourceRegistry | null = null;
  private device: GPUDevice | null = null;
  private camera = new Camera({ near: 0.5, far: 4000 });
  private readonly uniformData = new Float32Array(UNIFORM_FLOATS);

  private mesh: GpuMeshBuffers | null = null;
  private uniformBuffers: GPUBuffer[] = [];
  private instanceBuffer: GPUBuffer | null = null;
  private visibleIndicesBuffer: GPUBuffer | null = null;
  private pipelines: GPURenderPipeline[] = [];
  private uniformBindGroups: GPUBindGroup[] = [];
  private instanceBindGroups: GPUBindGroup[] = [];

  private depthTexture: GPUTexture | null = null;
  private depthView: GPUTextureView | null = null;
  private depthWidth = 0;
  private depthHeight = 0;

  private drawCount = 100;
  private instanceCount = 1000;
  private batching: DrawSubmitBatching = 'by-material';
  private multiPipeline = false;
  private multiBindGroup = false;
  private disposed = false;

  init(ctx: ScenarioInitContext): void {
    this.disposed = false;
    this.resources = ctx.resources;
    this.device = ctx.gpu.device;

    const opts = ctx.config.scenarioOptions;
    this.drawCount = parsePositiveInt(opts?.drawCount, 100);
    this.instanceCount = parsePositiveInt(opts?.instanceCount, 1000);
    this.batching = parseBatching(opts?.batching);
    this.multiPipeline = opts?.multiPipeline === true;
    this.multiBindGroup = opts?.multiBindGroup === true;

    const colorFormat = ctx.gpu.presentationFormat;
    const boxMesh = createBoxMeshData(1.4, 2.4, 1.4);
    this.mesh = uploadMeshData(
      ctx.gpu.device,
      ctx.resources,
      OWNER,
      'draw-submit-box',
      boxMesh,
      ctx.counters,
    );

    const store = createInstanceStore(this.instanceCount);
    const cols = Math.max(1, Math.ceil(Math.sqrt(this.instanceCount)));
    const spacing = 4.0;
    const halfSpan = (cols * spacing) * 0.5;

    for (let i = 0; i < this.instanceCount; i++) {
      const gx = i % cols;
      const gz = Math.floor(i / cols);
      const x = gx * spacing - halfSpan;
      const z = gz * spacing - halfSpan;
      const scale = 0.8 + ((i * 17) % 10) * 0.12;
      const rotY = ((i * 31) % 360) * (Math.PI / 180);
      const r = 80 + ((i * 53) % 160);
      const g = 100 + ((i * 97) % 140);
      const b = 130 + ((i * 29) % 120);
      const color = (255 << 24) | (b << 16) | (g << 8) | r;

      const pBase = i * 3;
      store.positions[pBase] = x;
      store.positions[pBase + 1] = scale * 1.2;
      store.positions[pBase + 2] = z;
      store.rotations[i] = rotY;
      store.scales[i] = scale;
      store.colors[i] = color;

      const fBase = i * 8;
      store.packed[fBase] = x;
      store.packed[fBase + 1] = scale * 1.2;
      store.packed[fBase + 2] = z;
      store.packed[fBase + 3] = scale;
      store.packed[fBase + 4] = rotY;
      store.packed[fBase + 5] = u32ToF32Bits(color);
      store.packed[fBase + 6] = 0;
      store.packed[fBase + 7] = 0;
    }
    store.count = this.instanceCount;

    this.instanceBuffer = createRegisteredBuffer(
      ctx.gpu.device,
      ctx.resources,
      OWNER,
      'draw-submit-instances',
      Math.max(32, this.instanceCount * INSTANCE_BYTE_STRIDE),
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      store.packed,
      ctx.counters,
    );

    this.visibleIndicesBuffer = createRegisteredBuffer(
      ctx.gpu.device,
      ctx.resources,
      OWNER,
      'draw-submit-vis-indices',
      16,
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      new Uint32Array([0, 1, 2, 3]),
    );

    const pipelineA = ctx.pipelines.getOrCreateRenderPipeline(
      `draw-submit-a:${colorFormat}:${DEPTH_FORMAT}`,
      () => {
        const module = ctx.gpu.device.createShaderModule({
          label: 'draw-submit-shader-a',
          code: basicInstancedWgsl,
        });
        return ctx.gpu.device.createRenderPipeline({
          label: 'draw-submit-pipeline-a',
          layout: 'auto',
          vertex: {
            module,
            entryPoint: 'vs_main',
            buffers: [STANDARD_VERTEX_LAYOUT],
          },
          fragment: {
            module,
            entryPoint: 'fs_main',
            targets: [{ format: colorFormat }],
          },
          primitive: { topology: 'triangle-list', cullMode: 'back' },
          depthStencil: {
            format: DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'less',
          },
        });
      },
    );

    this.pipelines = [pipelineA];
    if (this.multiPipeline) {
      const pipelineB = ctx.pipelines.getOrCreateRenderPipeline(
        `draw-submit-b:${colorFormat}:${DEPTH_FORMAT}`,
        () => {
          const module = ctx.gpu.device.createShaderModule({
            label: 'draw-submit-shader-b',
            code: basicInstancedWgsl,
          });
          return ctx.gpu.device.createRenderPipeline({
            label: 'draw-submit-pipeline-b',
            layout: 'auto',
            vertex: {
              module,
              entryPoint: 'vs_main',
              buffers: [STANDARD_VERTEX_LAYOUT],
            },
            fragment: {
              module,
              entryPoint: 'fs_main',
              targets: [{ format: colorFormat }],
            },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
            depthStencil: {
              format: DEPTH_FORMAT,
              depthWriteEnabled: true,
              depthCompare: 'less',
            },
          });
        },
      );
      this.pipelines.push(pipelineB);
    }

    const bgVariants = this.multiBindGroup ? 2 : 1;
    this.uniformBuffers = [];
    this.uniformBindGroups = [];
    this.instanceBindGroups = [];

    for (let i = 0; i < bgVariants; i++) {
      const uBuf = createRegisteredBuffer(
        ctx.gpu.device,
        ctx.resources,
        OWNER,
        `draw-submit-uniforms-${i}`,
        UNIFORM_FLOATS * 4,
        GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      );
      this.uniformBuffers.push(uBuf);

      const uBg = ctx.gpu.device.createBindGroup({
        label: `draw-submit-ubg-${i}`,
        layout: pipelineA.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: uBuf } }],
      });
      this.uniformBindGroups.push(uBg);

      const iBg = ctx.gpu.device.createBindGroup({
        label: `draw-submit-ibg-${i}`,
        layout: pipelineA.getBindGroupLayout(1),
        entries: [
          { binding: 0, resource: { buffer: this.instanceBuffer } },
          { binding: 1, resource: { buffer: this.visibleIndicesBuffer } },
        ],
      });
      this.instanceBindGroups.push(iBg);
    }

    const dist = Math.max(40, halfSpan * 1.45);
    this.camera.setLookAt(dist, dist * 0.55, dist, 0, 0, 0);
  }

  private ensureDepthTexture(width: number, height: number): void {
    if (!this.device || !this.resources) return;
    if (this.depthTexture && this.depthWidth === width && this.depthHeight === height) {
      return;
    }
    if (this.depthTexture) {
      this.resources.destroyTexture(this.depthTexture);
    }
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    this.depthTexture = this.device.createTexture({
      label: 'draw-submit-depth',
      size: [safeW, safeH, 1],
      format: DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.resources.registerTexture(
      this.depthTexture,
      OWNER,
      safeW * safeH * 4,
      'draw-submit-depth',
    );
    this.depthView = this.depthTexture.createView();
    this.depthWidth = safeW;
    this.depthHeight = safeH;
  }

  update(ctx: ScenarioFrameContext): void {
    this.camera.setAspect(ctx.width, ctx.height);
    const angle = ctx.timeSeconds * 0.25;
    const radius = Math.max(40, Math.sqrt(this.instanceCount) * 2.8);
    this.camera.setLookAt(
      Math.cos(angle) * radius,
      radius * 0.45,
      Math.sin(angle) * radius,
      0,
      0,
      0,
    );
    ctx.counters.setSceneCounts(this.instanceCount, 1, 1);
  }

  render(ctx: ScenarioFrameContext): void {
    if (
      this.disposed ||
      !this.device ||
      !this.mesh ||
      this.pipelines.length === 0 ||
      this.uniformBindGroups.length === 0 ||
      this.instanceBindGroups.length === 0
    ) {
      return;
    }

    this.ensureDepthTexture(ctx.width, ctx.height);
    if (!this.depthView) return;

    this.camera.writeCameraUniforms(this.uniformData, 0);
    this.uniformData[20] = 0.0; // useIndirectIndex = false
    this.uniformData[21] = ctx.timeSeconds;
    this.uniformData[22] = 0;
    this.uniformData[23] = 0;

    for (let i = 0; i < this.uniformBuffers.length; i++) {
      this.device.queue.writeBuffer(this.uniformBuffers[i]!, 0, this.uniformData);
      ctx.counters.recordBufferUpload(this.uniformData.byteLength);
    }

    const timestampWrites = ctx.gpuTimer.getPassTimestampWrites(
      'draw-submit',
    ) as GPURenderPassTimestampWrites | undefined;

    const pass = ctx.encoder.beginRenderPass({
      label: 'draw-submit-pass',
      colorAttachments: [
        {
          view: ctx.colorView,
          clearValue: { r: 0.07, g: 0.09, b: 0.14, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: this.depthView,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
      timestampWrites,
    });

    pass.setVertexBuffer(0, this.mesh.vertexBuffer);
    pass.setIndexBuffer(this.mesh.indexBuffer, this.mesh.indexFormat);

    const effectiveDraws = this.batching === 'single' ? 1 : Math.max(1, this.drawCount);
    const pipelineCount = this.pipelines.length;
    const bgCount = this.uniformBindGroups.length;

    let activePipelineIdx = -1;
    let activeBgIdx = -1;

    if (effectiveDraws === 1) {
      pass.setPipeline(this.pipelines[0]!);
      ctx.counters.recordPipelineSwitch();
      pass.setBindGroup(0, this.uniformBindGroups[0]!);
      pass.setBindGroup(1, this.instanceBindGroups[0]!);
      ctx.counters.recordBindGroupSet();
      ctx.counters.recordBindGroupSet();

      pass.drawIndexed(this.mesh.indexCount, this.instanceCount, 0, 0, 0);
      ctx.counters.recordDraw(
        this.mesh.triangleCount * this.instanceCount,
        this.instanceCount,
        this.mesh.vertexCount * this.instanceCount,
      );
    } else {
      const basePerDraw = Math.floor(this.instanceCount / effectiveDraws);
      const remainder = this.instanceCount % effectiveDraws;
      let offset = 0;

      for (let d = 0; d < effectiveDraws; d++) {
        const pIdx = this.multiPipeline ? d % pipelineCount : 0;
        if (pIdx !== activePipelineIdx) {
          pass.setPipeline(this.pipelines[pIdx]!);
          ctx.counters.recordPipelineSwitch();
          activePipelineIdx = pIdx;
        }

        const bIdx = this.multiBindGroup ? d % bgCount : 0;
        if (bIdx !== activeBgIdx) {
          pass.setBindGroup(0, this.uniformBindGroups[bIdx]!);
          pass.setBindGroup(1, this.instanceBindGroups[bIdx]!);
          ctx.counters.recordBindGroupSet();
          ctx.counters.recordBindGroupSet();
          activeBgIdx = bIdx;
        }

        let count: number;
        let firstInstance: number;
        if (basePerDraw > 0) {
          count = basePerDraw + (d < remainder ? 1 : 0);
          firstInstance = offset;
          offset += count;
        } else {
          count = 1;
          firstInstance = d % this.instanceCount;
        }

        pass.drawIndexed(this.mesh.indexCount, count, 0, 0, firstInstance);
        ctx.counters.recordDraw(
          this.mesh.triangleCount * count,
          count,
          this.mesh.vertexCount * count,
        );
      }
    }

    pass.end();
  }

  getWorkloadStats(): ScenarioWorkloadStats {
    return {
      buildings: 0,
      trees: 0,
      roadSegments: 0,
      vehicles: 0,
      pedestrians: 0,
      chunksTotal: 1,
      chunksLoaded: 1,
      chunksVisible: 1,
      instancesVisible: this.instanceCount,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resources?.destroyByOwner(OWNER);
    this.uniformBuffers = [];
    this.uniformBindGroups = [];
    this.instanceBindGroups = [];
    this.pipelines = [];
    this.mesh = null;
    this.instanceBuffer = null;
    this.visibleIndicesBuffer = null;
    this.depthTexture = null;
    this.depthView = null;
    this.resources = null;
    this.device = null;
  }
}

export function createDrawSubmitScenario(): BenchmarkScenario {
  return new DrawSubmitScenario();
}
