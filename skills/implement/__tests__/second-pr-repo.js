'use strict';
// A Feature whose first pull request is opened and merged on a stand-in for `gh`, with a bare repository as
// origin (not a test file itself). Used by the second pull request tests. Every step of the run is one of the
// scripts and commands SKILL.md names; only the builder's edit and the person's merge are the test's own.

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { BRANCH, git } = require('./origin-repo.js');
const { BIN, feature, node, ok } = require('./wanted-repo.js');

const HAS_BASH = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' }).status === 0;

// The stand-in for `gh`: the pull requests are one JSON file beside it, and each call is logged.
const GH = `
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const file = (f) => path.join(__dirname, f);
const args = process.argv.slice(2);
fs.appendFileSync(file('calls.log'), args.join(' ') + '\\n');
const flag = (name) => args[args.indexOf(name) + 1];
const prs = JSON.parse(fs.readFileSync(file('prs.json'), 'utf8'));
const die = (text) => { process.stderr.write(text + '\\n'); process.exit(1); };
const origin = (...a) => spawnSync('git', ['--git-dir', fs.readFileSync(file('origin'), 'utf8'), ...a], { encoding: 'utf8' });
if (fs.existsSync(file('fail'))) die(fs.readFileSync(file('fail'), 'utf8'));
if (args[0] === 'pr' && args[1] === 'list') {
  const state = args.includes('--state') ? flag('--state') : 'open';
  console.log(JSON.stringify(prs.filter((p) => p.head === flag('--head') && (state === 'all' || p.state === state))
    .map(({ head, body, title, ...pr }) => pr)));
} else if (args[0] === 'pr' && args[1] === 'create') {
  const head = flag('--head');
  const sha = origin('rev-parse', '--verify', '-q', 'refs/heads/' + head).stdout.trim();
  if (!sha) die('the branch is not on origin');
  if (prs.some((p) => p.head === head && p.state === 'open')) die('a pull request for this branch is already open');
  if (origin('rev-list', '--count', flag('--base') + '..' + sha).stdout.trim() === '0') die('No commits between base and head');
  const number = prs.length + 1;
  prs.push({ number, state: 'open', headSha: sha, base: flag('--base'), createdAt: '2026-12-0' + number + 'T12:00:00Z', mergedAt: null,
    head, title: flag('--title'), body: fs.readFileSync(flag('--body-file'), 'utf8') });
  fs.writeFileSync(file('prs.json'), JSON.stringify(prs));
  console.log('https://example.test/pull/' + number);
} else die('unexpected: gh ' + args.join(' '));
`;

const sh = (p) => p.replace(/\\/g, '/');
const script = (file, lines) => fs.writeFileSync(file, ['#!/usr/bin/env bash', ...lines, ''].join('\n'), { mode: 0o755 });

// The `gh` stand-in on PATH, and the project's installed code platform scripts, which ask it.
function standIns(t, root, home, bare) {
  const dir = path.join(root, 'gh');
  const active = path.join(home, '.claude', 'code-platform', 'active');
  fs.mkdirSync(dir);
  fs.mkdirSync(active, { recursive: true });
  const at = (name) => path.join(dir, name);
  fs.writeFileSync(at('gh.js'), GH);
  fs.writeFileSync(at('prs.json'), '[]');
  fs.writeFileSync(at('origin'), bare);
  script(at('gh'), [`exec "${sh(process.execPath)}" "${sh(at('gh.js'))}" "$@"`]);
  script(path.join(active, 'get-branch-prs.sh'), ['gh pr list --head "$1" --state all']);
  script(path.join(active, 'get-merged-pr.sh'), ['gh pr list --head "$1" --state merged']);
  const before = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${before}`;
  t.after(() => { process.env.PATH = before; });
  return {
    active,
    prs: () => JSON.parse(fs.readFileSync(at('prs.json'), 'utf8')),
    save: (list) => fs.writeFileSync(at('prs.json'), JSON.stringify(list)),
    fail: (text) => fs.writeFileSync(at('fail'), text),
    calls: () => (fs.existsSync(at('calls.log')) ? fs.readFileSync(at('calls.log'), 'utf8').split('\n').filter(Boolean) : []),
  };
}

const bash = (cwd, command, ...args) => {
  const r = spawnSync('bash', ['-c', command, 'bash', ...args], { cwd, encoding: 'utf8', timeout: 60000 });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
};

// Feature 1 with five rows. `first` are the stories of the first pull request (built, pushed, opened);
// the others are still to be built.
function shipped(t, { first = ['101', '102', '103', '104', '105'] } = {}) {
  const left = ['101', '102', '103', '104', '105'].filter((id) => !first.includes(id));
  const h = feature(t, { merged: false, statuses: Object.fromEntries(left.map((id) => [id, 'pending'])), phase: left.length ? 'coding' : 'shipping' });
  // What origin was pushed, one "<old> <new> <ref>" line per update.
  const hook = path.join(h.bare, 'hooks', 'post-receive');
  script(hook, ['cat >> "$(dirname "$0")/../pushes.log"']);
  const pushes = () => fs.readFileSync(path.join(h.bare, 'pushes.log'), 'utf8').split('\n').filter(Boolean).map((l) => l.split(' '));
  const gh = standIns(t, h.root, h.home, h.bare);

  const run = (name, ...args) => {
    const r = node(path.join(BIN, name), ...args);
    assert.equal(r.code, 0, `${name} ${args.join(' ')}: ${r.out}`);
    return r.out;
  };
  const progress = (event, detail) => run('progress.js', '--root', h.home, '--feature', '1', '-', event, 'shipping', detail);
  const inTree = (...args) => run('worktree.js', 'git', '--', '-C', h.wt, ...args);
  const push = () => inTree('push', '-u', 'origin', BRANCH);
  const createPr = () => {
    const r = bash(h.home, 'gh pr create --base main --head "$1" --title "$2" --body-file tasks/features/1/pr-body.md', BRANCH, 'Invoices');
    assert.equal(r.code, 0, `gh pr create: ${r.err}`);
    progress('pr-opened', `PR #${gh.prs().length}`);
  };

  // One story as the story loop ends it: its paths staged, one commit with its Story: line, the row saved.
  const build = (sid) => {
    fs.writeFileSync(path.join(h.wt, `story-${sid}.txt`), `part ${sid}\n`);
    inTree('add', '--', `story-${sid}.txt`);
    const message = path.join(h.root, 'message');
    fs.writeFileSync(message, `feat: part ${sid}\n\nStory: #${sid}\n`);
    inTree('commit', '-F', message);
    ok(h.cli('set', '--story', sid, 'status=committed', `commit=${git(h.wt, 'rev-parse', 'HEAD')}`));
  };

  // The first pull request is where the story starts, so it is set up, not proven.
  for (const sid of first) build(sid);
  h.write('pr-body.md', `The first pull request: ${first.join(', ')}\n`);
  push();
  createPr();

  // The person merges it on the code platform: a merge commit or a squash, the branch deleted or kept.
  const merge = ({ squash = false, deleteBranch = false } = {}) => {
    git(h.other, 'fetch', '-q', 'origin');
    git(h.other, 'checkout', '-q', 'main');
    git(h.other, 'reset', '-q', '--hard', 'origin/main');
    const open = gh.prs().find((p) => p.state === 'open');
    if (squash) {
      git(h.other, 'merge', '-q', '--squash', `origin/${BRANCH}`);
      git(h.other, 'commit', '-q', '-m', `Invoices (#${open.number})`);
    } else git(h.other, 'merge', '-q', '--no-ff', '-m', `Merge pull request #${open.number}`, `origin/${BRANCH}`);
    git(h.other, 'push', '-q', 'origin', 'main');
    if (deleteBranch) git(h.other, 'push', '-q', 'origin', '--delete', BRANCH);
    gh.save(gh.prs().map((p) => (p.number === open.number ? { ...p, state: 'merged', mergedAt: '2026-12-05T12:00:00Z' } : p)));
  };

  // "Mark what is merged": the merged PR the platform names, on each row whose commit was part of it.
  const markMerged = () => {
    const r = bash(h.home, 'bash .claude/code-platform/active/get-merged-pr.sh "$1"', BRANCH);
    assert.equal(r.code, 0, r.err);
    for (const pr of JSON.parse(r.out)) {
      for (const [, sid, commit] of h.read('feature-state.md').matchAll(/^story (\S+): .*\bcommit=(\S+)/gm)) {
        const part = spawnSync('git', ['merge-base', '--is-ancestor', commit, pr.headSha], { cwd: h.wt }).status === 0;
        if (part) ok(h.cli('set', '--story', sid, `merged=${pr.number}`));
      }
    }
  };

  const catchUp = () => {
    run('worktree.js', 'feature', '--carry-on', '--home', h.home, '--path', h.wt, '--branch', BRANCH, '--base', 'main');
    const out = run('worktree.js', 'catch-up', '--path', h.wt, '--branch', BRANCH, '--base', 'main', '--feature', '1', '--root', h.home);
    if (!/^up-to-date/m.test(out)) ok(h.cli('set', 'recheck=done'));
  };

  // `--add`: what is merged is marked, the folder made ready, the story added, approved and handed out.
  const addApproved = () => {
    ok(h.cli('claim', '--session', 's-add'));
    markMerged();
    catchUp();
    const item = h.item('Export the invoices as PDF');
    ok(item);
    const sid = (item.out.match(/^item (\S+)/m) || [])[1];
    ok(h.add(sid));
    h.showGate();
    ok(h.approve());
    assert.equal(h.cli('next').out.trim(), `story ${sid}`);
    return sid;
  };

  // The Feature's PR, step by step, for the stories of this pull request.
  const ship = (sids) => {
    run('suite-runs.js', 'record', '--root', h.home, '--feature', '1', '--suite', 'unit', '--seconds', '1',
      '--passed', '1', '--failed', '0', '--skipped', '0');
    const merged = gh.prs().filter((p) => p.state === 'merged').map((p) => p.number);
    const mark = merged.length ? `after-pr: #${Math.max(...merged)}\n\n` : '';
    h.write('prove-it.md', `# Prove it\n\n${mark}## Gate\n\n${sids.map((sid) => `- ${sid}.1: met; broke: red`).join('\n')}\n`);
    h.write('pr-body.md', `## Summary\n\nInvoices.\n\n${run('run-report.js', '--feature', '1', '--root', h.home)}`);
    const gate = node(path.join(BIN, 'pr-gate.js'), '--feature', '1', '--root', h.home);
    assert.equal(gate.code, 0, `the gate before the second pull request: ${gate.out}`);
    assert.equal(target().out.trim(), 'new', 'which pull request takes the push');
    push();
    progress('branch-pushed', '1 commits scanned, 0 found');
    createPr();
  };
  const target = () => node(path.join(BIN, 'pr-target.js'), '--feature', '1', '--root', h.home);

  // The `Story:` lines of the commits in a range, oldest first, merges left out.
  const storiesIn = (range) => git(h.home, 'log', '--reverse', '--no-merges', '--format=%(trailers:key=Story,valueonly)', range)
    .split('\n').map((l) => l.trim()).filter(Boolean);

  return { ...h, gh, run, progress, build, merge, markMerged, catchUp, addApproved, ship, target, storiesIn, pushes };
}

module.exports = { HAS_BASH, standIns, shipped };
