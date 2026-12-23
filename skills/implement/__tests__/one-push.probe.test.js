// Doc-consistency probe for #6j2VQwhfrHJfqMm2: the one push, what happens when it fails, and what a find
// by the scan leads to. Each check is a whole-claim function that returns the problems it sees, run first
// on planted text (which must be rejected) and then on the real text. A text probe cannot prove the prose
// is followed; it pins what it says.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const strip = (t) => t.replace(/\r\n/g, '\n');
const flat = (t) => t.replace(/\*\*/g, '').replace(/\s+/g, ' ');
const SKILL = strip(fs.readFileSync(path.join(__dirname, '..', 'SKILL.md'), 'utf8'));
const AUTONOMOUS = strip(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'rules', 'autonomous-mode.md'), 'utf8'));

// Line numbers [start, end) of the part that opens with a line matching `open` and runs to the next line
// matching `close`, ignoring fenced blocks.
function range(lines, open, close) {
  const start = lines.findIndex((l) => open.test(l));
  if (start === -1) return null;
  let fenced = false;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) fenced = !fenced;
    else if (!fenced && close.test(lines[i])) return [start, i];
  }
  return [start, lines.length];
}

function parts(text) {
  const lines = text.split('\n');
  const cut = (open, close) => range(lines, open, close);
  const ranges = {
    'the Feature PR': cut(/^### The Feature's PR/, /^##/),
    'Ship it': cut(/^\*\*Ship it/, /^## /),
    Rework: cut(/^## Rework mode/, /^## /),
    'step 7': cut(/^7\. \*\*Commit/, /^## /),
    state: cut(/^## State and progress/, /^## /),
  };
  const body = (name) => (ranges[name] ? flat(lines.slice(...ranges[name]).join('\n')) : '');
  return { lines, ranges, body };
}

// Every command line that pushes: a line of a fenced block, or an inline code span.
function pushLines(lines) {
  const found = [];
  let fenced = false;
  lines.forEach((line, i) => {
    if (/^\s*```/.test(line)) { fenced = !fenced; return; }
    const commands = fenced ? [line.trim()] : [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    for (const c of commands) {
      if (/^git( -C \S+)? push\b|\bgit [^|;&]*\bpush\b.*\borigin\b|worktree\.js"? git -- .*\bpush\b/.test(c)) found.push({ i, command: c });
    }
  });
  return found;
}

// ── AC1: pushed only at the end ──────────────────────────────────────

function pushProblems(text) {
  const { lines, ranges, body } = parts(text);
  const problems = [];
  const allowed = ['the Feature PR', 'Ship it', 'Rework'];
  const pushes = pushLines(lines);
  for (const { i, command } of pushes) {
    if (!allowed.some((n) => ranges[n] && i >= ranges[n][0] && i < ranges[n][1])) problems.push(`a push outside the three places: ${command}`);
    if (!/worktree\.js"? git -- /.test(command)) problems.push(`a push that skips the wrapper: ${command}`);
    if (/--force|\s-f\b|\s\+\S/.test(command)) problems.push(`a forced push: ${command}`);
  }
  for (const n of allowed) {
    if (!pushes.some(({ i }) => ranges[n] && i >= ranges[n][0] && i < ranges[n][1])) problems.push(`${n} has no push line`);
  }
  for (const n of ['the Feature PR', 'Ship it']) {
    const b = body(n);
    const push = b.search(/push -u origin/);
    if (push === -1 || b.indexOf('branch-pushed', push) === -1) problems.push(`${n} does not log event=branch-pushed after its push`);
  }
  if (!/nothing is pushed here/i.test(body('step 7'))) problems.push('step 7 does not say nothing is pushed here');
  if (!/only push before the PR is open/i.test(body('the Feature PR'))) problems.push('the Feature PR does not say it is the only push before the PR is open');
  if (!/no story branch is ever pushed/i.test(body('the Feature PR'))) problems.push('the Feature PR lost "no story branch is ever pushed"');
  if (!body('state').includes('branch-pushed')) problems.push('the events list lacks branch-pushed');
  return problems;
}

const PUSH = 'node "<skill-dir>/bin/worktree.js" git -- push -u origin "<branch>"';
const GOOD_PUSH = [
  '## State and progress', 'Events: `branch-pushed`.',
  '## Rework mode', '```bash', PUSH, '```',
  '## Phase 2',
  '7. **Commit.** Commit it; nothing is pushed here.',
  '## Feature mode',
  "### The Feature's PR", '```bash', PUSH, '```', 'Then `event=branch-pushed`, then the PR. It is the only push before the PR is open; no story branch is ever pushed.',
  '## Phase 3',
  '**Ship it.**', '```bash', PUSH, '```', 'Then `event=branch-pushed`, then the PR.',
  '## End',
].join('\n');

test('Skill_PushesOnlyAtTheEnd (AC1)', () => {
  assert.deepEqual(pushProblems(GOOD_PUSH), [], 'companion: the check can pass');
  const plant = (after, extra) => GOOD_PUSH.replace(after, `${after}\n${extra}`);
  const rejected = {
    'a push in step 7': plant('nothing is pushed here.', `\`\`\`bash\n${PUSH}\n\`\`\``),
    'a push after a review fix': plant('## Phase 3', `A review fix is committed, then \`${PUSH}\`.`),
    'a bare git push': GOOD_PUSH.replace(PUSH, 'git push origin "<branch>"'),
    'a forced push': GOOD_PUSH.replace(PUSH, `${PUSH} --force`),
  };
  for (const [what, text] of Object.entries(rejected)) assert.notDeepEqual(pushProblems(text), [], `planted ${what} is rejected`);
  assert.deepEqual(pushProblems(SKILL), []);
});

// ── AC3: a failed push opens no PR ───────────────────────────────────

function failedPushProblems(text) {
  const { body } = parts(text);
  const problems = [];
  const claims = {
    'opens no PR when the push fails': /push fails[\s\S]{0,80}?(\bno PR is opened\b|\bopens? no PR\b)/i,
    'writes the question': /questions\.js"? add[\s\S]{0,40}?pause-<n>|pause-<n>[\s\S]{0,60}?questions\.js"? add/,
    "gives git's message": /git's message/i,
    'recommends': /recommend/i,
    'pauses the run': /event=run-paused/,
    'never forces': /never forced|never force/i,
    'tries again after the answer': /push is tried again|tries the push again|push again/i,
  };
  const feature = body('the Feature PR');
  const ship = body('Ship it');
  for (const [what, re] of Object.entries(claims)) {
    if (!re.test(feature)) problems.push(`the Feature PR: ${what}`);
    if (!re.test(ship) && !/push fails[^.]*as in (the )?(step 3 of )?.{0,5}The Feature's PR/i.test(ship)) problems.push(`Ship it: ${what}`);
  }
  if (/\bopen(s|ed)? the PR anyway\b/i.test(`${feature} ${ship}`)) problems.push('opens the PR anyway');
  return problems;
}

const ON_FAIL = "When the push fails, for any reason, no PR is opened: `questions.js add` (`pause-<n>`) with git's message and a recommendation, then `event=run-paused`. It is never forced. After the answer the push is tried again.";

test('Skill_FailedPushOpensNoPrAndAsks (AC3)', () => {
  const good = ["### The Feature's PR", ON_FAIL, '## Phase 3', '**Ship it.**', ON_FAIL, '## End'].join('\n');
  assert.deepEqual(failedPushProblems(good), [], 'companion: the check can pass');
  const logged = good.replaceAll('no PR is opened', 'log `event=tracker-error` and open the PR anyway');
  assert.notDeepEqual(failedPushProblems(logged), [], 'planted text that logs the failure and opens the PR is rejected');
  assert.deepEqual(failedPushProblems(SKILL), []);
});

// ── AC7: the run says when nothing was scanned ───────────────────────

function notScannedProblems(text) {
  const lines = text.split('\n');
  const problems = [];
  const says = /(summary and the PR( body)?|PR body and the summary)[^.]*\b(carry|carries|include|say)s?\b[^.]*`not scanned for pass\w+/i;
  if (!says.test(flat(text))) problems.push('nothing says the summary and the PR body carry the not-scanned line');
  for (const [name, open, close] of [['the Feature PR', /^### The Feature's PR/, /^##/], ['Phase 3', /^## Phase 3/, /^## /]]) {
    const r = range(lines, open, close);
    if (!r || !/not scanned/.test(lines.slice(...r).join('\n'))) problems.push(`${name} does not mention the not-scanned line`);
  }
  return problems;
}

test('Skill_SummaryAndPrCarryTheNotScannedLine (AC7)', () => {
  const line = 'The summary and the PR body carry the `not scanned for passphrases: ...` line.';
  const good = ["### The Feature's PR", line, '## Phase 3', line, '## End'].join('\n');
  assert.deepEqual(notScannedProblems(good), [], 'companion: the check can pass');
  const terminalOnly = good.replaceAll('The summary and the PR body carry', 'Only the terminal shows, never the PR,');
  assert.notDeepEqual(notScannedProblems(terminalOnly), [], 'planted text that keeps it out of the PR is rejected');
  assert.deepEqual(notScannedProblems(SKILL), []);
});

// ── AC8: a find is taken out or asked ────────────────────────────────

const HOME = /A pass\w+ in a commit/i;

function findProblems(text) {
  const { lines, body } = parts(text);
  const problems = [];
  const r = range(lines, /^#{2,4} A pass\w+ in a commit/i, /^##/);
  if (!r) return ['no section "A pass... in a commit"'];
  const f = flat(lines.slice(...r).join('\n'));
  const claims = {
    'the builder takes a clear find out': /story-builder[^.]{0,80}\btakes? (the value |it )?out\b/i,
    'an unclear kind is named': /generic-api-key/,
    'an unclear one is asked': /person is asked|ask(s)? the person/i,
    'one inside a commit is always asked': /(inside|in) a commit already[\s\S]{0,60}?always asked/i,
    'the question is written': /questions\.js/,
    'the question kind': /leak-found/,
    'never the value': /never the value/i,
    'advises to change it': /change (the|that) pass\w+/i,
    'option take-out': /`take-out`/,
    'option take-out-myself': /`take-out-myself`/,
    'option changed': /`changed`/,
    'option not-a-real-one': /`not-s\w+`/,
    'the ignore line only on the answer': /only on the person's answer/i,
    'never rewrites a commit': /never rewrites (a|the) commit/i,
    'never adds an allow comment': /never adds a `gitleaks:allow` comment/i,
    'the ignore line is the only ignore': /the only ignore is the `\.gitleaksignore` line, on the person's answer/i,
  };
  for (const [what, re] of Object.entries(claims)) if (!re.test(f)) problems.push(`missing: ${what}`);
  if (/\bthe run (amends|rebases|rewrites)\b/i.test(f)) problems.push('the run rewrites a commit');
  for (const n of ['step 7', 'the Feature PR', 'Ship it', 'Rework']) {
    if (!HOME.test(body(n))) problems.push(`${n} does not point at the section`);
  }
  return problems;
}

const neverSelfAnswered = (rule) => /\bfind\b[^.]{0,80}never self-answered|never self-answered[^.]{0,80}\bfind\b/i.test(flat(rule));

const GOOD_FIND = [
  '## Rework mode', 'See A passphrase in a commit.',
  '7. **Commit.** See A passphrase in a commit.',
  '## A passphrase in a commit',
  'A clear one: `story-builder` takes it out. A `generic-api-key` is unclear and the person is asked. One inside a commit already is always asked.',
  'The question (`questions.js add`, `leak-found`) names commit, file, line and kind, never the value: if real, change the passphrase now.',
  'Options: `take-out`, `take-out-myself`, `changed`, `not-sample`. The `.gitleaksignore` line is added only on the person\'s answer. The run never rewrites a commit.',
  'The run never adds a `gitleaks:allow` comment; the only ignore is the `.gitleaksignore` line, on the person\'s answer.',
  '## Feature mode',
  "### The Feature's PR", 'See A passphrase in a commit.',
  '## Phase 3', '**Ship it.** See A passphrase in a commit.',
  '## End',
].join('\n');

test('Skill_FindIsTakenOutOrAsked_NeverRuledOnByTheRun (AC8)', () => {
  assert.deepEqual(findProblems(GOOD_FIND), [], 'companion: the check can pass');
  const rejected = {
    'ignoring a find by itself': GOOD_FIND.replace("is added only on the person's answer", 'is added by the run, which tells the person afterwards'),
    'rewriting a commit': GOOD_FIND.replace('The run never rewrites a commit.', 'The run rewrites the commit without the value.'),
    'silencing a find in the code': GOOD_FIND.replace('never adds a `gitleaks:allow` comment', 'may add a `gitleaks:allow` comment'),
    'asking without the advice': GOOD_FIND.replace(': if real, change the passphrase now', ''),
  };
  for (const [what, text] of Object.entries(rejected)) assert.notDeepEqual(findProblems(text), [], `planted text ${what} is rejected`);
  assert.ok(!neverSelfAnswered('Whether a find is real is self-answered with the recommended option.'), 'planted self-answer is rejected');
  assert.ok(neverSelfAnswered('Whether a find is real is never self-answered.'), 'companion: the rule check can pass');
  assert.deepEqual(findProblems(SKILL), []);
  assert.ok(neverSelfAnswered(AUTONOMOUS), 'autonomous-mode.md says a find is never self-answered');
});

// ── once a find is known, nobody prints it again ─────────────────────

function openedFindProblems(text) {
  const { lines } = parts(text);
  const r = range(lines, /^#{2,4} A pass\w+ in a commit/i, /^##/);
  if (!r) return ['no section "A pass... in a commit"'];
  const f = flat(lines.slice(...r).join('\n').replace(/^> ?/gm, ''));
  const claims = {
    'nobody prints it': /once a find is known, answered or not, nobody in the run prints its line/i,
    'the line is hidden, never a file': /hide that line, never a file: every file is still reviewed/i,
    'every later brief carries one line': /every brief written from then on \([^)]*review panel[^)]*re-review[^)]*Prove it[^)]*fix[^)]*docs check[^)]*PR prep[^)]*resume[^)]*\) carries one line/i,
    'the line names commit, file and line': /Find: commit `<commit>`, file `<file>`, line `<line>`\. Do not print that line\./,
    'the two forms are for that commit': /Look at that commit with `git show --stat <commit>` or `git show <commit> -- \. ':\(exclude\)<file>'` \(`git log -p` takes the same ending\)/,
    'the file is read in full through the filter': /Read everything else, that file and its diff included, in full through the filter/,
    'the filter drops the line of that commit': /`<filter>` is `sed [^`]*\| grep -vF -- "\$\(git show <commit>:<file> \| sed -n '<line>s[^`]*p'\)"`/,
    'the line is handed on': /Hand this line to anything you start/,
    'the value is never repeated': /never repeat the value in a report/i,
    'the top folder': /from the repository's top folder/i,
    'a renamed file': /names the path as it was in that commit[^.]*`--stat` is the safe choice when unsure/i,
    'the builder that takes it out': /builder that takes an uncommitted value out has to open the file[^.]*edits the line without repeating the value in its report/i,
  };
  const problems = Object.entries(claims).filter(([, re]) => !re.test(f)).map(([what]) => `missing: ${what}`);
  if (/\bfile (is )?(left|leave[sd]?) out of (the|its) (review|diff)\b|\bleaves? the file out of (the|its) (review|diff)\b/i.test(f)) problems.push('a file is kept from review');
  return problems;
}

const FIND_FILTER = `sed 's/x/y/' | grep -vF -- "$(git show <commit>:<file> | sed -n '<line>s/^ *//p')"`;
const BRIEF_LINE = '> Find: commit `<commit>`, file `<file>`, line `<line>`. Do not print that line. '
  + "Look at that commit with `git show --stat <commit>` or `git show <commit> -- . ':(exclude)<file>'` (`git log -p` takes the same ending). "
  + `Read everything else, that file and its diff included, in full through the filter. \`<filter>\` is \`${FIND_FILTER}\`. `
  + 'Hand this line to anything you start, and never repeat the value in a report.';
const GOOD_UNOPENED = [
  '## A passphrase in a commit',
  'Once a find is known, answered or not, nobody in the run prints its line. Hide that line, never a file: every file is still reviewed.',
  'Every brief written from then on (the review panel, a re-review, Prove it, a fix, the docs check, PR prep, a resume) carries one line:',
  BRIEF_LINE,
  "Run these from the repository's top folder. The exclude form names the path as it was in that commit, so `--stat` is the safe choice when unsure.",
  'A builder that takes an uncommitted value out has to open the file: it edits the line without repeating the value in its report.',
  '## Feature mode',
].join('\n');

test('Skill_KnownFind_IsNeverPrintedAgain_AndNoFileIsKeptFromReview', () => {
  assert.deepEqual(openedFindProblems(GOOD_UNOPENED), [], 'companion: the check can pass');
  const rejected = {
    'no brief line': GOOD_UNOPENED.replace(BRIEF_LINE, ''),
    'no brief carries it': GOOD_UNOPENED.replace('carries one line', 'need not carry a line'),
    'the file left out of the review': `${GOOD_UNOPENED.replace('## Feature mode', 'The file is left out of the review.\n## Feature mode')}`,
    'the diff read without the file': GOOD_UNOPENED.replace('that file and its diff included', 'that file and its diff left out'),
    'the plain diff': GOOD_UNOPENED.replace(FIND_FILTER, 'cat'),
    'open once answered': GOOD_UNOPENED.replace('answered or not, nobody', 'until it is answered, nobody'),
    'the line not handed on': GOOD_UNOPENED.replace('Hand this line to anything you start, and never', 'Never'),
  };
  for (const [what, text] of Object.entries(rejected)) assert.notDeepEqual(openedFindProblems(text), [], `planted text (${what}) is rejected`);
  assert.deepEqual(openedFindProblems(SKILL), []);
});

// ── the decisions log: how a line about a find is written ────────────

test('Skill_LogLinesAboutAFind_ByEditNeverEcho_AndPauseAnswersLogged', () => {
  const paragraph = (t) => flat((t.match(/^\*\*Decisions log\.\*\*[\s\S]*?(?=\n\n)/m) || [''])[0]);
  const byEdit = (t) => /log lines, and any other text that may name a password find, are added with the Edit or Write tool,? (and )?never with `echo`[^.]*safety hook refuses an `echo` that mentions a password[^.]*line would be lost/i.test(paragraph(t));
  const noValue = (t) => /never the value of a find/i.test(paragraph(t));
  const answer = (t) => /person's answer to a `pause-<n>` question is logged there too, as `- \[pause-<n>\] <question in a few words> → <chosen option> \(the person's answer\)`/i.test(paragraph(t));
  const good = "**Decisions log.** Log lines, and any other text that may name a password find, are added with the Edit or Write tool, never with `echo`: the safety hook refuses an `echo` that mentions a password, and the line would be lost. Write the kind and place, never the value of a find. A person's answer to a `pause-<n>` question is logged there too, as `- [pause-<n>] <question in a few words> → <chosen option> (the person's answer)`.\n\n";
  assert.ok(byEdit(good) && noValue(good) && answer(good), 'companion: the checks can pass');
  assert.ok(!byEdit(good.replace('never with `echo`', 'or with `echo`')), 'planted echo allowed is rejected');
  assert.ok(!noValue(good.replace('never the value of a find', 'and the value of a find')), 'planted value is rejected');
  assert.ok(!answer(good.replace('is logged there too', 'is not logged')), 'planted unlogged answer is rejected');
  assert.ok(byEdit(SKILL), 'SKILL.md, Decisions log: Edit or Write, never echo');
  assert.ok(noValue(SKILL), 'SKILL.md, Decisions log: never a value');
  assert.ok(answer(SKILL), 'SKILL.md, Decisions log: pause answers');
});

test('Skill_PauseAnswers_HaveTheirOwnHeadingInEveryPrStep', () => {
  const says = (t) => /`(- )?\[pause-<n>\] `[^.]*(?<!\bnever |\bnot )\brender(s|ed)?\b( them)?( the same way)? under "Your answers during the run"/.test(flat(t));
  const good = 'The lines starting `- [pause-<n>] ` are their answers during the run: render them under **"Your answers during the run"**.';
  assert.ok(says(good), 'companion: the check can pass');
  assert.ok(!says('The lines `approve` wrote are rendered under **"Your answers at the plan gate"**.'), 'planted text without the pause lines is rejected');
  assert.ok(!says(good.replace('"Your answers during the run"', '"Decisions made on your behalf"')), 'planted wrong heading is rejected');
  assert.ok(!says(good.replace('render them under', 'never render them under')), 'planted opposite is rejected');
  assert.ok(says(parts(SKILL).body('the Feature PR')), 'SKILL.md, The Feature\'s PR');
  assert.ok(says(SKILL.split('\n').find((l) => l.startsWith('- Decisions log (')) || ''), 'SKILL.md, the standalone PR brief');
  assert.ok(says(AUTONOMOUS), 'rules/autonomous-mode.md, the decisions log');
});

// ── AC6: a branch that switches its own scan off ─────────────────────

test('Skill_SwitchedOffPlace_ExemptedOnlyOnThePersonsAnswer (AC6)', () => {
  const holds = (t) => {
    const f = flat(t);
    return /`--scan-exempt <ignore line>`[^.]*names one find[^.]*only for a find the person answered `changed` or `not-secret` to/i.test(f)
      && /origin's default branch's `.gitleaksignore`/i.test(f)
      && /UTF-16/.test(f) && /commit message[^.]*`pr-body\.md`[^.]*scanned/i.test(f);
  };
  const good = "Scanned with origin's default branch's `.gitleaksignore` only. `--scan-exempt <ignore line>` names one find, and is passed only for a find the person answered `changed` or `not-secret` to. It reads no UTF-16. The commit message and `pr-body.md` are scanned.";
  assert.ok(holds(good), 'companion: the check can pass');
  assert.ok(!holds(good.replace('only for a find the person answered `changed` or `not-secret` to', 'for any find the run judges harmless')), 'planted opposite is rejected');
  assert.ok(!holds(good.replace('names one find', 'names one place')), 'planted: a place, not a find');
  assert.ok(!holds(good.replace("origin's default branch's", "the base branch's")), "planted: the PR's base instead of the default branch");
  assert.ok(holds(SKILL), 'SKILL.md says when the flag is passed and names the limits of the scan');
});
