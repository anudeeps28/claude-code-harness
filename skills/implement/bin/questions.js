#!/usr/bin/env node
// questions.js — write and check the questions a run asks a person (D15.1).
//
// The questions live in <root>/tasks/features/<fid>/questions.json (a Feature run) or
// <root>/tasks/stories/<id>/questions.json (a story run): a JSON array, one entry per question.
// A run records a question only through this script, which refuses a malformed entry before it
// reaches the file.
//
// Usage (every command takes --root <dir>, default the current directory, and exactly one of
// --feature <fid> or --story <id>):
//   add      <entry.json | ->   reads one entry (a file, or stdin for "-"), checks it, refuses a duplicate
//                               question id, appends it with "answer": null when it has none. A missing
//                               file is created. Any problem: nothing is written.
//   answer   --question <qid> (--option <oid> | --custom <text>)
//                               sets the answer to the option id or {"custom": <text>}; a later answer
//                               replaces an earlier one. An unknown question or option, or an empty
//                               custom text, writes nothing.
//   list                        one line per question: "<qid> answered: <oid | "custom text"> recommended: <oid>" (a custom answer is quoted, `"` escaped)
//                               or "<qid> unanswered recommended: <oid>"; "none" when there is no file.
//   validate                    checks every entry and that question ids are unique; silent when fine.
//   from-plan <plan.md>         reads the "**Open questions:**" list of every "## Story #<sid>" section in the
//                               planner's option format (a numbered "<n>. <question> — Recommended: <answer>"
//                               line, then per option "- Option <oid>: <label>" with " (recommended)" on one,
//                               and "- Means:", "- Pros:", "- Cons:" ("; "-separated), "- Pick if:", "- Skip if:").
//                               Each becomes an entry with id "<sid>.<n>"; every entry is checked, and any
//                               refusal is named ("<sid>.<n>: option <oid> has no skipIf") with nothing written.
//                               "none" adds nothing. Any other non-blank line in that list (a wrapped continuation,
//                               say) is a refusal ("<sid>: unparsed line "<text>""). A re-run drops every entry whose id
//                               starts "<sid>." for each story section in the plan, then adds the new set; it keeps a
//                               saved answer only when its option id still exists and the question text is unchanged.
//                               Other entries (pause-<n>, ...) are untouched. The entry also carries a
//                               "recommendedAnswer" key (the text after "— Recommended:"); an empty one is a refusal
//                               ("<sid>.<n>: no recommended answer").
//
// Exit codes: 0 done, 1 a problem with the entry or file (one problem per line), 2 a usage error
// (bad or missing arguments, a scope id that is not a plain id).
//
// Streams: every problem goes to stderr, except `validate`, which prints its problems on stdout
// (its output is the report) and exits 1. `list` refuses a file with any problem, as `validate` would.
// The file assumes one writer at a time (one session per Feature); there is no lock.
//
// Unknown keys on an entry (kind, files, ...) are kept and never refused.
// Required by the other scripts of the same Feature: validId, readQuestions, checkFile, unanswered,
// recommendedOption, writeQuestions, writeFileAtomic, stateFolder.

const fs = require('node:fs');
const path = require('node:path');

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const OPTION_TEXT_FIELDS = ['id', 'label', 'means', 'pickIf', 'skipIf'];
const OPTION_LIST_FIELDS = ['pros', 'cons'];

class UsageError extends Error {}

function isText(v) {
  return typeof v === 'string' && v.trim() !== '';
}

// The one id check of the implement scripts. ID_PATTERN allows dots, so ".." alone would pass it; an id
// that reaches a path must never climb out of tasks/.
function validId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id) && !id.includes('..');
}

// The state folder of a Feature ({feature}) or of a standalone story ({story}).
function stateFolder(root, scope) {
  const folder = scope.feature !== undefined ? ['features', scope.feature] : ['stories', scope.story];
  return path.join(root, 'tasks', ...folder);
}

const questionsFile = (root, scope) => path.join(stateFolder(root, scope), 'questions.json');

// The parsed array, [] when there is no file, null when the file cannot be read as JSON.
function readQuestions(root, scope) {
  const file = questionsFile(root, scope);
  if (!fs.existsSync(file)) return [];
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// Writes text to a temp file beside the target, then renames it over the target; the temp file is
// removed when either step fails. The folder is made when it is missing.
function writeFileAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

function writeQuestions(root, scope, list) {
  writeFileAtomic(questionsFile(root, scope), `${JSON.stringify(list, null, 2)}\n`);
}

function optionProblems(o, index) {
  if (o === null || typeof o !== 'object') return [`option #${index + 1} is not an object`];
  const name = isText(o.id) ? o.id : `#${index + 1}`;
  const missing = OPTION_TEXT_FIELDS.filter((f) => !isText(o[f])).map((f) => `option ${name} has no ${f}`);
  const empty = OPTION_LIST_FIELDS.filter((f) => !Array.isArray(o[f]) || o[f].length === 0)
    .map((f) => `option ${name} needs at least one ${f} item`);
  return [...missing, ...empty];
}

function duplicateOptionIds(options) {
  const seen = new Set();
  const dups = [];
  for (const o of options) {
    if (!o || !isText(o.id)) continue;
    if (seen.has(o.id) && !dups.includes(o.id)) dups.push(o.id);
    seen.add(o.id);
  }
  return dups.map((id) => `duplicate option id ${id}`);
}

function recommendedProblems(options) {
  const count = options.filter((o) => o && o.recommended === true).length;
  if (count === 0) return ['no recommended option'];
  return count > 1 ? ['more than one recommended option'] : [];
}

function answerProblems(q, options) {
  const a = q.answer;
  if (a === undefined || a === null) return [];
  if (typeof a === 'object' && !Array.isArray(a) && 'custom' in a) {
    return isText(a.custom) ? [] : ['custom answer is empty'];
  }
  const ids = options.map((o) => o && o.id);
  return typeof a === 'string' && ids.includes(a) ? [] : [`answer ${JSON.stringify(a)} is not one of its options`];
}

function idProblem(q) {
  if (q.id === undefined) return 'no id';
  return isText(q.id) && !/\s/.test(q.id) ? null : 'bad id';
}

// Every problem with one entry, each prefixed "<qid>: " (or "(no id): ").
function checkEntry(q) {
  if (q === null || typeof q !== 'object' || Array.isArray(q)) return ['(no id): not an object'];
  const prefix = isText(q.id) ? q.id : '(no id)';
  const options = Array.isArray(q.options) ? q.options : [];
  const problems = [
    ...(idProblem(q) ? [idProblem(q)] : []),
    ...(isText(q.text) ? [] : ['no text']),
    ...(options.length < 2 ? ['fewer than 2 options'] : []),
    ...(options.length >= 2 ? options.flatMap(optionProblems) : []),
    ...duplicateOptionIds(options),
    ...(options.length >= 2 ? recommendedProblems(options) : []),
    ...answerProblems(q, options),
  ];
  return problems.map((p) => `${prefix}: ${p}`);
}

function duplicateQuestionIds(list) {
  const seen = new Set();
  const dups = [];
  for (const q of list) {
    const id = q && q.id;
    if (!isText(id)) continue;
    if (seen.has(id) && !dups.includes(id)) dups.push(id);
    seen.add(id);
  }
  return dups.map((id) => `${id}: duplicate question id`);
}

function checkFile(list) {
  if (!Array.isArray(list)) return ['questions.json: not a JSON array'];
  return [...list.flatMap(checkEntry), ...duplicateQuestionIds(list)];
}

function recommendedOption(q) {
  if (q === null || typeof q !== 'object') return undefined;
  const rec = (Array.isArray(q.options) ? q.options : []).find((o) => o && o.recommended === true);
  return rec ? rec.id : undefined;
}

function unanswered(list) {
  return list.filter((q) => !q || q.answer === null || q.answer === undefined);
}

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-' || !a.startsWith('--')) {
      positional.push(a);
    } else {
      if (i + 1 >= argv.length) throw new UsageError(`${a} needs a value`);
      flags[a.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return { flags, positional };
}

function resolveScope(flags) {
  const hasF = flags.feature !== undefined;
  const hasS = flags.story !== undefined;
  if (hasF === hasS) throw new UsageError('give exactly one of --feature <fid> or --story <id>');
  const id = hasF ? flags.feature : flags.story;
  if (!validId(id)) throw new UsageError(`bad id: ${id}`);
  return hasF ? { feature: id } : { story: id };
}

function readEntry(source) {
  const text = source === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(source, 'utf8');
  return JSON.parse(text);
}

const DETAIL_KEYS = { Means: 'means', Pros: 'pros', Cons: 'cons', 'Pick if': 'pickIf', 'Skip if': 'skipIf' };
const QUESTION_LINE = /^(\d+)\. (.*)$/;
const OPTION_LINE = /^\s+- Option (\S+?): (.*)$/;
const DETAIL_LINE = /^\s+- (Means|Pros|Cons|Pick if|Skip if):\s*(.*)$/;

// The lines of a story section's open-questions list, [] when it has none.
function openQuestionLines(sectionLines) {
  const at = sectionLines.findIndex((l) => l.startsWith('**Open questions:**'));
  if (at === -1) return [];
  const rest = sectionLines[at].slice('**Open questions:**'.length).trim();
  const out = rest === '' ? [] : [`1. ${rest}`];
  for (const l of sectionLines.slice(at + 1)) {
    if (/^\*\*[^*]+:\*\*/.test(l) || /^#{1,6} /.test(l) || l.startsWith('---')) break;
    out.push(l);
  }
  return out;
}

function parseOption(m) {
  return { id: m[1], label: m[2].replace(/ \(recommended\)\s*$/, '').trim(), recommended: / \(recommended\)\s*$/.test(m[2]) };
}

function withLast(entries, change) {
  return [...entries.slice(0, -1), change(entries[entries.length - 1])];
}

function withDetail(entry, dm) {
  const key = DETAIL_KEYS[dm[1]];
  const value = key === 'pros' || key === 'cons' ? dm[2].split(';').map((x) => x.trim()).filter((x) => x !== '') : dm[2].trim();
  return { ...entry, options: withLast(entry.options, (o) => ({ ...o, [key]: value })) };
}

// { entries, problems } for one story: a line that is none of question, option, detail or "none" is a problem.
function parseQuestions(sid, lines) {
  let entries = [];
  const problems = [];
  let live = false;
  for (const l of lines) {
    const qm = l.match(QUESTION_LINE);
    const om = l.match(OPTION_LINE);
    const dm = l.match(DETAIL_LINE);
    if (l.trim() === '') continue;
    if (qm) {
      const [text, ...rec] = qm[2].split(' — Recommended:');
      live = !/^none\.?$/i.test(text.trim());
      if (live) {
        entries = [...entries, { id: `${sid}.${qm[1]}`, text: text.trim(), recommendedAnswer: rec.join(' — Recommended:').trim(), options: [], answer: null }];
      }
    } else if (om && live) {
      entries = withLast(entries, (q) => ({ ...q, options: [...q.options, parseOption(om)] }));
    } else if (dm && live && entries[entries.length - 1].options.length > 0) {
      entries = withLast(entries, (q) => withDetail(q, dm));
    } else if (!/^none\.?$/i.test(l.trim())) {
      problems.push(`${sid}: unparsed line "${l.trim()}"`);
    }
  }
  const noRec = entries.filter((e) => e.recommendedAnswer === '').map((e) => `${e.id}: no recommended answer`);
  return { entries, problems: [...problems, ...noRec] };
}

// { sids, entries, problems } over every "## Story #<sid>" section of the plan.
function planEntries(planText) {
  const lines = planText.replace(/\r\n/g, '\n').split('\n');
  const starts = lines.map((l, i) => [l.match(/^## Story #(\S+)/), i]).filter(([m]) => m);
  const parsed = starts.map(([m, i], k) => {
    const end = k + 1 < starts.length ? starts[k + 1][1] : lines.length;
    const section = lines.slice(i + 1, end);
    const stop = section.findIndex((l) => /^## /.test(l));
    return { sid: m[1], ...parseQuestions(m[1], openQuestionLines(stop === -1 ? section : section.slice(0, stop))) };
  });
  return {
    sids: parsed.map((p) => p.sid),
    entries: parsed.flatMap((p) => p.entries),
    problems: parsed.flatMap((p) => p.problems),
  };
}

// Keeps a saved answer when the same question (same text) still has that option (or a custom answer).
function keepAnswer(entry, old) {
  if (!old || old.answer === null || old.answer === undefined || old.text !== entry.text) return entry;
  const a = old.answer;
  const ok = typeof a === 'object' || entry.options.some((x) => x.id === a);
  return ok ? { ...entry, answer: a } : entry;
}

function cmdFromPlan(root, scope, positional) {
  if (positional.length !== 1) throw new UsageError('from-plan needs one plan file');
  let text;
  try {
    text = fs.readFileSync(positional[0], 'utf8');
  } catch (e) {
    return fail([`plan: cannot read (${e.message})`]);
  }
  const list = readQuestions(root, scope);
  if (!Array.isArray(list)) return fail(['questions.json: not a JSON array']);
  const { sids, entries, problems: parseProblems } = planEntries(text);
  if (parseProblems.length > 0) return fail(parseProblems);
  const merged = entries.map((e) => keepAnswer(e, list.find((x) => x && x.id === e.id)));
  const ofPlan = (x) => x && typeof x.id === 'string' && sids.some((sid) => x.id.startsWith(`${sid}.`));
  const kept = list.filter((x) => !ofPlan(x));
  const next = [...kept, ...merged];
  const problems = merged.flatMap(checkEntry);
  const all = problems.length > 0 ? problems : checkFile(next);
  if (all.length > 0) return fail(all);
  if (merged.length > 0 || kept.length !== list.length) writeQuestions(root, scope, next);
  return 0;
}

function fail(lines) {
  process.stderr.write(`${lines.join('\n')}\n`);
  return 1;
}

function cmdAdd(root, scope, positional) {
  if (positional.length !== 1) throw new UsageError('add needs one entry file, or - for stdin');
  let entry;
  try {
    entry = readEntry(positional[0]);
  } catch (e) {
    return fail([`entry: cannot read as JSON (${e.message})`]);
  }
  const list = readQuestions(root, scope);
  if (!Array.isArray(list)) return fail(['questions.json: not a JSON array']);
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return fail(['entry: not an object']);
  const next = { answer: null, ...entry };
  const problems = checkFile([...list, next]);
  if (problems.length > 0) return fail(problems);
  writeQuestions(root, scope, [...list, next]);
  return 0;
}

function answerValue(flags) {
  const hasO = flags.option !== undefined;
  const hasC = flags.custom !== undefined;
  if (hasO === hasC) throw new UsageError('give exactly one of --option <oid> or --custom <text>');
  return hasO ? flags.option : { custom: flags.custom };
}

function cmdAnswer(root, scope, flags) {
  if (flags.question === undefined) throw new UsageError('answer needs --question <qid>');
  const value = answerValue(flags);
  const list = readQuestions(root, scope);
  if (!Array.isArray(list)) return fail(['questions.json: not a JSON array']);
  const q = list.find((x) => x && x.id === flags.question);
  if (!q) return fail([`${flags.question}: no such question`]);
  const next = { ...q, answer: value };
  const problems = answerProblems(next, Array.isArray(q.options) ? q.options : []);
  if (problems.length > 0) return fail(problems.map((p) => `${q.id}: ${p}`));
  writeQuestions(root, scope, list.map((x) => (x === q ? next : x)));
  return 0;
}

// A custom answer is free text a person typed: one line, no control characters, so it cannot forge
// a "<qid> answered:" line of its own in what `list` prints. It is printed quoted, `"` and `\` escaped,
// so it cannot forge the trailing " recommended: <oid>" either.
function answerText(a) {
  // eslint-disable-next-line no-control-regex
  return typeof a === 'string' ? a : JSON.stringify(a.custom.replace(/[\r\n]+/g, ' ').replace(/[\x00-\x1f\x7f]/g, ''));
}

function cmdList(root, scope) {
  const list = readQuestions(root, scope);
  const problems = checkFile(list);
  if (problems.length > 0) return fail(problems);
  if (list.length === 0) {
    process.stdout.write('none\n');
    return 0;
  }
  const lines = list.map((q) => {
    const rec = recommendedOption(q);
    return q.answer === null || q.answer === undefined
      ? `${q.id} unanswered recommended: ${rec}`
      : `${q.id} answered: ${answerText(q.answer)} recommended: ${rec}`;
  });
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

function cmdValidate(root, scope) {
  const list = readQuestions(root, scope);
  const problems = checkFile(list);
  if (problems.length === 0) return 0;
  process.stdout.write(`${problems.join('\n')}\n`);
  return 1;
}

function run(argv) {
  const [command, ...rest] = argv;
  const { flags, positional } = parseArgs(rest);
  const scope = resolveScope(flags);
  const root = flags.root !== undefined ? path.resolve(flags.root) : process.cwd();
  switch (command) {
    case 'add': return cmdAdd(root, scope, positional);
    case 'answer': return cmdAnswer(root, scope, flags);
    case 'list': return cmdList(root, scope);
    case 'validate': return cmdValidate(root, scope);
    case 'from-plan': return cmdFromPlan(root, scope, positional);
    default: throw new UsageError('commands: add, answer, list, validate, from-plan');
  }
}

function main() {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`questions.js: ${e.message}\n`);
    process.exitCode = e instanceof UsageError ? 2 : 1;
  }
}

module.exports = {
  validId, readQuestions, checkFile, unanswered, recommendedOption, writeQuestions, writeFileAtomic, stateFolder,
};

if (require.main === module) main();
