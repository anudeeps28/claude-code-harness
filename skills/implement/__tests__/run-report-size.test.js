// GitHub refuses a PR body over 65,536 characters, so run-report.js keeps its report within a budget:
// long question parts are shortened first, then long answers and decisions, and only then are decisions
// (never a person's answer) left out from the end.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'run-report.js');
const BUDGET = 45000;
const size = (text) => [...text].length;

const LOG = 'tasks/features/123/decisions-log.md';
const NOTE = /^.*shortened.* tasks\/features\/123\/decisions-log\.md.*computer that ran it.*$/gm;

// The report of a Feature whose decisions log holds these lines (each without its "- ").
function report(logged, storyLogged, title = 'Orders') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-size-'));
  const f = path.join(dir, 'tasks', 'features', '123');
  fs.mkdirSync(f, { recursive: true });
  fs.writeFileSync(path.join(f, 'feature-state.md'),
    `# Feature state — 123\n\nfeature: 123\n\n## Stories\n\nstory 201: status=committed title=${title}\n`);
  fs.writeFileSync(path.join(f, 'decisions-log.md'), logged.map((l) => `- ${l}\n`).join(''));
  if (storyLogged) {
    fs.mkdirSync(path.join(dir, 'tasks', 'stories', '201'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tasks', 'stories', '201', 'decisions-log.md'), storyLogged.map((l) => `- ${l}\n`).join(''));
  }
  const r = spawnSync(process.execPath, [SCRIPT, '--feature', '123', '--root', dir], { encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout;
}

const tag = (kind, i) => `${kind}${String(i).padStart(4, '0')}`;
const lineWith = (out, name) => {
  const found = out.split('\n').filter((l) => l.includes(name));
  assert.strictEqual(found.length, 1, `${name} is on one line: ${found.length}`);
  return found[0];
};
const times = (n, make) => Array.from({ length: n }, (_, i) => make(i));

const ANSWER = "Approve as planned (the person's answer at the plan gate)";
const gateLine = (i, question) => `[plan-gate] ${tag('Q', i)} ${question} → ${ANSWER}`;

test('RunReportSize_WithinBudget_PrintedAsWritten', () => {
  const logged = [
    ...times(20, (i) => gateLine(i, 'word '.repeat(300))),
    ...times(20, (i) => `${tag('D', i)} ${'why '.repeat(50)} → yes (reversible)`),
  ];
  const out = report(logged);
  assert.ok(size(out) <= BUDGET && size(out) > 30000, `${size(out)}`);
  const expected = [
    '## Your answers at the plan gate', '', ...logged.slice(0, 20).map((l) => `- ${l}`),
    '', '## Decisions made on your behalf', '', ...logged.slice(20).map((l) => `- ${l}`), '',
  ].join('\n');
  assert.strictEqual(out.slice(out.indexOf('## Your answers at the plan gate')), expected);
  assert.doesNotMatch(out, /shortened|…|left out/);
});

test('RunReportSize_LongQuestions_AreShortenedFirst_EveryLineKept', () => {
  const logged = [
    ...times(80, (i) => gateLine(i, 'Before and after text. '.repeat(70))),
    `[pause-1] Which key? → ${'made up, '.repeat(30)}(the person's answer)`,
    ...times(20, (i) => `#201: ${tag('D', i)} Keep it? → yes (reversible; small)`),
  ];
  const out = report(logged);
  assert.ok(size(out) <= BUDGET, `over budget: ${size(out)}`);
  assert.ok(size(out) > BUDGET - 2000, `shortened more than needed: ${size(out)}`);
  for (let i = 0; i < 80; i++) {
    const line = lineWith(out, tag('Q', i));
    assert.ok(line.startsWith(`- [plan-gate] ${tag('Q', i)} Before and after text.`), line);
    assert.ok(line.endsWith('… → Approve as planned'), line);
  }
  assert.ok(out.includes(`- ${logged[80].replace(" (the person's answer)", '').replace(", (the person's answer)", ',')}\n`), 'the answer is whole while shortening questions is enough');
  for (const l of logged.slice(81)) assert.ok(out.includes(`- ${l}\n`), l);
  assert.strictEqual((out.match(NOTE) || []).length, 1, 'one line says so and names the file');
  assert.ok(out.includes(LOG));
  assert.doesNotMatch(out, /left out/);
});

test('RunReportSize_LongAnswersAndDecisions_AreCut_EveryLineKept', () => {
  const logged = [
    ...times(30, (i) => gateLine(i, 'Why?').replace(ANSWER, `${'a long answer '.repeat(150)}(the person's answer at the plan gate)`)),
    ...times(30, (i) => `${tag('D', i)} Which? → ${'a long choice '.repeat(150)}(reversible)`),
    ...times(30, (i) => `${tag('N', i)} no arrow ${'in this long line '.repeat(120)}`),
  ];
  const out = report(logged);
  assert.ok(size(out) <= BUDGET, `over budget: ${size(out)}`);
  assert.ok(size(out) > BUDGET - 3000, `shortened more than needed: ${size(out)}`);
  for (let i = 0; i < 30; i++) {
    assert.match(lineWith(out, tag('Q', i)), / Why\? → a long answer .*…/);
    assert.match(lineWith(out, tag('D', i)), / Which\? → a long choice .*… \(…\)$/);
    assert.match(lineWith(out, tag('N', i)), / no arrow in this long line .*…$/);
  }
  assert.strictEqual((out.match(NOTE) || []).length, 1);
  assert.doesNotMatch(out, /left out/);
});

test('RunReportSize_LastResort_LeavesOutDecisionsFromTheEnd_NeverAnAnswer', () => {
  const logged = [
    ...times(40, (i) => gateLine(i, 'Short?')),
    ...times(10, (i) => `[pause-${i + 1}] ${tag('P', i)} Short? → yes (the person's answer)`),
    ...times(900, (i) => `${tag('D', i)} A question of ordinary length, kept? → yes (reversible; matches the rest)`),
  ];
  const out = report(logged);
  assert.ok(size(out) <= BUDGET, `over budget: ${size(out)}`);
  for (let i = 0; i < 40; i++) assert.ok(lineWith(out, tag('Q', i)).includes('→ Approve as planned'));
  for (let i = 0; i < 10; i++) lineWith(out, tag('P', i));
  const kept = (out.match(/^- D\d{4} /gm) || []).length;
  assert.ok(kept > 0 && kept < 900, `${kept}`);
  for (let i = 0; i < 900; i++) assert.strictEqual(out.includes(tag('D', i)), i < kept, `left out from the end: ${tag('D', i)}`);
  assert.match(out, new RegExp(`^.*\\b${900 - kept} decisions?\\b.*left out.*$`, 'm'), 'says how many');
  assert.strictEqual((out.match(NOTE) || []).length, 1);
});

test('RunReportSize_AStorysOwnLog_IsNamedToo', () => {
  const out = report([], times(40, (i) => `${tag('S', i)} ${'long question '.repeat(150)} → yes (reversible)`));
  assert.ok(size(out) <= BUDGET, `over budget: ${size(out)}`);
  assert.match(out, /^.*shortened.*tasks\/stories\/201\/decisions-log\.md.*$/m);
});

const RECOMMENDED = '(recommended answer taken at the plan gate)';

// The heading already says whose answer it is, so that ending goes before anything is cut.
test('RunReportSize_TheEndingTheHeadingRepeats_IsDroppedFirst', () => {
  const logged = [
    ...times(440, (i) => gateLine(i, 'A short question, kept whole?')),
    `[plan-gate] ${tag('R', 0)} Which? → the first ${RECOMMENDED}`,
    "[pause-1] Which key? → made up (the person's answer)",
    "#201: Quote it? → yes, as (the person's answer)",
  ];
  const out = report(logged);
  assert.ok(size(out) <= BUDGET, `over budget: ${size(out)}`);
  assert.doesNotMatch(out, /^- .*…/m, 'dropping the endings was enough');
  for (let i = 0; i < 440; i++) assert.ok(lineWith(out, tag('Q', i)).endsWith('kept whole? → Approve as planned'));
  assert.ok(out.includes(`- ${logged[440]}\n`), 'a recommended answer keeps its ending');
  assert.ok(out.includes('- [pause-1] Which key? → made up\n'));
  assert.ok(out.includes(`- ${logged[442]}\n`), 'a decision is not under an answers heading');
  assert.strictEqual((out.match(NOTE) || []).length, 1);
  assert.match(out, /^.*shortened.*"\(the person's answer…\)".*$/m, 'the note says the ending was left out');
});

test('RunReportSize_ACutRecommendedAnswer_KeepsItsEnding', () => {
  const out = report(times(60, (i) => `[plan-gate] ${tag('R', i)} Why? → ${'a long answer '.repeat(150)}${RECOMMENDED}`));
  assert.ok(size(out) <= BUDGET, `over budget: ${size(out)}`);
  for (let i = 0; i < 60; i++) assert.ok(lineWith(out, tag('R', i)).endsWith(`… ${RECOMMENDED}`), lineWith(out, tag('R', i)));
});

test('RunReportSize_TheShortestQuestion_StillNamesTheModule', () => {
  const asked = 'Story #6j2VQwhfrHJfqMm2: Interface change — implement-planner-agent Outputs.';
  const out = report([
    ...times(200, (i) => `[plan-gate] ${asked} ${tag('Q', i)} Approve this text? Before: ${'text '.repeat(200)} → ${ANSWER}`),
    ...times(60, (i) => `${tag('D', i)} Which? → ${'a long choice '.repeat(150)}(reversible)`),
  ]);
  assert.ok(size(out) <= BUDGET, `over budget: ${size(out)}`);
  const lines = out.split('\n').filter((l) => l.startsWith('- [plan-gate] '));
  assert.strictEqual(lines.length, 200);
  for (const line of lines) assert.match(line, /Interface change — implement-planner-agent\b.*… → Approve as planned$/);
});

// Where a cut falls depends on the cap, so each piece is shifted along the line one character at a time.
test('RunReportSize_ACut_NeverBreaksTheMarkdownAroundIt', () => {
  const pieces = [
    '`npm run a-long-command -- with many words in code` ',
    '``a ` tick inside`` ',
    '#6j2VQwhfrHJfqMm2 ',
    '\u{1F600}\u{1F680}\u{1F600} ',
    '<!-- a comment --> ',
    '```js const fenced = 1;``` ',
  ];
  const filler = (unit, n) => unit.repeat(Math.ceil(n / unit.length));
  const logged = [];
  pieces.forEach((piece) => {
    times(30, (i) => {
      logged.push(`${tag('Q', logged.length)} ${'z'.repeat(i + 1)} ${filler(piece, 700)}→ yes`);
      logged.push(`${tag('Q', logged.length)} ${'z'.repeat(i + 1)}${filler('\u{1F680}', 1400)} → \`ok\``);
    });
  });
  const out = report(logged);
  assert.ok(size(out) <= BUDGET, `over budget: ${size(out)}`);
  // Half a pair written to a pipe arrives as U+FFFD.
  assert.doesNotMatch(out, /\uFFFD|\p{Surrogate}/u, 'half of a surrogate pair');
  const ids = new Set(out.match(/#\w+/g) || []);
  assert.deepStrictEqual([...ids].filter((id) => !['#201', '#6j2VQwhfrHJfqMm2'].includes(id)), [], 'a half #<id> link');
  for (const line of out.split('\n').filter((l) => l.startsWith('- Q'))) {
    const rest = line.replace(/(`+)(?:(?!\1(?!`))[\s\S])*?\1(?!`)/g, '');
    assert.doesNotMatch(rest, /`/, `an open code span: ${line}`);
    assert.doesNotMatch(rest, /<!--(?![\s\S]*-->)/, `an open comment: ${line}`);
  }
});

const LONG = 'Before and after text. '.repeat(100);
const many = (kind, n, line) => times(n, (i) => `${tag(kind, i)} ${line}`);

// An arrow inside the answer or its reason is not the separator: the answer is never what gets lost.
test('RunReportSize_AnArrowInTheAnswerOrReason_TheAnswerIsKept', () => {
  const renamed = 'Do not rename total → amount';
  const kept = 'keep it, do NOT drop it (reversible; data flows old → new)';
  const logged = [...many('R', 20, `Rename? → ${renamed}`), ...many('K', 20, `${LONG}Drop it? → ${kept}`), ...many('F', 40, `${LONG}→ yes`)];
  const out = report(logged);
  assert.ok(size(out) <= BUDGET, `over budget: ${size(out)}`);
  for (let i = 0; i < 20; i++) {
    assert.strictEqual(lineWith(out, tag('R', i)), `- ${logged[i]}`);
    assert.ok(lineWith(out, tag('K', i)).endsWith(`… → ${kept}`), lineWith(out, tag('K', i)));
  }
});

// With two arrows outside code and parentheses, either may be the separator: only the end is cut.
test('RunReportSize_AnUnclearLine_IsCutOnlyAfterItsLastArrow', () => {
  const start = `Which? → first ${'kept words '.repeat(80)}→ then`;
  const others = many('O', 100, `Which? → ${'a long choice '.repeat(150)}`);
  const out = report([...many('U', 20, `${start} ${'tail '.repeat(600)}`), ...others]);
  assert.ok(size(out) <= BUDGET, `over budget: ${size(out)}`);
  for (let i = 0; i < 20; i++) {
    const line = lineWith(out, tag('U', i));
    assert.ok(line.startsWith(`- ${tag('U', i)} ${start} tail`) && line.endsWith('…'), line);
  }
});

test('RunReportSize_AnArrowInCode_IsNotASeparator', () => {
  const out = report(many('C', 60, `${LONG}Map \`a → b\` how? → yes`));
  assert.ok(size(out) <= BUDGET, `over budget: ${size(out)}`);
  for (let i = 0; i < 60; i++) assert.ok(lineWith(out, tag('C', i)).endsWith('… → yes'), lineWith(out, tag('C', i)));
});

test('RunReportSize_AReasonIsCutBeforeTheAnswer', () => {
  const answer = `${'keep the column and its data, '.repeat(5)}do not drop it`;
  const out = report(many('W', 150, `Drop? → ${answer} (reversible; ${'why '.repeat(300)})`));
  assert.ok(size(out) <= BUDGET, `over budget: ${size(out)}`);
  for (let i = 0; i < 150; i++) {
    const line = lineWith(out, tag('W', i));
    assert.ok(line.includes(`→ ${answer} (`) && line.endsWith('…)'), line);
  }
});

test('RunReportSize_ALateNot_IsNeverCutAway', () => {
  const start = `${'rename the column in the report and '.repeat(5)}do not delete`;
  const out = report([
    ...many('N', 100, `Delete? → ${start} ${'the old one later on '.repeat(40)}`),
    ...many('L', 150, `Which? → ${'a long choice '.repeat(150)}`),
  ]);
  assert.ok(size(out) <= BUDGET, `over budget: ${size(out)}`);
  for (let i = 0; i < 100; i++) assert.ok(lineWith(out, tag('N', i)).includes(`→ ${start}`), lineWith(out, tag('N', i)));
  for (let i = 0; i < 150; i++) lineWith(out, tag('L', i));
});

// Far into an answer, keeping such a word would cost the other lines.
test('RunReportSize_ANotFarIntoAnAnswer_DoesNotHoldTheLineLong', () => {
  const out = report(many('F', 120, `Which? → ${'a long choice '.repeat(60)}but not that ${'and more '.repeat(60)}`));
  assert.ok(size(out) <= BUDGET, `over budget: ${size(out)}`);
  assert.doesNotMatch(out, /but not that|left out here/);
  for (let i = 0; i < 120; i++) lineWith(out, tag('F', i));
});

test('RunReportSize_ATagInsideCode_IsNotOpen', () => {
  const out = report(many('H', 100, `Keep \`<details>\` and \`<!--\` in the page as they are, after-the-tags? ${LONG.repeat(2)}→ yes`));
  assert.ok(size(out) <= BUDGET, `over budget: ${size(out)}`);
  for (let i = 0; i < 100; i++) assert.match(lineWith(out, tag('H', i)), /after-the-tags\? Before.*… → yes$/);
});

test('RunReportSize_ALinkOrAddress_IsNeverCutInside', () => {
  const address = `https://example.test/a/${'deep/'.repeat(30)}page`;
  const link = `[the ${'very '.repeat(20)}long page](${address})`;
  const logged = times(120, (i) => `${tag('L', i)} ${'z '.repeat(i % 60)}${i % 2 ? link : address} ${LONG}→ yes`);
  const out = report(logged);
  assert.ok(size(out) <= BUDGET, `over budget: ${size(out)}`);
  const rest = out.split(link).join('').split(address).join('');
  assert.doesNotMatch(rest, /https:|\[the/, 'half a link or address');
});

// When the parts never shortened are over the budget, GitHub's limit less a margin is the ceiling.
test('RunReportSize_ProtectedPartsOverTheBudget_DecisionsAreNotAllDropped', () => {
  const logged = many('D', 100, `${'A long question, kept? '.repeat(5)}→ yes`);
  const out = report(logged, undefined, 'T'.repeat(50000));
  assert.ok(size(out) <= 65536 - 5000, `${size(out)}`);
  assert.doesNotMatch(out, /left out here/);
  for (let i = 0; i < 100; i++) lineWith(out, tag('D', i));
});

test('RunReportSize_ProtectedPartsOverEveryCeiling_NothingIsDropped', () => {
  const short = many('D', 30, 'Short? → yes');
  const out = report(short, undefined, 'T'.repeat(70000));
  assert.ok(out.endsWith(`## Decisions made on your behalf\n\n${short.map((l) => `- ${l}\n`).join('')}`), 'printed as written');
  assert.doesNotMatch(out, /shortened|left out/);
  const long = report(many('D', 30, `${LONG}→ yes`), undefined, 'T'.repeat(70000));
  for (let i = 0; i < 30; i++) assert.ok(lineWith(long, tag('D', i)).endsWith('… → yes'));
  assert.doesNotMatch(long, /left out here/);
});

// A standalone story's decisions are printed by the same script, within the same budget.
test('RunReportSize_AStandaloneStorysDecisions_AreShortenedToo', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-story-'));
  const logged = [gateLine(0, 'Which store?'), ...many('D', 300, `${LONG}→ yes`)];
  fs.mkdirSync(path.join(dir, 'tasks', 'stories', '201'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tasks', 'stories', '201', 'decisions-log.md'), logged.map((l) => `- ${l}\n`).join(''));
  const r = spawnSync(process.execPath, [SCRIPT, '--story', '201', '--decisions', '--root', dir], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(size(r.stdout) <= BUDGET, `over budget: ${size(r.stdout)}`);
  assert.match(r.stdout, /^.*shortened.* tasks\/stories\/201\/decisions-log\.md.*$/m);
  assert.match(r.stdout, /## Your answers at the plan gate\n\n- \[plan-gate\] Q0000 /);
  assert.match(r.stdout, /## Decisions made on your behalf\n\n- D0000 /);
  for (let i = 0; i < 300; i++) lineWith(r.stdout, tag('D', i));
});
