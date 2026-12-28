// The worker's own words that the app reads a state from, or shows as they are (worker/README.md's Interface).
export const WORKER_WORDS = {
  resumes: 'Resumes at the next free slot',
  noPr: 'Finished, no PR',
  pausing: 'Pausing',
  holds: 'holds a slot',
  stopped: 'Stopped before it finished',
} as const;
