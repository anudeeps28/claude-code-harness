// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const repoRoot = path.resolve(desktopDir, '..');
const readText = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const readJson = (...parts: string[]) => JSON.parse(readText(path.join(...parts))) as Record<string, any>;
const temp = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const remove = (dir: string) => fs.rmSync(dir, { recursive: true, force: true });

// ── AC1: the CI job ────────────────────────────────────────────────────────────

// The text of one top-level job of ci.yml: from "  <name>:" to the next two-space-indented key.
function jobText(yaml: string, name: string): string | null {
  const lines = yaml.split(/\r?\n/);
  const start = lines.indexOf(`  ${name}:`);
  if (start < 0) return null;
  const next = lines.findIndex((line, i) => i > start && /^ {2}[A-Za-z0-9_-]+:/.test(line));
  return lines.slice(start, next < 0 ? lines.length : next).join('\n');
}

interface Step { readonly commands: string[]; readonly text: string }

// Each step of a job, its command written as "<folder>: <command>", the folder being its
// working-directory (the step's or the job's default). Only a one-line "run" is read; any other way of
// writing one throws, so no step is silently passed over.
function stepsOf(job: string): Step[] {
  const blocks: string[] = [];
  for (const line of job.split('\n')) {
    if (/^ {6}- /.test(line)) blocks.push(line);
    else if (blocks.length > 0 && /^( {8,}\S|\s*$)/.test(line)) blocks[blocks.length - 1] += `\n${line}`;
  }
  const jobFolder = /^ {4}defaults:\s*\n {6}run:\s*\n(?: {8}.*\n)*? {8}working-directory:\s*(\S+)/m.exec(job)?.[1] ?? '.';
  return blocks.map((text) => {
    const folder = /^\s*(?:- )?working-directory:\s*(\S+)/m.exec(text)?.[1] ?? jobFolder;
    // A "run:" nested deeper than a step's own keys is the job's defaults or an input, not a command.
    const run = /^(?: {6}- | {8})run:(.*)$/m.exec(text)?.[1]?.trim();
    if (run !== undefined && (run === '' || /^[|>]/.test(run) || run.includes('--prefix'))) {
      throw new Error(`unsupported "run" form in ci.yml: ${text.trim()}`);
    }
    return { commands: run === undefined ? [] : [`${folder.replace(/^\.\//, '')}: ${run}`], text };
  });
}

function ciProblems(yaml: string): string[] {
  const job = jobText(yaml.replace(/\r\n/g, '\n'), 'desktop');
  if (job === null) return ['ci.yml has no "desktop" job'];
  const problems: string[] = [];
  const need = (ok: boolean, what: string) => { if (!ok) problems.push(what); };
  need(/os:\s*\[\s*macos-latest\s*,\s*windows-latest\s*\]/.test(job), 'the matrix is not macos-latest and windows-latest');
  need(/runs-on:\s*\$\{\{\s*matrix\.os\s*\}\}/.test(job), 'the job does not run on matrix.os');
  need(/node-version:\s*['"]?24['"]?\s*$/m.test(job), 'the job does not use Node 24');
  need(!/continue-on-error/.test(job), 'a failure must fail the job');

  const steps = stepsOf(job);
  const at = (what: string, match: (command: string) => boolean, packagedRun = false): number => {
    const i = steps.findIndex((s) => s.commands.some(match) && /HARNESS_APP:\s*['"]?packaged/.test(s.text) === packagedRun);
    need(i >= 0, `no step: ${what}`);
    if (i >= 0) need(!/^\s*(?:- )?if:/m.test(steps[i]!.text), `the step "${what}" is conditional`);
    return i;
  };
  const is = (wanted: string) => (command: string) => command === wanted;
  const workerInstall = at('npm ci for the worker', is('worker: npm ci'));
  const appInstall = at('npm ci for desktop', is('desktop: npm ci'));
  const workerBuild = at('build the worker', is('worker: npm run build'));
  const electron = at('npx install-electron', is('desktop: npx install-electron'));
  const unit = at('npm test in desktop', is('desktop: npm test'));
  const build = at('npm run build in desktop', is('desktop: npm run build'));
  const e2e = at('npm run e2e', is('desktop: npm run e2e'));
  const pack = at('npm run package', is('desktop: npm run package'));
  const again = at('the window spec with HARNESS_APP=packaged',
    (c) => /^desktop: (npm run e2e -- window|npx playwright test window)/.test(c), true);
  const upload = steps.findIndex((s) => /uses:\s*actions\/upload-artifact@/.test(s.text));
  need(upload >= 0, 'no step uploads the screenshots');
  if (upload >= 0) {
    need(/path:\s*desktop\/dist\/screenshots/.test(steps[upload]!.text), 'the upload is not desktop/dist/screenshots');
    need(/name:.*\$\{\{\s*matrix\.os\s*\}\}/.test(steps[upload]!.text), 'each system needs its own artifact name');
  }
  const order: [string, number, number][] = [
    ['the worker is installed before it is built', workerInstall, workerBuild],
    ['desktop is installed before Electron is fetched', appInstall, electron],
    ['desktop is installed before its tests', appInstall, unit],
    ['the worker is built before the e2e run', workerBuild, e2e],
    ['Electron is fetched before the e2e run', electron, e2e],
    ['the app is built before the e2e run', build, e2e],
    ['the app is built before it is packaged', build, pack],
    ['the app is packaged before the packaged run', pack, again],
    ['the screenshots are uploaded after the packaged run', again, upload],
  ];
  for (const [what, first, second] of order) {
    if (first >= 0 && second >= 0) need(first < second, `wrong order: ${what}`);
  }
  return problems;
}

const GOOD_CI = `jobs:
  desktop:
    strategy:
      matrix:
        os: [macos-latest, windows-latest]
    runs-on: \${{ matrix.os }}
    defaults:
      run:
        working-directory: desktop
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci
        working-directory: worker
      - run: npm run build
        working-directory: worker
      - run: npm ci
      - run: npx install-electron
      - run: npm test
      - run: npm run build
      - run: npm run e2e
      - run: npm run package
      - run: npm run e2e -- window
        env:
          HARNESS_APP: packaged
      - uses: actions/upload-artifact@v4
        with:
          name: screenshots-\${{ matrix.os }}
          path: desktop/dist/screenshots
`;

test('CI builds, packages and opens the app on Windows and macOS (AC1)', () => {
  // The check can fail: one system only, or a "packaged" run that opens the unpackaged app again.
  expect(ciProblems(GOOD_CI)).toEqual([]);
  expect(ciProblems(GOOD_CI.replace('[macos-latest, windows-latest]', '[macos-latest]'))).not.toEqual([]);
  expect(ciProblems(GOOD_CI.replace('          HARNESS_APP: packaged\n', ''))).not.toEqual([]);
  expect(ciProblems(GOOD_CI.replace('      - run: npm run package\n', ''))).toContain('no step: npm run package');
  // A way of writing "run" that the check does not read must not be passed over.
  for (const form of [
    '      - run: |\n          npm run package\n',
    '      - run:\n          npm run package\n',
    '      - run: npm --prefix desktop run package\n',
  ]) {
    expect(() => ciProblems(GOOD_CI.replace('      - run: npm run package\n', form)), form).toThrow('unsupported "run" form');
  }

  expect(ciProblems(readText(path.join(repoRoot, '.github', 'workflows', 'ci.yml')))).toEqual([]);
});

// ── AC2: inside npm test, outside the installer ───────────────────────────────

test("root npm test runs the desktop tests before the worker's (AC2)", () => {
  const scripts = readJson(repoRoot, 'package.json')['scripts'] as Record<string, string>;
  // "&&", not ";": a desktop failure must fail the whole of npm test.
  expect(scripts['test']!.endsWith(' && npm --prefix desktop test && npm --prefix worker test'), scripts['test']).toBe(true);
  expect(scripts['test']).toContain('scripts/__tests__/*.test.js');
  expect(scripts['test:desktop']).toBe('npm --prefix desktop test');
  // The second tsc type-checks the tests themselves, which vitest and Playwright run without checking.
  expect(readJson(desktopDir, 'package.json')['scripts']['test'])
    .toBe('tsc -p tsconfig.json --noEmit && tsc -p __tests__/tsconfig.json && vitest run');
});

test('desktop asks for the Node versions its test tools run on (AC2)', () => {
  // jsdom's range, the narrowest of the locked packages: it refuses 23.x and 24.0 to 24.14.
  const range = '^22.22.2 || ^24.15.0 || >=26';
  expect(readJson(desktopDir, 'package.json')['engines']).toEqual({ node: range });
  const lock = readJson(desktopDir, 'package-lock.json')['packages'];
  expect(lock['']['engines']).toEqual({ node: range });
  expect(lock['node_modules/jsdom']['engines']['node']).toBe('^22.22.2 || ^24.15.0 || >=26.0.0');
});

// The paths under a folder that are a copy of desktop/: a folder of that name, or its package.
function desktopCopies(dir: string): string[] {
  return (fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }) as string[])
    .map((p) => p.replaceAll('\\', '/'))
    .filter((p) => /(^|\/)desktop(\/|$)/.test(p)
      || (/(^|\/)package\.json$/.test(p) && readText(path.join(dir, p)).includes('harness-desktop')));
}

test('the installer never copies desktop/ (AC2)', () => {
  const planted = temp('desktop-planted-');
  const target = temp('desktop-install-');
  try {
    fs.mkdirSync(path.join(planted, '.claude', 'desktop'), { recursive: true });
    expect(desktopCopies(planted)).toEqual(['.claude/desktop']);

    expect(fs.existsSync(path.join(desktopDir, 'package.json'))).toBe(true);
    execFileSync(process.execPath, [path.join(repoRoot, 'install', 'install.js'), '--project', target, '--yes'], {
      cwd: repoRoot, encoding: 'utf8', stdio: 'pipe', timeout: 120_000,
    });
    // Companion: the install really ran and wrote its .claude/ folder.
    expect(fs.existsSync(path.join(target, '.claude', 'skills'))).toBe(true);
    expect(desktopCopies(target)).toEqual([]);
  } finally {
    remove(planted);
    remove(target);
  }
  // A whole install, which is slow on a Windows runner; the program's own limit is 120 s.
}, 150_000);

// ── AC4: its own package, React and Vite, plain CSS from tokens.css ────────────

// The approved list, written by hand from the plan. Anything else is a component library until approved.
const APPROVED: Record<string, string> = {
  '@fontsource/inter': '5.3.2',
  '@fontsource/jetbrains-mono': '5.3.1',
  '@playwright/test': '1.66.1',
  '@testing-library/react': '16.3.3',
  '@types/react': '19.3.4',
  '@types/react-dom': '19.3.0',
  '@vitejs/plugin-react': '6.4.0',
  electron: '45.8.2',
  'electron-builder': '26.18.0',
  jsdom: '31.3.0',
  'parse-diff': '0.11.1',
  react: '19.3.1',
  'react-dom': '19.3.1',
  'react-markdown': '10.1.0',
  'remark-gfm': '4.0.1',
  typescript: '5.9.3',
  vite: '8.4.5',
  vitest: '5.1.2',
};

const filesUnder = (dir: string): string[] =>
  (fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }) as string[])
    .map((p) => path.join(dir, p)).filter((p) => fs.statSync(p).isFile());

const declared = (css: string) => [...css.matchAll(/(--[A-Za-z0-9-]+)\s*:/g)].map((m) => m[1]!);

test('own package, React and Vite, no component library (AC4)', () => {
  const pkg = readJson(desktopDir, 'package.json');
  const listed = { ...pkg['dependencies'], ...pkg['devDependencies'] } as Record<string, string>;
  console.log('desktop dependencies:', JSON.stringify(listed));
  expect(listed).toEqual(APPROVED);
  expect(pkg['peerDependencies']).toBeUndefined();
  expect(pkg['optionalDependencies']).toBeUndefined();
  expect(pkg['name']).toBe('harness-desktop');
  expect(pkg['private']).toBe(true);

  const lock = readJson(desktopDir, 'package-lock.json')['packages'] as Record<string, { version: string }>;
  for (const [name, version] of Object.entries(APPROVED)) expect(lock[`node_modules/${name}`]?.version, name).toBe(version);
  // Committed, so git must not ignore it. Companion: the same question about node_modules says "ignored".
  const ignored = (file: string) => spawnSync('git', ['check-ignore', '--no-index', '-q', file], { cwd: repoRoot }).status;
  expect(ignored('desktop/node_modules/x')).toBe(0);
  expect(ignored('desktop/package-lock.json'), 'git ignores desktop/package-lock.json').toBe(1);

  expect(readText(path.join(desktopDir, 'lib', 'renderer', 'main.tsx'))).toMatch(/from ['"]react-dom\/client['"]/);

  // The colours reach the built page from docs/ui-design/tokens.css itself, not from a copy of it.
  const tokens = declared(readText(path.join(repoRoot, 'docs', 'ui-design', 'tokens.css')));
  expect(tokens.length).toBeGreaterThan(5);
  const out = temp('desktop-build-');
  try {
    const vite = path.join(desktopDir, 'node_modules', 'vite', 'bin', 'vite.js');
    const built = spawnSync(process.execPath, [vite, 'build', '--outDir', out, '--emptyOutDir'],
      { cwd: desktopDir, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'production' } });
    expect(built.status, built.stdout + built.stderr).toBe(0);
    const css = filesUnder(out).filter((f) => f.endsWith('.css')).map(readText).join('\n');
    const inBuild = new Set(declared(css));
    expect(tokens.filter((t) => !inBuild.has(t)), 'tokens missing from the built CSS').toEqual([]);
    const own = filesUnder(path.join(desktopDir, 'lib')).filter((f) => f.endsWith('.css'));
    // Companion: there is a stylesheet of the app's own to look in.
    expect(own.map((f) => path.basename(f))).toContain('app.css');
    const copied = own.flatMap((f) => declared(readText(f))).filter((name) => tokens.includes(name));
    expect(copied, 'tokens declared again inside desktop/lib').toEqual([]);
  } finally {
    remove(out);
  }
});

// ── The shell story, AC1: the shell is opened in the packaged app too ──────────

test('CI also runs the shell spec against the packaged app (AC1)', () => {
  const runsShell = (yaml: string) => stepsOf(jobText(yaml.replace(/\r\n/g, '\n'), 'desktop')!).some((step) =>
    step.commands.some((c) => /^desktop: (npm run e2e --|npx playwright test)( [\w-]+)* shell\b/.test(c))
    && /HARNESS_APP:\s*['"]?packaged/.test(step.text) && !/^\s*(?:- )?if:/m.test(step.text));
  // The check can fail, and can pass.
  expect(runsShell(GOOD_CI)).toBe(false);
  expect(runsShell(GOOD_CI.replace('e2e -- window', 'e2e -- shell'))).toBe(true);
  expect(runsShell(readText(path.join(repoRoot, '.github', 'workflows', 'ci.yml'))), 'no packaged shell run').toBe(true);
});
