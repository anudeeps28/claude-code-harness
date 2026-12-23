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
  for (const tool of ['az', 'gh']) {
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

test('AC7 the printed "fill them in later" command keeps the choices made and fills the values', () => {
  const choices = [...choose('enterprise', 'ado', 'azure-repos'), '--prd-mode', 'tracker', '--name', 'Test Person'];
  const { project, out } = install(choices);
  const printed = out.split('\n').find((line) => line.includes('node install/install.js --yes'));
  assert.ok(printed, `no command printed: ${out}`);
  // Run it as printed, with each "..." filled in.
  const args = [...printed.trim().replace('"..."', '"Filled"').replaceAll('"..."', '"x"')
    .matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]).slice(2);
  ok(args);
  const after = manifest(project);
  assert.deepStrictEqual([after.workflowPack, after.tracker, after.codePlatform, after.prdMode, after.answers.userName],
    ['enterprise', 'ado', 'azure-repos', 'tracker', 'Test Person'], printed);
  assert.doesNotMatch(assigned(script(project, ISSUES), 'ADO_PROJECT'), /^YOUR_/);
});

// ── Values that would break or run inside the script ─────────────────────────

for (const [flag, value] of [
  ['--ado-project', 'a"b'],
  ['--ado-project', 'a$(touch marker)'],
  ['--ado-repo', 'a`touch marker`'],
  ['--ado-org-path', 'Demo\\'],
]) {
  test(`AC10 ${flag} ${value}: refused with a message naming the flag, and nothing is written`, () => {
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
  assert.strictEqual(assigned(script(project, ISSUES), 'ADO_PROJECT'), 'YOUR_ADO_PROJECT');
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
  const printed = out.split('\n').find((line) => line.includes('node install/install.js --update'));
  assert.ok(printed, `no command printed: ${out}`);
  assert.match(printed, /--ado-project "\.\.\." --ado-repo "\.\.\."\s*$/);
  const args = [...printed.trim().replaceAll('"..."', '"Filled"').matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]).slice(2);
  ok(args);
  assert.strictEqual(assigned(script(project, PRS), 'ADO_REPO'), 'Filled');
});

test('AC7 with every value given, no "fill them in later" command is printed', () => {
  const { out } = install(choose('solo', 'ado', 'azure-repos'), [...VALUES, '--name', 'Test', '--project-name', 'demo']);
  assert.match(out, /installed successfully/);
  assert.doesNotMatch(out, /node install\/install\.js/);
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
  assert.match(out, /node install\/install\.js --update --project .*--ado-project "\.\.\." --ado-org-path "\.\.\."/);
});
