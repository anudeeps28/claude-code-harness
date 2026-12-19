import path from 'node:path';
import { harnessHome, readSettings } from './settings.js';
import { startServer } from './server.js';

async function main(): Promise<void> {
  const home = harnessHome(process.env);
  const { port } = readSettings(home, process.env);
  try {
    const server = await startServer({ home, port });
    console.log(`worker listening on ${server.url}`);
    const stop = () => {
      void server.close().then(() => process.exit(0));
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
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
