// added-story.js — adds one story to a running Feature, to repair a test the run did not break (private to
// this bin/; feature-state.js owns the `add-story` command and exports `addStory`).
//
// addStory takes the texts of feature-state.md, plan.md and stories.json and what is being added, and returns
// new texts, or { refused: why }. It reads and writes no file, and no approved section of the plan changes:
// the new section is only ever appended.

const { validId } = require('./questions.js');
const { storySections } = require('./proof-check.js');
const { namesTest } = require('./red-tests.js');

const MAX_POINTS = 3;
const NOT_STARTED = ['pending', 'held'];
// The options of a question that put stories in this Feature. No other answer adds a second or bigger one.
const STORY_OPTIONS = ['one-story', 'stories-here'];

const eolOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n');
const linesOf = (text) => String(text).replace(/\r/g, '').split('\n');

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

/**
 * @param {{parseState: Function, clean: Function}} helpers feature-state.js's own reader and value cleaner
 * @param {{id: string, section: string, repairs: string, records: object[], questions: object[], answered?: string}} added
 * @returns {{state: string, plan: string, stories: string} | {refused: string}}
 */
function addStory({ parseState, clean }, state, plan, stories, added) {
  const { id, section, repairs, records } = added;
  if (!validId(id) || id === 'new') return { refused: `not a story id: ${JSON.stringify(id)}` };
  const parsed = parseState(state);
  const { header, stories: rows } = parsed;
  if (header['plan-approved'] !== 'yes') return { refused: 'the Feature plan is not approved' };
  if (rows.some((s) => s.id === id)) return { refused: `story #${id} is already in the Feature` };
  if (!records.some((r) => r.test === repairs && r.origin === 'main')) {
    return { refused: `red-tests.json has no record of ${repairs} as broken on main; judge it with red-tests.js first` };
  }
  const draft = readDraft(section, id);
  if (draft.refused) return draft;
  const unanswered = needsAnswer(rows, draft.points, added);
  if (unanswered) return { refused: unanswered };

  let list;
  try { list = JSON.parse(stories); } catch { list = null; }
  if (!Array.isArray(list)) return { refused: 'stories.json is not a JSON array' };
  const listed = list.some((s) => s && String(s.id) === id);
  const appended = withSection(plan, draft.lines, id);
  if (appended.refused) return appended;
  if (listed && appended.plan !== plan) return { refused: `stories.json already has story #${id}` };

  const value = (v) => clean(v, true);
  const row = `story ${id}: status=pending title=${value(draft.title)} blockers= attempts=0 added=${value(repairs)} points=${draft.points}`;
  const entry = { id, title: clean(draft.title), state: 'OPEN', blockers: [] };
  return {
    state: withRow(state, parsed, row),
    plan: appended.plan,
    stories: listed ? stories : `${JSON.stringify([...list, entry], null, 2)}\n`,
  };
}

module.exports = { addStory };
