export type FrameCallback = (
  frameIndex: number,
  timeSeconds: number,
  deltaSeconds: number,
) => void;

export interface FrameSchedulerOptions {
  maxDeltaSeconds?: number;
  minDeltaSeconds?: number;
}

export class FrameScheduler {
  private readonly callback: FrameCallback;
  private readonly maxDeltaSeconds: number;
  private readonly minDeltaSeconds: number;
  private readonly tick: FrameRequestCallback;

  private running = false;
  private rafId = 0;
  private frameIndex = 0;
  private startTimeMs = -1;
  private lastTimeMs = -1;

  constructor(callback: FrameCallback, options?: FrameSchedulerOptions) {
    this.callback = callback;
    this.maxDeltaSeconds = options?.maxDeltaSeconds ?? 0.1;
    this.minDeltaSeconds = options?.minDeltaSeconds ?? 0;
    this.tick = this.onAnimationFrame.bind(this);
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.frameIndex = 0;
    this.startTimeMs = -1;
    this.lastTimeMs = -1;
    this.rafId = requestAnimationFrame(this.tick);
  }

  stop(): void {
    if (!this.running) {
      return;
    }
    this.running = false;
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  isRunning(): boolean {
    return this.running;
  }

  getFrameIndex(): number {
    return this.frameIndex;
  }

  private onAnimationFrame(timestampMs: number): void {
    if (!this.running) {
      return;
    }

    if (this.startTimeMs < 0) {
      this.startTimeMs = timestampMs;
      this.lastTimeMs = timestampMs;
    }

    const rawDt = (timestampMs - this.lastTimeMs) * 0.001;
    const dt =
      rawDt < this.minDeltaSeconds
        ? this.minDeltaSeconds
        : rawDt > this.maxDeltaSeconds
          ? this.maxDeltaSeconds
          : rawDt;

    const timeSeconds = (timestampMs - this.startTimeMs) * 0.001;
    this.lastTimeMs = timestampMs;

    this.callback(this.frameIndex, timeSeconds, dt);
    this.frameIndex += 1;

    if (this.running) {
      this.rafId = requestAnimationFrame(this.tick);
    }
  }
}
