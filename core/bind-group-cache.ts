import type { IBindGroupCache } from './contracts.js';

export interface BindGroupCacheStats {
  size: number;
  hits: number;
  misses: number;
}

export class BindGroupCache implements IBindGroupCache {
  private readonly cache = new Map<string, GPUBindGroup>();
  private hits = 0;
  private misses = 0;

  getOrCreate(key: string, create: () => GPUBindGroup): GPUBindGroup {
    const existing = this.cache.get(key);
    if (existing) {
      this.hits += 1;
      return existing;
    }

    this.misses += 1;
    const bindGroup = create();
    this.cache.set(key, bindGroup);
    return bindGroup;
  }

  has(key: string): boolean {
    return this.cache.has(key);
  }

  invalidate(key: string): void {
    this.cache.delete(key);
  }

  getStats(): BindGroupCacheStats {
    return {
      size: this.cache.size,
      hits: this.hits,
      misses: this.misses,
    };
  }

  clear(): void {
    this.cache.clear();
  }
}
