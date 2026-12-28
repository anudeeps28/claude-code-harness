'use strict';
// A merged, approved Feature of five stories in a real repository with a bare origin, and a stub tracker
// adapter (not a test file itself). Used by the wanted-story tests.

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { BRANCH, originRepo } = require('./origin-repo.js');

const BIN = path.join(__dirname, '..', 'bin');
const STATE_SCRIPT = path.join(BIN, 'feature-state.js');
const QUESTIONS = path.join(BIN, 'questions.js');
const SOURCE_LINES = path.join(BIN, 'source-lines.js');

const DONE = ['101', '102', '103', '104', '105'];
// What the person typed, and the same words on one line.
const TYPED = 'Export "all" invoices as PDF, like `print` does for a customer\'s copy:\nthe paid ones too';
const ONE_LINE = 'Export "all" invoices as PDF, like `print` does for a customer\'s copy: the paid ones too';

const node = (script, ...args) => {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 60000 });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
};

const approvedSection = (sid) => [
  `## Story #${sid} — Invoices part ${sid}`, '', '**Modules touched:** billing', '',
  '**Acceptance criteria and their proofs:**', `1. Part ${sid} works`, '',
].join('\n');

const PLAN = [
  '# Plan', '', '## Story order', DONE.join(', '), '',
  '## Coverage', '', '| Id | Requirement | Mapped to |', '|---|---|---|', '| SP.1 | invoices exist | #101 AC1 |', '',
  ...DONE.map(approvedSection),
  '## Answers', '', '- q1 Name the table how? → Label orders', '',
].join('\n');

const draft = ({ title = 'Export invoices as PDF', id = 'W.1', words = ONE_LINE, points = 5 } = {}) => [
  `## Story #new — ${title}`, '', '**Modules touched:** billing',
  '**Interface changes:** billing — a new output, a PDF file', '**New dependencies:** none', '**Never-breaks at risk:** none', '',
  '**Interface before → after:**', '- billing — Outputs', '  - Before: invoices', '  - After: invoices and a PDF file', '',
  `**Points:** ${points} (a new output and its tests)`, '',
  '**Acceptance criteria and their proofs:**', `1. [${id}] ${words}`, '   - Proof: unit — a test', '',
].join('\n');

const option = (id, label, recommended) => ({
  id, label, means: `means ${id}`, pros: [`pro of ${id}`], cons: [`con of ${id}`], pickIf: `pick ${id} if`, skipIf: `skip ${id} if`,
  ...(recommended ? { recommended: true } : {}),
});
const ask = (id, text, answer) => ({ id, text, options: [option('a4', 'Label A4', true), option('letter', 'Label letter', false)], answer });
const OLD_QUESTION = { ...ask('q1', 'Name the table how?', 'a4') };

const logLine = (ts, event, story) => `[harness] ts=${ts} feature=1${story ? ` story=${story}` : ''} event=${event} phase=coding detail="x"\n`;

// The stub tracker adapter. Its scripts take and print what trackers/README.md's Interface says (the shapes
// of the local adapter), keep the items in one JSON file, and record each close-issue and set-status call.
const STUB = `
const fs = require('node:fs');
const path = require('node:path');
const [name, ...args] = process.argv.slice(2);
const file = (f) => path.join(__dirname, f);
const items = fs.existsSync(file('items.json')) ? JSON.parse(fs.readFileSync(file('items.json'), 'utf8')) : [];
const save = () => fs.writeFileSync(file('items.json'), JSON.stringify(items));
const found = () => items.find((i) => i.id === Number(args[0]));
if (name === 'create-sub-issue') {
  const child = 900 + items.length;
  items.push({ id: child, parent: Number(args[0]), title: args[1], body: args[2] || '', state: 'open' });
  save();
  if (fs.existsSync(file('fail-create'))) { fs.rmSync(file('fail-create')); process.exit(1); }
  console.log(JSON.stringify({ parent: Number(args[0]), child, url: 'tasks/issues/' + child + '.md' }));
} else if (name === 'list-issues') {
  console.log(JSON.stringify(items.filter((i) => i.state === 'open')
    .map((i) => ({ id: i.id, title: i.title, state: i.state, labels: [], assignees: [], url: 'tasks/issues/' + i.id + '.md' }))));
} else if (name === 'get-issue') {
  const i = found();
  if (!i) process.exit(1);
  console.log(['# ' + i.title, '', '**Type:** Story', '**State:** ' + i.state.toUpperCase(), '**Status:** None',
    '**Labels:** None', '**Parent:** #' + i.parent, '', i.body].join('\\n'));
} else if (name === 'get-issue-children') {
  console.log('# Child Tasks for Task #' + args[0] + '\\n');
  for (const i of items.filter((x) => x.parent === Number(args[0]))) {
    console.log('- [' + (i.state === 'closed' ? 'x' : ' ') + '] #' + i.id + ' ' + i.title + ' (' + i.state.toUpperCase() + ')');
  }
} else {
  // A second argument means something else in each tracker (a reason here, a state on Azure DevOps).
  if (name === 'close-issue' && args.length > 1) { console.error('unknown argument: ' + args[1]); process.exit(1); }
  fs.appendFileSync(file('calls.log'), name + ' ' + args[0] + '\\n');
  if (name === 'close-issue' && found()) { found().state = 'closed'; save(); }
}
`;

function stubAdapter(root) {
  const tracker = path.join(root, 'adapter');
  fs.mkdirSync(tracker);
  fs.writeFileSync(path.join(tracker, 'stub.js'), STUB);
  const sh = (p) => p.replace(/\\/g, '/');
  for (const name of ['create-sub-issue', 'list-issues', 'get-issue', 'get-issue-children', 'close-issue', 'set-status']) {
    const script = `#!/bin/sh\nexec "${sh(process.execPath)}" "${sh(path.join(tracker, 'stub.js'))}" ${name} "$@"\n`;
    fs.writeFileSync(path.join(tracker, `${name}.sh`), script, { mode: 0o755 });
  }
  const at = (name) => path.join(tracker, name);
  const items = () => (fs.existsSync(at('items.json')) ? JSON.parse(fs.readFileSync(at('items.json'), 'utf8')) : []);
  const saveItems = (list) => fs.writeFileSync(at('items.json'), JSON.stringify(list));
  const trackerCalls = () => (fs.existsSync(at('calls.log')) ? fs.readFileSync(at('calls.log'), 'utf8').trim().split('\n') : []);
  const failNextCreate = () => fs.writeFileSync(at('fail-create'), '');
  return { tracker, items, saveItems, trackerCalls, failNextCreate };
}

// A home repo, its bare origin, the Feature worktree and Feature 1 with five stories, approved.
function feature(t, { merged = true, statuses = {}, approved = 'yes', phase = 'shipping' } = {}) {
  const r = originRepo();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true, maxRetries: 5 }));
  const dir = path.join(r.home, 'tasks', 'features', '1');
  const file = (name) => path.join(dir, name);
  const write = (name, text) => fs.writeFileSync(file(name), text);
  const read = (name) => fs.readFileSync(file(name), 'utf8');
  const cli = (...args) => node(STATE_SCRIPT, ...args, '--feature', '1', '--root', r.home);
  const rows = DONE.map((id) => `story ${id}: status=${statuses[id] || 'committed'} title=Invoices part ${id} blockers= attempts=0`);
  write('feature-state.md', [
    '# Feature state — 1', '', 'feature: 1', 'title: Invoices', `plan-approved: ${approved}`, `gate-shown: ${approved}`, 'base: main',
    `feature-branch: ${BRANCH}`, `feature-worktree: ${r.wt}`, `phase: ${phase}`, '', '## Stories', '', ...rows, '',
  ].join('\n'));
  write('plan.md', PLAN);
  write('stories.json', `${JSON.stringify(DONE.map((id) => ({ id, title: `Invoices part ${id}`, state: 'OPEN', blockers: [] })), null, 2)}\n`);
  write('questions.json', `${JSON.stringify([OLD_QUESTION], null, 2)}\n`);
  write('progress.log', DONE.filter((id) => !statuses[id])
    .map((id) => logLine('2026-12-01T10:00:00Z', 'story-started', id) + logLine('2026-12-01T11:00:00Z', 'story-committed', id)).join(''));
  if (merged) {
    for (const id of DONE) {
      const set = cli('set', '--story', id, 'merged=7');
      assert.equal(set.code, 0, set.out);
    }
  }

  const { tracker, items, saveItems, trackerCalls, failNextCreate } = stubAdapter(r.root);

  let drafts = 0;
  const add = (sid, { words = TYPED, section = draft() } = {}) => {
    const planFile = file(`added-${++drafts}.md`);
    // The run puts the item's id in the draft's heading before it adds it.
    fs.writeFileSync(planFile, section.replace('## Story #new ', `## Story #${sid} `));
    return cli('add-story', '--story', sid, '--plan-file', planFile, '--wanted', words);
  };
  const header = (key) => (read('feature-state.md').match(new RegExp(`^${key}: (.*)$`, 'm')) || [])[1];
  const ticket = (sid) => path.join(r.home, 'tasks', 'stories', sid, 'ticket.md');
  const showGate = () => {
    const set = cli('set', 'gate-shown=yes');
    assert.equal(set.code, 0, set.out);
  };
  const questions = (...more) => write('questions.json', `${JSON.stringify([OLD_QUESTION, ...more], null, 2)}\n`);
  const approve = (...more) => cli('approve', '--tracker-dir', tracker, ...more);
  const drop = (sid) => cli('drop-added', '--story', sid, '--tracker-dir', tracker);
  const item = (words, { fid = '1' } = {}) => node(STATE_SCRIPT, 'added-item', '--feature', fid, '--root', r.home,
    '--wanted', words, '--title', 'Export invoices as PDF', '--tracker-dir', tracker);
  return { ...r, dir, file, write, read, cli, add, header, ticket, showGate, questions, approve, drop, item, items, saveItems, trackerCalls, failNextCreate };
}

const ok = (result) => assert.equal(result.code, 0, result.out);
const storyHeadings = (plan) => plan.replace(/\r/g, '').split('\n').filter((l) => /^## Story #/.test(l));
const rowsOf = (state) => state.split('\n').filter((l) => l.startsWith('story '));
const rowOf = (state, sid) => rowsOf(state).filter((l) => l.startsWith(`story ${sid}:`));

// The text under one "## " heading, the heading included, trailing blank lines aside.
function part(plan, heading) {
  const lines = plan.replace(/\r/g, '').split('\n');
  const start = lines.findIndex((l) => l === heading || l.startsWith(`${heading} `));
  if (start === -1) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^## /.test(l));
  return [lines[start], ...(end === -1 ? rest : rest.slice(0, end))].join('\n').trimEnd();
}

// No approved section changed by a byte, and every approved Coverage row is still there.
function assertApprovedKept(plan) {
  for (const sid of DONE) assert.equal(part(plan, `## Story #${sid}`), approvedSection(sid).trimEnd(), `section ${sid}`);
  assert.equal(part(plan, '## Story order'), part(PLAN, '## Story order'));
  const coverage = part(plan, '## Coverage').split('\n');
  assert.ok(coverage.includes('| SP.1 | invoices exist | #101 AC1 |'), 'the approved Coverage row is kept');
  assert.ok(part(plan, '## Answers').split('\n').includes('- q1 Name the table how? → Label orders'), 'the old answer is kept');
}

module.exports = {
  BIN, STATE_SCRIPT, QUESTIONS, SOURCE_LINES, DONE, TYPED, ONE_LINE, node, approvedSection, PLAN, draft, option, ask, OLD_QUESTION, logLine, STUB, stubAdapter, feature, ok, storyHeadings, rowsOf, rowOf, part, assertApprovedKept,
};
