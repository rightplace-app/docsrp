// Frame rate and worst frame time over the last seconds, from requestAnimationFrame timestamps.
// For the 4.0 parity check: "is pan and zoom smooth at 2,000 notes?" gets a number next to the answer.

export interface FrameStats {
  fps: number;
  worstMs: number;
  avgMs: number;
  frames: number;
}

export class FrameMeter {
  private times: number[] = [];

  constructor(private readonly windowMs = 2000) {}

  /** Call once per animation frame with its timestamp (ms). */
  tick(timestamp: number): void {
    this.times.push(timestamp);
    const oldest = timestamp - this.windowMs;
    while (this.times.length > 2 && this.times[0] < oldest) this.times.shift();
  }

  stats(): FrameStats {
    const { times } = this;
    if (times.length < 2) return { fps: 0, worstMs: 0, avgMs: 0, frames: times.length };
    const span = times[times.length - 1] - times[0];
    let worst = 0;
    for (let i = 1; i < times.length; i += 1) worst = Math.max(worst, times[i] - times[i - 1]);
    return { fps: (times.length - 1) * 1000 / span, worstMs: worst, avgMs: span / (times.length - 1), frames: times.length };
  }

  reset(): void {
    this.times = [];
  }
}
