// Turns the health checks into "answers", "gone" or "frozen", and throws away what a sleep touched.
import type { Probe } from './worker-probe.js';

export interface Clock {
  readonly now: () => number;
  // Runs it once, after ms. The answer cancels it.
  readonly after: (ms: number, run: () => void) => () => void;
}

// Electron's powerMonitor `suspend` and `resume`.
export interface SleepSignals {
  readonly onSuspend: (run: () => void) => void;
  readonly onResume: (run: () => void) => void;
}

export type Health = 'answers' | 'gone' | 'frozen';

export interface HealthOptions {
  // One health check, given at most limitMs.
  readonly probe: (limitMs: number) => Promise<Probe>;
  readonly clock: Clock;
  readonly sleep: SleepSignals;
  // With 'gone', what the check found instead.
  readonly report: (health: Health, answer?: Probe) => void;
}

// From the end of one check to the start of the next.
const EVERY_MS = 5_000;
const LIMIT_MS = 5_000;
const MISSES_FOR_FROZEN = 3;
// A check that comes this much too late means the computer slept or the app was held up.
const LATE_MS = 10_000;
const AFTER_SLEEP_MS = 10_000;
// A suspend with no resume by then: the signal was missed, and the checks start over by themselves.
const RESUME_MISSED_MS = 60_000;

// The misses in a row, and what each answer means.
function missCounter(report: HealthOptions['report'], stopped: () => boolean) {
  let misses = 0;
  return {
    reset: () => { misses = 0; },
    count: (answer: Probe) => {
      if (answer === 'usable') {
        misses = 0;
        report('answers');
        return;
      }
      misses += 1;
      if (answer !== 'silent') report('gone', answer);
      if (!stopped() && misses === MISSES_FOR_FROZEN) report('frozen');
    },
  };
}

// The answer stops the checks.
export function watchHealth({ probe, clock, sleep, report }: HealthOptions): () => void {
  let stopped = false;
  const misses = missCounter(report, () => stopped);
  // Counts the times the checks were thrown away, so an answer from before is not counted.
  let era = 0;
  let cancel = () => {};

  const later = (ms: number) => {
    cancel();
    const due = clock.now() + ms;
    cancel = clock.after(ms, () => {
      if (clock.now() - due > LATE_MS) startOver();
      else void check();
    });
  };
  const forget = () => {
    era += 1;
    misses.reset();
    cancel();
  };
  const startOver = () => {
    if (stopped) return;
    forget();
    later(AFTER_SLEEP_MS);
  };
  const check = async () => {
    const mine = era;
    const started = clock.now();
    const answer = await probe(LIMIT_MS);
    if (stopped || mine !== era) return;
    if (clock.now() - started > LIMIT_MS + LATE_MS) return startOver();
    misses.count(answer);
    if (!stopped && mine === era) later(EVERY_MS);
  };

  sleep.onSuspend(() => {
    if (stopped) return;
    forget();
    cancel = clock.after(RESUME_MISSED_MS, startOver);
  });
  sleep.onResume(startOver);
  later(EVERY_MS);
  return () => {
    stopped = true;
    cancel();
  };
}
