// The "not configured" guards, as the installer leaves them (node --test).
//
// The installer replaces every whole placeholder in a script, a guard's included, so a guard that
// compares with the whole placeholder stops every configured install. Each script is run here the way
// install.js really leaves it, with a stand-in `az`: no real Azure, no network.
//
// The scripts are found by listing the adapter folders, so a new one is covered with no edit here.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const INSTALL_JS = require.resolve('../../install/install.js'); // a Callable part of install, run as a command
const SOURCE = path.join(REPO_ROOT, 'trackers');
const scriptsOf = (adapter) => fs.readdirSync(path.join(SOURCE, adapter)).filter((f) => f.endsWith('.sh')).sort();
const ADAPTERS = fs.readdirSync(SOURCE, { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name !== 'lib' && e.name !== '__tests__')
  .map((e) => e.name);

// A space and a backslash, as a real ADO project name and iteration path have.
const PROJECT = 'Demo Project';
const ORG_PATH = 'Demo Project\\Team A';
const ALL_VALUES = ['--ado-project', PROJECT, '--ado-repo', 'demo repo', '--ado-org-path', ORG_PATH];
// One generic argument list for every script: an id, a status, a text and a label.
const ARGS = ['1', 'in-progress', 'some text', 'a-label'];
const CONFIG = 'ado_board_column_field = Demo.Column\nado_status.in-progress = Active | Doing\n';

const skip = spawnSync('bash', ['-c', 'exit 0']).error ? 'bash is not installed' : false;

let tmp;
test.before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-guards-'));
  fs.mkdirSync(path.join(tmp, 'bin'));
  // az logs what a script calls it with; all three pass the installer's "is it installed" check.
  const az = '#!/bin/sh\n[ -z "$AZ_LOG" ] || printf \'%s\\n\' "$@" >> "$AZ_LOG"\necho \'[]\'\n';
  for (const tool of ['az', 'gh', 'td']) {
    fs.writeFileSync(path.join(tmp, 'bin', tool), az, { mode: 0o755 });
    fs.writeFileSync(path.join(tmp, 'bin', `${tool}.cmd`), '@exit /b 0\r\n');
  }
});

// The environment the installer runs in: a throwaway home, and the stand-in CLIs first on PATH.
function installEnv() {
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  return { ...process.env, HOME: tmp, USERPROFILE: tmp, [key]: `${path.join(tmp, 'bin')}${path.delimiter}${process.env[key]}` };
}
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const installs = new Map();
// Runs the real installer once per adapter and set of values; returns the installed trackers folder.
function installed(adapter, values, pack = 'solo') {
  const key = JSON.stringify([adapter, values, pack]);
  if (!installs.has(key)) {
    const project = fs.mkdtempSync(path.join(tmp, 'app-'));
    fs.mkdirSync(path.join(project, '.git'));
    const result = spawnSync(process.execPath,
      [INSTALL_JS, '--yes', '--project', project, '--local', REPO_ROOT, '--pack', pack, '--tracker', adapter, ...values],
      { encoding: 'utf8', input: '', env: installEnv(), timeout: 60000 });
    assert.strictEqual(result.status, 0, `install failed: ${result.stdout}${result.stderr}`);
    installs.set(key, path.join(project, '.claude', 'trackers'));
  }
  return installs.get(key);
}

// The source adapter and lib as they are before any install, in the installed layout.
let raw;
function uninstalled() {
  if (!raw) {
    raw = path.join(tmp, 'raw');
    for (const dir of ['ado', 'lib']) fs.cpSync(path.join(SOURCE, dir), path.join(raw, dir), { recursive: true });
  }
  return raw;
}

// Runs one script with the stand-in az first on PATH (set inside bash, so Git Bash gets a POSIX path).
function run(script) {
  const cwd = fs.mkdtempSync(path.join(tmp, 'run-'));
  fs.mkdirSync(path.join(cwd, 'tasks'));
  fs.writeFileSync(path.join(cwd, 'tasks', 'tracker-config.md'), CONFIG);
  const log = path.join(cwd, 'az.log');
  const setPath = 'export PATH="$(cygpath -u "$1" 2>/dev/null || printf %s "$1"):$PATH"; shift; exec bash "$@"';
  const child = spawn('bash', ['-c', setPath, 'bash', path.join(tmp, 'bin'), script, ...ARGS], {
    cwd,
    env: { ...process.env, AZ_LOG: log, RETRY_BACKOFF_1: '0', RETRY_BACKOFF_2: '0' },
    stdio: ['ignore', 'ignore', 'pipe'],
    timeout: 60000,
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', () => resolve({ stderr, az: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n') : [] }));
  });
}

// The values a script declares and then uses: each needs its own guard.
function usedValues(source) {
  return [...source.matchAll(/^(ADO_[A-Z_]+)="YOUR_\1"/gm)]
    .map((m) => m[1])
    .filter((name) => new RegExp(`\\$\\{?${name}\\b`).test(source));
}

test.describe('ado guards', { concurrency: 8, skip }, () => {
  for (const script of scriptsOf('ado')) {
    const source = fs.readFileSync(path.join(SOURCE, 'ado', script), 'utf8');

    for (const pack of ['solo', 'enterprise']) {
      test(`AC1 ${script}: a configured ${pack} install gets past the guard`, async () => {
        const { stderr, az } = await run(path.join(installed('ado', ALL_VALUES, pack), 'active', script));
        assert.doesNotMatch(stderr, /not configured/);
        assert.ok(az.length > 0, `az was never called: ${stderr}`);
        az.forEach((arg, i) => { if (arg === '--project') assert.strictEqual(az[i + 1], PROJECT); });
      });
    }

    test(`AC2 ${script}: uninstalled, it says not configured`, async () => {
      const { stderr, az } = await run(path.join(uninstalled(), 'ado', script));
      assert.match(stderr, /ADO_PROJECT not configured/);
      assert.deepStrictEqual(az, []);
    });

    for (const name of usedValues(source).filter((n) => n !== 'ADO_PROJECT')) {
      test(`AC2 ${script}: installed without ${name}, it says so`, async () => {
        const { stderr, az } = await run(path.join(installed('ado', ['--ado-project', PROJECT]), 'active', script));
        assert.match(stderr, new RegExp(`${name} not configured`));
        assert.deepStrictEqual(az, []);
      });
    }
  }

  test('AC1 get-sprint-issues.sh: an org path with a space and a backslash reaches az unchanged', async () => {
    const { stderr, az } = await run(path.join(installed('ado', ALL_VALUES), 'active', 'get-sprint-issues.sh'));
    assert.ok(az.some((arg) => arg.includes(`= '${ORG_PATH}\\Sprint 1'`)), `no such query: ${az.join(' | ')} ${stderr}`);
  });
});

test.describe('installer and guards', { skip }, () => {
  for (const adapter of ADAPTERS) {
    test(`AC3 ${adapter}: the installer changes only value and comment lines`, () => {
      const active = path.join(installed(adapter, [...ALL_VALUES, '--todoist-project', 'Demo']), 'active');
      const scripts = scriptsOf(adapter);
      assert.ok(scripts.length > 0);
      const rewritten = [];
      for (const script of scripts) {
        const before = fs.readFileSync(path.join(SOURCE, adapter, script), 'utf8').split('\n');
        const after = fs.readFileSync(path.join(active, script), 'utf8').split('\n');
        before.forEach((line, i) => {
          if (line !== after[i] && !/^\s*(#|[A-Z_]+=")/.test(line)) rewritten.push(`${script}:${i + 1}: ${line.trim()}`);
        });
      }
      assert.deepStrictEqual(rewritten, []);
    });
  }
});
