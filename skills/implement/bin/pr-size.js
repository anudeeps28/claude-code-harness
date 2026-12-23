// pr-size.js — GitHub's limit on a PR body, and how the run report's log lines are shortened to fit it.
//
// A length is counted in Unicode code points, the "characters" GitHub counts: an emoji is one, not the two
// UTF-16 units of `.length`. A line end counts too.

const BODY_LIMIT = 65536;
// What the report may take; the rest of the body (summary, criteria, review, proof) needs about 15,000.
const REPORT_BUDGET = 45000;
// The ceiling when the parts never shortened leave no way to keep within the budget.
const LAST_CEILING = BODY_LIMIT - 5000;
// The least that is kept of a line's question, and of its answer or decision. The first is long enough for
// "Story #<id>: Interface change — <module>" to keep a module name as long as "implement-planner-agent".
const MIN_QUESTION = 82;
const MIN_ANSWER = 100;

// The ending of an answer that its heading already says, by list; it is the first thing left out.
const REPEATED = { answers: " (the person's answer at the plan gate)", pauses: " (the person's answer)" };
// This one says something its heading does not, so it stays, also on an answer that is cut.
const RECOMMENDED = ' (recommended answer taken at the plan gate)';

// A word that turns an answer round, with the word it turns.
const NEGATION = /(?:\b(?:not|never|no|nothing|neither|nor|without)\b|n't\b)(?:\s+\S+)?/gi;
// How far into an answer such a word is still kept whole; further on, keeping it would cost the other lines.
const NOT_REACH = 300;
// A Markdown link or a bare address.
const LINK = /\[[^\]]*\]\([^)\s]*\)|<?https?:\/\/[^\s<>]+>?/g;

const sizeOf = (text) => [...text].length;

const without = (line, ending) => (ending && line.endsWith(ending) ? line.slice(0, -ending.length) : line);

const inside = (spans, at) => spans.some((s) => at > s.start && at < s.end);

// The code spans of a line: where each starts and ends, and its run of backticks.
function codeSpans(text) {
  const spans = [];
  const runs = [...text.matchAll(/`+/g)];
  for (let i = 0; i < runs.length; i++) {
    const close = runs.findIndex((r, j) => j > i && r[0].length === runs[i][0].length);
    if (close === -1) continue;
    spans.push({ start: runs[i].index, end: runs[close].index + runs[close][0].length, ticks: runs[i][0] });
    i = close;
  }
  return spans;
}

// The matched parentheses of a line, outside code; one with no partner is only text.
function parenSpans(text) {
  const code = codeSpans(text);
  const open = [];
  const spans = [];
  for (const { 0: mark, index } of text.matchAll(/[()]/g)) {
    if (inside(code, index)) continue;
    if (mark === '(') open.push(index);
    else if (open.length) spans.push({ start: open.pop(), end: index + 1 });
  }
  return spans;
}

// The start of a text, ending at a word so no `#<id>` is halved. A very long word is cut inside.
function startOf(text, cap) {
  const head = [...text].slice(0, cap - 1).join('');
  if (/\s/.test(text.charAt(head.length))) return head.trimEnd();
  const atWord = head.replace(/\s+\S*$/, '');
  return atWord.length > head.length / 2 ? atWord : head.replace(/#\w*$/, '');
}

// The start of a text, moved back to before a link, or a comment or fold left open, that it ends in.
function safeStart(text, cap) {
  let head = startOf(text, cap);
  const link = [...text.matchAll(LINK)].find((m) => m.index < head.length && m.index + m[0].length > head.length);
  if (link) head = head.slice(0, link.index).trimEnd();
  // A tag written inside code opens nothing.
  const prose = codeSpans(text).reduce((t, s) => t.slice(0, s.start) + '`'.repeat(s.end - s.start) + t.slice(s.end), text);
  const open = prose.slice(0, head.length).search(/<!--(?![\s\S]*-->)|<details(?![\s\S]*<\/details>)/i);
  return open === -1 ? head : head.slice(0, open);
}

// At most `cap` characters of a text, ending in "…", with no link halved and nothing left open.
function cut(text, cap) {
  if (sizeOf(text) <= cap) return text;
  let head = safeStart(text, cap);
  const span = codeSpans(text).find((s) => s.start < head.length && s.end > head.length);
  if (!span) return `${head}…`;
  head = head.replace(/`+$/, '');
  return `${head}…${span.start < head.length ? span.ticks : ''}`;
}

// Cut, but not before what a "not" (or the like) turns round, when that ends within NOT_REACH characters:
// more than `cap` is kept instead.
function cutKeepingNot(text, cap) {
  const reaches = [...text.matchAll(NEGATION)].map((m) => sizeOf(text.slice(0, m.index + m[0].length)) + 2);
  return cut(text, Math.max(cap, ...reaches.filter((n) => n <= NOT_REACH)));
}

// An answer or decision at about `cap` characters: its reason, the part in parentheses at its end, is cut
// first, and the answer itself only when that is not enough.
function cutDecision(text, cap) {
  if (sizeOf(text) <= cap) return text;
  const reason = parenSpans(text).find((s) => s.end === text.length && text[s.start - 1] === ' ');
  if (!reason) return cutKeepingNot(text, cap);
  const answer = text.slice(0, reason.start - 1);
  const room = cap - sizeOf(answer) - 3;
  if (room > 0) return `${answer} (${cut(text.slice(reason.start + 1, -1), room)})`;
  return `${cutKeepingNot(answer, cap - 4)} (…)`;
}

// Where a log line's " → " is: the last one outside code and parentheses, or else the last outside code;
// -1 when there is none. It is `clear` when only one can be the separator of question and answer.
function separator(line) {
  const code = codeSpans(line);
  const brackets = parenSpans(line);
  const outside = [...line.matchAll(/ → /g)].map((m) => m.index).filter((at) => !inside(code, at));
  const free = outside.filter((at) => !inside(brackets, at));
  return { at: (free.length ? free : outside).at(-1) ?? -1, clear: free.length === 1 };
}

// Only a question that surely ends where the answer starts is shortened; the answer is never what is lost.
function cutQuestion(line, cap) {
  const { at, clear } = separator(line);
  return clear ? `${cut(line.slice(0, at), cap)}${line.slice(at)}` : line;
}

// What follows the separator is cut, and nothing before it; a line with none is cut at its end.
function cutAnswer(line, cap) {
  const { at } = separator(line);
  const from = at === -1 ? 0 : at + 3;
  const answer = line.slice(from);
  const ending = answer.endsWith(RECOMMENDED) ? RECOMMENDED : '';
  return `${line.slice(0, from)}${cutDecision(without(answer, ending), cap)}${ending}`;
}

// The largest number from `low` to `high` that passes `fits`, which holds up to some number and not above
// it; null when even `low` does not.
function largest(low, high, fits) {
  if (!fits(low)) return null;
  let [yes, no] = [low, high + 1];
  while (no - yes > 1) {
    const mid = Math.floor((yes + no) / 2);
    if (fits(mid)) yes = mid; else no = mid;
  }
  return yes;
}

const mapLog = (log, change) => Object.fromEntries(Object.entries(log).map(([name, list]) => [name, list.map(change)]));

const withoutRepeated = (log) => Object.fromEntries(Object.entries(log)
  .map(([name, list]) => [name, list.map((line) => without(line, REPEATED[name]))]));

const differs = (log, other) => Object.keys(log).some((name) => log[name].some((line, i) => line !== other[name][i]));

function noteFor(files, endingsLeftOut) {
  const endings = endingsLeftOut ? `, and no "(the person's answer…)" endings` : '';
  return `The log below is shortened ("…"${endings}) to fit GitHub's limit on a PR body. The full text is in ${files.join(' and ')}, on the computer that ran it.`;
}

// Every line at its shortest, none left out.
const shortest = (log) => mapLog(mapLog(withoutRepeated(log), (line) => cutQuestion(line, MIN_QUESTION)),
  (line) => cutAnswer(line, MIN_ANSWER));

// The report within `budget`, shortened only as far as needed; null when nothing can bring it there.
function fitWithin(budget, log, render, files) {
  const whole = render(log, '', 0);
  if (sizeOf(whole) <= budget) return whole;
  let shorter = withoutRepeated(log);
  const note = noteFor(files, differs(log, shorter));
  const fits = (candidate, leftOut = 0) => sizeOf(render(candidate, note, leftOut)) <= budget;
  const longest = Math.max(0, ...Object.values(log).flat().map(sizeOf));
  for (const [shorten, least] of [[cutQuestion, MIN_QUESTION], [cutAnswer, MIN_ANSWER]]) {
    const at = (cap) => mapLog(shorter, (line) => shorten(line, cap));
    const cap = largest(least, longest, (n) => fits(at(n)));
    if (cap !== null) return render(at(cap), note, 0);
    shorter = at(least);
  }
  const total = shorter.decisions.length;
  const keeping = (n) => ({ ...shorter, decisions: shorter.decisions.slice(0, n) });
  const kept = largest(0, total, (n) => fits(keeping(n), total - n));
  return kept === null ? null : render(keeping(kept), note, total - kept);
}

// The report for a PR body. `log` is {answers, pauses, decisions}, each a list of "- " lines;
// `render(log, note, leftOut)` is the report's text; `files` hold the full lines.
function fitReport(log, render, files) {
  const fitted = fitWithin(REPORT_BUDGET, log, render, files) ?? fitWithin(LAST_CEILING, log, render, files);
  if (fitted !== null) return fitted;
  // The parts never shortened are too long by themselves: leaving decisions out would not help.
  const least = shortest(log);
  return render(least, differs(log, least) ? noteFor(files, differs(log, withoutRepeated(log))) : '', 0);
}

module.exports = { BODY_LIMIT, fitReport, sizeOf };
