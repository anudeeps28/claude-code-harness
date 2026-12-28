// platform-prs.js — asks a code platform script for a branch's PRs, for merged-worktrees.js and pr-target.js.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// The project's installed scripts, else the copy installed beside the skill (a global install).
function defaultPlatformDir(home) {
  const installed = path.join(home, '.claude', 'code-platform', 'active');
  return fs.existsSync(installed) ? installed : path.join(__dirname, '..', '..', '..', 'code-platform', 'active');
}

// {ok, prs, error}. Anything but a list is a failed lookup, never "none".
function lookupPrs(platformDir, name, home, branch) {
  const script = path.join(platformDir, name).replace(/\\/g, '/');
  const r = spawnSync('bash', [script, branch], { cwd: home, encoding: 'utf8' });
  const failure = (text) => ({ ok: false, prs: [], error: String(text).replace(/\s+/g, ' ').trim().slice(0, 200) });
  if (r.error) return failure(r.error.message);
  if (r.status !== 0) {
    const lines = (r.stderr || '').split(/\r?\n/).filter(Boolean);
    return failure(lines.find((l) => l.includes('"error"')) || lines.pop() || `exit code ${r.status}`);
  }
  try {
    const prs = JSON.parse(r.stdout);
    return Array.isArray(prs) ? { ok: true, prs, error: '' } : failure('the answer is not a list');
  } catch {
    return failure('the answer is not JSON');
  }
}

module.exports = { defaultPlatformDir, lookupPrs };
