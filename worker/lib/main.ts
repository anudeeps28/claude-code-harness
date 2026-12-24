import path from 'node:path';
import { harnessHome, readHistoryDays, readRunSettings, readSettings } from './settings.js';
import { startServer } from './server.js';

async function main(): Promise<void> {
  const home = harnessHome(process.env);
  const { port } = readSettings(home, process.env);
  // Checked at start, so that a wrong setting is said here and not at the first build.
  readRunSettings(home);
  readHistoryDays(home);
  try {
    const server = await startServer({ home, port });
    console.log(`worker listening on ${server.url}`);
    // Once: a second signal must not cut off the ending of the runs.
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      server.close().then(
        () => process.exit(0),
        (error: unknown) => {
          console.error(error instanceof Error ? error.message : error);
          process.exit(1);
        },
      );
    };
    // A run leads its own process group, so a closed terminal reaches the worker only: SIGHUP ends the runs too.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, stop);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      console.error(`port ${port} is taken: change "port" in ${path.join(home, 'settings.json')} or set HARNESS_WORKER_PORT`);
      process.exit(1);
    }
    throw error;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
