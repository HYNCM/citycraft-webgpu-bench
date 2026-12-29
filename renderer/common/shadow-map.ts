import type {
  ICounterTracker,
  IGpuResourceRegistry,
  IGpuTimer,
} from '../../core/contracts.js';
import {
  computeLookAtMatrix,
  computeOrthoZeroToOne,
  multiplyMat4,
} from '../camera/camera.js';
import {
  type GpuMeshBuffers,
  type RendererContext,
  STANDARD_VERTEX_LAYOUT,
  createRegisteredBuffer,
} from './procedural-textures.js';
import shadowDepthWgsl from '../shaders/shadow-depth.wgsl?raw';

export interface ShadowMapOptions {
  resolution?: number;
  extent?: number;
  sunDir?: readonly [number, number, number];
}

export interface ShadowRenderMeshOptions {
  useIndirectIndex?: boolean;
  indirectDrawArgsBuffer?: GPUBuffer;
  timeSeconds?: number;
  windStrength?: number;
  cacheKey?: string;
}

export interface FallbackShadowResources {
  texture: GPUTexture;
  view: GPUTextureView;
  sampler: GPUSampler;
}

const TEXTURE_USAGE_SHADOW =
  typeof GPUTextureUsage !== 'undefined'
    ? GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
    : 0x10 | 0x04;

const BUFFER_USAGE_UNIFORM_DST =
  typeof GPUBufferUsage !== 'undefined'
    ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    : 0x40 | 0x08;

const SHADOW_UNIFORM_FLOATS = 20; // mat4(16) + params(4)

export function createFallbackShadowResources(
  device: GPUDevice,
  resources: IGpuResourceRegistry,
  owner: string,
): FallbackShadowResources {
  const texture = device.createTexture({
    label: `${owner}:fallback-shadow-1x1`,
    size: { width: 1, height: 1, depthOrArrayLayers: 1 },
    format: 'depth32float',
    usage: TEXTURE_USAGE_SHADOW,
  });
  resources.registerTexture(texture, owner, 4, `${owner}:fallback-shadow-1x1`);
  const view = texture.createView();
  const sampler = device.createSampler({
    label: `${owner}:fallback-shadow-cmp`,
    compare: 'less',
    magFilter: 'linear',
    minFilter: 'linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
  });
  return { texture, view, sampler };
}

/**
 * 2048x2048 directional sun shadow map system (`depth32float` + comparison sampler).
 * Zero per-frame heap/TypedArray allocations.
 */
export class ShadowMapSystem {
  private readonly ctx: RendererContext;
  private readonly owner = 'shadow-map-system';
  private readonly resolution: number;
  private readonly defaultExtent: number;
  private readonly sunDir: readonly [number, number, number];

  private readonly shadowTexture: GPUTexture;
  private readonly shadowView: GPUTextureView;
  private readonly comparisonSampler: GPUSampler;
  private readonly uniformBuffer: GPUBuffer;
  private readonly uniformData = new Float32Array(SHADOW_UNIFORM_FLOATS);

  private readonly pipeline: GPURenderPipeline;
  private readonly uniformBg: GPUBindGroup;

  // Scratch matrices & vectors for zero-allocation updateLightCamera()
  private readonly lightView = new Float32Array(16);
  private readonly lightProj = new Float32Array(16);
  private readonly lightViewProj = new Float32Array(16);
  private readonly eye = new Float32Array(3);
  private readonly target = new Float32Array(3);
  private readonly up = new Float32Array([0, 1, 0]);
  private readonly _x = new Float32Array(3);
  private readonly _y = new Float32Array(3);
  private readonly _z = new Float32Array(3);

  private disposed = false;

  constructor(ctx: RendererContext, options: ShadowMapOptions = {}) {
    this.ctx = ctx;
    const maxDim = ctx.device.limits?.maxTextureDimension2D ?? 2048;
    this.resolution = Math.max(256, Math.min(options.resolution ?? 2048, maxDim));
    this.defaultExtent = options.extent ?? 900;

    const rawDir = options.sunDir ?? [0.55, 0.78, 0.3];
    const len = Math.hypot(rawDir[0], rawDir[1], rawDir[2]) || 1;
    this.sunDir = [rawDir[0] / len, rawDir[1] / len, rawDir[2] / len];

    this.shadowTexture = ctx.device.createTexture({
      label: `shadow-map-${this.resolution}x${this.resolution}`,
      size: {
        width: this.resolution,
        height: this.resolution,
        depthOrArrayLayers: 1,
      },
      format: 'depth32float',
      usage: TEXTURE_USAGE_SHADOW,
    });
    ctx.resources.registerTexture(
      this.shadowTexture,
      this.owner,
      this.resolution * this.resolution * 4,
      `shadow-map-${this.resolution}`,
    );
    this.shadowView = this.shadowTexture.createView();

    this.comparisonSampler = ctx.device.createSampler({
      label: 'shadow-map-pcf-sampler',
      compare: 'less',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    this.uniformBuffer = createRegisteredBuffer(
      ctx.device,
      ctx.resources,
      this.owner,
      'shadow-map-uniforms',
      SHADOW_UNIFORM_FLOATS * 4,
      BUFFER_USAGE_UNIFORM_DST,
    );

    this.pipeline = ctx.pipelines.getOrCreateRenderPipeline(
      'shadow-depth:depth32float',
      () => {
        const module = ctx.device.createShaderModule({
          label: 'shadow-depth-shader',
          code: shadowDepthWgsl,
        });
        return ctx.device.createRenderPipeline({
          label: 'shadow-depth-pipeline',
          layout: 'auto',
          vertex: {
            module,
            entryPoint: 'vs_main',
            buffers: [STANDARD_VERTEX_LAYOUT],
          },
          primitive: {
            topology: 'triangle-list',
            cullMode: 'back',
          },
          depthStencil: {
            format: 'depth32float',
            depthWriteEnabled: true,
            depthCompare: 'less',
            depthBias: 2,
            depthBiasSlopeScale: 2.0,
          },
        });
      },
    );

    this.uniformBg = ctx.bindGroups.getOrCreate('shadow-depth-uniform-bg', () =>
      ctx.device.createBindGroup({
        label: 'shadow-depth-uniform-bg',
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
      }),
    );

    this.updateLightCamera(0, 0, this.defaultExtent);
  }

  public getResolution(): number {
    return this.resolution;
  }

  public getShadowTextureView(): GPUTextureView {
    return this.shadowView;
  }

  public getComparisonSampler(): GPUSampler {
    return this.comparisonSampler;
  }

  public getLightViewProjMatrix(): Float32Array {
    return this.lightViewProj;
  }

  public updateLightCamera(
    focusX: number,
    focusZ: number,
    extentOverride?: number,
  ): void {
    const extent = extentOverride ?? this.defaultExtent;
    const worldTexel = (extent * 2) / this.resolution;
    const snappedX = Math.round(focusX / worldTexel) * worldTexel;
    const snappedZ = Math.round(focusZ / worldTexel) * worldTexel;

    const lightDist = Math.max(1200, extent * 1.8);
    this.target[0] = snappedX;
    this.target[1] = 0;
    this.target[2] = snappedZ;

    this.eye[0] = snappedX + this.sunDir[0] * lightDist;
    this.eye[1] = this.sunDir[1] * lightDist;
    this.eye[2] = snappedZ + this.sunDir[2] * lightDist;

    computeLookAtMatrix(
      this.eye,
      this.target,
      this.up,
      this.lightView,
      this._x,
      this._y,
      this._z,
    );
    computeOrthoZeroToOne(
      -extent,
      extent,
      -extent,
      extent,
      10,
      lightDist * 2.4,
      this.lightProj,
    );
    multiplyMat4(this.lightProj, this.lightView, this.lightViewProj);
  }

  public beginShadowPass(
    encoder: GPUCommandEncoder,
    gpuTimer?: IGpuTimer,
  ): GPURenderPassEncoder {
    const timestampWrites = gpuTimer?.getPassTimestampWrites(
      'shadow-map',
    ) as GPURenderPassTimestampWrites | undefined;

    return encoder.beginRenderPass({
      label: 'shadow-map-pass',
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.shadowView,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
      ...(timestampWrites ? { timestampWrites } : {}),
    });
  }

  public renderInstancedMesh(
    pass: GPURenderPassEncoder,
    mesh: GpuMeshBuffers,
    instanceBuffer: GPUBuffer,
    visibleIndicesBuffer: GPUBuffer,
    instanceCount: number,
    counters: ICounterTracker,
    options: ShadowRenderMeshOptions = {},
  ): void {
    if (this.disposed || instanceCount <= 0) return;

    this.uniformData.set(this.lightViewProj, 0);
    this.uniformData[16] = options.useIndirectIndex ? 1.0 : 0.0;
    this.uniformData[17] = options.timeSeconds ?? 0;
    this.uniformData[18] = options.windStrength ?? 0;
    this.uniformData[19] = 0;

    this.ctx.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformData);
    counters.recordBufferUpload(this.uniformData.byteLength);

    const bgKey = options.cacheKey ?? `shadow-inst:${instanceBuffer.label || 'default'}`;
    const instanceBg = this.ctx.bindGroups.getOrCreate(bgKey, () =>
      this.ctx.device.createBindGroup({
        label: bgKey,
        layout: this.pipeline.getBindGroupLayout(1),
        entries: [
          { binding: 0, resource: { buffer: instanceBuffer } },
          { binding: 1, resource: { buffer: visibleIndicesBuffer } },
        ],
      }),
    );

    pass.setPipeline(this.pipeline);
    counters.recordPipelineSwitch();

    pass.setBindGroup(0, this.uniformBg);
    pass.setBindGroup(1, instanceBg);
    counters.recordBindGroupSet();
    counters.recordBindGroupSet();

    pass.setVertexBuffer(0, mesh.vertexBuffer);
    pass.setIndexBuffer(mesh.indexBuffer, mesh.indexFormat);

    if (options.indirectDrawArgsBuffer) {
      pass.drawIndexedIndirect(options.indirectDrawArgsBuffer, 0);
    } else {
      pass.drawIndexed(mesh.indexCount, instanceCount, 0, 0, 0);
    }
    counters.recordDraw(mesh.triangleCount, instanceCount, mesh.vertexCount);
  }

  public writeShadowUniforms(
    out: Float32Array,
    floatOffset: number,
    bias = 0.0015,
    strength = 0.65,
  ): void {
    out.set(this.lightViewProj, floatOffset);
    out[floatOffset + 16] = 1.0;
    out[floatOffset + 17] = bias;
    out[floatOffset + 18] = 1.0 / this.resolution;
    out[floatOffset + 19] = strength;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ctx.resources.destroyByOwner(this.owner);
  }
}
