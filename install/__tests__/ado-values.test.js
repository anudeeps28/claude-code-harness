// Which installs take the ADO values, which values are refused, and that they stay through
// --update and --switch-tracker (node --test). Everything runs install.js against temp projects, with a
// stand-in `az`: no real Azure, no network.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const INSTALL_JS = path.resolve(__dirname, '..', 'install.js');
const REPO = path.resolve(__dirname, '..', '..');

let tmp;
test.before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-ado-'));
  fs.mkdirSync(path.join(tmp, 'bin'));
  for (const tool of ['az', 'gh', 'td']) {
    fs.writeFileSync(path.join(tmp, 'bin', tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(tmp, 'bin', `${tool}.cmd`), '@exit /b 0\r\n');
  }
});
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// A throwaway home, and the stand-in CLIs first on PATH.
function env() {
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  return { ...process.env, HOME: tmp, USERPROFILE: tmp, [key]: `${path.join(tmp, 'bin')}${path.delimiter}${process.env[key]}` };
}

function newProject() {
  const project = fs.mkdtempSync(path.join(tmp, 'app-'));
  fs.mkdirSync(path.join(project, '.git'));
  return project;
}

const installer = (args) => spawnSync(process.execPath, [INSTALL_JS, ...args],
  { encoding: 'utf8', input: '', env: env(), timeout: 60000 });

function ok(args) {
  const result = installer(args);
  assert.strictEqual(result.status, 0, `${result.stdout}${result.stderr}`);
  return result.stdout;
}

function install(choices, values = []) {
  const project = newProject();
  const out = ok(['--yes', '--project', project, '--local', REPO, ...choices, ...values]);
  return { project, out };
}

const choose = (pack, tracker, codePlatform) => ['--pack', pack, '--tracker', tracker, '--code-platform', codePlatform];
const manifestPath = (project) => path.join(project, '.claude', '.harness-manifest.json');
const manifest = (project) => JSON.parse(fs.readFileSync(manifestPath(project), 'utf8'));
const scriptPath = (project, rel) => path.join(project, '.claude', ...rel.split('/'));
const script = (project, rel) => fs.readFileSync(scriptPath(project, rel), 'utf8');
const assigned = (text, name) => new RegExp(`^${name}="(.*)"$`, 'm').exec(text)?.[1];
const ISSUES = 'trackers/active/list-issues.sh';
const SPRINT = 'trackers/active/get-sprint-issues.sh';
const PRS = 'code-platform/active/get-merged-pr.sh';
const VALUES = ['--ado-project', 'Demo Project', '--ado-repo', 'demo repo', '--ado-org-path', 'Demo Project\\Team A'];

// ── What an interactive person is asked ──────────────────────────────────────

// Presses Enter at every question of a dry run and returns what was shown.
function interview(choices) {
  const child = spawn(process.execPath, [INSTALL_JS, '--dry-run', '--project', newProject(), '--local', REPO,
    ...choices, '--prd-mode', 'file', '--name', 'Test', '--project-name', 'demo'], { env: env(), timeout: 30000 });
  let out = '';
  child.stdout.on('data', (chunk) => {
    out += chunk;
    if (/: $/.test(out)) { out += '\n'; child.stdin.write('\n'); }
  });
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', () => { child.stdin.end(); resolve(out); });
  });
}

const QUESTIONS = { project: 'ADO project name', repo: 'ADO repo name', org: 'ADO org path' };
for (const [tracker, codePlatform, asked] of [
  ['ado', 'none', ['project', 'org']],
  ['local', 'azure-repos', ['project', 'repo']],
  ['ado', 'azure-repos', ['project', 'repo', 'org']],
  ['local', 'github', []],
]) {
  test(`AC5 ${tracker} tracker + ${codePlatform}: asks for ${asked.join(', ') || 'no ADO value'}`, async () => {
    const out = await interview(choose('solo', tracker, codePlatform));
    assert.match(out, /DRY RUN/, out);
    assert.deepStrictEqual(Object.keys(QUESTIONS).filter((q) => out.includes(QUESTIONS[q])), asked, out);
  });
}

// ── What is printed ──────────────────────────────────────────────────────────

test('AC6 --dry-run shows the ADO values an azure-repos install would use, and no others', () => {
  const out = ok(['--yes', '--dry-run', '--project', newProject(), '--local', REPO, ...choose('solo', 'local', 'azure-repos'), ...VALUES]);
  assert.match(out, /ADO project:\s+Demo Project/);
  assert.match(out, /ADO repo:\s+demo repo/);
  assert.doesNotMatch(out, /ADO org path:/);
});

// The arguments of a printed command, with the project folder and every "..." filled in.
const printedArgs = (printed, project) => [...printed.trim().replace('<project folder>', () => project)
  .replaceAll('"..."', '"Filled"').matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]).slice(2);
const updateCommand = (out) => out.split('\n').find((line) => line.includes('node install/install.js --update'));

test('AC7 an install names what is missing and prints no recorded value and no URL', () => {
  const { project, out } = install(choose('enterprise', 'ado', 'azure-repos'),
    ['--ado-project', 'Recorded Project', '--name', 'Test Person', '--repo-url', 'https://secret-token@example.test/h.git']);
  const note = out.slice(out.indexOf('Note:'));
  assert.match(note, /values were left at their defaults: .*--project-name .*--org .*--qa-person/);
  assert.match(note, /needs every flag you used this time as well/);
  assert.doesNotMatch(note, /Recorded Project|Test Person|secret-token|--yes/);
  const printed = updateCommand(out);
  assert.strictEqual(printed?.trim(), 'node install/install.js --update --project "<project folder>" --ado-repo "..." --ado-org-path "..."', out);
  ok([...printedArgs(printed, project), '--local', REPO]);
  assert.strictEqual(assigned(script(project, PRS), 'ADO_REPO'), 'Filled');
  assert.strictEqual(assigned(script(project, PRS), 'ADO_PROJECT'), 'Recorded Project');
});

// ── Values that would break or run inside the script ─────────────────────────

for (const [flag, value] of [
  ['--ado-project', 'a"b'],
  ['--ado-project', 'a$(touch marker)'],
  ['--ado-repo', 'a`touch marker`'],
  ['--ado-org-path', 'Demo\\'],
  ['--ado-project', 'a\nb'],
  // A later replacement would have put the lead dev's name, unchecked, in its place.
  ['--ado-project', 'YOUR_LEAD_DEV'],
]) {
  test(`AC10 ${flag} ${JSON.stringify(value)}: refused with a message naming the flag, and nothing is written`, () => {
    const project = newProject();
    const result = installer(['--yes', '--project', project, '--local', REPO, ...choose('solo', 'ado', 'azure-repos'), flag, value]);
    assert.strictEqual(result.status, 1, result.stdout);
    assert.match(result.stderr, new RegExp(`${flag}.*cannot hold`));
    assert.ok(!fs.existsSync(path.join(project, '.claude')), 'something was written');
  });
}

test('AC10 an unsafe value an older install recorded is not written into a script by --update', () => {
  const { project } = install(choose('solo', 'ado', 'none'), VALUES);
  const recorded = manifest(project);
  const unsafe = { ...recorded, answers: { ...recorded.answers, adoProject: 'a$(touch marker)' } };
  fs.writeFileSync(manifestPath(project), JSON.stringify(unsafe));
  fs.writeFileSync(scriptPath(project, ISSUES), 'old\n');
  const out = ok(['--update', '--project', project]);
  // A refused recorded value counts as missing, so the value the other scripts hold is kept.
  assert.strictEqual(assigned(script(project, ISSUES), 'ADO_PROJECT'), 'Demo Project');
  assert.doesNotMatch(script(project, ISSUES), /touch marker/);
  assert.match(out, /--ado-project.*cannot hold/);
});

// ── Existing installs ────────────────────────────────────────────────────────

test('AC8 --update brings the fixed guard to an install and keeps its ADO values', () => {
  const { project } = install(choose('enterprise', 'ado', 'azure-repos'), VALUES);
  // As the broken installer left it: the guard compares the value with itself.
  const broken = script(project, ISSUES).replace('== YOUR_ADO_*', '== "Demo Project"');
  fs.writeFileSync(scriptPath(project, ISSUES), broken);
  ok(['--update', '--project', project]);
  assert.match(script(project, ISSUES), /== YOUR_ADO_\*/);
  assert.strictEqual(assigned(script(project, ISSUES), 'ADO_PROJECT'), 'Demo Project');
  assert.strictEqual(assigned(script(project, SPRINT), 'ADO_ORG_PATH'), 'Demo Project\\Team A');
  assert.strictEqual(assigned(script(project, PRS), 'ADO_REPO'), 'demo repo');
});

test('AC8 --update keeps values typed into the scripts of an install that never recorded them', () => {
  const { project } = install(choose('solo', 'ado', 'azure-repos'));
  const typed = { ADO_PROJECT: 'Typed Project', ADO_REPO: 'typed-repo', ADO_ORG_PATH: 'Typed\\Path' };
  for (const [rel, name] of [[ISSUES, 'ADO_PROJECT'], [SPRINT, 'ADO_ORG_PATH'], [PRS, 'ADO_REPO']]) {
    fs.writeFileSync(scriptPath(project, rel), script(project, rel).replace(`${name}="YOUR_${name}"`, () => `${name}="${typed[name]}"`));
  }
  ok(['--update', '--project', project]);
  assert.strictEqual(assigned(script(project, ISSUES), 'ADO_PROJECT'), 'Typed Project');
  assert.strictEqual(assigned(script(project, SPRINT), 'ADO_ORG_PATH'), 'Typed\\Path');
  assert.strictEqual(assigned(script(project, PRS), 'ADO_REPO'), 'typed-repo');
  assert.strictEqual(manifest(project).answers.adoRepo, 'typed-repo');
});

test('AC8 a recorded value beats a different one typed into a script', () => {
  const { project } = install(choose('solo', 'ado', 'azure-repos'), VALUES);
  fs.writeFileSync(scriptPath(project, PRS), script(project, PRS).replace('ADO_REPO="demo repo"', 'ADO_REPO="typed-repo"'));
  assert.strictEqual(assigned(script(project, PRS), 'ADO_REPO'), 'typed-repo', 'companion: the typed value is in the script');
  ok(['--update', '--project', project]);
  assert.strictEqual(assigned(script(project, PRS), 'ADO_REPO'), 'demo repo');
  assert.strictEqual(manifest(project).answers.adoRepo, 'demo repo');
});

test('AC11 --update with the ADO flags fills and records them, over the recorded ones', () => {
  const { project } = install(choose('solo', 'ado', 'azure-repos'), ['--ado-project', 'Old Project']);
  const out = ok(['--update', '--project', project, ...VALUES]);
  assert.strictEqual(assigned(script(project, ISSUES), 'ADO_PROJECT'), 'Demo Project');
  assert.strictEqual(assigned(script(project, SPRINT), 'ADO_ORG_PATH'), 'Demo Project\\Team A');
  assert.strictEqual(assigned(script(project, PRS), 'ADO_REPO'), 'demo repo');
  assert.strictEqual(manifest(project).answers.adoProject, 'Demo Project');
  assert.doesNotMatch(out, /will say "not configured"/);
});

test('AC11 --update refuses an unsafe flag value and changes nothing', () => {
  const { project } = install(choose('solo', 'ado', 'none'), ['--ado-project', 'Old Project']);
  const before = [fs.readFileSync(manifestPath(project), 'utf8'), script(project, ISSUES)];
  const result = installer(['--update', '--project', project, '--ado-project', 'a$(touch marker)']);
  assert.strictEqual(result.status, 1, result.stdout);
  assert.match(result.stderr, /--ado-project.*cannot hold/);
  assert.deepStrictEqual([fs.readFileSync(manifestPath(project), 'utf8'), script(project, ISSUES)], before);
});

test('AC12 --update says which values are missing and prints the command that repairs the install', () => {
  const { project } = install(choose('solo', 'local', 'azure-repos'));
  const out = ok(['--update', '--project', project]);
  const printed = updateCommand(out);
  assert.ok(printed, `no command printed: ${out}`);
  assert.match(printed, /--ado-project "\.\.\." --ado-repo "\.\.\."\s*$/);
  ok(printedArgs(printed, project));
  assert.strictEqual(assigned(script(project, PRS), 'ADO_REPO'), 'Filled');
});

test('AC7 with every value given, nothing is named as missing and no command is printed', () => {
  const { out } = install(choose('solo', 'ado', 'azure-repos'), [...VALUES, '--name', 'Test', '--project-name', 'demo']);
  assert.match(out, /installed successfully/);
  assert.doesNotMatch(out, /node install\/install\.js|Note:/);
});

// ── Values picked up from the scripts ────────────────────────────────────────

// Puts `line` in place of the assignment of `name` in the script, as a person typing into it would.
function type(project, rel, name, line) {
  const before = script(project, rel);
  const after = before.replace(new RegExp(`^${name}=.*$`, 'm'), () => line);
  assert.notStrictEqual(after, before, `${rel} has no ${name} line`);
  fs.writeFileSync(scriptPath(project, rel), after);
}

for (const [shape, line] of [
  ['trailing spaces', 'ADO_PROJECT="Typed Project"   '],
  ['a comment', 'ADO_PROJECT="Typed Project"  # our board'],
  ['single quotes', "ADO_PROJECT='Typed Project'"],
]) {
  test(`AC15 a typed value with ${shape} is picked up`, () => {
    const { project } = install(choose('solo', 'ado', 'none'));
    type(project, ISSUES, 'ADO_PROJECT', line);
    ok(['--update', '--project', project]);
    assert.strictEqual(manifest(project).answers.adoProject, 'Typed Project');
    assert.strictEqual(assigned(script(project, ISSUES), 'ADO_PROJECT'), 'Typed Project');
  });
}

for (const [shape, line, reason] of [
  ['an unsafe value', 'ADO_PROJECT="secret$(touch marker)"', /cannot hold/],
  ['no quotes', 'ADO_PROJECT=secretproject', /not a quoted value/],
]) {
  test(`AC15 a typed line with ${shape} is not kept, and said so without the value`, () => {
    const { project } = install(choose('solo', 'ado', 'none'));
    type(project, ISSUES, 'ADO_PROJECT', line);
    const out = ok(['--update', '--project', project]);
    assert.match(out, /\[WARN\] .*--ado-project .*list-issues\.sh/);
    assert.match(out, reason);
    assert.doesNotMatch(out, /secret/);
    assert.strictEqual(assigned(script(project, ISSUES), 'ADO_PROJECT'), 'YOUR_ADO_PROJECT');
    assert.doesNotMatch(manifest(project).answers.adoProject, /secret/);
    assert.match(updateCommand(out), /--ado-project "\.\.\."/);
  });
}

test('AC16 scripts that disagree: both are named, neither is kept, and the flag is asked for', () => {
  const { project } = install(choose('solo', 'ado', 'azure-repos'));
  type(project, ISSUES, 'ADO_PROJECT', 'ADO_PROJECT="Boards"');
  type(project, PRS, 'ADO_PROJECT', 'ADO_PROJECT="Code"');
  const out = ok(['--update', '--project', project]);
  assert.match(out, /disagree on --ado-project.*"Code" in code-platform\/active\/.*"Boards" in trackers\/active\//);
  assert.strictEqual(assigned(script(project, ISSUES), 'ADO_PROJECT'), 'YOUR_ADO_PROJECT');
  assert.strictEqual(assigned(script(project, PRS), 'ADO_PROJECT'), 'YOUR_ADO_PROJECT');
  assert.match(updateCommand(out), /--ado-project "\.\.\."/);
});

test('AC16 --switch-tracker does not say the disagreeing values were dropped: the PR scripts keep theirs', () => {
  const { project } = install(choose('solo', 'ado', 'azure-repos'));
  type(project, ISSUES, 'ADO_PROJECT', 'ADO_PROJECT="Boards"');
  type(project, PRS, 'ADO_PROJECT', 'ADO_PROJECT="Code"');
  const out = ok(['--switch-tracker', 'local', '--project', project]);
  assert.match(out, /disagree on --ado-project.*None was recorded/);
  assert.strictEqual(assigned(script(project, PRS), 'ADO_PROJECT'), 'Code');
});

test('AC17 --switch-tracker keeps the values typed into the scripts it removes', () => {
  const { project } = install(choose('solo', 'ado', 'none'));
  type(project, ISSUES, 'ADO_PROJECT', 'ADO_PROJECT="Typed Project"');
  ok(['--switch-tracker', 'local', '--project', project]);
  assert.strictEqual(manifest(project).answers.adoProject, 'Typed Project');
});

test('AC18 --switch-tracker counts a refused recorded value as missing, and says why', () => {
  const { project } = install(choose('solo', 'local', 'none'), VALUES);
  const recorded = manifest(project);
  fs.writeFileSync(manifestPath(project), JSON.stringify({ ...recorded, answers: { ...recorded.answers, adoProject: 'a$(touch marker)' } }));
  const out = ok(['--switch-tracker', 'ado', '--project', project]);
  assert.match(out, /\[WARN\] The recorded value of --ado-project cannot hold/);
  assert.match(updateCommand(out), /--ado-project "\.\.\."/);
  assert.doesNotMatch(out, /touch marker/);
});

test('AC19 --switch-tracker takes the ADO flags, and refuses an unsafe one before changing anything', () => {
  const { project } = install(choose('solo', 'local', 'azure-repos'));
  const refused = installer(['--switch-tracker', 'ado', '--project', project, '--ado-project', 'a$(touch marker)']);
  assert.strictEqual(refused.status, 1, refused.stdout);
  assert.strictEqual(manifest(project).tracker, 'local');
  ok(['--switch-tracker', 'ado', '--project', project, '--ado-project', 'Foo']);
  assert.strictEqual(assigned(script(project, ISSUES), 'ADO_PROJECT'), 'Foo');
  assert.strictEqual(assigned(script(project, PRS), 'ADO_PROJECT'), 'Foo');
  assert.strictEqual(manifest(project).answers.adoProject, 'Foo');
});

// ── Entries that are not plain files, and links ──────────────────────────────

for (const mode of [['--update'], ['--switch-tracker', 'ado']]) {
  test(`AC20 ${mode[0]} copes with a dangling link and a folder named like a script`, () => {
    const { project } = install(choose('solo', 'ado', 'none'), VALUES);
    const nowhere = path.join(project, 'nowhere');
    fs.rmSync(scriptPath(project, ISSUES));
    fs.symlinkSync(nowhere, scriptPath(project, ISSUES));
    fs.symlinkSync(nowhere, scriptPath(project, 'trackers/active/zz-dangling.sh'));
    fs.mkdirSync(scriptPath(project, 'trackers/active/x.sh'));
    ok([...mode, '--project', project]);
    assert.ok(!fs.existsSync(nowhere), 'a file was written through a link');
    assert.strictEqual(assigned(script(project, ISSUES), 'ADO_PROJECT'), 'Demo Project');
  });
}

test('AC21 --switch-tracker replaces a linked file in trackers/lib instead of writing through it', () => {
  const { project } = install(choose('solo', 'github', 'none'));
  const theirs = path.join(project, 'their-retry.sh');
  fs.writeFileSync(theirs, 'their own\n');
  const lib = scriptPath(project, 'trackers/lib/retry.sh');
  fs.rmSync(lib);
  fs.symlinkSync(theirs, lib);
  ok(['--switch-tracker', 'ado', '--project', project]);
  assert.strictEqual(fs.readFileSync(theirs, 'utf8'), 'their own\n');
  assert.ok(!fs.lstatSync(lib).isSymbolicLink(), 'the link is still there');
  assert.match(fs.readFileSync(lib, 'utf8'), /with_retry/);
});

// Every file under a folder with its contents.
const tree = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => path.join(e.parentPath || e.path, e.name))
  .sort()
  .map((file) => [path.relative(dir, file), fs.readFileSync(file, 'utf8')]);

test('AC22 --switch-tracker refuses when the whole trackers folder is a link', () => {
  const { project } = install(choose('solo', 'github', 'none'));
  const source = fs.mkdtempSync(path.join(tmp, 'source-'));
  const trackers = scriptPath(project, 'trackers');
  fs.cpSync(trackers, source, { recursive: true });
  fs.rmSync(trackers, { recursive: true, force: true });
  fs.symlinkSync(source, trackers, 'junction');
  const before = tree(source);
  const result = installer(['--switch-tracker', 'ado', '--project', project]);
  assert.strictEqual(result.status, 1, result.stdout);
  assert.match(result.stderr, /is a link/);
  assert.deepStrictEqual(tree(source), before);
});

// ── --backfill ───────────────────────────────────────────────────────────────

// An install from before manifests: a real one with its manifest taken away.
function legacyInstall(codePlatform, tracker = 'ado') {
  const { project } = install(choose('solo', tracker, codePlatform), VALUES);
  fs.rmSync(manifestPath(project));
  return project;
}
const activePrs = (project) => script(project, 'code-platform/active/get-pr-review-threads.sh');
const backfill = (project) => ok(['--yes', '--backfill', '--project', project, '--local', REPO]);

for (const platform of ['azure-repos', 'github', 'none']) {
  test(`AC13 --backfill records the ${platform} code platform, leaves the scripts, and --update keeps it`, () => {
    const project = legacyInstall(platform);
    const before = activePrs(project);
    backfill(project);
    assert.strictEqual(activePrs(project), before, '--backfill rewrote a script');
    assert.strictEqual(manifest(project).codePlatform, platform);
    ok(['--update', '--project', project, '--local', REPO]);
    assert.strictEqual(activePrs(project), before);
  });
}

test('AC13 scripts --backfill cannot name are said so, not guessed, and --update leaves them', () => {
  const project = legacyInstall('azure-repos');
  const own = '#!/bin/bash\n# a script of the person\'s own\n';
  const dir = scriptPath(project, 'code-platform/active');
  for (const file of fs.readdirSync(dir)) fs.writeFileSync(path.join(dir, file), own);
  assert.match(backfill(project), /code platform: unknown/);
  assert.strictEqual(manifest(project).codePlatform, null);
  assert.match(ok(['--update', '--project', project, '--local', REPO]), /code platform of this install is not recorded/);
  assert.strictEqual(activePrs(project), own);
});

for (const tracker of ['ado', 'github', 'todoist', 'local']) {
  test(`AC23 --backfill records the ${tracker} tracker and changes no file but the manifest`, () => {
    const project = legacyInstall('none', tracker);
    const before = tree(project);
    backfill(project);
    assert.strictEqual(manifest(project).tracker, tracker);
    assert.deepStrictEqual(tree(project).filter(([file]) => !file.endsWith('.harness-manifest.json')), before);
  });
}

test('AC23 a tracker --backfill cannot tell is said so, and --update leaves its scripts', () => {
  const project = legacyInstall('none', 'local');
  const own = '#!/bin/bash\n# a script of the person\'s own\n';
  const dir = scriptPath(project, 'trackers/active');
  for (const file of fs.readdirSync(dir)) fs.writeFileSync(path.join(dir, file), own);
  const before = tree(dir);
  assert.match(backfill(project), /tracker: unknown/);
  assert.strictEqual(manifest(project).tracker, null);
  for (let run = 0; run < 2; run++) {
    assert.match(ok(['--update', '--project', project, '--local', REPO]), /tracker of this install is not recorded/);
    assert.deepStrictEqual(tree(dir), before);
  }
});

// ── --switch-tracker on a linked install ─────────────────────────────────────

// .claude/trackers/active as a link to a private copy of the adapter, the way `npm run dogfood` links it to
// the source. Never a link into this repo.
function linkedInstall() {
  const { project } = install(choose('solo', 'github', 'none'));
  const source = fs.mkdtempSync(path.join(tmp, 'source-'));
  const active = scriptPath(project, 'trackers/active');
  fs.cpSync(active, source, { recursive: true });
  fs.rmSync(active, { recursive: true, force: true });
  fs.symlinkSync(source, active, 'junction');
  assert.ok(!fs.realpathSync(active).startsWith(REPO + path.sep), 'the link leads into the repo');
  return { project, source, active };
}
const contents = (dir) => fs.readdirSync(dir).sort().map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]);

test('AC14 --switch-tracker refuses a linked adapter folder and leaves what it links to', () => {
  const { project, source, active } = linkedInstall();
  const before = contents(source);
  assert.ok(before.length > 0);
  const result = installer(['--switch-tracker', 'ado', '--project', project]);
  assert.strictEqual(result.status, 1, result.stdout);
  assert.match(result.stderr, /is a link/);
  assert.deepStrictEqual(contents(source), before);
  assert.strictEqual(manifest(project).tracker, 'github');
  // The way out the message gives: without the link, the switch goes through.
  fs.unlinkSync(active);
  ok(['--switch-tracker', 'ado', '--project', project]);
  assert.match(script(project, ISSUES), /Azure DevOps adapter/);
});

test('AC9 --switch-tracker ado fills the recorded values into the new scripts', () => {
  const { project } = install(choose('solo', 'local', 'azure-repos'), VALUES);
  const out = ok(['--switch-tracker', 'ado', '--project', project]);
  assert.strictEqual(assigned(script(project, ISSUES), 'ADO_PROJECT'), 'Demo Project');
  assert.strictEqual(assigned(script(project, SPRINT), 'ADO_ORG_PATH'), 'Demo Project\\Team A');
  assert.doesNotMatch(out, /not configured/);
});

test('AC9 --switch-tracker ado says which values are missing and how to set them', () => {
  const { project } = install(choose('solo', 'local', 'none'));
  const out = ok(['--switch-tracker', 'ado', '--project', project]);
  assert.strictEqual(updateCommand(out)?.trim(), 'node install/install.js --update --project "<project folder>" --ado-project "..." --ado-org-path "..."', out);
});
