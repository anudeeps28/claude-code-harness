// pr-size.js — GitHub's limit on a PR body, and how the run report's log lines are shortened to fit it.
//
// A length is counted in Unicode code points, the "characters" GitHub counts: an emoji is one, not the two
// UTF-16 units of `.length`. A line end counts too.

const BODY_LIMIT = 65536;
// What the report may take; the rest of the body (summary, criteria, review, proof) needs about 15,000.
const REPORT_BUDGET = 45000;
// The least that is kept of a line's question, and of its answer or decision. The first is long enough for
// "Story #<id>: Interface change — <module>" to keep a module name as long as "implement-planner-agent".
const MIN_QUESTION = 82;
const MIN_ANSWER = 100;

// The ending of an answer that its heading already says, by list; it is the first thing left out.
const REPEATED = { answers: " (the person's answer at the plan gate)", pauses: " (the person's answer)" };
// This one says something its heading does not, so it stays, also on an answer that is cut.
const RECOMMENDED = ' (recommended answer taken at the plan gate)';

const sizeOf = (text) => [...text].length;

const without = (line, ending) => (ending && line.endsWith(ending) ? line.slice(0, -ending.length) : line);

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

// The start of a text, ending at a word so no `#<id>` is halved. A very long word is cut inside.
function startOf(text, cap) {
  const head = [...text].slice(0, cap - 1).join('');
  if (/\s/.test(text.charAt(head.length))) return head.trimEnd();
  const atWord = head.replace(/\s+\S*$/, '');
  return atWord.length > head.length / 2 ? atWord : head.replace(/#\w*$/, '');
}

// At most `cap` characters of a text, ending in "…", with no comment, fold or code span left open.
function cut(text, cap) {
  if (sizeOf(text) <= cap) return text;
  let head = startOf(text, cap);
  const open = head.search(/<!--(?![\s\S]*-->)|<details(?![\s\S]*<\/details>)/i);
  if (open !== -1) head = head.slice(0, open);
  const span = codeSpans(text).find((s) => s.start < head.length && s.end > head.length);
  if (!span) return `${head}…`;
  head = head.replace(/`+$/, '');
  return `${head}…${span.start < head.length ? span.ticks : ''}`;
}

// A log line as [question, answer or decision], split at the last " → " outside code; the question is
// empty when there is none.
function parts(line) {
  const spans = codeSpans(line);
  const arrows = [...line.matchAll(/ → /g)].map((m) => m.index)
    .filter((at) => !spans.some((s) => at > s.start && at < s.end));
  const at = arrows.length ? arrows[arrows.length - 1] : -1;
  return at === -1 ? ['', line] : [line.slice(0, at), line.slice(at + 3)];
}

const cutQuestion = (line, cap) => {
  const [question, answer] = parts(line);
  return question ? `${cut(question, cap)} → ${answer}` : line;
};
const cutAnswer = (line, cap) => {
  const [question, answer] = parts(line);
  const ending = answer.endsWith(RECOMMENDED) ? RECOMMENDED : '';
  const shorter = `${cut(without(answer, ending), cap)}${ending}`;
  return question ? `${question} → ${shorter}` : shorter;
};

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

function noteFor(files, endingsLeftOut) {
  const endings = endingsLeftOut ? `, and no "(the person's answer…)" endings` : '';
  return `The log below is shortened ("…"${endings}) to fit GitHub's limit on a PR body. The full text is in ${files.join(' and ')}, on the computer that ran it.`;
}

// The report within REPORT_BUDGET, shortened only as far as needed. `log` is {answers, pauses, decisions},
// each a list of "- " lines; `render(log, note, leftOut)` is the report's text; `files` hold the full lines.
function fitReport(log, render, files) {
  const whole = render(log, '', 0);
  if (sizeOf(whole) <= REPORT_BUDGET) return whole;
  let shorter = withoutRepeated(log);
  const trimmed = Object.keys(log).some((name) => log[name].some((line, i) => line !== shorter[name][i]));
  const note = noteFor(files, trimmed);
  const fits = (candidate, leftOut = 0) => sizeOf(render(candidate, note, leftOut)) <= REPORT_BUDGET;
  if (trimmed && fits(shorter)) return render(shorter, note, 0);
  const longest = Math.max(0, ...Object.values(log).flat().map(sizeOf));
  for (const [shorten, least] of [[cutQuestion, MIN_QUESTION], [cutAnswer, MIN_ANSWER]]) {
    const at = (cap) => mapLog(shorter, (line) => shorten(line, cap));
    const cap = largest(least, longest, (n) => fits(at(n)));
    if (cap !== null) return render(at(cap), note, 0);
    shorter = at(least);
  }
  const total = shorter.decisions.length;
  const keeping = (n) => ({ ...shorter, decisions: shorter.decisions.slice(0, n) });
  const kept = largest(0, total, (n) => fits(keeping(n), total - n)) ?? 0;
  const text = render(keeping(kept), note, total - kept);
  // Nothing to shorten: the parts that are never shortened are over the budget by themselves.
  return text === render(log, note, 0) ? whole : text;
}

module.exports = { BODY_LIMIT, fitReport, sizeOf };
