'use strict';

// Fetch-on-demand harness source resolution.
//
// The updater no longer depends on a persistent local clone. Instead it resolves
// a *source directory* on demand from the manifest's `update` config, uses it, and
// (for fetched sources) deletes it. Three channels:
//
//   latest  (default) → shallow-clone the default branch into a temp dir
//   pinned            → shallow-clone a specific version tag into a temp dir
//   local             → use an existing local clone in place (dogfood / offline dev)
//
// git and temp-dir creation are injectable so this module is unit-testable without
// network access.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { DEFAULT_REPO_URL, NO_LOGIN_HELP, cleanRepoUrl, hideUserInfo, readUpdateLogin } = require('./repo-url.js');

const VALID_CHANNELS = new Set(['latest', 'pinned', 'local']);

function defaultRunGit(args, opts = {}) {
  return spawnSync('git', args, { timeout: opts.timeout || 60000, stdio: 'pipe' });
}

function defaultMkTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cch-src-'));
}

function rmTemp(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
}

// Coerce a manifest `update` block (possibly partial or absent) into a well-formed
// config with defaults filled and no login in it. Never mutates its input. A repo URL whose login is not clear
// throws: it must not be used.
function normalizeUpdateConfig(update) {
  const { update: u, unclear } = readUpdateLogin(update);
  if (unclear) throw new Error(`The repo URL may hold a login, and it is not clear which part, so it is not used or shown. ${NO_LOGIN_HELP}`);
  const channel = VALID_CHANNELS.has(u.channel) ? u.channel : 'latest';
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return {
    repoUrl: str(u.repoUrl) || DEFAULT_REPO_URL,
    channel,
    pinnedVersion: str(u.pinnedVersion),
    localPath: str(u.localPath),
  };
}

// Candidate git refs to try for a pinned version, tolerating both "3.2.0" and
// "v3.2.0" tag naming.
function pinnedRefCandidates(version) {
  const v = version.trim();
  const alt = v.startsWith('v') ? v.slice(1) : `v${v}`;
  return alt === v ? [v] : [v, alt];
}

// A version tag, and nothing git could read as an option or that could be a URL.
const isVersion = (text) => /^\w[\w.+/-]*$/.test(text);

// Whether a path in a source leads out of it. What is not there leads nowhere.
function leadsOutside(root, rel) {
  const file = path.join(root, ...rel.split('/'));
  if (!fs.existsSync(file)) return false;
  const real = path.relative(fs.realpathSync(root), fs.realpathSync(file));
  return real === '..' || real.startsWith(`..${path.sep}`) || path.isAbsolute(real);
}

const childrenOf = (dir, rel) => (fs.existsSync(path.join(dir, rel)) ? fs.readdirSync(path.join(dir, rel)).map((name) => `${rel}/${name}`) : []);

// What is opened by name in a harness source. Links below these are not followed.
const OPENED = ['VERSION', 'CHANGELOG.md', 'skills', 'skills/implement/templates/self-check.md', 'agents', 'hooks', 'hooks/lib', 'rules',
  'trackers', 'code-platform', 'templates'];

/**
 * Throws when a file or folder that is read from a harness source is a link that leads outside it: a source that is
 * not what it seems could take the person's own files into .claude. The source itself may be reached through a link.
 */
function checkSource(dir) {
  const root = fs.realpathSync(dir);
  const check = (rel) => {
    if (leadsOutside(root, rel)) throw new Error(`${rel} leads outside the harness source, so nothing was taken from it.`);
  };
  OPENED.forEach(check);
  ['trackers', 'code-platform', 'templates'].flatMap((rel) => childrenOf(root, rel)).forEach(check);
}

// Resolve a usable harness source directory from the update config.
// Returns { dir, cleanup, ephemeral, channel }. Callers MUST invoke cleanup()
// (a no-op for the local channel) when done — use try/finally.
function resolveSource(update, opts = {}) {
  const cfg = normalizeUpdateConfig(update);
  const runGit = opts.runGit || defaultRunGit;
  const mkTempDir = opts.mkTempDir || defaultMkTempDir;

  if (cfg.channel === 'local') {
    if (!cfg.localPath) {
      throw new Error('update.channel is "local" but update.localPath is not set. '
        + 'Point it at a harness clone, or switch to --latest.');
    }
    if (!fs.existsSync(cfg.localPath) || !fs.existsSync(path.join(cfg.localPath, 'VERSION'))) {
      throw new Error(`Local harness source not found at ${cfg.localPath} (no VERSION file). `
        + 'Fix update.localPath in the manifest, or switch to --latest.');
    }
    checkSource(cfg.localPath);
    return { dir: cfg.localPath, cleanup: () => {}, ephemeral: false, channel: 'local' };
  }

  // latest | pinned → shallow clone into a throwaway temp dir.
  const refs = cfg.channel === 'pinned'
    ? pinnedRefCandidates(cfg.pinnedVersion || '')
    : [null];
  if (cfg.channel === 'pinned' && !cfg.pinnedVersion) {
    throw new Error('update.channel is "pinned" but update.pinnedVersion is not set.');
  }
  if (cfg.channel === 'pinned' && !isVersion(cfg.pinnedVersion)) {
    throw new Error('update.pinnedVersion in the manifest is not a version tag. Set one with --pin <version>.');
  }

  let lastErr = '';
  for (const ref of refs) {
    const tmp = mkTempDir();
    const args = ['clone', '--depth', '1'];
    if (ref) args.push('--branch', ref);
    args.push(cfg.repoUrl, tmp);
    const res = runGit(args, { timeout: opts.timeout || 60000 });
    if (res && res.status === 0 && fs.existsSync(path.join(tmp, 'VERSION'))) {
      try { checkSource(tmp); } catch (e) { rmTemp(tmp); throw e; }
      return { dir: tmp, cleanup: () => rmTemp(tmp), ephemeral: true, channel: cfg.channel };
    }
    lastErr = (res && res.stderr ? res.stderr.toString().trim() : '') || lastErr;
    rmTemp(tmp);
  }

  const what = cfg.channel === 'pinned'
    ? `version "${cfg.pinnedVersion}"`
    : 'the latest version';
  throw new Error(`Could not fetch ${what} from ${cfg.repoUrl}.\n`
    + `  ${hideUserInfo(lastErr) || 'Check your network connection and the repo URL.'}\n`
    + '  For a private repo, use git\'s own login (a credential helper) or update from a clone with --local <path>.');
}

// Migrate a legacy manifest (with answers.harnessRepoPath and no `update` block)
// to the fetch-on-demand shape. Returns { changed, manifest } — never mutates input.
// Best-effort: if the old clone still has an origin remote, its URL is preserved so
// forks keep updating from their own remote. One whose login is not clear is passed on as it is, for the caller to
// refuse: the default repo would not be the fork.
function migrateUpdateConfig(manifest, opts = {}) {
  if (manifest && manifest.update && typeof manifest.update === 'object') {
    return { changed: false, manifest };
  }
  const answers = (manifest && manifest.answers) || {};
  const oldPath = answers.harnessRepoPath;
  let repoUrl = DEFAULT_REPO_URL;

  if (oldPath && fs.existsSync(oldPath)) {
    const runGit = opts.runGit || defaultRunGit;
    try {
      const res = runGit(['-C', oldPath, 'remote', 'get-url', 'origin'], { timeout: 5000 });
      if (res && res.status === 0) {
        const url = (res.stdout || '').toString().trim();
        if (url) repoUrl = cleanRepoUrl(url.replace(/\.git$/, '')) ?? url;
      }
    } catch { /* fall back to default */ }
  }

  const newAnswers = { ...answers };
  delete newAnswers.harnessRepoPath;
  const migrated = {
    ...manifest,
    schemaVersion: 2,
    answers: newAnswers,
    update: { repoUrl, channel: 'latest', pinnedVersion: null, localPath: null },
  };
  return { changed: true, manifest: migrated };
}

module.exports = {
  DEFAULT_REPO_URL,
  normalizeUpdateConfig,
  pinnedRefCandidates,
  resolveSource,
  checkSource,
  leadsOutside,
  isVersion,
  migrateUpdateConfig,
};
