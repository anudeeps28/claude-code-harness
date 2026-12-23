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
function report(logged, storyLogged) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-size-'));
  const f = path.join(dir, 'tasks', 'features', '123');
  fs.mkdirSync(f, { recursive: true });
  fs.writeFileSync(path.join(f, 'feature-state.md'),
    '# Feature state — 123\n\nfeature: 123\n\n## Stories\n\nstory 201: status=committed title=Orders\n');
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
    assert.match(lineWith(out, tag('D', i)), / Which\? → a long choice .*…$/);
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
  assert.doesNotMatch(out, /\p{Surrogate}/u, 'half of a surrogate pair');
  const ids = new Set(out.match(/#\w+/g) || []);
  assert.deepStrictEqual([...ids].filter((id) => !['#201', '#6j2VQwhfrHJfqMm2'].includes(id)), [], 'a half #<id> link');
  for (const line of out.split('\n').filter((l) => l.startsWith('- Q'))) {
    const rest = line.replace(/(`+)(?:(?!\1(?!`))[\s\S])*?\1(?!`)/g, '');
    assert.doesNotMatch(rest, /`/, `an open code span: ${line}`);
    assert.doesNotMatch(rest, /<!--(?![\s\S]*-->)/, `an open comment: ${line}`);
  }
});
