// Tests for skills/implement/bin/merged-worktrees.js and the session-start cleanup rule that runs it
// (#6j2VQwhfrHJfqMm2): a worktree is offered for removal only when its PR is merged.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'merged-worktrees.js');
const { decide } = require(SCRIPT);
const HAS_BASH = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' }).status === 0;

// ── decide(facts): one line per worktree ─────────────────────────────

const merged = (headSha) => ({ ok: true, prs: [{ number: 7, headSha, mergedAt: '2026-01-02T03:04:05Z' }] });
const facts = (over) => ({
  path: '/w/shop-f1',
  branch: 'feature/1-x',
  head: 'aaa111',
  onOrigin: true,
  localOnly: 0,
  feature: { fid: '1', live: false, idleMinutes: 45, prOpened: true },
  lookup: merged('aaa111'),
  ...over,
});
const OFFER = 'offer: /w/shop-f1 on feature/1-x: PR #7 merged';

test('Decide_LiveFeatureIsLeftEvenWhenItsPrIsMerged (AC2)', () => {
  assert.equal(decide(facts({})), OFFER, 'companion: the same worktree is offered once the Feature is not live');
  const line = decide(facts({ feature: { fid: '1', live: true, idleMinutes: 2, prOpened: true } }));
  assert.match(line, /^left: \/w\/shop-f1: .*Feature in progress/);
});

test('Decide_NeverPushed_CommitsAfterTheMerge_LookupFailed_AndScratchCopy (AC5)', () => {
  const never = decide(facts({
    onOrigin: false, localOnly: 3, lookup: { ok: true, prs: [] },
    feature: { fid: '1', live: false, idleMinutes: 45, prOpened: false },
  }));
  assert.match(never, /^left: \/w\/shop-f1: .*no merged PR/);
  assert.match(never, /never pushed: 3 commits are only on this computer/);
  assert.match(never, /unfinished Feature, idle 45m/);
  // GitHub deletes a merged branch: missing from origin does not stop an offer for a merged PR.
  assert.equal(decide(facts({ onOrigin: false })), OFFER);

  const after = decide(facts({ head: 'bbb222' }));
  assert.match(after, /^left: \/w\/shop-f1: .*after the merged PR/);

  const failed = decide(facts({ lookup: { ok: false, error: 'HTTP 502' } }));
  assert.match(failed, /^left: \/w\/shop-f1: .*lookup failed/);

  // A scratch copy is detached; its facts carry its Feature's branch, and it follows that branch.
  const scratch = { path: '/w/shop-f1-prove' };
  assert.match(decide(facts({ ...scratch, lookup: { ok: true, prs: [] } })), /^left: \/w\/shop-f1-prove: .*no merged PR/);
  assert.equal(decide(facts(scratch)), 'offer: /w/shop-f1-prove on feature/1-x: PR #7 merged');
});

// ── the script against real git ──────────────────────────────────────

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

test('Merged_OpenPrIsLeft_MergedPrIsOffered (AC2)', { skip: !HAS_BASH }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'merged-'));
  const home = path.join(root, 'shop');
  const fwt = path.join(root, 'shop-f1');
  const bare = path.join(root, 'origin.git');
  const platform = path.join(root, 'platform');
  fs.mkdirSync(home);
  fs.mkdirSync(platform);
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(home, 'init', '-q', '-b', 'main');
  git(home, 'config', 'user.email', 'test@example.com');
  git(home, 'config', 'user.name', 'Test');
  git(home, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(home, 'remote', 'add', 'origin', bare);
  git(home, 'push', '-q', 'origin', 'main');
  git(home, 'worktree', 'add', '-q', fwt, '-b', 'feature/1-x');
  git(fwt, 'commit', '-q', '--allow-empty', '-m', 'story');
  git(fwt, 'push', '-q', 'origin', 'feature/1-x');
  // Prove it's detached copy of the same Feature.
  git(home, 'worktree', 'add', '-q', '--detach', path.join(root, 'shop-f1-prove'), 'feature/1-x');
  const head = git(fwt, 'rev-parse', 'HEAD');

  // The stub adapter answers only for the Feature's own branch.
  const answer = (json) => fs.writeFileSync(path.join(platform, 'get-merged-pr.sh'),
    `#!/bin/bash\nif [ "$1" != "feature/1-x" ]; then echo '{"error": "wrong branch"}' >&2; exit 1; fi\necho '${json}'\n`);
  const run = () => {
    const r = spawnSync(process.execPath, [SCRIPT, '--home', home, '--platform-dir', platform], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return r.stdout.split(/\r?\n/).filter(Boolean).sort();
  };

  answer('[]');
  const open = run();
  assert.equal(open.length, 2, `one line per worktree, none for the home folder: ${open.join(' | ')}`);
  assert.match(open[0], /^left: .*shop-f1-prove: .*no merged PR/);
  assert.match(open[1], /^left: .*shop-f1: .*no merged PR/);

  answer(`[{"number":7,"headSha":"${head}","mergedAt":"2026-01-02T03:04:05Z"}]`);
  const done = run();
  assert.equal(done.length, 2, done.join(' | '));
  for (const name of ['shop-f1', 'shop-f1-prove']) {
    const line = new RegExp(`^offer: .*${name} on feature/1-x: PR #7 merged$`);
    assert.ok(done.some((l) => line.test(l)), `${name} is offered: ${done.join(' | ')}`);
  }

  // A commit made after the merged head, then an adapter that fails.
  const each = (why) => {
    const lines = run();
    assert.equal(lines.length, 2, lines.join(' | '));
    for (const line of lines) assert.match(line, why);
  };
  git(fwt, 'commit', '-q', '--allow-empty', '-m', 'after the merge');
  each(/^left: .*after the merged PR/);
  fs.writeFileSync(path.join(platform, 'get-merged-pr.sh'), '#!/bin/bash\necho \'{"error": "HTTP 502"}\' >&2\nexit 1\n');
  each(/^left: .*lookup failed: .*HTTP 502/);

  // An idle Feature whose progress.log never says its PR was opened is called unfinished; one that does is not.
  answer('[]');
  const folder = path.join(home, 'tasks', 'features', '1');
  const logged = (event) => {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'progress.log'), `[harness] ts=2026-01-02T03:04:05Z feature=1 story=- event=${event} phase=shipping detail="x"\n`);
  };
  fs.writeFileSync(path.join(platform, 'get-merged-pr.sh'), '#!/bin/bash\necho \'[]\'\n');
  logged('story-committed');
  each(/^left: .*unfinished Feature, idle \d+m/);
  logged('pr-opened');
  for (const line of run()) assert.ok(/^left: .*no merged PR/.test(line) && !line.includes('unfinished Feature'), line);
  fs.rmSync(folder, { recursive: true });

  // A session is building the Feature now: its claim, as feature-state.js reads it.
  const feature = path.join(home, 'tasks', 'features', '1');
  fs.mkdirSync(feature, { recursive: true });
  fs.writeFileSync(path.join(feature, 'claim.md'), `session: s1\nclaimed: ${new Date().toISOString()}\n`);
  answer(`[{"number":7,"headSha":"${head}","mergedAt":"2026-01-02T03:04:05Z"}]`);
  each(/^left: .*Feature in progress \(1\)/);
});

// ── the rule that runs it ────────────────────────────────────────────

function asksOnlyForOfferLines(section) {
  const f = section.replace(/\*\*/g, '').replace(/\s+/g, ' ');
  const offer = f.indexOf('`offer:`');
  const ask = f.indexOf('Remove it?');
  return /merged-worktrees\.js"? --home/.test(f)
    && offer !== -1 && ask !== -1
    && /\bonly\b[^.]{0,80}`offer:`|`offer:`[^.]{0,80}\bonly\b/i.test(f)
    && /merged PR/.test(f)
    && /`left:`/.test(f)
    && !/whose remote branch is gone|no longer exists on origin/i.test(f);
}

test('Rule_AsksOnlyForOfferLines (AC2)', () => {
  const good = 'Run `node "<skill-dir>/bin/merged-worktrees.js" --home <home>`. Ask only for an `offer:` line, naming the merged PR: "Remove it?". Name the `left:` ones in one information line.';
  assert.ok(asksOnlyForOfferLines(good), 'companion: the check can pass');
  const old = `${good} For each remaining worktree whose remote branch is gone, prompt: "Worktree is on a branch which no longer exists on origin (likely merged). Remove it?"`;
  assert.ok(!asksOnlyForOfferLines(old), 'planted "gone from origin" text is rejected');
  assert.ok(!asksOnlyForOfferLines(good.replace('Ask only for an `offer:` line', 'Ask for every `offer:` and `left:` line')), 'planted text that asks for left lines too is rejected');

  const rule = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'rules', 'git-worktrees.md'), 'utf8').replace(/\r\n/g, '\n');
  const section = rule.match(/^## Lifecycle[\s\S]*?(?=\n## )/m);
  assert.ok(section, 'git-worktrees.md has the Lifecycle section');
  assert.ok(asksOnlyForOfferLines(section[0]), 'the rule asks to remove a worktree only for an offer: line of merged-worktrees.js');
});
