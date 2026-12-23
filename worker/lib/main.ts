import path from 'node:path';
import { harnessHome, readSettings } from './settings.js';
import { startServer } from './server.js';

// The desktop app sets these for the worker it starts. They are read once and removed, so that no program
// the worker runs inherits them.
const stopOnStdinEnd = process.env['HARNESS_STOP_ON_STDIN_END'] === '1';
delete process.env['HARNESS_STOP_ON_STDIN_END'];
delete process.env['ELECTRON_RUN_AS_NODE'];

async function main(): Promise<void> {
  const home = harnessHome(process.env);
  const { port } = readSettings(home, process.env);
  try {
    const server = await startServer({ home, port });
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      void server.close().then(() => process.exit(0));
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    // A pipe from the app closes when the app ends, however it ends.
    if (stopOnStdinEnd) process.stdin.on('end', stop).on('error', stop).resume();
    // Printed last: whoever reads it may ask for a stop at once, and every way of asking is heard by now.
    console.log(`worker listening on ${server.url}`);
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
