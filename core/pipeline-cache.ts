import type { IGpuErrorMonitor, IPipelineCache } from './contracts.js';

export interface PipelineCacheStats {
  renderCount: number;
  computeCount: number;
  hits: number;
  misses: number;
}

export class PipelineCache implements IPipelineCache {
  private readonly renderPipelines = new Map<string, GPURenderPipeline>();
  private readonly computePipelines = new Map<string, GPUComputePipeline>();
  private readonly errorMonitor?: IGpuErrorMonitor;

  private hits = 0;
  private misses = 0;

  constructor(errorMonitor?: IGpuErrorMonitor) {
    this.errorMonitor = errorMonitor;
  }

  getOrCreateRenderPipeline(
    key: string,
    create: () => GPURenderPipeline,
  ): GPURenderPipeline {
    const existing = this.renderPipelines.get(key);
    if (existing) {
      this.hits += 1;
      return existing;
    }

    this.misses += 1;
    const pipeline = create();
    this.renderPipelines.set(key, pipeline);
    return pipeline;
  }

  getOrCreateComputePipeline(
    key: string,
    create: () => GPUComputePipeline,
  ): GPUComputePipeline {
    const existing = this.computePipelines.get(key);
    if (existing) {
      this.hits += 1;
      return existing;
    }

    this.misses += 1;
    const pipeline = create();
    this.computePipelines.set(key, pipeline);
    return pipeline;
  }

  createShaderModule(
    device: GPUDevice,
    descriptor: GPUShaderModuleDescriptor,
  ): GPUShaderModule {
    const module = device.createShaderModule(descriptor);
    void this.checkShaderCompilation(module, descriptor.label);
    return module;
  }

  async checkShaderCompilation(
    module: GPUShaderModule,
    label = 'shader',
  ): Promise<boolean> {
    if (typeof module.getCompilationInfo !== 'function') {
      return true;
    }

    try {
      const info = await module.getCompilationInfo();
      let hasError = false;
      for (const msg of info.messages) {
        if (msg.type === 'error') {
          hasError = true;
          this.errorMonitor?.recordShaderError(
            `${label}:${msg.lineNum}:${msg.linePos} ${msg.message}`,
          );
        }
      }
      return !hasError;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.errorMonitor?.recordShaderError(`${label}: getCompilationInfo failed: ${message}`);
      return false;
    }
  }

  has(key: string): boolean {
    return this.renderPipelines.has(key) || this.computePipelines.has(key);
  }

  getStats(): PipelineCacheStats {
    return {
      renderCount: this.renderPipelines.size,
      computeCount: this.computePipelines.size,
      hits: this.hits,
      misses: this.misses,
    };
  }

  clear(): void {
    this.renderPipelines.clear();
    this.computePipelines.clear();
  }
}
