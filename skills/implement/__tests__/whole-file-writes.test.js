// The state and plan files are read by others (the worker) while a script writes them: a reader must see
// the old content or the new, never an empty or half-written file.
//
// Not by luck: a preload makes every file write of the script slow in two steps, and at each step reads the
// watched files as another process would.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'feature-state.js');

const PRELOAD = `
const fs = require('node:fs');
const watched = JSON.parse(process.env.WATCHED);
const seen = () => {
  const files = watched.map((file) => [file, fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null]);
  fs.writeSync(log, JSON.stringify(files) + '\\n');
};
const log = fs.openSync(process.env.SEEN, 'a');
const write = fs.writeFileSync;
fs.writeFileSync = (file, data, options) => {
  if (typeof file !== 'string') return write(file, data, options);
  const { flag = 'w', mode } = typeof options === 'object' && options !== null ? options : {};
  const bytes = Buffer.from(data);
  const half = Math.floor(bytes.length / 2);
  const fd = fs.openSync(file, flag, mode);
  try {
    seen();
    fs.writeSync(fd, bytes, 0, half);
    seen();
    fs.writeSync(fd, bytes, half, bytes.length - half);
  } finally {
    fs.closeSync(fd);
  }
};
`;

function home() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'whole-'));
}

function run(root, args, env = {}, preload = []) {
  const r = spawnSync(process.execPath, [...preload, SCRIPT, ...args, '--root', root], { encoding: 'utf8', env: { ...process.env, ...env } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
}

const contentOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

// Runs the script with slow writes; every reading of each watched file must be its whole old or new content.
function assertReadersSeeWholeFiles(root, args, files) {
  const preload = path.join(root, 'slow-writes.js');
  const seen = path.join(root, 'seen.jsonl');
  fs.writeFileSync(preload, PRELOAD);
  const before = new Map(files.map((f) => [f, contentOf(f)]));
  run(root, args, { WATCHED: JSON.stringify(files), SEEN: seen }, ['-r', preload]);
  const readings = fs.readFileSync(seen, 'utf8').trim().split('\n').flatMap((line) => JSON.parse(line));
  assert.ok(readings.length > 0, 'companion: the files were read while the script wrote');
  for (const file of files) {
    const after = contentOf(file);
    const name = path.basename(file);
    assert.notEqual(after, before.get(file), `companion: ${name} was written`);
    for (const [, text] of readings.filter(([f]) => f === file)) {
      assert.ok(text === before.get(file) || text === after, `a reader saw ${name} empty or half-written: ${JSON.stringify(text)}`);
    }
    const left = fs.readdirSync(path.dirname(file)).filter((n) => n.endsWith('.tmp'));
    assert.deepEqual(left, [], 'no temporary file is left');
  }
}

function feature() {
  const root = home();
  fs.writeFileSync(path.join(root, 'stories.json'), JSON.stringify([{ id: 'S1', title: 'First', state: 'OPEN', blockers: [] }]));
  run(root, ['init', '--feature', 'F1', '--title', 'One', '--stories', path.join(root, 'stories.json')]);
  const dir = path.join(root, 'tasks', 'features', 'F1');
  return { root, dir, state: path.join(dir, 'feature-state.md') };
}

test('Set_ReaderNeverSeesAnEmptyOrHalfWrittenState', () => {
  const { root, state } = feature();
  assertReadersSeeWholeFiles(root, ['set', '--feature', 'F1', 'gate-shown=yes'], [state]);
});

test('Approve_ReaderNeverSeesAHalfWrittenPlanDecisionsLogOrState', () => {
  const { root, dir, state } = feature();
  run(root, ['set', '--feature', 'F1', 'gate-shown=yes']);
  const plan = path.join(dir, 'plan.md');
  const log = path.join(dir, 'decisions-log.md');
  fs.writeFileSync(plan, '# Plan\n\n## Story #S1\n\nBuild it.\n');
  fs.writeFileSync(log, '- earlier decision\n');
  const option = (id, recommended) => ({ id, label: id, means: 'm', pros: ['p'], cons: ['c'], pickIf: 'x', skipIf: 'y', recommended });
  const questions = [{ id: 'q1', text: 'Which?', options: [option('a', true), option('b', false)], answer: 'a' }];
  fs.writeFileSync(path.join(dir, 'questions.json'), JSON.stringify(questions));
  assertReadersSeeWholeFiles(root, ['approve', '--feature', 'F1'], [state, plan, log]);
});

test('ApproveStory_ReaderNeverSeesAHalfWrittenExecutorState_LineEndingsKept', () => {
  const root = home();
  const dir = path.join(root, 'tasks', 'stories', 'S1');
  const file = path.join(dir, 'executor-state.md');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, 'gate-shown: yes\r\nplan-approved: no\r\n\r\n## Notes\r\n');
  assertReadersSeeWholeFiles(root, ['approve', '--story', 'S1'], [file]);
  assert.equal(fs.readFileSync(file, 'utf8'), 'gate-shown: yes\r\nplan-approved: yes\r\n\r\n## Notes\r\n');
});

test('Set_KeepsTheModeOfTheStateFile', { skip: process.platform === 'win32' && 'Windows has no file mode' }, () => {
  const { root, state } = feature();
  fs.chmodSync(state, 0o600);
  run(root, ['set', '--feature', 'F1', 'gate-shown=yes']);
  assert.equal(fs.statSync(state).mode & 0o777, 0o600);
});
