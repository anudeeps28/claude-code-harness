// The world of the run screen's tabs: "Usage billing", built in a terminal, on a real branch that adds, changes,
// deletes and renames files, with a plan and 250 saved steps in the format of worker/README.md's Interface
// (not a test file).
import fs from 'node:fs';
import path from 'node:path';
import { git, HOSTILE_TITLE, writeFeature } from './world.js';

export const HOSTILE = {
  title: HOSTILE_TITLE,
  command: 'echo <script>window.stepRan=1</script>',
  message: 'Done <img src=x onerror=window.messageRan=1>',
  plan: '<script>window.planRan=1</script>',
  picture: '![a picture](https://example.invalid/b.png)',
  inline: 'Inline <img src=https://example.invalid/a.png onerror=window.planRan=1> picture.',
  patch: '<img src=x onerror=window.patchRan=1>',
  subject: 'Work <img src=x onerror=window.subjectRan=1>',
} as const;

const write = (file: string, text: string | Buffer): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

const lines = (name: string): string => Array.from({ length: 8 }, (_, i) => `${name} line ${i + 1}\n`).join('');

export const PLAN = [
  '# The usage plan', '',
  ...Array.from({ length: 30 }, (_, i) => [
    `## Story #s${i + 1}0 — Part ${i + 1}`, '', '**Modules touched:** billing', '**Interface changes:** none', '',
    '| Fact | Where it is put |', '|---|---|', `| Fact ${i + 1} | worker/lib/part-${i + 1}.ts |`, '',
    ...Array.from({ length: 8 }, (__, n) => `- Line ${n + 1} of part ${i + 1}: the meter counts each call once.`), '',
  ].join('\n')),
].join('\n');

const command = (n: number): string => `echo call-${n}z`;

// Step n of the saved ones: the last is the orchestrator's, with a few of the sub-agents' before it.
function record(n: number, hostile: boolean, count: number): string {
  const agent = n === 241 ? 'suite-runner' : n >= 242 && n <= 244 ? 'story-builder' : 'orchestrator';
  const base = {
    v: 1, n, ts: new Date(Date.now() - (count + 10 - n) * 1000).toISOString(), run: 'run-1', agent,
    agentId: agent === 'orchestrator' ? null : `${agent}-1`, story: n <= 100 ? 's10' : 's20', step: 'code', kind: 'tool',
    tool: 'Bash', input: { command: command(n) } as object, result: `answer ${n}\nfull output of call ${n}`,
    trimmed: false, isError: false, files: [] as string[], thinking: agent === 'orchestrator' ? null : `Thinking before ${n}.`, ms: 10,
  };
  if (n === 243) {
    return JSON.stringify({ ...base, tool: 'Edit', input: { file_path: 'src/meter.ts' }, result: 'Edited the meter' });
  }
  if (n === 248) {
    const text = hostile ? HOSTILE.message : 'The meter tests pass now.';
    return JSON.stringify({ ...base, kind: 'message', tool: null, input: null, result: text });
  }
  if (n === 249 && hostile) return JSON.stringify({ ...base, input: { command: HOSTILE.command } });
  return JSON.stringify(base);
}

export const stepsText = (hostile = false, count = 250): string =>
  Array.from({ length: count }, (_, i) => `${record(i + 1, hostile, count)}\n`).join('');

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

export interface TabsOptions {
  // Without saved steps, as a run started in a terminal leaves them.
  readonly steps?: boolean;
  readonly hostile?: boolean;
}

export interface TabsWorld {
  readonly project: string;
  // git's own summary of what the branch changes.
  readonly stat: string;
}

// The branch: keep.ts has one line changed, new.ts is added, gone.txt deleted, old-name.txt renamed, logo.bin added.
function writeBranch(project: string, hostile: boolean): string {
  git(project, 'init', '-q', '-b', 'main');
  write(path.join(project, '.gitignore'), 'tasks/\n');
  write(path.join(project, 'keep.ts'), 'export const unit = 1;\nexport const rounded = false;\nexport const step = 5;\n');
  write(path.join(project, 'gone.txt'), lines('gone'));
  write(path.join(project, 'old-name.txt'), lines('moved'));
  git(project, 'add', '.');
  git(project, 'commit', '-q', '-m', 'base');
  git(project, 'checkout', '-q', '-b', 'feature/usage-work');
  write(path.join(project, 'keep.ts'), 'export const unit = 1;\nexport const rounded = true;\nexport const step = 5;\n');
  write(path.join(project, 'new.ts'), 'export const added = 1;\n');
  write(path.join(project, 'page.html'), `${hostile ? HOSTILE.patch : '<p>usage</p>'}\n`);
  write(path.join(project, 'logo.bin'), Buffer.from([0, 1, 2, 0, 255, 0, 3]));
  fs.rmSync(path.join(project, 'gone.txt'));
  fs.renameSync(path.join(project, 'old-name.txt'), path.join(project, 'new-name.txt'));
  git(project, 'add', '-A');
  git(project, 'commit', '-q', '-m', `${hostile ? HOSTILE.subject : 'Work'}\n\nStory: #s10`);
  return git(project, 'diff', '--stat', 'main...feature/usage-work');
}

export function writeTabsWorld(home: string, { steps = true, hostile = false }: TabsOptions = {}): TabsWorld {
  const project = path.join(home, 'fixtures', 'billing');
  fs.mkdirSync(project, { recursive: true });
  const stat = writeBranch(project, hostile);
  writeFeature(project, 'usage', {
    title: hostile ? HOSTILE.title : 'Usage billing', commit: git(project, 'rev-parse', '--short', 'HEAD'),
    stories: ['committed', 'running:code', 'pending'], started: [minutesAgo(20), minutesAgo(0)],
    log: ['story=s10 event=story-started phase=coding', 'story=s10 event=story-committed phase=coding'],
  });
  const feature = path.join(project, 'tasks', 'features', 'usage');
  const plan = hostile ? `${PLAN}\n## Notes\n\n${HOSTILE.plan}\n\n${HOSTILE.inline}\n\n${HOSTILE.picture}\n` : PLAN;
  write(path.join(feature, 'plan.md'), plan);
  if (steps) write(path.join(feature, 'steps.jsonl'), stepsText(hostile));
  write(path.join(home, 'projects.json'), JSON.stringify({ projects: [{ id: 'billing', path: project }] }));
  return { project, stat };
}
