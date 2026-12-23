// questions.json has more than one writer (the run, and the worker that saves a person's answer), so every
// read-change-write of it is done under a lock, by questions.js and by approve.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const bin = path.join(__dirname, '..', 'bin');
const script = (name) => path.join(bin, name);

const option = (id, recommended) => ({ id, label: id, means: 'm', pros: ['p'], cons: ['c'], pickIf: 'p', skipIf: 's', ...(recommended ? { recommended } : {}) });
const entry = (id) => ({ id, text: `Question ${id}?`, options: [option('a', true), option('b', false)] });

function project(ids) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'questions-lock-'));
  const dir = path.join(root, 'tasks', 'features', 'F1');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'questions.json');
  fs.writeFileSync(file, JSON.stringify(ids.map((id) => ({ ...entry(id), answer: null }))));
  return { root, dir, file, read: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}

const argsOf = (made, args) => [script('questions.js'), ...args, '--feature', 'F1', '--root', made.root];

function started(made, args, input) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, argsOf(made, args), { stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', (code) => resolve({ code, stderr }));
    child.stdin.end(input);
  });
}

const answer = (made, env) => spawnSync(process.execPath, argsOf(made, ['answer', '--question', 'q0', '--option', 'b']), { encoding: 'utf8', env: { ...process.env, ...env } });

// A lock as another process holds it.
function held(made, pid) {
  const lock = `${made.file}.lock`;
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'owner'), `pid: ${pid}\nhost: ${os.hostname()}\nplatform: ${process.platform}\nstart: 2026-12-23T10:00:00Z\n`);
  return lock;
}

test('many add and answer processes at once lose nothing', async () => {
  const count = 25;
  const olds = Array.from({ length: count }, (_, i) => `q${i}`);
  const made = project(olds);
  try {
    const done = await Promise.all(olds.flatMap((id, i) => [
      started(made, ['answer', '--question', id, '--option', 'b']),
      started(made, ['add', '-'], JSON.stringify(entry(`new${i}`))),
    ]));
    assert.deepEqual(done.filter((run) => run.code !== 0), []);
    const list = made.read();
    assert.equal(list.length, 2 * count);
    assert.deepEqual(list.filter((q) => q.answer === 'b').map((q) => q.id).sort(), [...olds].sort());
    assert.deepEqual(fs.readdirSync(made.dir), ['questions.json'], 'no lock or temp file is left');
  } finally {
    fs.rmSync(made.root, { recursive: true, force: true });
  }
});

test('the lock of a dead owner is broken', () => {
  const made = project(['q0']);
  try {
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    held(made, gone);
    const run = answer(made, {});
    assert.equal(run.status, 0, run.stderr);
    assert.equal(made.read()[0].answer, 'b');
    assert.deepEqual(fs.readdirSync(made.dir), ['questions.json']);
  } finally {
    fs.rmSync(made.root, { recursive: true, force: true });
  }
});

test('a lock that stays held fails the command with a message, and nothing is saved', () => {
  const made = project(['q0']);
  try {
    held(made, process.pid);
    const before = fs.readFileSync(made.file, 'utf8');
    const run = answer(made, { QUESTIONS_LOCK_TIMEOUT_MS: '200' });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /another process is writing questions\.json.*nothing was saved/);
    assert.equal(fs.readFileSync(made.file, 'utf8'), before);
  } finally {
    fs.rmSync(made.root, { recursive: true, force: true });
  }
});

test('approve takes the same lock: it approves nothing while another holds it, and does not wait on itself', () => {
  const made = project(['q0']);
  try {
    fs.writeFileSync(path.join(made.dir, 'feature-state.md'),
      '# Feature state — F1\n\nfeature: F1\nplan-approved: no\nphase: planning\ngate-shown: yes\n\n## Stories\n\nstory S1: status=pending title=One blockers=\n');
    const approve = () => spawnSync(process.execPath, [script('feature-state.js'), 'approve', '--feature', 'F1', '--take-recommended', '--root', made.root],
      { encoding: 'utf8', env: { ...process.env, QUESTIONS_LOCK_TIMEOUT_MS: '200' } });
    const lock = held(made, process.pid);
    const refused = approve();
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /another process is writing questions\.json/);
    assert.match(fs.readFileSync(path.join(made.dir, 'feature-state.md'), 'utf8'), /^plan-approved: no$/m);

    fs.rmSync(lock, { recursive: true });
    const done = approve();
    assert.equal(done.status, 0, done.stderr);
    assert.equal(made.read()[0].answer, 'a');
    assert.match(fs.readFileSync(path.join(made.dir, 'feature-state.md'), 'utf8'), /^plan-approved: yes$/m);
  } finally {
    fs.rmSync(made.root, { recursive: true, force: true });
  }
});
