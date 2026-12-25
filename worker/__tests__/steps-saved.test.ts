// What may be saved and how: cut, masked, only where git ignores it and never through a link
// (story 6j2VRfxPc5RRR6W2: AC4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, request, tempDir } from './helpers.js';
import { runEvents, startRig } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { waitFor } from './sse.js';
import { answers, calls, DONE, INIT, page, pause, savedRecords, says, stepFrames, stepProject, stepsFile, thinks } from './step-helpers.js';
import type { Line } from './step-helpers.js';

const LIMIT = 8 * 1024;

// A made-up value of a real key's shape, put together at run time so that it is not written in this file.
const CUT_SAMPLE = ['ghp', 'Q7xk9Zp2'.repeat(5).slice(0, 36)].join('_');

test('AC4 trimmed: a 40,000 character result and a long input are cut at 8 KB, and a key on the cut is not left in part', async () => {
  const project = stepProject(null);
  const long = `START ${'x'.repeat(40000)}`;
  const acrossTheCut = `${'y'.repeat(LIMIT - 20)} ${CUT_SAMPLE} ${'z'.repeat(1000)}`;
  const script = [
    { emit: INIT },
    calls('toolu_long', 'Bash', { command: 'cat big.log' }),
    answers('toolu_long', long),
    calls('toolu_write', 'Write', { file_path: path.join(project, 'big.txt'), content: long }),
    answers('toolu_write', 'ok'),
    calls('toolu_cut', 'Bash', { command: 'cat keys.log' }),
    answers('toolu_cut', acrossTheCut),
    DONE,
  ];
  const rig = await startRig({ stub: { script }, projects: { proj: project } });
  try {
    await rig.started('proj', 'F1');
    const records = await savedRecords(project, 3);
    assert.equal(records.length, 3);
    const [output, input, cut] = records as [Line, Line, Line];
    const result = String(output['result']);
    assert.ok(Buffer.byteLength(result) <= LIMIT && Buffer.byteLength(result) > LIMIT - 512, `the result is cut at 8 KB, it has ${Buffer.byteLength(result)} bytes`);
    assert.ok(long.startsWith(result), 'the start of the output is kept');
    assert.equal(output['trimmed'], true);
    const stored = JSON.stringify(input['input']);
    assert.ok(Buffer.byteLength(stored) <= LIMIT + 256, `the input is cut at 8 KB, it has ${Buffer.byteLength(stored)} bytes`);
    assert.ok(stored.includes('START xxx'), 'the start of the input is kept');
    assert.equal(input['trimmed'], true);
    assert.equal(cut['trimmed'], true);
    assert.equal(String(cut['result']).includes(CUT_SAMPLE.slice(0, 12)), false, 'no part of the key is left at the cut');
  } finally {
    await rig.dispose();
  }
});

// `size` made-up letters and digits, never a real value.
const filler = (size: number): string => 'Q7xk9Zp2'.repeat(Math.ceil(size / 8)).slice(0, size);
const PEM = (edge: string): string => `-----${edge} RSA PRIVATE ${'KEY'}-----`;
const GITHUB = ['ghp', filler(36)].join('_');
const JWT = [`ey${'J'}${filler(24)}`, `ey${'J'}${filler(40)}`, filler(43)].join('.');
const stripe = (kind: string, mode: string): string => [kind, mode, filler(24)].join('_');

// One made-up value of each known shape, put together at run time so that none is written in this file.
const SAMPLES: Readonly<Record<string, string>> = {
  anthropic: ['sk', 'ant', 'api03', filler(80)].join('-'),
  openai: ['sk', 'proj', filler(48)].join('-'),
  githubClassic: GITHUB,
  githubFine: ['github', 'pat', filler(22), filler(59)].join('_'),
  gitlab: ['glpat', filler(20)].join('-'),
  aws: `AK${'IA'}${filler(16).toUpperCase()}`,
  awsSession: `AS${'IA'}${filler(16).toUpperCase()}`,
  slack: ['xoxb', '123456789012', '123456789012', filler(24)].join('-'),
  google: `AI${'za'}${filler(35)}`,
  stripeLive: stripe('sk', 'live'),
  stripeTest: stripe('sk', 'test'),
  stripeRestrictedLive: stripe('rk', 'live'),
  stripeRestrictedTest: stripe('rk', 'test'),
  npm: ['npm', filler(36)].join('_'),
  jwt: JWT,
  bearer: filler(48),
  pem: [PEM('BEGIN'), filler(64), filler(64), PEM('END')].join('\n'),
  // A key that starts right where an escape ends: a colour code, a printed \n, \r or \t, and a URL escape.
  afterColour: `\u001b[32m${GITHUB}`,
  jwtAfterColour: `\u001b[1;32m${JWT}`,
  afterNewline: `\\n${GITHUB}`,
  afterReturn: `\\r${GITHUB}`,
  afterTab: `\\t${GITHUB}`,
  afterUrlEscape: `%3D${GITHUB}`,
};

test('AC4 masked: one sample of each known key shape in a command, its output, the thinking and a message', async () => {
  const project = stepProject(null);
  // The words on both sides must stay, so a mask that hides the whole text fails.
  const text = (name: string): string => `before-${name} ${name === 'bearer' ? 'Authorization: Bearer ' : ''}${SAMPLES[name]} after-${name}`;
  const names = Object.keys(SAMPLES);
  const script = [
    { emit: INIT },
    ...names.flatMap((name) => [
      thinks(text(name)),
      calls(`toolu_${name}`, 'Bash', { command: text(name) }),
      answers(`toolu_${name}`, text(name)),
      says(text(name)),
    ]),
    DONE,
  ];
  const rig = await startRig({ stub: { go: true, script }, projects: { proj: project } });
  try {
    await rig.started('proj', 'F1');
    const client = await rig.stream('proj', 'F1');
    try {
      rig.stub.go();
      const records = await savedRecords(project, names.length * 2);
      assert.equal(records.length, names.length * 2);
      await waitFor(() => (stepFrames(client).length >= records.length ? true : undefined), 10000, 'every record is streamed');
      const streamed = stepFrames(client).map((frame) => frame.data);
      const served = (await page(rig)).steps;
      for (const [index, name] of names.entries()) {
        const sample = SAMPLES[name] as string;
        for (const [where, all] of Object.entries({ file: records, stream: streamed, route: served })) {
          // As JSON text on both sides, so a line break in the sample is compared as it is saved.
          const secret = JSON.stringify(sample).slice(1, -1);
          assert.equal(JSON.stringify(all).includes(secret), false, `${name}: the sample is not in the ${where}`);
        }
        const [call, message] = [records[index * 2], records[index * 2 + 1]] as [Line, Line];
        const fields = { input: (call['input'] as { command: string }).command, result: call['result'], thinking: call['thinking'], message: message['result'] };
        for (const [field, value] of Object.entries(fields)) {
          const shown = String(value);
          assert.ok(shown.includes('[hidden]'), `${name}: the ${field} shows [hidden]: ${shown}`);
          assert.ok(shown.startsWith(`before-${name} `) && shown.endsWith(` after-${name}`), `${name}: the ${field} keeps the words around it: ${shown}`);
          assert.equal(shown.includes(filler(12)), false, `${name}: no part of the sample is left in the ${field}: ${shown}`);
        }
        assert.deepEqual([call['trimmed'], call['story'], call['step']], [false, null, null], `${name}: not trimmed, and no story is running`);
      }
    } finally {
      client.close();
    }
  } finally {
    await rig.dispose();
  }
});

// The board's warnings, once one of them names the step file.
async function stepWarnings(rig: Rig): Promise<readonly string[]> {
  const deadline = Date.now() + 10000;
  let warnings: readonly string[] = [];
  while (!warnings.some((w) => w.includes('steps.jsonl')) && Date.now() < deadline) {
    await pause(200);
    warnings = ((await request(rig.worker.port, 'GET', '/api/board')).json as { warnings: string[] }).warnings;
  }
  return warnings;
}

// Runs one command in `project` to its end.
async function runOneStep(project: string, check: (rig: Rig) => Promise<void>): Promise<void> {
  const script = [{ emit: INIT }, calls('toolu_cmd', 'Bash', { command: 'echo hi' }), answers('toolu_cmd', 'hi'), DONE];
  const rig = await startRig({ stub: { go: true, script }, projects: { proj: project } });
  try {
    await rig.started('proj', 'F1');
    const client = await rig.stream('proj', 'F1');
    try {
      rig.stub.go();
      await waitFor(() => (runEvents(client).some((e) => e['kind'] === 'ended') ? true : undefined), 10000, 'the run ends');
    } finally {
      client.close();
    }
    await check(rig);
  } finally {
    await rig.dispose();
  }
}

test('AC4 never where git tracks it: without an ignore rule nothing is saved and the board warns', async () => {
  const project = stepProject(null, false);
  await runOneStep(project, async (rig) => {
    const warnings = await stepWarnings(rig);
    assert.ok(warnings.some((w) => w.includes('steps.jsonl')), `the board warns about steps.jsonl: ${JSON.stringify(warnings)}`);
    assert.equal(fs.existsSync(stepsFile(project)), false, 'nothing is saved where git would track it');
  });
});

test('AC4 never through a link: a steps.jsonl that leaves the project is not written or read, and the board warns', async (t) => {
  const project = stepProject(null);
  const outside = tempDir('worker-outside-');
  const target = path.join(outside, 'target.jsonl');
  // A whole record, so that reading through the link would show it.
  const before = `${JSON.stringify({ v: 1, n: 1, result: 'outside the project' })}\n`;
  fs.writeFileSync(target, before);
  try {
    fs.symlinkSync(target, stepsFile(project), 'file');
  } catch (error) {
    cleanup(outside);
    return t.skip(`symlink creation failed: ${(error as NodeJS.ErrnoException).code ?? 'ERROR'}`);
  }
  try {
    await runOneStep(project, async (rig) => {
      const warnings = await stepWarnings(rig);
      assert.ok(warnings.some((w) => w.includes('steps.jsonl') && w.includes('symbolic link')), `the board warns about the link: ${JSON.stringify(warnings)}`);
      assert.deepEqual(await page(rig), { steps: [], next: null, total: 0 }, 'nothing is read through the link');
      assert.equal(fs.readFileSync(target, 'utf8'), before, 'the target is unchanged');
    });
  } finally {
    cleanup(outside);
  }
});
