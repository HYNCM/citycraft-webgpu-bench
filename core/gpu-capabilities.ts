import type { DeviceReport, PlatformType } from '../data/schemas/types.js';

const KNOWN_LIMIT_KEYS: readonly string[] = [
  'maxTextureDimension1D',
  'maxTextureDimension2D',
  'maxTextureDimension3D',
  'maxTextureArrayLayers',
  'maxBindGroups',
  'maxBindGroupsPlusVertexBuffers',
  'maxBindingsPerBindGroup',
  'maxDynamicUniformBuffersPerPipelineLayout',
  'maxDynamicStorageBuffersPerPipelineLayout',
  'maxSampledTexturesPerShaderStage',
  'maxSamplersPerShaderStage',
  'maxStorageBuffersPerShaderStage',
  'maxStorageTexturesPerShaderStage',
  'maxUniformBuffersPerShaderStage',
  'maxUniformBufferBindingSize',
  'maxStorageBufferBindingSize',
  'minUniformBufferOffsetAlignment',
  'minStorageBufferOffsetAlignment',
  'maxVertexBuffers',
  'maxBufferSize',
  'maxVertexAttributes',
  'maxVertexBufferArrayStride',
  'maxInterStageShaderVariables',
  'maxColorAttachments',
  'maxColorAttachmentBytesPerSample',
  'maxComputeWorkgroupStorageSize',
  'maxComputeInvocationsPerWorkgroup',
  'maxComputeWorkgroupSizeX',
  'maxComputeWorkgroupSizeY',
  'maxComputeWorkgroupSizeZ',
  'maxComputeWorkgroupsPerDimension',
];

function getNavigatorUserAgent(): string {
  if (typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string') {
    return navigator.userAgent;
  }
  return '';
}

export function detectPlatform(userAgent = getNavigatorUserAgent()): {
  platform: PlatformType;
  osVersion: string;
} {
  if (!userAgent) {
    return { platform: 'unknown', osVersion: 'unknown' };
  }

  const winMatch = /Windows NT ([0-9._]+)/i.exec(userAgent);
  if (winMatch) {
    return { platform: 'windows', osVersion: `Windows NT ${winMatch[1]}` };
  }

  const macMatch = /Mac OS X ([0-9_]+)/i.exec(userAgent);
  if (macMatch) {
    return { platform: 'macos', osVersion: macMatch[1].replace(/_/g, '.') };
  }

  if (/Macintosh|MacIntel|macOS/i.test(userAgent)) {
    return { platform: 'macos', osVersion: 'unknown' };
  }

  if (/Linux|X11/i.test(userAgent)) {
    return { platform: 'linux', osVersion: 'Linux' };
  }

  return { platform: 'unknown', osVersion: 'unknown' };
}

export function detectBrowser(userAgent = getNavigatorUserAgent()): {
  browser: string;
  browserVersion: string;
} {
  if (!userAgent) {
    return { browser: 'unknown', browserVersion: 'unknown' };
  }

  const edgeMatch = /Edg\/([0-9.]+)/.exec(userAgent);
  if (edgeMatch) {
    return { browser: 'Edge', browserVersion: edgeMatch[1] };
  }

  const chromeMatch = /Chrome\/([0-9.]+)/.exec(userAgent);
  if (chromeMatch) {
    return { browser: 'Chrome', browserVersion: chromeMatch[1] };
  }

  const firefoxMatch = /Firefox\/([0-9.]+)/.exec(userAgent);
  if (firefoxMatch) {
    return { browser: 'Firefox', browserVersion: firefoxMatch[1] };
  }

  const safariMatch = /Version\/([0-9.]+).*Safari\//.exec(userAgent);
  if (safariMatch) {
    return { browser: 'Safari', browserVersion: safariMatch[1] };
  }

  return { browser: 'unknown', browserVersion: 'unknown' };
}

export function extractAdapterInfo(adapter: GPUAdapter): Record<string, string> {
  const result: Record<string, string> = {};
  try {
    const info = (adapter as unknown as { info?: Record<string, unknown> }).info;
    if (!info || typeof info !== 'object') {
      return result;
    }

    const candidateKeys = [
      'vendor',
      'architecture',
      'device',
      'description',
      'subgroupMinSize',
      'subgroupMaxSize',
      'isFallbackAdapter',
    ];

    for (const key of candidateKeys) {
      const val = info[key];
      if (typeof val === 'string' && val.length > 0) {
        result[key] = val;
      } else if (typeof val === 'number' || typeof val === 'boolean') {
        result[key] = String(val);
      }
    }

    for (const key of Object.keys(info)) {
      if (!(key in result)) {
        const val = info[key];
        if (typeof val === 'string' && val.length > 0) {
          result[key] = val;
        } else if (typeof val === 'number' || typeof val === 'boolean') {
          result[key] = String(val);
        }
      }
    }
  } catch {
    // Some browsers or restricted contexts may throw when reading adapter.info
  }
  return result;
}

export function extractFeatures(
  source: { features?: Iterable<string> } | null | undefined,
): string[] {
  if (!source?.features) {
    return [];
  }
  return Array.from(source.features).sort();
}

export function extractLimits(
  limits: GPUSupportedLimits | Record<string, unknown> | null | undefined,
): Record<string, number> {
  const result: Record<string, number> = {};
  if (!limits || typeof limits !== 'object') {
    return result;
  }

  const record = limits as unknown as Record<string, unknown>;
  for (const key of KNOWN_LIMIT_KEYS) {
    const val = record[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      result[key] = val;
    }
  }

  for (const key of Object.keys(record)) {
    if (!(key in result)) {
      const val = record[key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        result[key] = val;
      }
    }
  }

  return result;
}

export interface BuildDeviceReportParams {
  adapter?: GPUAdapter | null;
  device?: GPUDevice | null;
  deviceCreationMs?: number;
  webgpuAvailable: boolean;
  userAgent?: string;
  error?: string;
}

export function buildDeviceReport(params: BuildDeviceReportParams): DeviceReport {
  const { platform, osVersion } = detectPlatform(params.userAgent);
  const { browser, browserVersion } = detectBrowser(params.userAgent);

  const adapterInfo = params.adapter ? extractAdapterInfo(params.adapter) : {};
  const featureSource = params.device ?? params.adapter;
  const features = extractFeatures(featureSource);
  const limitsSource = params.device?.limits ?? params.adapter?.limits;
  const limits = extractLimits(limitsSource);
  const timestampQuery = features.includes('timestamp-query');

  const report: DeviceReport = {
    platform,
    osVersion,
    browser,
    browserVersion,
    adapterInfo,
    features,
    limits,
    deviceCreationMs: params.deviceCreationMs ?? 0,
    timestampQuery,
    webgpuAvailable: params.webgpuAvailable,
  };

  if (params.error !== undefined) {
    report.error = params.error;
  }

  return report;
}

export function buildUnavailableDeviceReport(
  error: string,
  userAgent?: string,
): DeviceReport {
  return buildDeviceReport({
    webgpuAvailable: false,
    deviceCreationMs: 0,
    userAgent,
    error,
  });
}
