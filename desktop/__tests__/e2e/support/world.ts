// The world around the app in an end-to-end test: a temp HARNESS_HOME, fixture projects, a worker started
// as its Interface says, and the screenshot command. Nothing here touches the real ~/.harness or port 4000,
// and everything it starts it also stops.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandOf } from './processes.js';

export const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const repoRoot = path.resolve(desktopDir, '..');

export const tempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
// On Windows a program that is still ending holds its files, and maxRetries does not cover every call inside rmSync.
export function removeDir(dir: string): void {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(code) || Date.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

// A project with no Feature yet, listed in the home's projects.json.
export function writeProject(home: string, id: string): string {
  const project = path.join(home, 'fixtures', id);
  fs.mkdirSync(path.join(project, 'tasks', 'features'), { recursive: true });
  fs.writeFileSync(path.join(home, 'projects.json'), JSON.stringify({ projects: [{ id, path: project }] }));
  return project;
}

export const git = (folder: string, ...args: string[]): string => {
  const options = ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'maintenance.auto=false',
    '-c', 'gc.auto=0', '-c', 'core.fsmonitor=false'];
  const run = spawnSync('git', ['-C', folder, ...options, ...args], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${run.stderr}`);
  return run.stdout.trim();
};

interface Feature {
  readonly title: string;
  readonly approved?: boolean;
  readonly gateShown?: boolean;
  readonly phase?: string;
  // "status" or "status:step" per story.
  readonly stories?: readonly string[];
  // The stories' ids, where they are not s10, s20 and so on.
  readonly sids?: readonly string[];
  // When each story started.
  readonly started?: readonly string[];
  readonly minutesAgo?: number;
  readonly commit?: string;
  readonly log?: readonly string[];
  readonly question?: string;
  readonly checks?: number;
  readonly plan?: boolean;
}

function writeFile(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

// A Feature folder in the shapes the /implement scripts write.
export function writeFeature(project: string, fid: string, f: Feature): void {
  const dir = path.join(project, 'tasks', 'features', fid);
  const ts = new Date(Date.now() - (f.minutesAgo ?? 1) * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const phase = f.phase ?? (f.approved === false ? 'planning' : 'coding');
  const stories = (f.stories ?? ['pending', 'pending']).map((story, i) => {
    const [status, step] = story.split(':');
    const commit = status === 'committed' ? ` commit=${f.commit ?? 'aaaaaaa'}` : '';
    const started = f.started?.[i] ? ` started=${f.started[i]}` : '';
    return `story ${f.sids?.[i] ?? `s${i + 1}0`}: status=${status}${step ? ` step=${step}` : ''} title=Story title ${i + 1} blockers=${commit} attempts=0${started}`;
  });
  writeFile(path.join(dir, 'feature-state.md'), [
    `# Feature state — ${fid}`, '', `feature: ${fid}`, `title: ${f.title}`, 'run-mode: autonomous',
    `plan-approved: ${f.approved === false ? 'no' : 'yes'}`, 'base: main', `feature-branch: feature/${fid}-work`,
    `phase: ${phase}`, `updated: ${ts}`, ...(f.gateShown === false ? [] : ['gate-shown: yes']),
    '', '## Stories', '', ...stories, '',
  ].join('\n'));
  writeFile(path.join(dir, 'phase.md'),
    `schemaVersion: 1\nphase: ${phase}\nrole: builder\nupdated: ${ts}\nskill: implement\ndetail: sample\nfeature: ${fid}\n`);
  const lines = [`event=phase phase=${phase} detail="sample"`, ...(f.log ?? [])];
  writeFile(path.join(dir, 'progress.log'), lines.map((l) => `[harness] ts=${ts} feature=${fid} ${l}\n`).join(''));
  if (f.question) {
    const option = (id: string, label: string, recommended: boolean) =>
      ({ id, label, recommended, means: 'm', pros: ['p'], cons: ['c'], pickIf: 'a', skipIf: 'b' });
    writeFile(path.join(dir, 'questions.json'), JSON.stringify([{
      id: 'pause-1', text: f.question, answer: null, options: [option('nav', 'Top nav', true), option('set', 'Settings', false)],
    }]));
  }
  if (f.checks) {
    writeFile(path.join(dir, 'review', 'status.log'), ['security', 'architecture', 'acceptance'].slice(0, f.checks)
      .map((check) => `check=${check} findings=0 result=clean updated=${ts}\n`).join(''));
  }
  if (f.plan) {
    writeFile(path.join(dir, 'plan.md'),
      '# Plan\n\n## Coverage\n\n| Id | Requirement | Mapped to |\n|---|---|---|\n| R1 | A requirement | #s10 AC1 |\n');
  }
}

function writeIssue(project: string, id: string, title: string, blockedBy = ''): void {
  writeFile(path.join(project, 'tasks', 'issues', `${id}.md`), [
    '---', `id: ${id}`, `title: ${title}`, 'state: open', 'labels: []', 'type: Feature', 'parent: null',
    'assignee: null', `blocked_by: [${blockedBy}]`, 'created: 2026-12-01T09:00:00Z', 'closed: null',
    'close_reason: null', '---', '', 'Body.', '',
  ].join('\n'));
}

export const HOSTILE_TITLE = '<img src=x onerror=window.sample=1>';

const atCode = ['committed', 'running:code', 'pending'];

// Every state the files can show, in three projects listed in the home's projects.json: "alpha" (all that is
// open), "shipping" (a real repository with one branch in a PR and one merged) and "queue" (one Feature that
// waits on another, and a third with the same title).
export function writeBoardWorld(home: string): void {
  const root = path.join(home, 'fixtures');
  const [alpha, shipping, queue] = ['alpha', 'shipping', 'queue'].map((id) => path.join(root, id)) as [string, string, string];
  writeFeature(alpha, 'writing', { title: 'Writing feature', approved: false, gateShown: false });
  writeFeature(alpha, 'gate', { title: 'Gate feature', approved: false, question: 'Which way?', plan: true });
  writeFeature(alpha, 'ready', { title: HOSTILE_TITLE });
  writeFeature(alpha, 'building', { title: 'Building feature', stories: atCode });
  writeFeature(alpha, 'quiet', { title: 'Quiet feature', stories: atCode, minutesAgo: 42.5 });
  writeFeature(alpha, 'question', {
    title: 'Asking feature', stories: atCode, question: 'Where should the switcher live?', minutesAgo: 4,
    log: ['story=s20 event=run-paused phase=coding detail="pause-1: where the switcher lives"'],
  });
  writeFeature(alpha, 'stuck', {
    title: 'Stuck feature', stories: ['committed', 'stuck:tests', 'held'],
    log: ['story=s20 event=story-stuck phase=coding detail="SAMPLE_KEY is missing from .env.test"'],
  });
  const done = ['committed', 'committed'];
  writeFeature(alpha, 'panel', { title: 'Panel feature', stories: done, phase: 'reviewing', checks: 3 });
  writeFeature(alpha, 'proving', { title: 'Proving feature', stories: done, phase: 'testing', checks: 3 });

  fs.mkdirSync(shipping, { recursive: true });
  git(shipping, 'init', '-q', '-b', 'main');
  writeFile(path.join(shipping, 'base.txt'), 'base\n');
  git(shipping, 'add', 'base.txt');
  git(shipping, 'commit', '-q', '-m', 'base');
  const branch = (name: string): string => {
    git(shipping, 'checkout', '-q', '-b', `feature/${name}-work`, 'main');
    writeFile(path.join(shipping, `${name}.txt`), 'work\n');
    git(shipping, 'add', `${name}.txt`);
    git(shipping, 'commit', '-q', '-m', name);
    const sha = git(shipping, 'rev-parse', 'HEAD');
    git(shipping, 'checkout', '-q', 'main');
    return sha;
  };
  const shipped = (fid: string, title: string, commit: string) => writeFeature(shipping, fid, {
    title, stories: done, commit, phase: 'shipping', log: ['event=pr-opened phase=shipping detail="PR #102"'],
  });
  const merged = branch('merged');
  git(shipping, 'merge', '-q', '--no-ff', '-m', 'merge', 'feature/merged-work');
  shipped('merged', 'Merged feature', merged);
  shipped('inpr', 'Shipped feature', branch('inpr'));

  writeFeature(queue, 'base', { title: 'Base feature', stories: atCode });
  writeIssue(queue, 'waits', 'Waiting feature', 'base');
  writeIssue(queue, 'twin', 'Base feature');

  fs.writeFileSync(path.join(home, 'projects.json'), JSON.stringify({
    projects: [{ id: 'alpha', path: alpha }, { id: 'shipping', path: shipping }, { id: 'queue', path: queue }],
  }));
}

// One repository, "proof", where only git says how far each Feature is: every story is pending in its files and no log
// names a PR or a finish. "landed" is merged, "folder" has its own branch and folder, "idle" has nothing.
export function writeProofWorld(home: string): string {
  const project = path.join(home, 'fixtures', 'proof');
  fs.mkdirSync(project, { recursive: true });
  git(project, 'init', '-q', '-b', 'main');
  writeFile(path.join(project, '.gitignore'), 'tasks/\n.claude/\n');
  git(project, 'add', '.gitignore');
  git(project, 'commit', '-q', '-m', 'base');
  // The code platform's script, listing no PR, so that none of the person's own is run.
  writeFile(path.join(project, '.claude', 'code-platform', 'active', 'get-branch-prs.sh'), "#!/bin/bash\necho '[]'\n");

  git(project, 'checkout', '-q', '-b', 'feature/landed-work', 'main');
  for (const sid of ['s10', 's20']) {
    writeFile(path.join(project, `${sid}.txt`), 'work\n');
    git(project, 'add', `${sid}.txt`);
    git(project, 'commit', '-q', '-m', `Work\n\nStory: #${sid}`);
  }
  git(project, 'checkout', '-q', 'main');
  git(project, 'merge', '-q', '--no-ff', '-m', 'merge', 'feature/landed-work');
  git(project, 'worktree', 'add', '-q', '-b', 'feature/folder-work', path.join(home, 'fixtures', 'proof-folder'), 'main');

  writeFeature(project, 'landed', { title: 'Landed feature' });
  // Each has its own story ids, as real Features do: a save names its story by the id alone.
  writeFeature(project, 'folder', { title: 'Folder feature', sids: ['s30', 's40'] });
  writeFeature(project, 'idle', { title: 'Idle feature', sids: ['s50', 's60'] });
  fs.writeFileSync(path.join(home, 'projects.json'), JSON.stringify({ projects: [{ id: 'proof', path: project }] }));
  return project;
}

// A port nothing listens on: taken from the system, then released.
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

export function isListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
}

export interface Worker { readonly port: number; readonly pid: number; readonly stop: () => Promise<void> }

export async function startWorker(home: string, onPort = 0, more: Record<string, string> = {}): Promise<Worker> {
  const main = path.join(repoRoot, 'worker', 'dist', 'lib', 'main.js');
  if (!fs.existsSync(main)) throw new Error(`${main} is missing: run "npm --prefix worker run build" first`);
  const child = spawn(process.execPath, [main], {
    env: { ...process.env, ...more, HARNESS_HOME: home, HARNESS_WORKER_PORT: String(onPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  };
  let output = '';
  const port = new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the worker printed no start line: ${output}`)), 15_000);
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      const line = /worker listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output);
      if (line) { clearTimeout(timer); resolve(Number(line[1])); }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`the worker exited ${code}: ${output}`)); });
  });
  try {
    return { port: await port, pid: child.pid!, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

// Ends a process this file started, with everything it started itself (npm, node, Electron).
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']);
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    // The whole group has already ended.
  }
}

export interface Run { readonly code: number | null; readonly output: string }

const spawnOptions = (cwd: string, env: Record<string, string>) =>
  ({ cwd, env: { ...process.env, ...env }, detached: process.platform !== 'win32' });

// `npm run screenshot -- <args>` in desktop/.
export function runScreenshot(args: readonly string[], env: Record<string, string>): Promise<Run> {
  const npmCli = process.env['npm_execpath'];
  const npmArgs = ['run', 'screenshot', '--', ...args];
  const options = spawnOptions(desktopDir, env);
  return collect(npmCli
    ? spawn(process.execPath, [npmCli, ...npmArgs], options)
    : spawn('npm', npmArgs, { ...options, shell: process.platform === 'win32' }));
}

// The same command as built into another app folder.
export function runScreenshotIn(appDir: string, args: readonly string[], env: Record<string, string>): Promise<Run> {
  const script = path.join(appDir, 'dist', 'screenshot', 'screenshot.js');
  return collect(spawn(process.execPath, [script, ...args], spawnOptions(appDir, env)));
}

// A copy of the built app whose page has the word "Harness" in the colour of its background, so it draws
// nothing. It lies under desktop/dist/, where it finds desktop's installed packages.
export function writeBlankApp(): string {
  const dist = path.join(desktopDir, 'dist');
  const appDir = fs.mkdtempSync(path.join(dist, 'blank-app-'));
  fs.copyFileSync(path.join(desktopDir, 'package.json'), path.join(appDir, 'package.json'));
  for (const folder of ['main', 'screenshot', 'worker-client']) {
    fs.cpSync(path.join(dist, folder), path.join(appDir, 'dist', folder), { recursive: true });
  }
  const renderer = path.join(appDir, 'dist', 'renderer');
  fs.mkdirSync(renderer);
  fs.writeFileSync(path.join(renderer, 'blank.css'), 'html, body { margin: 0; background: #000; color: #000; }\n');
  fs.writeFileSync(path.join(renderer, 'index.html'),
    '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="./blank.css"><body>Harness</body>\n');
  return appDir;
}

function collect(child: ChildProcess): Promise<Run> {
  let output = '';
  child.stdout?.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr?.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      killTree(child);
      reject(new Error(`the screenshot command did not end within 60 s: ${output}`));
    }, 60_000);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('close', (code) => {
      clearTimeout(timer);
      killTree(child);
      resolve({ code, output });
    });
  });
}

// Which question Feature 1's card has: two stories that nobody works on, a skipped story the app cannot judge, or all
// of it merged.
export type Ending = 'storiesLeft' | 'cannotTell' | 'merged';

const ENDINGS: Readonly<Record<Ending, { readonly stories: readonly string[]; readonly saved: number }>> = {
  storiesLeft: { stories: ['committed', 'committed', 'committed', 'pending', 'pending'], saved: 3 },
  cannotTell: { stories: ['committed', 'skipped'], saved: 1 },
  merged: { stories: ['committed', 'committed'], saved: 2 },
};

export interface FinishedWorld {
  readonly project: string;
  // A worker on this home, with the stand-in `claude`, and with nothing of the person's own installed.
  readonly start: () => Promise<Worker>;
  // Puts Feature 2 in Up next, as a person did earlier.
  readonly queueSecond: (worker: Worker) => Promise<void>;
  // The ids of the programs started to build Feature 2.
  readonly builds: () => number[];
  // A story more for Feature 1, being built in a terminal in its own folder.
  readonly addStory: () => void;
  // The line /implement writes when Feature 2's step is done.
  readonly finishStep: () => void;
  // Ends what is left of the stand-in's programs.
  readonly endBuilds: () => void;
}

// One real repository, "ends": "Feature 1" (B1) and "Feature 2" (F2), approved, not started, which waits for it.
export function writeFinishedWorld(home: string, ending: Ending): FinishedWorld {
  const project = path.join(home, 'fixtures', 'ends');
  const { stories, saved } = ENDINGS[ending];
  const sids = stories.map((_, i) => `b${i + 1}`);
  fs.mkdirSync(project, { recursive: true });
  git(project, 'init', '-q', '-b', 'main');
  writeFile(path.join(project, '.gitignore'), 'tasks/\n.claude/\n');
  git(project, 'add', '.gitignore');
  git(project, 'commit', '-q', '-m', 'base');
  fs.cpSync(path.join(repoRoot, 'skills', 'implement', 'bin'), path.join(project, '.claude', 'skills', 'implement', 'bin'), { recursive: true });
  writeFile(path.join(project, '.claude', 'code-platform', 'active', 'get-branch-prs.sh'), "#!/bin/bash\necho '[]'\n");

  const save = (sid: string) => {
    writeFile(path.join(project, `${sid}.txt`), 'work\n');
    git(project, 'add', `${sid}.txt`);
    git(project, 'commit', '-q', '-m', `Work\n\nStory: #${sid}`);
  };
  git(project, 'checkout', '-q', '-b', 'feature/B1-work', 'main');
  sids.slice(0, saved).forEach(save);
  git(project, 'checkout', '-q', 'main');
  git(project, 'merge', '-q', '--no-ff', '-m', 'merge', 'feature/B1-work');

  const first = (more: readonly string[], ids: readonly string[]) =>
    writeFeature(project, 'B1', { title: 'Feature 1', stories: more, sids: ids, minutesAgo: 60 });
  first(stories, sids);
  writeIssue(project, 'B1', 'Feature 1');
  writeFeature(project, 'F2', { title: 'Feature 2', sids: ['f1', 'f2'], minutesAgo: 60 });
  writeIssue(project, 'F2', 'Feature 2', 'B1');

  const claude = path.join(home, 'claude');
  const fixtures = path.join(repoRoot, 'worker', '__tests__', 'fixtures');
  const program = path.join(claude, 'claude-stub.mjs');
  fs.mkdirSync(claude, { recursive: true });
  fs.copyFileSync(path.join(fixtures, 'stub-claude.mjs'), program);
  fs.copyFileSync(path.join(fixtures, 'still-there.cjs'), path.join(claude, 'still-there.cjs'));
  writeFile(path.join(claude, 'stub.json'), JSON.stringify({ script: [{ claim: true }], hold: true, stayAlive: true }));
  writeFile(path.join(home, 'settings.json'), JSON.stringify({ claudePath: program }));
  writeFile(path.join(home, 'projects.json'), JSON.stringify({ projects: [{ id: 'ends', path: project }] }));
  const userHome = path.join(home, 'user');
  fs.mkdirSync(userHome, { recursive: true });

  const started = () => fs.readdirSync(claude).flatMap((name) => {
    const run = /^run-(\d+\.\d+)\.json$/.exec(name);
    return run ? [{ id: run[1]!, pid: Number(run[1]!.split('.')[0]) }] : [];
  });
  const told = (id: string): string => {
    const file = path.join(claude, `stdin-${id}.txt`);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  };
  return {
    project,
    start: () => startWorker(home, 0, { HOME: userHome, USERPROFILE: userHome }),
    queueSecond: async (worker) => {
      const token = fs.readFileSync(path.join(home, 'token'), 'utf8').trim();
      const reply = await fetch(`http://127.0.0.1:${worker.port}/api/features/ends/F2/start`,
        { method: 'POST', headers: { authorization: `Bearer ${token}` } });
      if (reply.status !== 202) throw new Error(`Feature 2 was not put in Up next: ${await reply.text()}`);
    },
    builds: () => started().filter((run) => told(run.id).includes('/implement --resume F2"')).map((run) => run.pid),
    addStory: () => {
      git(project, 'worktree', 'add', '-q', path.join(home, 'fixtures', 'ends-B1'), 'feature/B1-work');
      first([...stories, 'pending'], [...sids, `b${sids.length + 1}`]);
      writeFile(path.join(project, 'tasks', 'features', 'B1', 'heartbeat'), '');
    },
    finishStep: () => fs.appendFileSync(path.join(project, 'tasks', 'features', 'F2', 'progress.log'),
      `[harness] ts=${new Date().toISOString()} feature=F2 event=step phase=coding detail="sample"\n`),
    endBuilds: () => {
      for (const { pid } of started()) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // Already ended, as the worker's stop leaves it.
        }
      }
    },
  };
}

// Written whole, under another name first: a worker or a program may be reading it.
export function writeWhole(file: string, text: string): void {
  fs.writeFileSync(`${file}.tmp`, text);
  fs.renameSync(`${file}.tmp`, file);
}

// One line of what `claude` prints, as a script step of the stand-in.
const emit = (line: object) => ({ emit: line });
const state = (name: 'idle' | 'running') => emit({ type: 'system', subtype: 'session_state_changed', state: name });

// A whole turn that ends with `text` and leaves nothing running.
const turnEndingWith = (text: string): readonly object[] => [
  state('running'),
  emit({ type: 'system', subtype: 'init', model: 'claude-test-1' }),
  emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, parent_tool_use_id: null }),
  emit({ type: 'result', subtype: 'success', is_error: false, result: text, modelUsage: {} }),
  state('idle'),
];

// What a build does once it has claimed its Feature: waits for the person, gets stuck on its first story and ends,
// just works on, or does what the stand-in's script says.
export type Build = { readonly waits: string } | { readonly stuckOn: string } | { readonly script: readonly object[] } | 'works';

function stubConfig(build: Build): object {
  if (build === 'works') return { script: [{ claim: true }, { gate: 'never' }] };
  if ('script' in build) return { script: build.script };
  if ('waits' in build) return { script: [{ claim: true }, ...turnEndingWith(build.waits), { gate: 'never' }] };
  const stuck = { state: ['set', '--feature', '$FID', '--story', build.stuckOn, 'status=stuck'] };
  return { script: [{ claim: true }, stuck, ...turnEndingWith('I am stuck.')] };
}

export interface QueueFeature {
  readonly fid: string;
  readonly title: string;
  // How many stories it has, and how many of them are saved in git. Its file says every one is pending.
  readonly stories: number;
  readonly saved?: number;
  readonly parked?: boolean;
  // false: no plan is approved and no gate shown, so it can be planned.
  readonly approved?: boolean;
}

export interface QueueWorld {
  readonly project: string;
  // A worker on this home, with the stand-in `claude`, and with nothing of the person's own installed.
  readonly start: () => Promise<Worker>;
  // What the worker is asked, with its key; the answer must be a success.
  readonly ask: <Reply>(worker: Worker, method: 'GET' | 'POST' | 'PUT', route: string, body?: object) => Promise<Reply>;
  // What the programs started from now on do.
  readonly builds: (build: Build) => void;
  // The ids of the programs started to build the Feature.
  readonly started: (fid: string) => number[];
  readonly slots: (total: number) => void;
  // Ends what is left of the stand-in's programs.
  readonly end: () => void;
}

// One real repository, "shop", with these Features, and a stand-in for `claude` that does `first`.
export function writeQueueWorld(home: string, features: readonly QueueFeature[], slots: number, first: Build): QueueWorld {
  const project = path.join(home, 'fixtures', 'shop');
  fs.mkdirSync(project, { recursive: true });
  git(project, 'init', '-q', '-b', 'main');
  writeFile(path.join(project, '.gitignore'), 'tasks/\n.claude/\n');
  git(project, 'add', '.gitignore');
  git(project, 'commit', '-q', '-m', 'base');
  fs.cpSync(path.join(repoRoot, 'skills', 'implement', 'bin'), path.join(project, '.claude', 'skills', 'implement', 'bin'), { recursive: true });
  writeFile(path.join(project, '.claude', 'code-platform', 'active', 'get-branch-prs.sh'), "#!/bin/bash\necho '[]'\n");

  for (const f of features) {
    // Each story id is one Feature's own: a save names its story by the id alone.
    const sids = Array.from({ length: f.stories }, (_, i) => `${f.fid}-${i + 1}`);
    if (f.saved) {
      git(project, 'checkout', '-q', '-b', `feature/${f.fid}-work`, 'main');
      for (const sid of sids.slice(0, f.saved)) {
        writeFile(path.join(project, `${sid}.txt`), 'work\n');
        git(project, 'add', `${sid}.txt`);
        git(project, 'commit', '-q', '-m', `Work\n\nStory: #${sid}`);
      }
      git(project, 'checkout', '-q', 'main');
    }
    const planned = f.approved === false ? { approved: false, gateShown: false } : {};
    writeFeature(project, f.fid, { title: f.title, sids, stories: sids.map(() => 'pending'), minutesAgo: 60, ...planned });
    writeIssue(project, f.fid, f.title);
  }

  const claude = path.join(home, 'claude');
  const fixtures = path.join(repoRoot, 'worker', '__tests__', 'fixtures');
  const program = path.join(claude, 'claude-stub.mjs');
  fs.mkdirSync(claude, { recursive: true });
  fs.copyFileSync(path.join(fixtures, 'stub-claude.mjs'), program);
  fs.copyFileSync(path.join(fixtures, 'still-there.cjs'), path.join(claude, 'still-there.cjs'));
  const builds = (build: Build) => writeWhole(path.join(claude, 'stub.json'), JSON.stringify(stubConfig(build)));
  builds(first);
  const settings = (total: number) => writeWhole(path.join(home, 'settings.json'), JSON.stringify({ claudePath: program, slots: total }));
  settings(slots);
  writeWhole(path.join(home, 'projects.json'), JSON.stringify({ projects: [{ id: 'shop', path: project }] }));
  const parked = features.filter((f) => f.parked).map((f) => ({ project: 'shop', fid: f.fid, parked: true }));
  writeWhole(path.join(home, 'queue.json'), JSON.stringify({ items: parked }));
  const userHome = path.join(home, 'user');
  fs.mkdirSync(userHome, { recursive: true });

  const runs = () => fs.readdirSync(claude).flatMap((name) => {
    const run = /^run-(\d+\.\d+)\.json$/.exec(name);
    return run ? [{ id: run[1]!, pid: Number(run[1]!.split('.')[0]) }] : [];
  });
  const told = (id: string): string => {
    const file = path.join(claude, `stdin-${id}.txt`);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  };
  return {
    project,
    start: () => startWorker(home, 0, { HOME: userHome, USERPROFILE: userHome }),
    ask: async <Reply>(worker: Worker, method: 'GET' | 'POST' | 'PUT', route: string, body?: object) => {
      const token = fs.readFileSync(path.join(home, 'token'), 'utf8').trim();
      const reply = await fetch(`http://127.0.0.1:${worker.port}${route}`, {
        method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!reply.ok) throw new Error(`${method} ${route} answered ${reply.status}: ${await reply.text()}`);
      return (await reply.json()) as Reply;
    },
    builds,
    started: (fid) => runs().filter((run) => new RegExp(`/implement (--resume )?${fid}"`).test(told(run.id))).map((run) => run.pid),
    slots: settings,
    end: () => {
      for (const { pid } of runs()) {
        // Only what still runs the stand-in of this home: an id may be another program's by now.
        if (commandOf(pid).includes(claude.replaceAll('\\', '/'))) process.kill(pid, 'SIGKILL');
      }
    },
  };
}

export interface RunWorld {
  readonly project: string;
  // git's short id of the commit of the first story.
  readonly sha: string;
}

// One project, "billing", whose Feature "usage" is being built in a terminal: a real branch with the first story saved,
// the tests counted on it, and saved steps in the format of worker/README.md's Interface.
export function writeRunWorld(home: string): RunWorld {
  const project = path.join(home, 'fixtures', 'billing');
  fs.mkdirSync(project, { recursive: true });
  git(project, 'init', '-q', '-b', 'main');
  writeFile(path.join(project, '.gitignore'), 'tasks/\n');
  git(project, 'add', '.gitignore');
  git(project, 'commit', '-q', '-m', 'base');
  git(project, 'checkout', '-q', '-b', 'feature/usage-work');
  writeFile(path.join(project, 's10.txt'), 'work\n');
  git(project, 'add', 's10.txt');
  git(project, 'commit', '-q', '-m', 'Work\n\nStory: #s10');
  const sha = git(project, 'rev-parse', '--short', 'HEAD');

  writeFeature(project, 'usage', {
    title: 'Usage billing', commit: sha, stories: ['committed', 'running:code', 'pending', 'pending', 'pending'],
  });
  const state = path.join(project, 'tasks', 'features', 'usage', 'feature-state.md');
  fs.writeFileSync(state, fs.readFileSync(state, 'utf8').replace(/(story s10: [^\n]*)/, '$1 tests=41/42'));
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
  const step = (n: number, agent: string, saved: string | null, seconds: number) => JSON.stringify({
    v: 1, n, ts: ago(seconds), run: 'run-1', agent, agentId: agent === 'orchestrator' ? null : `${agent}-${n}`,
    story: saved === null ? null : 's20', step: saved, kind: 'tool', tool: 'Bash', input: { command: 'npm test' }, result: 'ok',
    trimmed: false, isError: false, files: [], thinking: null, ms: 10,
  });
  writeFile(path.join(project, 'tasks', 'features', 'usage', 'steps.jsonl'), [
    step(1, 'orchestrator', null, 600), step(2, 'story-builder', 'tests', 500), step(3, 'suite-runner', 'red', 260),
    step(4, 'story-builder', 'code', 2),
  ].map((line) => `${line}\n`).join(''));
  fs.writeFileSync(path.join(home, 'projects.json'), JSON.stringify({ projects: [{ id: 'billing', path: project }] }));
  return { project, sha };
}
