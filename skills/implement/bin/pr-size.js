// pr-size.js — GitHub's limit on a PR body, and how the run report's log lines are shortened to fit it.
// An answer or a decision is never cut: cut, it can read as something else.
//
// A length is counted in Unicode code points, the "characters" GitHub counts: an emoji is one, not the two
// UTF-16 units of `.length`. A line end counts too.

const BODY_LIMIT = 65536;
// What the report may take; the rest of the body (summary, criteria, review, proof) needs about 15,500.
const REPORT_BUDGET = 45000;
// The ceiling when the parts never shortened leave no way to keep within the budget.
const LAST_CEILING = BODY_LIMIT - 5000;
// The least that is kept of a line's question. It is long enough for "Story #<id>: Interface change —
// <module>" to keep a module name as long as "implement-planner-agent".
const MIN_QUESTION = 82;

// The ending of an answer that its heading already says, by list; it is the first thing left out.
const REPEATED = { answers: " (the person's answer at the plan gate)", pauses: " (the person's answer)" };
// A Markdown link or a bare address.
const LINK = /\[[^\]]*\]\([^)\s]*\)|<?https?:\/\/[^\s<>]+>?/g;

// What a log line opens with before its question: the dash, the mark of a person's answer, a story id.
const OPENING = /^- (?:\[(?:plan-gate|pause-\d+)\] )?(?:(?:Story )?#[\w.-]+: )?/;
// How the one bracket that may be shortened starts.
const REASON = /^\(reversible[;)]/;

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

// The " → " of a line outside code, and those of them outside parentheses too. Question and answer are
// surely told apart only when there is exactly one of the latter.
function arrows(line) {
  const code = codeSpans(line);
  const brackets = parenSpans(line);
  const outside = [...line.matchAll(/ → /g)].map((m) => m.index).filter((at) => !inside(code, at));
  return { outside, free: outside.filter((at) => !inside(brackets, at)) };
}

// A cut can move back to before an address or a tag. Where that leaves only the line's opening, so nothing
// of the question, the line stays whole.
function cutQuestion(line, cap) {
  const { free } = arrows(line);
  if (free.length !== 1) return line;
  const question = cut(line.slice(0, free[0]), cap);
  const kept = question.replace(/…`*$/, '');
  return kept.length > line.match(OPENING)[0].trimEnd().length ? `${question}${line.slice(free[0])}` : line;
}

// A decision's reason is the "(reversible; …)" or "(reversible)" part at its end, after something that
// stays; any other bracket is part of the answer. A line whose answer cannot be told apart is left whole.
function cutReason(line, cap) {
  const { outside, free } = arrows(line);
  if (outside.length && free.length !== 1) return line;
  const from = free.length ? free[0] + ' → '.length : '- '.length;
  const reason = parenSpans(line)
    .find((s) => s.end === line.length && line[s.start - 1] === ' ' && REASON.test(line.slice(s.start)));
  if (!reason || reason.start - 1 <= from) return line;
  return `${line.slice(0, reason.start + 1)}${cut(line.slice(reason.start + 1, -1), cap)})`;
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

// What is shortened after the endings, in order, each with the least it keeps.
const STEPS = [
  [(log, cap) => mapLog(log, (line) => cutQuestion(line, cap)), MIN_QUESTION],
  [(log, cap) => ({ ...log, decisions: log.decisions.map((line) => cutReason(line, cap)) }), 1],
];

const differs = (log, other) => Object.keys(log).some((name) => log[name].some((line, i) => line !== other[name][i]));

function noteFor(files, endingsLeftOut) {
  const endings = endingsLeftOut ? `, and no "(the person's answer…)" endings` : '';
  return `The log below is shortened ("…"${endings}) to fit GitHub's limit on a PR body. The full text is in ${files.join(' and ')}, on the computer that ran it.`;
}

// The report within `budget`, shortened only as far as needed; null when nothing can bring it there.
function fitWithin(budget, log, render, files) {
  const whole = render(log, '', 0);
  if (sizeOf(whole) <= budget) return whole;
  let shorter = withoutRepeated(log);
  const note = noteFor(files, differs(log, shorter));
  const fits = (candidate, leftOut = 0) => sizeOf(render(candidate, note, leftOut)) <= budget;
  const longest = Math.max(0, ...Object.values(log).flat().map(sizeOf));
  for (const [shorten, least] of STEPS) {
    const cap = largest(least, longest, (n) => fits(shorten(shorter, n)));
    if (cap !== null) return render(shorten(shorter, cap), note, 0);
    shorter = shorten(shorter, least);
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
  const trimmed = withoutRepeated(log);
  const least = STEPS.reduce((shorter, [shorten, keeps]) => shorten(shorter, keeps), trimmed);
  return render(least, differs(log, least) ? noteFor(files, differs(log, trimmed)) : '', 0);
}

module.exports = { BODY_LIMIT, fitReport, sizeOf };
