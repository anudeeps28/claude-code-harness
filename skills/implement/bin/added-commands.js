// added-commands.js — the file and tracker side of feature-state.js's `add-story`, `drop-added` and
// `added-item` (private to this bin/; their usage is in feature-state.js's header, and the text changes they
// make are worked out by added-story.js).
//
// `deps` are feature-state.js's own helpers: { load, stateFile, parseState, clean, out, fail, logLine }.
//
// The person's words are data: they reach the tracker as one argument of an argument list, never shell text.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const questions = require('./questions');
const addedStory = require('./added-story');
const { readRecords } = require('./red-tests');

const read = (file) => fs.readFileSync(file, 'utf8');
const readIfThere = (file) => (fs.existsSync(file) ? read(file) : '');
const featureDir = (root, fid) => path.join(root, 'tasks', 'features', fid);
const trackerDirOf = (root, opts) => path.resolve(opts['tracker-dir'] || path.join(root, '.claude', 'trackers', 'active'));

const refused = (deps, why) => { deps.out(`refused: ${why}`); return 1; };

// The new texts of an add, from the files as they are, or {refused}.
function workOut(deps, root, opts) {
  const dir = featureDir(root, opts.feature);
  const wanted = opts.wanted !== undefined;
  const asked = questions.readQuestions(root, { feature: opts.feature });
  if (!Array.isArray(asked)) return { refused: 'questions.json cannot be read' };
  return addedStory.addStory({ parseState: deps.parseState, clean: deps.clean },
    read(deps.stateFile(root, opts.feature)), read(path.join(dir, 'plan.md')), read(path.join(dir, 'stories.json')), {
      id: opts.story, section: read(opts['plan-file']), answered: opts.answered, questions: asked,
      ...(wanted
        ? { wanted: opts.wanted, ticket: readIfThere(ticketFile(root, opts.story)) }
        : { repairs: opts.repairs.trim(), records: readRecords(root, { feature: opts.feature }) }),
    });
}

const ticketFile = (root, sid) => path.join(root, 'tasks', 'stories', sid, 'ticket.md');

function cmdAddStory(deps, root, opts) {
  const need = ['story', 'plan-file', opts.wanted === undefined ? 'repairs' : 'wanted'].filter((k) => !opts[k]);
  if (need.length) return deps.fail(2, `add-story needs --${need.join(', --')}`);
  deps.load(root, opts.feature);
  let got;
  try { got = workOut(deps, root, opts); } catch (e) { return refused(deps, e.message); }
  if (got.refused) return refused(deps, got.refused);
  // The row is written last: it is what makes the story part of the run, so a run again finishes a half-done add.
  try {
    if (got.ticket !== undefined) questions.writeFileAtomic(ticketFile(root, opts.story), got.ticket);
    const dir = featureDir(root, opts.feature);
    questions.writeFileAtomic(path.join(dir, 'plan.md'), got.plan);
    questions.writeFileAtomic(path.join(dir, 'stories.json'), got.stories);
    questions.writeFileAtomic(deps.stateFile(root, opts.feature), got.state);
  } catch (e) {
    return deps.fail(1, `add-story could not write: ${e.message}; run it again to finish`);
  }
  if (opts.wanted === undefined) {
    deps.out(`added ${opts.story}: repairs ${deps.clean(opts.repairs)}`);
    return 0;
  }
  deps.logLine(root, opts.feature, opts.story, { event: 'story-added', phase: 'planning', detail: 'a story the person added' });
  deps.out(`added ${opts.story}: waits for the plan gate`);
  return 0;
}

// The adapter script's run, with the arguments as a list. {code, out, why}.
function tracker(root, opts, name, args, env = {}) {
  const script = path.join(trackerDirOf(root, opts), `${name}.sh`);
  if (!fs.existsSync(script)) return { code: null, out: '', why: `no tracker adapter script ${script}` };
  const r = spawnSync('bash', [script, ...args], { cwd: path.resolve(root), encoding: 'utf8', env: { ...process.env, ...env } });
  const first = String(r.stderr || '').split('\n').map((l) => l.trim()).find(Boolean);
  return { code: r.status, out: r.stdout || '', why: first || `${name}.sh exited ${r.status === null ? 'abnormally' : r.status}` };
}

// The ids of the open children in get-issue-children.sh's output: a task list line, or an Azure table row.
function openChildren(text) {
  return text.split('\n').flatMap((line) => {
    const item = line.match(/^- \[ \] #?([A-Za-z0-9][A-Za-z0-9._-]*) /);
    if (item) return [item[1]];
    const row = line.match(/^\| #(\d+) \|[^|]*\| *([^|]*?) *\|/);
    return row && !/^(closed|done|removed|resolved|completed)$/i.test(row[2]) ? [row[1]] : [];
  });
}

// The line that marks an item as made for these words on this Feature, whatever the tracker adds around it.
const wishRef = (fid, words) => `ref added-${fid}-${crypto.createHash('sha256').update(addedStory.oneLine(words)).digest('hex').slice(0, 16)}`;

// The open, not merged child of the Feature that carries `ref`, or null. Throws when the tracker cannot be
// read, so a second item is never made just because the first could not be looked for.
function findItem(root, opts, ref, merged) {
  const children = tracker(root, opts, 'get-issue-children', [opts.feature]);
  if (children.code !== 0) throw new Error(children.why);
  for (const id of openChildren(children.out).filter((c) => !merged.has(c))) {
    const item = tracker(root, opts, 'get-issue', [id]);
    if (item.code !== 0) throw new Error(item.why);
    if (item.out.includes(ref)) return id;
  }
  return null;
}

function createItem(root, opts, title, body) {
  const made = tracker(root, opts, 'create-sub-issue', [opts.feature, title, body], { TRACKER_ITEM_TYPE: 'Story' });
  if (made.code !== 0) throw new Error(made.why);
  const child = made.out.match(/"child"\s*:\s*"?([A-Za-z0-9][A-Za-z0-9._-]*)/);
  if (!child) throw new Error('create-sub-issue.sh printed no child id');
  return child[1];
}

function cmdAddedItem(deps, root, opts) {
  const need = ['wanted', 'title'].filter((k) => !opts[k]);
  if (need.length) return deps.fail(2, `added-item needs --${need.join(', --')}`);
  const { stories } = deps.load(root, opts.feature);
  const merged = new Set(stories.filter((s) => s.merged).map((s) => s.id));
  // A wish too big for one story has one item per story: --part tells the further ones apart.
  const ref = wishRef(opts.feature, opts.part ? `${opts.wanted} part ${opts.part}` : opts.wanted);
  try {
    const id = findItem(root, opts, ref, merged)
      || createItem(root, opts, deps.clean(opts.title), `${opts.wanted}\n\nAdded by the person to Feature #${opts.feature} (${ref}).`);
    deps.out(`item ${id}`);
    return 0;
  } catch (e) {
    return deps.fail(1, `added-item: ${deps.clean(e.message)}; run it again: an item already made is found`);
  }
}

// Removes the drafts of this story, so that a resume never adds it again.
function removeDrafts(dir, sid) {
  for (const name of fs.readdirSync(dir).filter((n) => /^added-\d+\.md$/.test(n))) {
    const file = path.join(dir, name);
    if (addedStory.draftIsFor(read(file), sid)) fs.rmSync(file);
  }
}

function dropQuestions(root, fid, sid) {
  const scope = { feature: fid };
  questions.withQuestionsLock(root, scope, () => {
    const list = questions.readQuestions(root, scope);
    if (!Array.isArray(list)) throw new Error('questions.json cannot be read');
    const kept = list.filter((q) => !(q && (String(q.id).startsWith(`${sid}.`) || String(q.story) === sid)));
    if (kept.length !== list.length) questions.writeQuestions(root, scope, kept);
  });
}

// A tracker that does not close the item is said and logged; it never keeps the story in the plan.
function closeItem(deps, root, opts) {
  // The id only: the second argument of close-issue.sh means something else in each tracker.
  const closed = tracker(root, opts, 'close-issue', [opts.story]);
  if (closed.code === 0) return;
  deps.out(`warn: the tracker item #${opts.story} was not closed (${deps.clean(closed.why)}); close it by hand`);
  deps.logLine(root, opts.feature, opts.story, { event: 'tracker-error', phase: 'planning', detail: closed.why });
}

function cmdDropAdded(deps, root, opts) {
  if (!opts.story) return deps.fail(2, 'drop-added needs --story');
  deps.load(root, opts.feature);
  const dir = featureDir(root, opts.feature);
  try {
    const got = addedStory.dropStory({ parseState: deps.parseState }, read(deps.stateFile(root, opts.feature)),
      read(path.join(dir, 'plan.md')), read(path.join(dir, 'stories.json')), opts.story);
    if (got.refused) return refused(deps, got.refused);
    closeItem(deps, root, opts);
    questions.writeFileAtomic(path.join(dir, 'plan.md'), got.plan);
    questions.writeFileAtomic(path.join(dir, 'stories.json'), got.stories);
    dropQuestions(root, opts.feature, opts.story);
    removeDrafts(dir, opts.story);
    // The row goes last, so that a run again finishes a half-done drop.
    questions.writeFileAtomic(deps.stateFile(root, opts.feature), got.state);
  } catch (e) {
    return deps.fail(1, `drop-added could not finish: ${e.message}; run it again`);
  }
  deps.out(`dropped ${opts.story}`);
  return 0;
}

module.exports = { cmdAddStory, cmdDropAdded, cmdAddedItem };
