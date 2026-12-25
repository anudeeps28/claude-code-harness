// A git before 2.29 does not know `--no-write-fetch-head`: a start and the fetch of one commit still work with it (AC7).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { findOnPath, resetGitPathCache } from '../lib/git.js';
import { updateBase } from '../lib/git-update.js';
import { fetchCommit } from '../lib/readers/git-proof.js';
import { cleanup, git, tempDir } from './helpers.js';
import { gitAt, isolateHome, repo } from './proof-helpers.js';
import { addOrigin } from './queue-helpers.js';

isolateHome();

// A `git` that notes every fetch it is asked for, refuses the option as git 2.25 does while the file `old` is there, in
// another language unless it is asked for English, and passes everything else on. A shell script cannot stand in for
// git.exe.
const bin = tempDir('worker-git-');
const real = findOnPath(['git'], process.env.PATH ?? '') as string;
const before = process.env.PATH;
const windows = process.platform === 'win32';
if (!windows) {
  fs.writeFileSync(path.join(bin, 'git'), [
    '#!/bin/sh',
    `here='${bin}'`,
    'case " $* " in *" fetch "*)',
    '  echo "$*" >> "$here/fetches.log"',
    '  case " $* " in *" --no-write-fetch-head "*)',
    '    if [ -f "$here/old" ]; then',
    '      if [ "$LC_ALL" = C ]; then said="error: unknown option"; else said="Fehler: unbekannte Option"; fi',
    '      echo "$said \\`no-write-fetch-head\'" >&2; exit 129',
    '    fi;;',
    '  esac;;',
    'esac',
    `exec '${real}' "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  resetGitPathCache();
}
after(() => {
  process.env.PATH = before;
  resetGitPathCache();
  cleanup(bin);
});

const log = path.join(bin, 'fetches.log');
const fetches = (): readonly string[] => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
const forget = (): void => fs.rmSync(log, { force: true });
const withOption = (): readonly boolean[] => fetches().map((line) => line.includes('--no-write-fetch-head'));

function made() {
  const folder = repo();
  const origin = addOrigin(folder);
  return {
    folder,
    origin,
    project: { id: 'proj', path: folder },
    dispose: (): void => cleanup(path.dirname(folder), origin.folder),
  };
}

// First, while this process still gives git the option.
test('AC7 a fetch that fails for another reason is tried once only', { skip: windows }, async () => {
  const { folder, project, dispose } = made();
  git(folder, ['remote', 'set-url', 'origin', path.join(folder, 'gone')]);
  forget();
  try {
    await assert.rejects(updateBase(project, 'main', () => undefined), /could not be fetched from origin/);
    assert.deepEqual(withOption(), [true]);
  } finally {
    dispose();
  }
});

test('AC7 with a git that does not know the option a start fetches and goes on, and it is given once', { skip: windows }, async () => {
  const { folder, origin, project, dispose } = made();
  fs.writeFileSync(path.join(bin, 'old'), '');
  forget();
  try {
    const first = origin.push('one.txt');
    await updateBase(project, 'main', () => undefined);
    assert.equal(gitAt(folder, ['rev-parse', 'main']), first);
    const second = origin.push('two.txt');
    await updateBase(project, 'main', () => undefined);
    assert.equal(gitAt(folder, ['rev-parse', 'main']), second);
    assert.deepEqual(withOption(), [true, false, false]);
  } finally {
    dispose();
  }
});

test('AC7 with such a git a single commit is still brought', { skip: windows }, async () => {
  const { folder, origin, dispose } = made();
  fs.writeFileSync(path.join(bin, 'old'), '');
  forget();
  try {
    const sha = origin.push('one.txt');
    assert.throws(() => gitAt(folder, ['cat-file', '-e', sha]), 'companion: this clone lacks it');
    assert.equal(await fetchCommit(folder, sha, 60000), true);
    gitAt(folder, ['cat-file', '-e', sha]);
    assert.equal(withOption().at(-1), false);
  } finally {
    dispose();
  }
});
