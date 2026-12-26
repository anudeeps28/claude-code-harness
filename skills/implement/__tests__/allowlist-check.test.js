// Tests for skills/implement/bin/allowlist-check.js (F5 #52): before the first story starts, every
// command the run will use is compared with the project's and the user's allow rules. It only reports;
// it never writes settings, and never proposes a rule for a destructive command.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'allowlist-check.js');
const { covers } = require(SCRIPT);

const LESSONS = [
  '## Test Commands',
  '- Build: `npm run build`',
  '- Unit tests: `npm test`',
  '- Integration tests: `<!-- not applicable -->`',
  '',
  '## Observe',
  '- E2E command: `npm run test:e2e`',
  '- Start the app: `npm run dev`',
].join('\n');

function setup(allow, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allow-'));
  fs.mkdirSync(path.join(dir, 'tasks'));
  fs.mkdirSync(path.join(dir, '.claude'));
  fs.writeFileSync(path.join(dir, 'tasks', 'lessons.md'), LESSONS);
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow } }));
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'allow-user-'));
  fs.writeFileSync(path.join(userDir, 'settings.json'), JSON.stringify({ permissions: { allow: extra.userAllow || [] } }));
  return { dir, user: path.join(userDir, 'settings.json') };
}

const ACCEPTED_VAR = 'HARNESS_UNLISTED_COMMANDS_ACCEPTED';

function run(s, args = [], accepted) {
  const before = fs.readFileSync(path.join(s.dir, '.claude', 'settings.json'), 'utf8');
  // A run the worker started has the variable set: only what a test passes counts.
  const env = { ...process.env };
  delete env[ACCEPTED_VAR];
  if (accepted !== undefined) env[ACCEPTED_VAR] = accepted;
  const r = spawnSync(process.execPath, [SCRIPT, '--user-settings', s.user, ...args], { cwd: s.dir, env, encoding: 'utf8' });
  assert.equal(fs.readFileSync(path.join(s.dir, '.claude', 'settings.json'), 'utf8'), before, 'settings are never written');
  return { code: r.status, out: r.stdout + r.stderr };
}

const ALL = [
  'Bash(git worktree add:*)', 'Bash(git worktree remove:*)',
  'Bash(git add:*)', 'Bash(git commit:*)', 'Bash(git push:*)', 'Bash(gh pr create:*)',
  'Bash(gh pr view:*)', 'Bash(gh pr edit:*)', 'Bash(node:*)', 'Bash(bash:*)', 'Bash(npm run build:*)', 'Bash(npm test:*)', 'Bash(npm run test:e2e:*)', 'Bash(npm run dev:*)',
];

// Destructive commands, built from parts so this file never spells one out whole.
const FORCE = ['--', 'force'].join('');
const DESTRUCTIVE = [
  `git push ${FORCE} origin feature/1-x`,
  `git worktree remove ${FORCE} ../x`,
  ['git branch', '-' + 'D', 'story/1-a'].join(' '),
  ['git reset', '--' + 'hard', 'HEAD'].join(' '),
];

test('Covers_PrefixWildcardAndExactRules', () => {
  assert.ok(covers('Bash(npm test:*)', 'npm test -- --grep x'));
  assert.ok(covers('Bash(npm run *)', 'npm run build'));
  assert.ok(covers('Bash(npm run build)', 'npm run build'));
  assert.ok(!covers('Bash(npm run build)', 'npm run build --prod'));
  assert.ok(!covers('Bash(npm test:*)', 'npm testify'));
  assert.ok(covers('Bash', 'anything at all'));
  assert.ok(!covers('Read(*)', 'npm test'));
});

test('Allowlist_EverythingCovered_PassesSilently', () => {
  const r = run(setup(ALL));
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out, '');
});

test('Allowlist_MissingCommand_ListedWithTheRuleThatWouldCoverIt', () => {
  const r = run(setup(ALL.filter((a) => a !== 'Bash(npm run test:e2e:*)' && a !== 'Bash(git commit:*)')));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^missing: npm run test:e2e +→ add "Bash\(npm run test:e2e:\*\)"$/m);
  assert.match(r.out, /^missing: git commit .* +→ add "Bash\(git commit:\*\)"$/m);
  assert.doesNotMatch(r.out, /npm run build/);
});

test('Allowlist_NoMergeOrStoryBranchCommands', () => {
  // AC3/AC5 of #79: with no story branches the run never merges and never deletes a story branch.
  // ALL no longer lists those rules, so a command the run still needs would show up as missing.
  const r = run(setup(ALL));
  assert.equal(r.code, 0, `nothing is missing without a merge or branch -d rule: ${r.out}`);
  assert.doesNotMatch(r.out, /git merge|git branch -d|story branch/);
  // Companion: the commands that stay are really checked (the set is not empty).
  const without = run(setup(ALL.filter((a) => a !== 'Bash(git worktree add:*)')));
  assert.match(without.out, /^missing: git worktree add /m);
  // And the destructive list still refuses the capital-D delete.
  const d = run(setup(ALL), ['--command', ['git branch', '-' + 'D', 'feature/1-x'].join(' ')]);
  assert.match(d.out, /^refused: .* is destructive/m);
});

test('Allowlist_SameCommandTwice_ListedOnce', () => {
  // Found in the F5 Demo: the unit-test and e2e commands were the same, and showed up twice.
  const s = setup(ALL.filter((a) => a !== 'Bash(npm test:*)'));
  fs.appendFileSync(path.join(s.dir, 'tasks', 'lessons.md'), '\n- Custom test script: `npm test`\n');
  const r = run(s);
  assert.equal((r.out.match(/^missing: npm test /gm) || []).length, 1, r.out);
});

test('Allowlist_UserSettingsCountToo', () => {
  const s = setup(ALL.filter((a) => a !== 'Bash(npm test:*)'), { userAllow: ['Bash(npm test:*)'] });
  assert.equal(run(s).code, 0);
});

test('Allowlist_PlaceholderCommandsAreNotCollected', () => {
  const r = run(setup(ALL));
  assert.doesNotMatch(r.out, /not applicable/);
});

test('Allowlist_DestructiveCommandIsNeverProposed', () => {
  const r = run(setup(ALL), DESTRUCTIVE.flatMap((c) => ['--command', c]));
  assert.equal(r.code, 1, r.out);
  assert.doesNotMatch(r.out, /add "Bash\(/, 'no rule is proposed for any of them');
  assert.equal((r.out.match(/^refused: .* is destructive and is never allowed; the run does not need it$/gm) || []).length, 4, r.out);
});

test('Allowlist_BlanketBashAllow_IsReportedNotRecommended', () => {
  const r = run(setup(['Bash']));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^note: an allow rule of plain "Bash" lets every command through/m);
});

// AC9: the worker accepts the list on the person's behalf, so the check reports it and lets the run go on.
test('AC9 accepted list goes on: the commands are listed and the exit code is 0', () => {
  const s = setup(ALL.filter((a) => a !== 'Bash(npm run test:e2e:*)' && a !== 'Bash(git commit:*)'));
  const stopped = run(s);
  assert.equal(stopped.code, 1, `without the variable the check stops: ${stopped.out}`);
  assert.equal(run(s, [], '0').code, 1, 'only the value 1 accepts');
  const r = run(s, [], '1');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /npm run test:e2e/);
  assert.match(r.out, /git commit/);
  assert.match(r.out, /accepted/i);
});

test('AC9 accepted or not, a destructive command still stops the check', () => {
  const r = run(setup(ALL), ['--command', DESTRUCTIVE[0]], '1');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^refused: .* is destructive/m);
});

test('Allowlist_CommandsRunAfterThePrOpens_ByPlatform', () => {
  const GH = ['gh pr view', 'gh pr edit'];
  const AZ = ['az repos pr show', 'az repos pr update'];
  const missing = (codePlatform) => {
    const s = setup(ALL.filter((a) => !/gh pr (view|edit)/.test(a)));
    if (codePlatform) fs.writeFileSync(path.join(s.dir, '.claude', '.harness-manifest.json'), JSON.stringify({ codePlatform }));
    const r = run(s);
    return [...GH, ...AZ].filter((c) => new RegExp(`^missing: ${c} .*add "Bash\\(${c}:\\*\\)"$`, 'm').test(r.out));
  };
  assert.deepStrictEqual(missing('github'), GH);
  assert.deepStrictEqual(missing(undefined), GH, 'no manifest: GitHub, as `gh pr create` assumes');
  // An allow rule for `az repos pr update` would also allow completing (merging) a PR, so none is proposed.
  assert.deepStrictEqual(missing('azure-repos'), ['az repos pr show']);
  assert.deepStrictEqual(missing('none'), []);
});
