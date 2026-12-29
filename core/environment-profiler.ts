import type { DeviceReport } from '../data/schemas/types.js';

export interface EnvironmentValidationIssue {
  code: string;
  severity: 'warning' | 'error';
  field: string;
  actual: unknown;
  message: string;
}

export interface EnvironmentReport {
  platform: {
    browserName: string | null;
    browserVersion: string | null;
    osPlatform: string | null;
    osVersion: string | null;
    osVersionSource: 'userAgent-frozen' | 'userAgentData' | 'userAgent' | 'unknown';
    rawUaOsVersion: string | null;
    userAgent: string | null;
  };
  gpu: {
    vendor: string | null;
    architecture: string | null;
    device: string | null;
    description: string | null;
    isFallbackAdapter: boolean | null;
    features: string[];
    limits: Record<string, number>;
  };
  runtime: {
    webgpuAvailable: boolean;
    timestampQuerySupported: boolean;
    deviceCreationMs: number | null;
    deviceLost: boolean;
  };
  userProvided: {
    cpuModel: string | null;
    memoryGb: number | null;
    gpuModel: string | null;
  };
  validation: {
    status: 'valid' | 'warning' | 'invalid';
    issues: EnvironmentValidationIssue[];
  };
}

function nonEmptyOrNull(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed || trimmed === 'unknown') return null;
  return trimmed;
}

function parseBoolOrNull(val: unknown): boolean | null {
  if (typeof val === 'boolean') return val;
  if (val === 'true') return true;
  if (val === 'false') return false;
  return null;
}

export function validateEnvironment(
  env: Omit<EnvironmentReport, 'validation'> | EnvironmentReport,
): { status: 'valid' | 'warning' | 'invalid'; issues: EnvironmentValidationIssue[] } {
  const issues: EnvironmentValidationIssue[] = [];

  if (!env.runtime.webgpuAvailable) {
    issues.push({
      code: 'WEBGPU_UNAVAILABLE',
      severity: 'error',
      field: 'runtime.webgpuAvailable',
      actual: false,
      message: 'WebGPU API 或 GPU Adapter/Device 不可用。',
    });
  }

  if (env.runtime.deviceLost) {
    issues.push({
      code: 'DEVICE_LOST',
      severity: 'error',
      field: 'runtime.deviceLost',
      actual: true,
      message: '测试期间发生 WebGPU Device Lost。',
    });
  }

  if (env.gpu.isFallbackAdapter === true) {
    issues.push({
      code: 'FALLBACK_ADAPTER',
      severity: 'warning',
      field: 'gpu.isFallbackAdapter',
      actual: true,
      message: '当前 Adapter 为软件/回退实现（isFallbackAdapter=true），性能结果不代表真实独显或核显。',
    });
  }

  if (env.runtime.webgpuAvailable && !env.runtime.timestampQuerySupported) {
    issues.push({
      code: 'TIMESTAMP_QUERY_UNSUPPORTED',
      severity: 'warning',
      field: 'runtime.timestampQuerySupported',
      actual: false,
      message: '不支持 timestamp-query，无法采集硬件 GPU Pass 时间（不会使用 CPU 提交时间伪造）。',
    });
  }

  if (env.runtime.webgpuAvailable) {
    const limits = env.gpu.limits;
    const minStorage = 64 * 1024 * 1024;
    if (
      (typeof limits.maxStorageBufferBindingSize === 'number' &&
        limits.maxStorageBufferBindingSize < minStorage) ||
      (typeof limits.maxTextureDimension2D === 'number' &&
        limits.maxTextureDimension2D < 2048) ||
      (typeof limits.maxBindGroups === 'number' && limits.maxBindGroups < 4)
    ) {
      issues.push({
        code: 'LIMITS_BELOW_BASELINE',
        severity: 'warning',
        field: 'gpu.limits',
        actual: {
          maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize ?? null,
          maxTextureDimension2D: limits.maxTextureDimension2D ?? null,
          maxBindGroups: limits.maxBindGroups ?? null,
        },
        message: '部分 WebGPU Limits 低于城市基准推荐基线（64MB Storage / 2048 纹理 / 4 BindGroups）。',
      });
    }
  }

  if (env.platform.osVersionSource === 'userAgent-frozen') {
    issues.push({
      code: 'OS_UA_VERSION_FROZEN',
      severity: 'warning',
      field: 'platform.osVersion',
      actual: env.platform.rawUaOsVersion,
      message:
        '浏览器 User-Agent Reduction 将 macOS 版本号固定为 10.15.7（已置 osVersion=null），并非实际系统版本或与 metal-3 矛盾。',
    });
  }

  const osPlat = env.platform.osPlatform;
  const arch = (env.gpu.architecture ?? '').toLowerCase();
  const vendor = (env.gpu.vendor ?? '').toLowerCase();
  if (
    (osPlat === 'windows' && (arch.includes('metal') || vendor === 'apple')) ||
    (osPlat === 'macos' && (arch.includes('d3d') || arch.includes('directx')))
  ) {
    issues.push({
      code: 'OS_GPU_METADATA_MISMATCH',
      severity: 'warning',
      field: 'platform.osPlatform',
      actual: { osPlatform: osPlat, vendor: env.gpu.vendor, architecture: env.gpu.architecture },
      message: '操作系统平台与 WebGPU Adapter 厂商/架构元数据存在潜在矛盾，请核实运行环境或虚拟化层。',
    });
  }

  if (
    env.runtime.webgpuAvailable &&
    !env.gpu.vendor &&
    !env.gpu.architecture &&
    !env.gpu.device &&
    !env.gpu.description
  ) {
    issues.push({
      code: 'ADAPTER_INFO_RESTRICTED',
      severity: 'warning',
      field: 'gpu',
      actual: null,
      message: '浏览器隐私策略限制了 Adapter 详细字段读取（vendor/architecture/device 均为 null）。',
    });
  }

  const hasError = issues.some((i) => i.severity === 'error');
  const hasWarning = issues.some((i) => i.severity === 'warning');
  return {
    status: hasError ? 'invalid' : hasWarning ? 'warning' : 'valid',
    issues,
  };
}

export interface BuildEnvironmentReportOptions {
  userAgent?: string | null;
  deviceLost?: boolean;
  userProvided?: Partial<EnvironmentReport['userProvided']>;
}

export function buildEnvironmentReport(
  deviceReport: DeviceReport,
  options: BuildEnvironmentReportOptions = {},
): EnvironmentReport {
  const ua =
    options.userAgent !== undefined
      ? options.userAgent
      : typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string'
        ? navigator.userAgent
        : null;

  const rawOsVersion = nonEmptyOrNull(deviceReport.osVersion);
  const isMacFrozenUa =
    deviceReport.platform === 'macos' && rawOsVersion === '10.15.7';

  const osVersionSource: EnvironmentReport['platform']['osVersionSource'] = isMacFrozenUa
    ? 'userAgent-frozen'
    : rawOsVersion
      ? 'userAgent'
      : 'unknown';

  const info = deviceReport.adapterInfo ?? {};

  const base: Omit<EnvironmentReport, 'validation'> = {
    platform: {
      browserName: nonEmptyOrNull(deviceReport.browser),
      browserVersion: nonEmptyOrNull(deviceReport.browserVersion),
      osPlatform: nonEmptyOrNull(deviceReport.platform),
      osVersion: isMacFrozenUa ? null : rawOsVersion,
      osVersionSource,
      rawUaOsVersion: rawOsVersion,
      userAgent: nonEmptyOrNull(ua),
    },
    gpu: {
      vendor: nonEmptyOrNull(info.vendor),
      architecture: nonEmptyOrNull(info.architecture),
      device: nonEmptyOrNull(info.device),
      description: nonEmptyOrNull(info.description),
      isFallbackAdapter: parseBoolOrNull(info.isFallbackAdapter),
      features: [...(deviceReport.features ?? [])],
      limits: { ...(deviceReport.limits ?? {}) },
    },
    runtime: {
      webgpuAvailable: Boolean(deviceReport.webgpuAvailable),
      timestampQuerySupported: Boolean(deviceReport.timestampQuery),
      deviceCreationMs:
        typeof deviceReport.deviceCreationMs === 'number' &&
        Number.isFinite(deviceReport.deviceCreationMs)
          ? deviceReport.deviceCreationMs
          : null,
      deviceLost: Boolean(options.deviceLost),
    },
    userProvided: {
      cpuModel: nonEmptyOrNull(options.userProvided?.cpuModel),
      memoryGb:
        typeof options.userProvided?.memoryGb === 'number' &&
        Number.isFinite(options.userProvided.memoryGb)
          ? options.userProvided.memoryGb
          : null,
      gpuModel: nonEmptyOrNull(options.userProvided?.gpuModel),
    },
  };

  return {
    ...base,
    validation: validateEnvironment(base),
  };
}
