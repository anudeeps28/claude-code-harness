// ci-jobs.js — which jobs of the project's CI run on pull requests (ci-checks.js `covers`). Reads GitHub
// workflows and an Azure pipeline with a small line-based reader, not a YAML parser: whatever it cannot
// read, or a GitHub trigger filter that may leave this PR out, is not covered, so the person is asked.

const fs = require('node:fs');
const path = require('node:path');

// Job conditions known to hold on a pull request. Any other condition is "cannot tell".
const GITHUB_HOLDS = [/^github\.event_name\s*==\s*'pull_request'$/, /^(always|success)\(\)$/, /^!\s*cancelled\(\)$/];
const AZURE_HOLDS = [/^(always|succeeded)\(\)$/, /^eq\(variables\['Build\.Reason'\],\s*'PullRequest'\)$/];
const AZURE_COMMANDS = ['script', 'bash', 'pwsh', 'powershell'];
const PLACEHOLDER = /\$\{\{\s*matrix\.([\w-]+)\s*\}\}/g;

// The line without its comment: a "#" at the start or after a space, outside quotes.
function stripComment(line) {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    const opens = i === 0 || /[\s[{,:]/.test(line[i - 1]);
    if (quote) quote = c === quote ? '' : quote;
    else if ((c === '"' || c === "'") && opens) quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

// The lines as a tree by indentation. "- x" is a "-" node holding "x"; a list may sit at its key's indent.
function tree(text) {
  const root = { indent: -1, text: '', kids: [] };
  const stack = [root];
  const add = (indent, body) => {
    const top = () => stack[stack.length - 1];
    while (top().indent > indent || (top().indent === indent && !(body === '-' && top().text.endsWith(':')))) stack.pop();
    const node = { indent, text: body, kids: [] };
    top().kids.push(node);
    stack.push(node);
  };
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    let body = stripComment(line).trimEnd();
    if (!body.trim()) continue;
    let indent = body.search(/\S/);
    body = body.slice(indent);
    for (let dash = body.match(/^-(\s+|$)/); dash; dash = body.match(/^-(\s+|$)/)) {
      add(indent, '-');
      indent += dash[0].length;
      body = body.slice(dash[0].length);
    }
    if (body) add(indent, body);
  }
  return root;
}

const unquote = (v) => v.trim().replace(/^(["'])(.*)\1$/, '$2');

function entry(node) {
  const m = node.text.match(/^("[^"]*"|'[^']*'|[^\s:'"][^:]*?)\s*:(?:\s+(.*))?$/);
  return m && { key: unquote(m[1]), value: unquote(m[2] || '') };
}

const get = (node, key) => node?.kids.find((k) => entry(k)?.key === key);
const value = (node) => (node ? entry(node)?.value ?? '' : '');
const items = (node) => (node ? node.kids.filter((k) => k.text === '-') : []);
const below = (node) => node.kids.flatMap((k) => [k.text, ...below(k)]);
// A command or a name: its value and, for a block, the lines under it.
const textsOf = (node) => (node ? [value(node), ...below(node)] : []);

// The scalars of `[a, b]`, of one value or of a block list; null for anything else.
function listOf(node) {
  const inline = value(node);
  if (inline.startsWith('[')) return inline.endsWith(']') ? inline.slice(1, -1).split(',').map(unquote).filter(Boolean) : null;
  if (inline) return [inline];
  const list = items(node);
  const scalar = (item) => item.kids.length === 1 && !item.kids[0].kids.length && !entry(item.kids[0]);
  return list.length && list.length === node.kids.length && list.every(scalar) ? list.map((i) => unquote(i.kids[0].text)) : null;
}

function holds(condition, known) {
  if (!condition) return true;
  const bare = condition.replace(/^\$\{\{\s*(.*?)\s*\}\}$/, '$1');
  return bare.split('||').some((term) => known.some((re) => re.test(term.trim())));
}

const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A branch filter as a RegExp: "**" matches anything, "*" anything but "/", the rest only itself.
const branchPattern = (glob) => new RegExp(`^${glob.split('**').map((part) => part.split('*').map(literal).join('[^/]*')).join('.*')}$`);

function namesBase(node, base) {
  const list = listOf(node);
  if (!base || !list || list.some((pattern) => pattern.startsWith('!'))) return false;
  return list.some((pattern) => branchPattern(pattern).test(base));
}

// Whether the trigger's filters let a PR into `base` through, on opening and on every push. Any other filter
// (paths, paths-ignore, branches-ignore) may leave this PR out.
function takesThePr(trigger, base) {
  if (!['', 'null', '~', '{}'].includes(value(trigger))) return false;
  return trigger.kids.every((filter) => {
    const key = entry(filter)?.key;
    if (key === 'branches') return namesBase(filter, base);
    const types = key === 'types' ? listOf(filter) : null;
    return Boolean(types) && ['opened', 'synchronize'].every((type) => types.includes(type));
  });
}

function onPullRequests(root, base) {
  const on = get(root, 'on');
  if (!on) return false;
  if (value(on)) return Boolean(listOf(on)?.includes('pull_request'));
  if (items(on).some((item) => item.kids[0]?.text === 'pull_request')) return true;
  const trigger = get(on, 'pull_request');
  return Boolean(trigger) && takesThePr(trigger, base);
}

// Whether a job may be skipped on a pull request: by its own condition, or by that of a job it needs.
function maySkip(id, jobs, seen = []) {
  const job = jobs.get(id);
  if (!job || seen.includes(id) || !holds(value(get(job, 'if')), GITHUB_HOLDS)) return true;
  const needs = get(job, 'needs');
  return Boolean(needs) && (listOf(needs) ?? [undefined]).some((other) => maySkip(other, jobs, [...seen, id]));
}

// The steps whose own condition holds on a pull request.
const stepsThatRun = (job, key, known) => items(get(job, 'steps')).filter((s) => holds(value(get(s, key)), known));

// The check names GitHub gives a job: one per matrix combination. A matrix with include, exclude or an
// expression cannot be read.
function githubNames(id, job) {
  const name = value(get(job, 'name')) || id;
  const matrix = get(get(job, 'strategy'), 'matrix');
  if (!matrix) return name.includes('${{') ? [] : [name];
  const axes = matrix.kids.map((k) => ({ key: entry(k)?.key, values: listOf(k) }));
  if (value(matrix) || axes.some((a) => !a.values || ['include', 'exclude'].includes(a.key))) return [];
  const combos = axes.reduce((all, { key, values }) => all.flatMap((c) => values.map((v) => [...c, [key, v]])), [[]]);
  return combos.map((combo) => {
    if (!name.includes('${{')) return `${name} (${combo.map(([, v]) => v).join(', ')})`;
    const of = new Map(combo);
    return name.replace(PLACEHOLDER, (whole, key) => of.get(key) ?? whole);
  }).filter((n) => !n.includes('${{'));
}

function githubJobs(root, base) {
  if (!onPullRequests(root, base)) return [];
  const jobs = new Map((get(root, 'jobs')?.kids || []).map((job) => [entry(job)?.key, job]));
  return [...jobs].flatMap(([id, job]) => {
    // A job that calls a reusable workflow names its checks "<id> / <inner job>", which cannot be read here.
    if (!id || get(job, 'uses') || maySkip(id, jobs)) return [];
    const steps = stepsThatRun(job, 'if', GITHUB_HOLDS).flatMap((s) => [...textsOf(get(s, 'name')), ...textsOf(get(s, 'run'))]);
    return [{ names: githubNames(id, job), texts: [id, value(get(job, 'name')), ...steps] }];
  });
}

// A pipeline with no `pr:` line is left to the branch policy on Azure Repos, so only `pr: none` rules it out.
function azureJobs(root) {
  if (value(get(root, 'pr')) === 'none') return [];
  const stages = items(get(root, 'stages')).filter((s) => holds(value(get(s, 'condition')), AZURE_HOLDS));
  return [root, ...stages].flatMap((parent) => items(get(parent, 'jobs'))).flatMap((job) => {
    const id = value(get(job, 'job'));
    const name = value(get(job, 'displayName')) || id;
    if (!id || name.includes('$') || get(job, 'strategy') || !holds(value(get(job, 'condition')), AZURE_HOLDS)) return [];
    const steps = stepsThatRun(job, 'condition', AZURE_HOLDS)
      .flatMap((s) => [...AZURE_COMMANDS, 'displayName'].flatMap((key) => textsOf(get(s, key))));
    return [{ names: [name], texts: [id, name, ...steps] }];
  });
}

function ciFiles(work) {
  const folder = path.join(work, '.github', 'workflows');
  const workflows = fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => /\.ya?ml$/.test(f)) : [];
  const azure = ['azure-pipelines.yml', 'azure-pipelines.yaml'].map((f) => path.join(work, f)).filter((f) => fs.existsSync(f));
  return [
    ...workflows.map((f) => ({ file: path.join(folder, f), jobs: githubJobs })),
    ...azure.map((file) => ({ file, jobs: azureJobs })),
  ];
}

function jobsOf({ file, jobs }, base) {
  try {
    return jobs(tree(fs.readFileSync(file, 'utf8')), base);
  } catch {
    return []; // a file that cannot be read covers nothing
  }
}

// The suite name as a whole word; "-" joins words, so an e2e-mobile job does not run the e2e suite.
function wordOf(suite) {
  return new RegExp(`(?<![A-Za-z0-9-])${literal(String(suite))}(?![A-Za-z0-9-])`, 'i');
}

// Whether a job named `check`, running on pull requests into `base` in the branch at `work`, runs the suite.
function covers({ work, suite, check, base }) {
  if (!work || !String(suite ?? '').trim() || !check) return false;
  const word = wordOf(suite);
  return ciFiles(work).flatMap((file) => jobsOf(file, base))
    .some((job) => job.names.includes(check) && job.texts.some((t) => word.test(t)));
}

module.exports = { covers };
