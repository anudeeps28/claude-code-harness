'use strict';
// The stub gitleaks of the scan tests (not a test file itself): a program named gitleaks, first on the PATH,
// that "finds" the harmless marker PLANTED-FIND and refuses a call without the arguments the run must give it.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const WIN = process.platform === 'win32';

// ── the stub ─────────────────────────────────────────────────────────

// Runs as the stub's own process. STUB_GITLEAKS_MODE: `errline` (git failed inside gitleaks, which
// still says "no leaks found" and exits 0) or unset (a real scan for the marker).
function stubMain(args) {
  const fsx = require('node:fs');
  const { spawnSync: sp } = require('node:child_process');
  const TAKES_VALUE = ['--exit-code', '--report-path', '-r', '--report-format', '-f', '--log-opts', '--gitleaks-ignore-path', '-i',
    '--config', '-c', '--log-level', '-l', '--baseline-path', '-b', '--timeout', '--platform', '--max-target-megabytes'];
  const opts = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const eq = args[i].startsWith('--') ? args[i].indexOf('=') : -1;
    if (eq !== -1) opts[args[i].slice(0, eq)] = args[i].slice(eq + 1);
    else if (TAKES_VALUE.includes(args[i])) opts[args[i]] = args[++i];
    else if (args[i].startsWith('-')) opts[args[i]] = true;
    else positional.push(args[i]);
  }
  const refuse = (why) => { process.stderr.write(`stub gitleaks: ${why}: ${args.join(' ')}\n`); process.exit(99); };
  if (positional[0] !== 'git') refuse('expected the git command');
  if (!('--redact' in opts)) refuse('no --redact');
  if (opts['--exit-code'] !== '42') refuse('no --exit-code 42');
  const dir = positional[1] || process.cwd();
  const git = (...a) => sp('git', ['-C', dir, ...a], { encoding: 'utf8' }).stdout;

  if (process.env.STUB_GITLEAKS_MODE === 'errline') {
    const stamp = opts['--no-color'] ? '3:04PM ERR' : '\x1b[90m3:04PM\x1b[0m \x1b[31mERR\x1b[0m';
    process.stderr.write(`${stamp} [git] fatal: bad revision 'planted'\n3:04PM INF no leaks found\n`);
    const report = opts['--report-path'] || opts['-r'];
    if (report && report !== '-' && report !== '/dev/stdout') fsx.writeFileSync(report, '[]');
    else if (report) process.stdout.write('[]');
    process.exit(0);
  }

  let text;
  if (opts['--staged']) text = git('diff', '--cached', '-U0', '--no-color');
  else {
    const range = String(opts['--log-opts'] || '').split(/\s+/);
    const branch = git('branch', '--show-current').trim();
    const wanted = ['', '--diff-merges=remerge --merges '].map((extra) => `--text --no-textconv ${extra}${branch} --not --remotes=origin --`);
    if (!wanted.includes(range.join(' '))) refuse(`wrong log range, expected "${wanted.join('" or "')}"`);
    text = git('log', '-p', '-U0', '--no-color', '--format=COMMIT %H', ...range);
  }
  const finds = [];
  let commit = '';
  let file = '';
  let line = 0;
  for (const l of text.split('\n')) {
    if (l.startsWith('COMMIT ')) commit = l.slice(7).trim();
    else if (l.startsWith('+++ ')) file = l.slice(6).trim();
    else if (l.startsWith('@@')) line = Number(l.match(/\+(\d+)/)[1]);
    else if (l.startsWith('+')) {
      if (l.includes('PLANTED-FIND')) finds.push({ RuleID: 'generic-api-key', File: file, StartLine: line, Commit: commit, Match: 'REDACTED',
        Fingerprint: `${commit ? `${commit}:` : ''}${file}:generic-api-key:${line}` });
      line++;
    }
  }
  const report = opts['--report-path'] || opts['-r'];
  if (report && report !== '-' && report !== '/dev/stdout') fsx.writeFileSync(report, JSON.stringify(finds));
  else if (report) process.stdout.write(JSON.stringify(finds));
  process.stderr.write(finds.length ? `3:04PM WRN leaks found: ${finds.length}\n` : '3:04PM INF no leaks found\n');
  process.exit(finds.length ? 42 : 0);
}

// The folder holding the stub program. Windows only starts a real .exe without a shell, so there it is
// a copy of node named gitleaks.exe that runs the stub from a preload.
let stubDir;
function stubEnv(mode) {
  if (!stubDir) {
    stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'leaks-stub-'));
    const script = path.join(stubDir, 'stub.js');
    const guard = WIN
      ? "if (/gitleaks\\.exe$/i.test(process.execPath)) { const p = require('node:path'); stubMain([p.basename(process.argv[1]), ...process.argv.slice(2)]); }"
      : 'stubMain(process.argv.slice(2));';
    fs.writeFileSync(script, `${stubMain.toString()}\n${guard}\n`);
    if (WIN) fs.copyFileSync(process.execPath, path.join(stubDir, 'gitleaks.exe'));
    else {
      fs.writeFileSync(path.join(stubDir, 'gitleaks'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
      fs.chmodSync(path.join(stubDir, 'gitleaks'), 0o755);
    }
  }
  const env = withPath([stubDir, ...pathDirs()]);
  if (WIN) env.NODE_OPTIONS = `--require "${path.join(stubDir, 'stub.js').replace(/\\/g, '/')}"`;
  if (mode) env.STUB_GITLEAKS_MODE = mode;
  return env;
}

function pathDirs() {
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH');
  return process.env[key].split(path.delimiter).filter(Boolean);
}

function withPath(dirs) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  env.PATH = dirs.join(path.delimiter);
  return env;
}

module.exports = { stubEnv, pathDirs, withPath };
