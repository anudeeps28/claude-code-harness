// Keys are masked in the last message and in why a run ended; the worker's files are the owner's alone; a script's
// refusal names no folder of this machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { clearHangs, takeClaim } from '../lib/implement-scripts.js';
import { writeFileAtomic } from '../lib/settings.js';
import { appendStep } from '../lib/steps-file.js';
import { cleanup, spawnWorker, tempDir, tempHome } from './helpers.js';
import { cardSaying, queue } from './queue-helpers.js';
import { runEvents, runProject, startRig } from './run-helpers.js';
import { waitFor } from './sse.js';
import { STAY, turnEndingWith } from './turn-helpers.js';

// Built here, so that no file holds a key shape.
const KEY = `gh${'p'}_${'a1'.repeat(18)}`;
// Windows has no file mode bits, so the mode tests are skipped there.
const WINDOWS = process.platform === 'win32';
const mode = (file: string): number => fs.statSync(file).mode & 0o777;

async function eventOf(kind: string, script: readonly unknown[]) {
  const rig = await startRig({ stub: { script: [{ claim: true }, { gate: 'say' }, ...script] } });
  let stream: Awaited<ReturnType<typeof rig.stream>> | undefined;
  try {
    await queue(rig, 'proj', 'F1');
    const open = (stream = await rig.stream('proj', 'F1'));
    await waitFor(() => (rig.stub.runs().length === 1 ? true : undefined), 20000, 'the build starts');
    rig.stub.signal('say');
    const event = await waitFor(() => runEvents(open).find((e) => e['kind'] === kind), 20000, `a ${kind} event`);
    return { rig, stream: open, event };
  } catch (error) {
    stream?.close();
    await rig.dispose();
    throw error;
  }
}

test('the last message is masked on the card and in the run stream', async () => {
  const { rig, stream, event } = await eventOf('turn-ended', [...turnEndingWith(`Which one? ${KEY}`), STAY]);
  try {
    assert.equal(event['text'], 'Which one? [hidden]');
    const card = await cardSaying(rig.worker.port, 'proj', 'F1', 'Waiting on you');
    assert.equal((card as { lastMessage?: unknown }).lastMessage, 'Which one? [hidden]');
  } finally {
    stream.close();
    await rig.dispose();
  }
});

test('why a run ended is masked', async () => {
  const { rig, stream, event } = await eventOf('ended', [{ fail: `no access with ${KEY}` }]);
  try {
    assert.equal(event['reason'], 'claude exited with code 1: no access with [hidden]');
  } finally {
    stream.close();
    await rig.dispose();
  }
});

test('the worker home and its files are made for their owner alone; a folder that was there keeps its mode', { skip: WINDOWS }, async () => {
  const home = tempHome();
  const own = tempDir('worker-kept-');
  try {
    fs.chmodSync(own, 0o755);
    writeFileAtomic(path.join(own, 'runs.json'), '{}');
    assert.equal(mode(path.join(own, 'runs.json')), 0o600);
    assert.equal(mode(own), 0o755);
    const worker = await spawnWorker({ home, settings: false });
    await worker.stop();
    assert.equal(mode(home), 0o700);
    for (const name of ['token', 'settings.json']) assert.equal(mode(path.join(home, name)), 0o600, name);
  } finally {
    cleanup(path.dirname(home), own);
  }
});

test('steps.jsonl is made for its owner alone', { skip: WINDOWS }, async () => {
  const project = runProject('proj');
  try {
    assert.ok(await appendStep(project, 'F1', { kind: 'message' } as never), 'the step is saved');
    assert.equal(mode(path.join(project, 'tasks', 'features', 'F1', 'steps.jsonl')), 0o600);
  } finally {
    cleanup(path.dirname(project));
  }
});

// A feature-state.js that fails as a script does when a file cannot be written: the path and a key on stderr.
function failing(): string {
  const project = runProject('proj', { F1: { story: 'story S1: status=running step=code title=First blockers= attempts=1 hangs=2' } });
  const script = path.join(project, '.claude', 'skills', 'implement', 'bin', 'feature-state.js');
  fs.writeFileSync(script, `process.stderr.write('cannot replace ' + ${JSON.stringify(path.join(project, 'tasks', 'claim.md'))} + ' with ${KEY}');process.exit(1);`);
  return project;
}

test('a claim or a hang count that could not be saved is said without the folder or a key', async () => {
  const project = failing();
  try {
    for (const work of [() => takeClaim({ id: 'proj', path: project }, 'F1', 'session', undefined), () => clearHangs({ id: 'proj', path: project }, 'F1')]) {
      await assert.rejects(work, (error: Error) => {
        assert.match(error.message, /cannot replace \.[\\/]tasks[\\/]claim\.md with \[hidden\]/);
        return true;
      });
    }
  } finally {
    cleanup(path.dirname(project));
  }
});
