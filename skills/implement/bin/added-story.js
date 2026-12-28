// added-story.js — adds one story to a Feature whose plan is approved: to repair a test the run did not break,
// or because the person asked for it (`wanted`), and takes the latter back before its approval (private to
// this bin/; feature-state.js owns the commands and exports `addStory`).
//
// addStory and dropStory take the texts of feature-state.md, plan.md and stories.json and what is being added, and return
// new texts, or { refused: why }. They read and write no file, and no approved section of the plan changes:
// a new section is only ever appended, with a wanted story's row in "## Coverage".

const { validId } = require('./questions.js');
const { storySections, parseCriteria } = require('./proof-check.js');
const { compare, norm } = require('./source-lines.js');
const { namesTest } = require('./red-tests.js');

const MAX_POINTS = 3;
const NOT_STARTED = ['pending', 'held'];
// The options of a question that put stories in this Feature. No other answer adds a second or bigger one.
const STORY_OPTIONS = ['one-story', 'stories-here'];

const eolOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n');
const linesOf = (text) => String(text).replace(/\r/g, '').split('\n');

// The lines of a text, each keeping its own line end: a file may mix CRLF and LF. `bare` is a line without it.
const rawLines = (text) => String(text).split(/(?<=\n)/);
const bare = (line) => line.replace(/\r?\n$/, '');

// `lines` (raw) with `added` (bare) after line `at`, ended as that line is, else with `eol`.
function insertAfter(lines, at, added, eol) {
  const end = lines[at].slice(bare(lines[at]).length);
  const ended = end ? added.map((l) => `${l}${end}`) : added.map((l, i) => `${l}${i < added.length - 1 ? eol : ''}`);
  return [...lines.slice(0, at), end ? lines[at] : `${lines[at]}${eol}`, ...ended, ...lines.slice(at + 1)];
}

// {title, points, lines} of the drafted section, with the real id in its heading, or {refused}.
function readDraft(draft, id) {
  const lines = linesOf(draft);
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const head = (lines[0] || '').match(/^## Story #(\S+)\s+[—–-]\s+(.*\S)\s*$/);
  if (!head) return { refused: 'the section must start with "## Story #new — <title>"' };
  if (head[1] !== 'new' && head[1] !== id) return { refused: `the section is for id #${head[1]}, not #${id}` };
  let fenced = false;
  const unfenced = [];
  for (const line of lines.slice(1)) {
    if (line.startsWith('```')) fenced = !fenced;
    else if (!fenced) {
      if (/^##? /.test(line)) return { refused: 'the file must hold one story section and no other "#" or "##" heading' };
      unfenced.push(line);
    }
  }
  if (fenced) return { refused: 'the section ends inside a code fence; close it first' };
  const points = unfenced.map((l) => l.match(/^\*\*Points:\*\*\s*(\d+)(?=$|\s|[(,;])/)).find(Boolean);
  if (!points || Number(points[1]) < 1) return { refused: 'the section has no "**Points:** <n>" line with a whole number of points' };
  return { title: head[2], points: Number(points[1]), lines: [`## Story #${id} — ${head[2]}`, ...lines.slice(1)] };
}

// The plan with the section appended, or unchanged when an earlier, half-done add already appended it.
function withSection(plan, lines, id) {
  const written = storySections(plan).filter((s) => s.sid === id);
  if (written.length) {
    // The whole section, heading and body, trailing blank lines aside: a shorter draft is another text.
    const same = written.length === 1 && linesOf(plan).includes(lines[0])
      && written[0].text.trimEnd() === lines.slice(1).join('\n').trimEnd();
    return same ? { plan } : { refused: `plan.md already has another section for story #${id}` };
  }
  const eol = eolOf(plan);
  const next = `${plan}${plan.endsWith('\n') ? '' : eol}${eol}${lines.join(eol)}${eol}`;
  return storySections(next).some((s) => s.sid === id) ? { plan: next } : { refused: 'plan.md ends inside a code fence; close it first' };
}

// The row goes before the first story not yet started; added rows keep the order they were added in. Once
// the panel has run (panel-head is saved) the phase goes back to reviewing, in the same write as the row.
function withRow(state, { header, stories: rows }, row) {
  const eol = eolOf(state);
  const lines = linesOf(state);
  const before = rows.find((s) => NOT_STARTED.includes(s.status) && s.added === undefined);
  const lastRow = lines.reduce((at, l, i) => (l.startsWith('story ') ? i : at), -1);
  const end = lastRow === -1 ? lines.length : lastRow + 1;
  const at = before ? lines.findIndex((l) => l.startsWith(`story ${before.id}:`)) : end;
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  return [...lines.slice(0, at), row, ...lines.slice(at)]
    .map((l) => {
      if (l.startsWith('updated: ')) return `updated: ${now}`;
      return header['panel-head'] && l.startsWith('phase: ') ? 'phase: reviewing' : l;
    })
    .join(eol);
}

// Only a person lets a run add a second story, or one of more than 3 points: a question that names the
// test, answered with an option that says so. A custom answer is never one.
function needsAnswer(rows, points, { repairs, questions, answered }) {
  const why = [
    rows.some((s) => s.added !== undefined) && 'a story was already added to this Feature',
    points > MAX_POINTS && `the story is ${points} points, more than ${MAX_POINTS}`,
  ].filter(Boolean);
  if (!why.length) return null;
  const q = questions.find((x) => x && x.id === answered);
  if (q && STORY_OPTIONS.includes(q.answer) && namesTest(q.text, repairs)) return null;
  return `${why.join(' and ')}: it takes --answered <id> of a question that names ${repairs} in backticks, answered ${STORY_OPTIONS.join(' or ')}`;
}

// The person's words on one line with no control character: they can start no heading, row or key of a file.
// eslint-disable-next-line no-control-regex
const oneLine = (text) => String(text).replace(/\s+/g, ' ').replace(/[\x00-\x1f\x7f]/g, '').trim();

// Added rows of the person's stories wait, and nothing is built, until `approve` removes `waiting`.
const awaitsApproval = (header, rows) => header['plan-approved'] === 'no' && rows.some((s) => s.waiting === 'yes');

// {id, n}: the first tagged criterion of the section that is the words and nothing else, or null.
function quoting(section, words) {
  for (const c of parseCriteria(section) || []) {
    const m = c.text.match(/^\[([A-Za-z0-9][A-Za-z0-9._-]*)\]\s*(.*)$/);
    if (m && norm(m[2]) === norm(words)) return { id: m[1], n: c.n };
  }
  return null;
}

// The ticket with the words as its source line, whatever it held kept; unchanged when the line is there.
function withSourceLine(ticket, id, words) {
  const line = `- [${id}] ${words}`;
  if (linesOf(ticket).includes(line)) return ticket;
  const eol = eolOf(ticket);
  const fences = linesOf(ticket).filter((l) => l.trimStart().startsWith('```')).length;
  const close = fences % 2 ? `\`\`\`${eol}` : '';
  const gap = ticket === '' ? '' : `${ticket.endsWith('\n') ? '' : eol}${close}${eol}`;
  return `${ticket}${gap}${['## Source requirements', 'Source: the person\'s own words', line].join(eol)}${eol}`;
}

// The index of every line outside a code fence that starts a "## " heading.
function headingsAt(lines) {
  let fenced = false;
  return lines.flatMap((line, i) => {
    if (line.startsWith('```')) fenced = !fenced;
    return !fenced && /^## /.test(line) ? [i] : [];
  });
}

// {start, end} of the part under the first heading that matches, the heading included; null when none does.
function partOf(lines, pattern) {
  const headings = headingsAt(lines);
  const start = headings.find((i) => pattern.test(lines[i]));
  if (start === undefined) return null;
  const end = headings.find((i) => i > start);
  return { start, end: end === undefined ? lines.length : end };
}

const COVERAGE = /^## Coverage\s*$/;
const COVERAGE_HEAD = ['## Coverage', '', '| Id | Requirement | Mapped to |', '|---|---|---|'];

// The plan with the row after the last one of its "## Coverage" table, or in a new table at the end.
function withCoverage(plan, id, words, mapped) {
  const eol = eolOf(plan);
  const lines = rawLines(plan);
  const row = `| ${id} | ${words.replace(/\|/g, '\\|')} | ${mapped} |`;
  const at = partOf(lines.map(bare), COVERAGE);
  if (!at) {
    const gap = plan.endsWith('\n') ? '' : eol;
    return { plan: `${plan}${gap}${eol}${[...COVERAGE_HEAD, row].join(eol)}${eol}` };
  }
  const part = lines.slice(at.start, at.end).map(bare);
  const there = part.find((l) => l.startsWith(`| ${id} |`));
  if (there) return there === row ? { plan } : { refused: `the plan's Coverage already has another row [${id}]; give the line a new id` };
  const last = at.start + part.reduce((found, l, i) => (l.trim().startsWith('|') ? i : found), 0);
  return { plan: insertAfter(lines, last, [row], eol).join('') };
}

// Header lines set to a value, or removed (null). A key that is not there goes after "plan-approved".
function withHeader(state, changes) {
  const eol = eolOf(state);
  return Object.entries(changes).reduce((lines, [key, value]) => {
    const at = lines.findIndex((l) => l.startsWith(`${key}: `));
    const line = value === null ? [] : [`${key}: ${value}`];
    if (at !== -1) return [...lines.slice(0, at), ...line, ...lines.slice(at + 1)];
    const after = lines.findIndex((l) => l.startsWith('plan-approved: ')) + 1;
    return [...lines.slice(0, after), ...line, ...lines.slice(after)];
  }, state.split(eol)).join(eol);
}

const answered = (q) => Boolean(q) && q.answer !== null && q.answer !== undefined;

// The state with the plan gate open again; what the header was is saved by the first add only, with the ids
// of the questions already answered then: they are no answers of this gate (approve.js).
function atGate(state, header, asked) {
  const before = header['plan-approved'] === 'yes'
    ? {
      'before-add': `${header.phase || 'coding'} ${header['gate-shown'] || '-'}`,
      'asked-before': asked.filter(answered).map((q) => q.id).join(' ') || null,
    } : {};
  return withHeader(state, { ...before, 'plan-approved': 'no', 'gate-shown': 'no', phase: 'planning' });
}

function readList(stories) {
  try {
    const list = JSON.parse(stories);
    return Array.isArray(list) ? list : null;
  } catch {
    return null; // said by the caller as a refusal
  }
}

// Why this story cannot be added at all, or null.
function cannotAdd(header, rows, { id, repairs, records, wanted }) {
  if (!validId(id) || id === 'new') return `not a story id: ${JSON.stringify(id)}`;
  const approved = header['plan-approved'] === 'yes' || (wanted !== undefined && awaitsApproval(header, rows));
  if (!approved) return 'the Feature plan is not approved';
  if (rows.some((s) => s.id === id)) return `story #${id} is already in the Feature`;
  if (wanted === undefined && !records.some((r) => r.test === repairs && r.origin === 'main')) {
    return `red-tests.json has no record of ${repairs} as broken on main; judge it with red-tests.js first`;
  }
  return null;
}

// The plan and ticket of a wanted story: its section, then its source line and Coverage row.
function wantedTexts(draft, appended, { id, wanted, ticket }) {
  const words = oneLine(wanted);
  if (!words) return { refused: 'the words are empty' };
  const section = draft.lines.slice(1).join('\n');
  const found = quoting(section, words);
  if (!found) return { refused: 'no acceptance criterion of the section quotes the person\'s words, word for word, after its "[<id>]" tag' };
  const covered = withCoverage(appended, found.id, words, `#${id} AC${found.n}`);
  if (covered.refused) return covered;
  const source = withSourceLine(ticket, found.id, words);
  const problems = compare(source, section);
  return problems.length ? { refused: problems[0] } : { plan: covered.plan, ticket: source };
}

/**
 * @param {{parseState: Function, clean: Function}} helpers feature-state.js's own reader and value cleaner
 * @param {{id: string, section: string, questions: object[], repairs?: string, records?: object[],
 *   answered?: string, wanted?: string, ticket?: string}} added  `wanted` in place of `repairs`
 * @returns {{state: string, plan: string, stories: string, ticket?: string} | {refused: string}}
 */
function addStory({ parseState, clean }, state, plan, stories, added) {
  const { id, section, repairs, wanted } = added;
  const parsed = parseState(state);
  const { header, stories: rows } = parsed;
  const why = cannotAdd(header, rows, added);
  if (why) return { refused: why };
  const draft = readDraft(section, id);
  if (draft.refused) return draft;
  const unanswered = wanted === undefined ? needsAnswer(rows, draft.points, added) : null;
  if (unanswered) return { refused: unanswered };

  const list = readList(stories);
  if (!list) return { refused: 'stories.json is not a JSON array' };
  const listed = list.some((s) => s && String(s.id) === id);
  const appended = withSection(plan, draft.lines, id);
  if (appended.refused) return appended;
  if (listed && appended.plan !== plan) return { refused: `stories.json already has story #${id}` };
  const texts = wanted === undefined ? { plan: appended.plan } : wantedTexts(draft, appended.plan, added);
  if (texts.refused) return texts;

  const value = (v) => clean(v, true);
  const mark = wanted === undefined ? `added=${value(repairs)}` : 'waiting=yes';
  const row = `story ${id}: status=pending title=${value(draft.title)} blockers= attempts=0 ${mark} points=${draft.points}`;
  const entry = { id, title: clean(draft.title), state: 'OPEN', blockers: [] };
  // A wanted story goes after every other one; a repair goes before the first not started.
  const placed = withRow(state, wanted === undefined ? parsed : { header: {}, stories: [] }, row);
  return {
    ...texts,
    state: wanted === undefined ? placed : atGate(placed, header, added.questions),
    stories: listed ? stories : `${JSON.stringify([...list, entry], null, 2)}\n`,
  };
}

const draftIsFor = (draft, sid) => (linesOf(draft).find((l) => l.trim()) || '').startsWith(`## Story #${sid} `);

// The plan without the story's section and its Coverage rows: byte for byte what it was before the add.
function withoutStory(plan, sid) {
  let lines = rawLines(plan);
  const blankBefore = (all, at) => (bare(all[at - 1] || '') === '' ? at - 1 : at);
  const at = partOf(lines.map(bare), new RegExp(`^## Story #${sid.replace(/\./g, '\\.')}(\\s|$)`));
  if (at && at.end < lines.length) lines = [...lines.slice(0, at.start), ...lines.slice(at.end)];
  // The last part goes with the blank line that set it apart.
  else if (at) lines = lines.slice(0, blankBefore(lines, at.start));
  const table = partOf(lines.map(bare), COVERAGE);
  if (!table) return lines.join('');
  const theirs = (l) => l.startsWith('| ') && bare(l).split(/(?<!\\)\|/).slice(-2)[0].trim().startsWith(`#${sid} `);
  const kept = lines.filter((l, i) => !(i > table.start && i < table.end && theirs(l)));
  // A table the add made is empty again, and goes.
  const left = partOf(kept.map(bare), COVERAGE);
  const empty = kept.slice(left.start, left.end).map(bare).join('\n').trimEnd() === COVERAGE_HEAD.join('\n');
  if (!empty || left.end < kept.length) return kept.join('');
  return kept.slice(0, blankBefore(kept, left.start)).join('');
}

/**
 * Takes back a wanted story that still waits at its gate.
 * @returns {{state: string, plan: string, stories: string} | {refused: string}}
 */
function dropStory({ parseState }, state, plan, stories, sid) {
  const { header, stories: rows } = parseState(state);
  const row = rows.find((s) => s.id === sid);
  if (!awaitsApproval(header, rows) || !row || row.waiting !== 'yes') {
    return { refused: `story #${sid} is not an added story waiting at its plan gate` };
  }
  const list = readList(stories);
  if (!list) return { refused: 'stories.json is not a JSON array' };
  const eol = eolOf(state);
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const without = state.split(eol).filter((l) => !l.startsWith(`story ${sid}:`))
    .map((l) => (l.startsWith('updated: ') ? `updated: ${now}` : l)).join(eol);
  const others = rows.some((s) => s.id !== sid && s.waiting === 'yes');
  const [phase, gate] = (header['before-add'] || 'coding yes').split(' ');
  const back = {
    'plan-approved': 'yes', 'gate-shown': gate === '-' ? null : gate, phase, 'before-add': null, 'asked-before': null,
  };
  return {
    state: others ? without : withHeader(without, back),
    plan: withoutStory(plan, sid),
    stories: `${JSON.stringify(list.filter((s) => String(s && s.id) !== sid), null, 2)}\n`,
  };
}

module.exports = { addStory, dropStory, awaitsApproval, draftIsFor, oneLine, rawLines, bare, insertAfter };
