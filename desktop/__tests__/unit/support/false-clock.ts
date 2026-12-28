// A clock that moves only when the test says so, and Electron's sleep signals sent by hand.
import type { Clock, SleepSignals } from '../../../lib/main/worker-health.js';

interface Timer { readonly at: number; readonly run: () => void }

// Lets what follows a promise run.
const flush = () => new Promise((done) => setImmediate(done));

export class FalseClock implements Clock {
  private time = 0;
  private timers: readonly Timer[] = [];
  readonly now = (): number => this.time;
  readonly after = (ms: number, run: () => void): (() => void) => {
    const timer: Timer = { at: this.time + ms, run };
    this.timers = [...this.timers, timer];
    return () => { this.timers = this.timers.filter((other) => other !== timer); };
  };

  // The computer sleeps: the time passes, and no timer runs before it wakes.
  sleep(ms: number): void {
    this.time += ms;
  }

  // Runs the timers as they fall due until the condition holds, for at most `limit` ms.
  async runUntil(condition: () => boolean, limit: number): Promise<boolean> {
    const end = this.time + limit;
    for (;;) {
      await flush();
      if (condition()) return true;
      const [next] = this.timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at);
      if (!next) {
        this.time = Math.max(this.time, end);
        return condition();
      }
      this.timers = this.timers.filter((timer) => timer !== next);
      this.time = Math.max(this.time, next.at);
      next.run();
    }
  }

  async advance(ms: number): Promise<void> {
    await this.runUntil(() => false, ms);
  }
}

export function sleepSignals() {
  let suspended: readonly (() => void)[] = [];
  let resumed: readonly (() => void)[] = [];
  const signals: SleepSignals = {
    onSuspend: (run) => { suspended = [...suspended, run]; },
    onResume: (run) => { resumed = [...resumed, run]; },
  };
  return {
    signals,
    suspend: () => suspended.forEach((run) => run()),
    resume: () => resumed.forEach((run) => run()),
  };
}
