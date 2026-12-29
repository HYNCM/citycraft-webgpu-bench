import type {
  BenchmarkReportV1,
  MetricsSnapshot,
  ScenarioId,
  WorkloadProfile,
} from '../data/schemas/types.js';
import {
  buildSuiteSummary,
  evaluateScenarioAcceptance,
  type ScenarioEvaluation,
  type SuiteRunRecord,
  type SuiteRunSummary,
} from '../metrics/report.js';
import type { SamplerPhase } from '../metrics/sampler.js';
import {
  BenchmarkRunner,
  type BenchmarkRunnerDeps,
} from './benchmark-runner.js';
import { createScenarioRunConfig } from './profiles/default-profiles.js';
import { getManifestEntry, WORKLOAD_MANIFEST } from './workload-manifest.js';

export interface SuiteRunOptions {
  suiteId?: string;
  profile: WorkloadProfile;
  source?: string;
  scenarioIds?: readonly ScenarioId[];
  seed?: number;
  resolution?: [number, number];
  warmupSeconds?: number;
  durationSeconds?: number;
  repeats?: number;
  optionOverrides?: Partial<Record<ScenarioId, Record<string, unknown>>>;
}

export type SuiteProgressEventType =
  | 'suite-start'
  | 'scenario-start'
  | 'scenario-phase'
  | 'scenario-metrics'
  | 'scenario-complete'
  | 'suite-complete';

export interface SuiteProgressEvent {
  type: SuiteProgressEventType;
  suiteId: string;
  scenarioIndex: number;
  totalScenarios: number;
  scenarioId?: ScenarioId;
  phase?: SamplerPhase;
  repeatIndex?: number;
  snapshot?: MetricsSnapshot;
  report?: BenchmarkReportV1;
  evaluation?: ScenarioEvaluation;
  summary?: SuiteRunSummary;
}

export interface SuiteRunCallbacks {
  onProgress?: (event: SuiteProgressEvent) => void;
  onScenarioComplete?: (
    record: SuiteRunRecord,
    index: number,
    total: number,
  ) => void;
}

function createSuiteId(profile: WorkloadProfile): string {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  return `suite-${profile}-${ts}`;
}

function isBenchmarkRunner(
  value: BenchmarkRunner | BenchmarkRunnerDeps,
): value is BenchmarkRunner {
  return (
    typeof (value as BenchmarkRunner).run === 'function' &&
    typeof (value as BenchmarkRunner).requestStop === 'function'
  );
}

/**
 * Runs a selected sequence of benchmark scenarios via BenchmarkRunner and
 * aggregates them into a SuiteRunSummary.
 */
export class BenchmarkSuiteRunner {
  private readonly runner: BenchmarkRunner;
  private running = false;
  private stopRequested = false;

  constructor(runnerOrDeps: BenchmarkRunner | BenchmarkRunnerDeps) {
    this.runner = isBenchmarkRunner(runnerOrDeps)
      ? runnerOrDeps
      : new BenchmarkRunner(runnerOrDeps);
  }

  isRunning(): boolean {
    return this.running;
  }

  requestStop(): void {
    this.stopRequested = true;
    this.runner.requestStop();
  }

  async run(
    options: SuiteRunOptions,
    callbacks: SuiteRunCallbacks = {},
  ): Promise<SuiteRunSummary> {
    if (this.running) {
      throw new Error('BenchmarkSuiteRunner is already executing a suite.');
    }

    this.running = true;
    this.stopRequested = false;

    const suiteId = options.suiteId ?? createSuiteId(options.profile);
    const scenarioIds: readonly ScenarioId[] =
      options.scenarioIds && options.scenarioIds.length > 0
        ? options.scenarioIds
        : WORKLOAD_MANIFEST.filter((entry) =>
            entry.supportedProfiles.includes(options.profile),
          ).map((entry) => entry.id);

    const totalScenarios = scenarioIds.length;
    const reports: BenchmarkReportV1[] = [];
    const startMs = performance.now();

    try {
      callbacks.onProgress?.({
        type: 'suite-start',
        suiteId,
        scenarioIndex: 0,
        totalScenarios,
      });

      for (let i = 0; i < scenarioIds.length; i++) {
        if (this.stopRequested) {
          break;
        }

        const scenarioId = scenarioIds[i];
        const manifestEntry = getManifestEntry(scenarioId);
        const mergedOptions: Record<string, unknown> = {
          ...(manifestEntry?.defaultOptions ?? {}),
          ...(options.optionOverrides?.[scenarioId] ?? {}),
        };

        const config = createScenarioRunConfig(scenarioId, options.profile, {
          seed: options.seed,
          resolution: options.resolution,
          warmupSeconds: options.warmupSeconds,
          durationSeconds: options.durationSeconds,
          repeats: options.repeats,
          scenarioOptions: mergedOptions,
        });

        callbacks.onProgress?.({
          type: 'scenario-start',
          suiteId,
          scenarioIndex: i,
          totalScenarios,
          scenarioId,
        });

        const output = await this.runner.run(config, {
          onPhaseChange: (phase, repeatIndex) => {
            callbacks.onProgress?.({
              type: 'scenario-phase',
              suiteId,
              scenarioIndex: i,
              totalScenarios,
              scenarioId,
              phase,
              repeatIndex,
            });
          },
          onMetrics: (snapshot, phase, repeatIndex) => {
            callbacks.onProgress?.({
              type: 'scenario-metrics',
              suiteId,
              scenarioIndex: i,
              totalScenarios,
              scenarioId,
              phase,
              repeatIndex,
              snapshot,
            });
          },
        });

        for (const report of output.reports) {
          reports.push(report);
          const evaluation = evaluateScenarioAcceptance(report);
          const record: SuiteRunRecord = {
            scenarioId: report.scenario.id,
            report,
            evaluation,
          };
          callbacks.onScenarioComplete?.(record, i, totalScenarios);
          callbacks.onProgress?.({
            type: 'scenario-complete',
            suiteId,
            scenarioIndex: i,
            totalScenarios,
            scenarioId,
            report,
            evaluation,
          });
        }

        if (output.aborted) {
          this.stopRequested = true;
          break;
        }
      }

      const durationSeconds = Math.max(0, (performance.now() - startMs) / 1000);
      const summary = buildSuiteSummary({
        suiteId,
        profile: options.profile,
        source: options.source ?? 'suite-runner',
        device: reports[0]?.device ?? null,
        reports,
        durationSeconds,
      });

      callbacks.onProgress?.({
        type: 'suite-complete',
        suiteId,
        scenarioIndex: totalScenarios,
        totalScenarios,
        summary,
      });

      return summary;
    } finally {
      this.running = false;
    }
  }
}
