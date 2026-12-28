// What a worker prints on standard error when an error ends it, which is what the desktop app logs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { cleanup, spawnWorkerExpectExit, tempHome } from './helpers.js';
import { type Crash, startCrashable } from './thrower.js';

const count = (text: string, part: string) => text.split(part).length - 1;

test('the error that ends the worker is printed whole, once, without what hangs on it (AC1)', async () => {
  for (const how of ['thrown', 'rejected', 'at-start'] as const) {
    // Long enough that a worker which does not wait for standard error to be written would cut it off.
    const long = how === 'thrown' ? `${'y'.repeat(200_000)}-the-end-of-it` : '';
    const crash: Crash = { how, message: `planted-message-${how} ${long}`, cause: `planted-cause-${how}`, hanging: 'planted-hanging' };
    const home = tempHome();
    const worker = await startCrashable(home, crash);
    try {
      if (how !== 'at-start') worker.crash();
      const code = await Promise.race([worker.ended, new Promise<'still running'>((done) => {
        setTimeout(() => done('still running'), 10_000).unref();
      })]);
      assert.equal(code, 1, `${how}: it exits 1`);
      const printed = worker.stderr();
      const short = printed.replace(/y{20,}/g, 'y...');
      assert.ok(printed.includes(`Error: planted-message-${how}`), `${how}: the name and message: ${short}`);
      // The desktop app takes what follows this exact line as the error that ended the worker.
      assert.match(printed, new RegExp(`^harness-worker: ended by this error:\\r?\\nError: planted-message-${how}`, 'm'),
        `${how}: the marker line right before the error: ${short}`);
      assert.equal(count(printed, `planted-message-${how}`), 1, `${how}: printed once: ${short}`);
      if (long !== '') assert.ok(printed.includes('-the-end-of-it'), `${how}: written to its end`);
      assert.match(printed, /^\s+at .*thrower\.cjs:\d+:\d+/m, `${how}: a line of the stack`);
      assert.ok(printed.includes(`Caused by: Error: planted-cause-${how}`), `${how}: its cause: ${short}`);
      assert.ok(!printed.includes('planted-hanging'), `${how}: nothing else that hangs on the error: ${short}`);
    } finally {
      await worker.remove();
      cleanup(path.dirname(home));
    }
  }
});

test('a taken port is printed after the marker line, as the error that ends the worker (AC5)', async () => {
  const other = net.createServer();
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
  const { port } = other.address() as net.AddressInfo;
  const home = tempHome();
  try {
    const { code, stderr } = await spawnWorkerExpectExit({ home, env: { HARNESS_WORKER_PORT: String(port) } });
    assert.equal(code, 1);
    assert.match(stderr, new RegExp(`^harness-worker: ended by this error:\\r?\\nport ${port} is taken`, 'm'), stderr);
  } finally {
    await new Promise((resolve) => other.close(resolve));
    cleanup(path.dirname(home));
  }
});
