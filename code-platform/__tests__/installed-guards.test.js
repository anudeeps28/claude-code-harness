// The "not configured" guards, as the installer leaves them (node --test).
//
// The installer replaces every whole placeholder in a script, a guard's included, so a guard that
// compares with the whole placeholder stops every configured install. Each script is run here the way
// install.js really leaves it, with a stand-in `az`: no real Azure, no network.
//
// The scripts are found by listing the platform folders, so a new one is covered with no edit here.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const INSTALL_JS = require.resolve('../../install/install.js'); // a Callable part of install, run as a command
const SOURCE = path.join(REPO_ROOT, 'code-platform');
const scriptsOf = (platform) => fs.readdirSync(path.join(SOURCE, platform)).filter((f) => f.endsWith('.sh')).sort();
const PLATFORMS = fs.readdirSync(SOURCE, { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name !== 'lib' && e.name !== '__tests__')
  .map((e) => e.name);

// A space, as a real ADO project or repo name has.
const PROJECT = 'Demo Project';
const REPO_NAME = 'demo repo';
const ALL_VALUES = ['--ado-project', PROJECT, '--ado-repo', REPO_NAME];
// Azure Repos pull requests with another tracker: the pack and tracker of each install tried.
const CHOICES = [['solo', 'local'], ['enterprise', 'github']];
// One generic argument list for every script: a PR id (or branch), a thread id (or check) and a text.
const ARGS = ['1', '2', 'some text'];

const skip = spawnSync('bash', ['-c', 'exit 0']).error ? 'bash is not installed' : false;

let tmp;
test.before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-guards-'));
  fs.mkdirSync(path.join(tmp, 'bin'));
  // az logs what a script calls it with, and passes the installer's "is it installed" check.
  fs.writeFileSync(path.join(tmp, 'bin', 'az'), '#!/bin/sh\n[ -z "$AZ_LOG" ] || printf \'%s\\n\' "$@" >> "$AZ_LOG"\necho \'[]\'\n', { mode: 0o755 });
  fs.writeFileSync(path.join(tmp, 'bin', 'az.cmd'), '@exit /b 0\r\n');
});

// The environment the installer runs in: a throwaway home, and the stand-in az first on PATH.
function installEnv() {
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  return { ...process.env, HOME: tmp, USERPROFILE: tmp, [key]: `${path.join(tmp, 'bin')}${path.delimiter}${process.env[key]}` };
}
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const installs = new Map();
// Runs the real installer once per platform and set of values; returns the installed code-platform folder.
function installed(platform, values, [pack, tracker] = CHOICES[0]) {
  const key = JSON.stringify([platform, values, pack, tracker]);
  if (!installs.has(key)) {
    const project = fs.mkdtempSync(path.join(tmp, 'app-'));
    fs.mkdirSync(path.join(project, '.git'));
    const result = spawnSync(process.execPath,
      [INSTALL_JS, '--yes', '--project', project, '--local', REPO_ROOT, '--pack', pack, '--tracker', tracker,
        '--code-platform', platform, ...values],
      { encoding: 'utf8', input: '', env: installEnv(), timeout: 60000 });
    assert.strictEqual(result.status, 0, `install failed: ${result.stdout}${result.stderr}`);
    installs.set(key, path.join(project, '.claude', 'code-platform'));
  }
  return installs.get(key);
}

// The source platform and lib as they are before any install, in the installed layout.
let raw;
function uninstalled() {
  if (!raw) {
    raw = path.join(tmp, 'raw');
    for (const dir of ['azure-repos', 'lib']) fs.cpSync(path.join(SOURCE, dir), path.join(raw, dir), { recursive: true });
  }
  return raw;
}

// Runs one script with the stand-in az first on PATH (set inside bash, so Git Bash gets a POSIX path).
function run(script) {
  const cwd = fs.mkdtempSync(path.join(tmp, 'run-'));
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

test.describe('azure-repos guards', { concurrency: 8, skip }, () => {
  for (const script of scriptsOf('azure-repos')) {
    const source = fs.readFileSync(path.join(SOURCE, 'azure-repos', script), 'utf8');

    for (const choice of CHOICES) {
      test(`AC1 ${script}: a configured ${choice.join(' + ')} install gets past the guard`, async () => {
        const { stderr, az } = await run(path.join(installed('azure-repos', ALL_VALUES, choice), 'active', script));
        assert.doesNotMatch(stderr, /not configured/);
        assert.ok(az.length > 0, `az was never called: ${stderr}`);
        az.forEach((arg, i) => {
          if (arg === '--project') assert.strictEqual(az[i + 1], PROJECT);
          if (arg === '--repository') assert.strictEqual(az[i + 1], REPO_NAME);
        });
      });
    }

    test(`AC2 ${script}: uninstalled, it says not configured`, async () => {
      const { stderr, az } = await run(path.join(uninstalled(), 'azure-repos', script));
      assert.match(stderr, /ADO_PROJECT not configured/);
      assert.deepStrictEqual(az, []);
    });

    for (const name of usedValues(source).filter((n) => n !== 'ADO_PROJECT')) {
      test(`AC2 ${script}: installed without ${name}, it says so`, async () => {
        const { stderr, az } = await run(path.join(installed('azure-repos', ['--ado-project', PROJECT]), 'active', script));
        assert.match(stderr, new RegExp(`${name} not configured`));
        assert.deepStrictEqual(az, []);
      });
    }
  }
});

test.describe('installer and guards', { skip }, () => {
  for (const platform of PLATFORMS) {
    test(`AC3 ${platform}: the installer changes only value and comment lines`, () => {
      const active = path.join(installed(platform, ALL_VALUES), 'active');
      const scripts = scriptsOf(platform);
      assert.ok(scripts.length > 0);
      const rewritten = [];
      for (const script of scripts) {
        const before = fs.readFileSync(path.join(SOURCE, platform, script), 'utf8').split('\n');
        const after = fs.readFileSync(path.join(active, script), 'utf8').split('\n');
        before.forEach((line, i) => {
          if (line !== after[i] && !/^\s*(#|[A-Z_]+=")/.test(line)) rewritten.push(`${script}:${i + 1}: ${line.trim()}`);
        });
      }
      assert.deepStrictEqual(rewritten, []);
    });
  }
});
