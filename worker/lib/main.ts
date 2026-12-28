import path from 'node:path';
import { errorText } from './log-filter.js';
import { createLog } from './log.js';
import { harnessHome, readHistoryDays, readRunSettings, readSettings } from './settings.js';
import { packageVersion, startServer } from './server.js';

// The desktop app sets these for the worker it starts. They are read once and removed, so that no program
// the worker runs inherits them.
const stopOnStdinEnd = process.env['HARNESS_STOP_ON_STDIN_END'] === '1';
delete process.env['HARNESS_STOP_ON_STDIN_END'];
delete process.env['ELECTRON_RUN_AS_NODE'];

// Printed before the error that ends the worker: the desktop app takes what follows as that error.
const ERROR_MARK = 'harness-worker: ended by this error:';
// How long an error may take to be written to standard error before the worker ends without it.
const PRINT_LIMIT_MS = 5_000;

const home = harnessHome(process.env);
const log = createLog({ folder: path.resolve(home, 'logs'), version: packageVersion(), now: () => Date.now() });

let dying = false;
// The one way out for an error: into the log, then printed with its stack and causes and nothing else that
// hangs on it, and only once that is written, exit 1.
function die(error: unknown): void {
  if (dying) return;
  dying = true;
  log.write('worker-crashed', { pid: process.pid }, error);
  setTimeout(() => process.exit(1), PRINT_LIMIT_MS).unref();
  process.stderr.write(`${ERROR_MARK}\n${errorText(error)}\n`, () => process.exit(1));
}
process.on('uncaughtException', die);
process.on('unhandledRejection', die);

async function main(): Promise<void> {
  const { port } = readSettings(home, process.env);
  // Checked at start, so that a wrong setting is said here and not at the first build.
  readRunSettings(home);
  readHistoryDays(home);
  try {
    const server = await startServer({ home, port });
    // Once: a second signal must not cut off the ending of the runs.
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      server.close().then(() => {
        log.write('worker-stopped', { pid: process.pid });
        process.exit(0);
      }).catch(die);
    };
    // A run leads its own process group, so a closed terminal reaches the worker only: SIGHUP ends the runs too.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, stop);
    // A pipe from the app closes when the app ends, however it ends.
    if (stopOnStdinEnd) process.stdin.on('end', stop).on('error', stop).resume();
    log.write('worker-started', { address: server.url, pid: process.pid, system: process.platform });
    // Printed last: whoever reads it may ask for a stop at once, and every way of asking is heard by now.
    console.log(`worker listening on ${server.url}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      log.write('worker-not-started', { reason: `port ${port} is taken` });
      const where = path.join(home, 'settings.json');
      console.error(`${ERROR_MARK}\nport ${port} is taken: change "port" in ${where} or set HARNESS_WORKER_PORT`);
      process.exit(1);
    }
    throw error;
  }
}

main().catch(die);
