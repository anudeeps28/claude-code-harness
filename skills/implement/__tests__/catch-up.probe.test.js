// Doc-consistency probe for #6j2VQxWmqhjFC5CR: the order before a Feature's PR (merge main, check, gate,
// push) and how a clash is asked. Each check is a whole-claim function that returns the problems it sees,
// run first on planted text (which must be rejected) and then on the real text. A text probe cannot prove
// the prose is followed; it pins what it says.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SKILL = fs.readFileSync(path.join(__dirname, '..', 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
const flat = (t) => t.replace(/\*\*/g, '').replace(/\s+/g, ' ');

// From a heading that starts with `open` to the next heading matching `close`, ignoring fenced blocks.
function part(text, open, close) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.startsWith(open));
  if (start === -1) return '';
  let fenced = false;
  let end = start + 1;
  for (; end < lines.length; end++) {
    if (/^\s*```/.test(lines[end])) fenced = !fenced;
    else if (!fenced && close.test(lines[end])) break;
  }
  return lines.slice(start, end).join('\n');
}

// Everything between the closing check and the next phase: the gate, the PR and whatever comes before them.
const beforeThePr = (text) => part(text, '### The closing check', /^## /);

// Sentences and bullets, one by one.
const sentences = (text) => text.split(/\n\s*\n|\n(?=\s*([-*]|\d+\.) )/).filter(Boolean)
  .flatMap((p) => flat(p).split(/(?<=[.!?])\s+(?=[A-Z`([])/));

const lacking = (claims, text) => Object.entries(claims).filter(([, re]) => !re.test(text)).map(([what]) => `missing: ${what}`);

// ── AC1, AC2: the order ──────────────────────────────────────────────

const STEPS = [
  ['phase=shipping', /phase=shipping/],
  ['the docs check', /mode: freshness/],
  ['the catch-up', /worktree\.js" catch-up /],
  ['the PR body', /run-report\.js" --feature/],
  ['the gate', /pr-gate\.js" --feature/],
  ['the push', /push -u origin "<feature-branch>"/],
];

function orderProblems(text) {
  const body = beforeThePr(text);
  const at = STEPS.map(([what, re]) => [what, body.search(re)]);
  const problems = at.filter(([, i]) => i === -1).map(([what]) => `missing: ${what}`);
  at.slice(1).forEach(([what, i], k) => { if (i !== -1 && i < at[k][1]) problems.push(`${what} comes before ${at[k][0]}`); });
  const f = flat(body);
  problems.push(...lacking({
    'the catch-up names the base': /catch-up [^`]*--base <base>/,
    'a merge, never a rebase': /\b(never|no|not) (a )?rebase/i,
    'nothing came in: nothing is run again': /(nothing (came in|is new|new)|`up-to-date`)[^.]{0,100}\b(no re-run|not (run|re-run) again|nothing is (run|re-run))/i,
    'main moved again: after the third time, ask': /behind[\s\S]{0,400}third[\s\S]{0,200}(pause-<n>|questions\.js)/i,
    'later diffs use origin/<base>': /after (a|the) catch-up[\s\S]{0,200}origin\/<base>/i,
  }, f));
  const rerun = sentences(body).findIndex((s) => /(something|anything|commits?) came in|\bmerged </i.test(s));
  const near = rerun === -1 ? '' : sentences(body).slice(rerun, rerun + 3).join(' ');
  if (!(/\bbuild\b/i.test(near) && /all (the )?tests/i.test(near) && near.includes('/local-test e2e') && /fix loop/i.test(near))) {
    problems.push('something came in: build, all tests and /local-test e2e again, red to the fix loop');
  }
  for (const s of sentences(body)) {
    if (/\brebas(e|es|ed|ing)\b/i.test(s) && !/\b(never|no|not)\b/i.test(s)) problems.push(`rebases: ${s.slice(0, 80)}`);
  }
  return problems;
}

const fence = (line) => ['```bash', line, '```'];
const DOCS = 'Set `phase=shipping`. Then the docs check: `story-pr-agent` with `mode: freshness`.';
const CATCH = [...fence('node "<skill-dir>/bin/worktree.js" catch-up --path "<feature-worktree>" --branch "<feature-branch>" --base <base>'),
  'It is a merge, never a rebase. After a catch-up every branch diff uses `origin/<base>`.',
  'When something came in, the checks run again: build, all tests and `/local-test e2e`; red goes to the fix loop. When nothing came in (`up-to-date`), there is no re-run.'];
const BODY = fence('node "<skill-dir>/bin/run-report.js" --feature <fid>');
const GATE = [...fence('node "<skill-dir>/bin/pr-gate.js" --feature <fid>'),
  'If the gate says the branch is behind, catch up again; after the third time write `pause-<n>` with `questions.js add` and pause.'];
const PUSH = fence('node "<skill-dir>/bin/worktree.js" git -- -C "<feature-worktree>" push -u origin "<feature-branch>"');
const doc = (...blocks) => ['### The closing check', ...blocks.flat(), '## Phase 1'].join('\n');
const GOOD = doc(DOCS, CATCH, BODY, GATE, PUSH);

test('Skill_CatchUpThenChecksThenGateThenPush (AC1)', () => {
  assert.deepEqual(orderProblems(GOOD), [], 'companion: the check can pass');
  const rejected = {
    'the gate before the merge': doc(DOCS, GATE, CATCH, BODY, PUSH),
    'the push before the gate': doc(DOCS, CATCH, BODY, PUSH, GATE),
    'a rebase': GOOD.replace('It is a merge, never a rebase.', 'It is never a rebase. Then rebase the branch onto main.'),
    'no re-run when something came in': GOOD.replace('the checks run again: build, all tests and `/local-test e2e`; red goes to the fix loop', 'the run carries on'),
    'a re-run when nothing came in': GOOD.replace('there is no re-run', 'the checks are run all the same'),
  };
  for (const [what, text] of Object.entries(rejected)) assert.notDeepEqual(orderProblems(text), [], `planted ${what} is rejected`);
  assert.deepEqual(orderProblems(SKILL), []);
});

// ── AC3: every clash is asked ────────────────────────────────────────

function clashProblems(text) {
  const body = beforeThePr(text);
  const f = flat(body);
  const problems = lacking({
    'every clash is asked': /every clash[^.]{0,160}\bask/i,
    'added-only clashes too': /(added[- ]only|only add(ed)?)[^.]{0,80}\b(too|as well)\b/i,
    'the agent works it out': /`story-understand-agent`[^.]{0,120}\bclash\b[^.]{0,120}model: `opus`|`story-understand-agent`[^.]{0,120}model: `opus`[^.]{0,120}\bclash\b/,
    'where it writes': /clashes\.json/,
    'each side\'s purpose': /what each (side|change)('s change)? was for/i,
    'what happens to each side': /what happens to each side/i,
    'a recommendation with its reason': /recommended[^.]{0,80}\b(reason|why)\b/i,
    'every place in exactly one question': /exactly one (entry|question)/i,
    'the kind': /main-changed/,
    'the question is written': /questions\.js"? add/,
    'the run pauses': /event=run-paused/,
    'never without the answer': /\b(never|no clash is) resolved without[^.]{0,40}answer/i,
    'the answered merge': /catch-up --answered/,
    'the builder carries it out': /`story-builder`[^.]{0,80}\bfix\b[^.]{0,200}(chosen|answer)/i,
    'the finish': /catch-up-finish/,
    'the resolution is reviewed': /`story-reviewer`[^.]{0,80}Re-review/,
  }, f);
  for (const s of sentences(body)) {
    if (/\b(keep|keeps|resolve|resolves)\b[^.]*\b(both|additions?)\b[^.]*\b(by itself|itself|without asking|no question)\b/i.test(s)
      && !/\b(never|not)\b/i.test(s)) problems.push(`resolves a clash unasked: ${s.slice(0, 80)}`);
  }
  const hard = flat(part(text, '## Hard rules', /^## /));
  if (!/no (Feature )?PR[^.]{0,80}behind/i.test(hard)) problems.push('Hard rules: no PR while behind');
  if (!/clash[^.]{0,80}without[^.]{0,40}answer/i.test(hard)) problems.push('Hard rules: no clash resolved without an answer');
  const table = part(text, '## Which model each job runs on', /^## /);
  if (!/^\| `story-understand-agent` \|[^|]*clash[^|]*\| opus \|/m.test(table)) problems.push('model table: the clash job on opus');
  return problems;
}

const ASK = [
  'Every clash git reports is asked, lines both sides only added too.',
  'Spawn `story-understand-agent` (job `clash`, model: `opus`). It writes `tasks/features/<fid>/clashes.json`.',
  'Each question says what each side\'s change was for, what happens to each side under each option, and the recommended option and why.',
  'Every `clash:` place is in exactly one entry, of kind `main-changed`. Add it with `questions.js add`, print `event=run-paused`. No clash is resolved without the person\'s answer.',
  'Then `catch-up --answered`; `story-builder` (job `fix`) carries out each chosen option; `catch-up-finish`; one `story-reviewer` Re-review.',
].join('\n\n');
const CLASH_GOOD = [
  '## Which model each job runs on', '| Agent | Job | Model |', '|---|---|---|', '| `story-understand-agent` | job `clash` | opus |',
  doc(ASK), '## Hard rules', '- No Feature PR while the branch is behind.', '- No clash is resolved without an answer.',
].join('\n');

test('Skill_EveryClashIsAskedAddedOnlyToo (AC3)', () => {
  assert.deepEqual(clashProblems(CLASH_GOOD), [], 'companion: the check can pass');
  const without = (words) => CLASH_GOOD.replace(words, 'x');
  const rejected = {
    'keeping both additions by itself': CLASH_GOOD.replace(ASK, `${ASK}\n\nWhere both sides only added lines, the run keeps both additions by itself.`),
    'asking without the goals': without('what each side\'s change was for'),
    'asking without the effects': without('what happens to each side'),
    'asking without a recommendation': without('the recommended option and why'),
  };
  for (const [what, text] of Object.entries(rejected)) assert.notDeepEqual(clashProblems(text), [], `planted ${what} is rejected`);
  assert.deepEqual(clashProblems(SKILL), []);
});
