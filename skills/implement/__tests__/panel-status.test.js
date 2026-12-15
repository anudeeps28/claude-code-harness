// Tests for skills/implement/bin/panel-status.js (D17.5): one status line per Feature panel check in
// tasks/features/<fid>/review/status.log, a re-check replacing its own line.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'panel-status.js');
const CHECKS = ['security', 'architecture', 'acceptance', 'evaluator-complexity', 'evaluator-dead-code', 'evaluator-made-false', 'loosened'];

function run(dir, ...args) {
  const r = spawnSync(process.execPath, [SCRIPT, '--root', dir, '--feature', '77', ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}
const logFile = (dir) => path.join(dir, 'tasks', 'features', '77', 'review', 'status.log');
const lines = (dir) => fs.readFileSync(logFile(dir), 'utf8').split('\n').filter(Boolean);
const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'panel-status-'));

test('PanelStatus_OneLinePerCheck (AC3)', () => {
  const dir = mk();
  CHECKS.forEach((c, i) => {
    const r = run(dir, c, String(i === 0 ? 0 : i), i === 0 ? 'clean' : 'findings');
    assert.equal(r.code, 0, r.out);
  });
  assert.equal(lines(dir).length, 7);
  CHECKS.forEach((c, i) => {
    const want = new RegExp(`^check=${c} findings=${i} result=${i === 0 ? 'clean' : 'findings'} updated=\\d{4}-\\d\\d-\\d\\dT`);
    assert.equal(lines(dir).filter((l) => want.test(l)).length, 1, `no single line for ${c}`);
  });

  // a re-check round replaces that check's line, it does not add one
  assert.equal(run(dir, 'security', '3', 'findings').code, 0);
  assert.equal(lines(dir).length, 7, 'still seven lines after re-running security');
  assert.equal(lines(dir).filter((l) => l.startsWith('check=security ')).length, 1);
  assert.match(lines(dir).find((l) => l.startsWith('check=security ')), /findings=3 result=findings/);

  const list = run(dir, 'list');
  assert.equal(list.code, 0, list.out);
  assert.equal(list.out.split('\n').filter((l) => l.startsWith('check=')).length, 7);
});

test('PanelStatus_BadValuesRefused (AC3)', () => {
  const dir = mk();
  assert.equal(run(dir, 'security', '0', 'clean').code, 0);
  const before = fs.readFileSync(logFile(dir), 'utf8');
  const bad = [
    ['nonsense', '0', 'clean'],
    ['security', '-1', 'findings'],
    ['security', 'x', 'findings'],
    ['security', '2', 'clean'],
    ['security', '0', 'findings'],
    ['security', '0', 'weird'],
  ];
  for (const args of bad) {
    const r = run(dir, ...args);
    assert.equal(r.code, 1, `${args.join(' ')}: ${r.out}`);
    assert.equal(fs.readFileSync(logFile(dir), 'utf8'), before, `${args.join(' ')} changed the file`);
  }
  assert.equal(run(dir, 'security').code, 2, 'missing arguments is a usage error');
  assert.equal(run(dir, 'security', '0', 'failed').code, 0, 'companion: failed with 0 findings is allowed');
});

test('PanelStatus_UnreadableLog_Exit1WithOwnMessage (AC3)', { skip: typeof process.getuid === 'function' && process.getuid() === 0 }, () => {
  const dir = mk();
  assert.equal(run(dir, 'security', '0', 'clean').code, 0);
  fs.chmodSync(logFile(dir), 0o000);
  try {
    for (const args of [['list'], ['architecture', '0', 'clean']]) {
      const r = run(dir, ...args);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /cannot read .*status\.log/);
      assert.ok(!/at .*\(.*:\d+:\d+\)|node:internal/.test(r.out), `no stack trace: ${r.out}`);
    }
  } finally {
    fs.chmodSync(logFile(dir), 0o644);
  }
});

test('PanelStatus_DotDotFeatureId_Exit1NothingWritten (A5)', () => {
  const dir = mk();
  for (const id of ['a..b', '..', 'x/../y']) {
    const r = spawnSync(process.execPath, [SCRIPT, '--root', dir, '--feature', id, 'security', '0', 'clean'], { encoding: 'utf8' });
    assert.equal(r.status, 1, `${id}: ${r.stdout}${r.stderr}`);
  }
  assert.equal(fs.existsSync(path.join(dir, 'tasks')), false, 'nothing was written');
  assert.equal(run(dir, 'security', '0', 'clean').code, 0, 'companion: a plain id still works');
});

test('PanelStatus_FailedWrite_NoTmpLeftExit1 (A6)', () => {
  const dir = mk();
  const stub = path.join(dir, 'break-rename.js');
  fs.writeFileSync(stub, "const fs = require('node:fs'); fs.renameSync = () => { throw new Error('disk says no'); };\n");
  const r = spawnSync(process.execPath, [SCRIPT, '--root', dir, '--feature', '77', 'security', '0', 'clean'],
    { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: `--require=${stub}` } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /disk says no/);
  assert.ok(!/node:internal|at .*:\d+:\d+/.test(r.stderr), `no stack trace: ${r.stderr}`);
  const left = fs.readdirSync(path.dirname(logFile(dir))).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(left, [], 'the temp file was removed');
});
