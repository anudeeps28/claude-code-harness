import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { git, makeFolder, tempDir, cleanup, NO_AUTO_MAINTENANCE } from './helpers.js';
import { branchChanges, runGit, resolveGit, resetGitPathCache, unwrapGitLauncher } from '../lib/git.js';

// main has a.txt (one line); feature/x adds 3 lines to a.txt; then main MOVES (adds b.txt, edits c.txt),
// so base..branch (two dots) differs from base...branch (three dots).
function repoWithMovedMain(): string {
  const folder = makeFolder(tempDir('worker-git-'), 'proj');
  git(folder, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(folder, 'a.txt'), 'one\n');
  fs.writeFileSync(path.join(folder, 'c.txt'), 'c\n');
  git(folder, ['add', '-A']);
  git(folder, ['commit', '-q', '-m', 'base']);
  git(folder, ['checkout', '-q', '-b', 'feature/x']);
  fs.writeFileSync(path.join(folder, 'a.txt'), 'one\ntwo\nthree\nfour\n');
  git(folder, ['add', '-A']);
  git(folder, ['commit', '-q', '-m', 'branch work']);
  git(folder, ['checkout', '-q', 'main']);
  fs.writeFileSync(path.join(folder, 'b.txt'), 'only on main\n');
  fs.writeFileSync(path.join(folder, 'c.txt'), 'c changed on main\n');
  git(folder, ['add', '-A']);
  git(folder, ['commit', '-q', '-m', 'main moved']);
  return folder;
}

test('changes come from base...branch, capped, and a missing branch is null (AC6)', async () => {
  const folder = repoWithMovedMain();
  try {
    const result = await branchChanges(folder, 'main', 'feature/x');
    assert.ok(result.changes, 'an existing branch gives a changes object');
    // Three dots: only the branch's own work. Two dots would also list b.txt and c.txt (main's later changes, reversed).
    assert.deepEqual(result.changes.files, [{ path: 'a.txt', added: 3, removed: 0 }]);
    assert.equal(result.changes.truncated, false);
    assert.match(result.changes.patch, /^\+four$/m, 'the patch holds the added line');
    assert.doesNotMatch(result.changes.patch, /b\.txt|only on main/, 'main\'s later commit is not in the branch\'s changes');

    // A patch over the 1 MB cap: a second branch adds about 1.5 MB.
    git(folder, ['checkout', '-q', '-b', 'feature/big', 'main']);
    const line = `${'x'.repeat(99)}\n`;
    fs.writeFileSync(path.join(folder, 'big.txt'), line.repeat(15000));
    git(folder, ['add', '-A']);
    git(folder, ['commit', '-q', '-m', 'big']);
    git(folder, ['checkout', '-q', 'main']);
    const big = await branchChanges(folder, 'main', 'feature/big');
    assert.ok(big.changes, 'the big branch gives a changes object');
    assert.equal(big.changes.truncated, true, 'a patch over the cap is flagged truncated');
    assert.ok(big.changes.patch.length <= 1024 * 1024, `the patch is capped at 1 MB, got ${big.changes.patch.length}`);
    assert.ok(big.changes.patch.length > 100000, 'the capped patch still holds the start of the diff');
    assert.deepEqual(big.changes.files, [{ path: 'big.txt', added: 15000, removed: 0 }], 'the file list is complete though the patch is cut');

    // A deleted branch: null with a reason, not an exception and not an empty diff.
    git(folder, ['branch', '-D', 'feature/x']);
    const gone = await branchChanges(folder, 'main', 'feature/x');
    assert.equal(gone.changes, null);
    assert.equal(typeof gone.reason, 'string');
    assert.ok((gone.reason ?? '').length > 0, 'a missing branch comes with a reason');
  } finally {
    cleanup(path.dirname(folder));
  }
});

test('a branch name that is not a valid branch is refused and nothing is run by a shell (AC6)', async () => {
  const folder = repoWithMovedMain();
  const parent = path.dirname(folder);
  try {
    const hostile = 'x;touch pwned';
    const refused = await branchChanges(folder, 'main', hostile);
    assert.equal(refused.changes, null, 'a hostile branch gives no changes');
    assert.ok((refused.reason ?? '').length > 0, 'the refusal carries a reason');
    const refusedBase = await branchChanges(folder, `$(touch pwned)`, 'feature/x');
    assert.equal(refusedBase.changes, null, 'a hostile base gives no changes');

    // The same call with an argument that would be a shell command, through runGit itself.
    const raw = await runGit(folder, ['rev-parse', '--verify', hostile]);
    assert.notEqual(raw.code, 0, 'git treats the text as a ref name and fails');

    for (const dir of [folder, parent, process.cwd()]) {
      assert.equal(fs.existsSync(path.join(dir, 'pwned')), false, `no pwned file was created in ${dir}`);
    }
    // The absence above proves something only if the same function works on a valid name.
    const ok = await branchChanges(folder, 'main', 'feature/x');
    assert.ok(ok.changes, 'a valid branch in the same repo gives changes, so the refusal was about the name');
  } finally {
    cleanup(parent);
  }
});

test('a name git can resolve but that is not a branch name is refused by the name check alone (AC6)', async () => {
  const folder = repoWithMovedMain();
  try {
    // `feature/x~0` and `main^0` resolve in rev-parse (to the branch and to main) but check-ref-format --branch rejects them,
    // so only the name check stands between them and a diff.
    const resolves = await runGit(folder, ['rev-parse', '--verify', '--quiet', 'feature/x~0']);
    assert.equal(resolves.code, 0, 'git resolves the revision expression');
    const asBranch = await branchChanges(folder, 'main', 'feature/x~0');
    assert.equal(asBranch.changes, null, 'a revision expression is no branch');
    assert.match(asBranch.reason ?? '', /"feature\/x~0" is not a valid branch name/, 'the refusal names the branch');
    const asBase = await branchChanges(folder, 'main^0', 'feature/x');
    assert.equal(asBase.changes, null, 'a revision expression is no base');
    assert.match(asBase.reason ?? '', /base "main\^0" is not a valid branch name/, 'the refusal names the base');
  } finally {
    cleanup(path.dirname(folder));
  }
});

test('a tag named like the branch does not stand in for it: changes come from refs/heads (AC6)', async () => {
  const folder = repoWithMovedMain();
  try {
    // A tag feature/x on main's tip: a bare `feature/x` is ambiguous and git prefers the tag.
    git(folder, ['update-ref', 'refs/tags/feature/x', git(folder, ['rev-parse', 'main'])]);
    const result = await branchChanges(folder, 'main', 'feature/x');
    assert.ok(result.changes, 'the branch still gives changes');
    assert.deepEqual(result.changes.files, [{ path: 'a.txt', added: 3, removed: 0 }], 'the files are the branch\'s, not the tag\'s (empty)');
    assert.match(result.changes.patch, /^\+four$/m, 'the patch is the branch\'s');
  } finally {
    cleanup(path.dirname(folder));
  }
});

test('a name with @{ is refused, as base and as branch (AC6)', async () => {
  const folder = repoWithMovedMain();
  try {
    // The reflog holds main after feature/x, so @{-1} would name feature/x if it were accepted.
    for (const name of ['@{-1}', 'feature/x@{1}', 'main@{0}']) {
      const asBranch = await branchChanges(folder, 'main', name);
      assert.equal(asBranch.changes, null, `${name} as branch gives no changes`);
      assert.match(asBranch.reason ?? '', /valid|refus|invalid/i, `${name} as branch is refused for its name: ${asBranch.reason}`);
      const asBase = await branchChanges(folder, name, 'feature/x');
      assert.equal(asBase.changes, null, `${name} as base gives no changes`);
      assert.match(asBase.reason ?? '', /valid|refus|invalid/i, `${name} as base is refused for its name: ${asBase.reason}`);
    }
  } finally {
    cleanup(path.dirname(folder));
  }
});

test('the patch cap counts bytes, not UTF-16 units (AC6)', async () => {
  const folder = repoWithMovedMain();
  try {
    git(folder, ['checkout', '-q', '-b', 'feature/wide', 'main']);
    // 5000 lines of 99 three-byte characters: about 1.5 MB in UTF-8, about 0.5 M UTF-16 units.
    const line = `${'\u20ac'.repeat(99)}\n`;
    fs.writeFileSync(path.join(folder, 'wide.txt'), line.repeat(5000));
    git(folder, ['add', '-A']);
    git(folder, ['commit', '-q', '-m', 'wide']);
    git(folder, ['checkout', '-q', 'main']);
    const wide = await branchChanges(folder, 'main', 'feature/wide');
    assert.ok(wide.changes, 'the branch gives changes');
    assert.ok(wide.changes.patch.length < 1024 * 1024, 'the fixture is under 1 M units, so a unit count would not cut it');
    assert.equal(wide.changes.truncated, true, 'a patch over 1 MB in bytes is truncated');
    const bytes = Buffer.byteLength(wide.changes.patch, 'utf8');
    assert.ok(bytes <= 1024 * 1024, `the returned patch is at most 1 MB in UTF-8, got ${bytes}`);
    assert.ok(bytes > 900000, `the cap keeps the start of the diff, got ${bytes}`);
    assert.ok(!wide.changes.patch.includes('\ufffd'), 'the cut does not split a character');
  } finally {
    cleanup(path.dirname(folder));
  }
});

// numstat output past the 5 MB buffer is cut mid-line. Long paths get it there with few files. They exist only in the
// index and in trees: nothing is checked out, so no file system has to hold them.
const BUFFER_BYTES = 5 * 1024 * 1024;
const ROW_PREFIX = '1\t0\t'.length;
// Every file sits in this one deepest folder, so there are only a few tree objects. Each part is under 255 bytes.
const SHARED_DIR = ['a', 'b', 'c', 'd'].map((c) => c.repeat(200)).join('/');

// A path length for which every numstat row has the same size and the buffer ends well inside a row.
function pathLengthCutMidRow(): number {
  for (let n = 900; ; n += 1) {
    const row = ROW_PREFIX + n + 1;
    const cut = BUFFER_BYTES % row;
    if (cut > ROW_PREFIX + 20 && cut < row - 20) return n;
  }
}

test('a numstat cut off by the buffer keeps no half-line as a file, and is flagged truncated (AC3)', async () => {
  const folder = makeFolder(tempDir('worker-git-'), 'proj');
  try {
    git(folder, ['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(folder, 'a.txt'), 'one\n');
    git(folder, ['add', '-A']);
    git(folder, ['commit', '-q', '-m', 'base']);
    const blob = git(folder, ['hash-object', '-w', 'a.txt']);
    const length = pathLengthCutMidRow();
    const rowBytes = ROW_PREFIX + length + 1;
    const count = Math.ceil((BUFFER_BYTES * 1.2) / rowBytes);
    const names = Array.from({ length: count }, (_, i) => `${SHARED_DIR}/f${String(i).padStart(6, '0')}`.padEnd(length, 'x'));
    // Hyphen-free fixed-width names: every complete row is exactly rowBytes long and every path exactly `length`.
    const entries = names.map((n) => `100644 ${blob}\t${n}\n`).join('');
    execFileSync('git', ['-C', folder, ...NO_AUTO_MAINTENANCE, 'update-index', '--add', '--index-info'], { input: entries });
    // The branch is made from the index alone (`commit` and `checkout` would look for the paths on disk).
    const tree = git(folder, ['write-tree']);
    const commit = git(folder, ['-c', 'user.name=test', '-c', 'user.email=t@example.invalid', 'commit-tree', tree, '-p', 'main', '-m', 'many files']);
    git(folder, ['update-ref', 'refs/heads/feature/many', commit]);
    git(folder, ['read-tree', 'main']);
    const result = await branchChanges(folder, 'main', 'feature/many');
    assert.ok(result.changes, 'the branch gives changes');
    assert.equal(result.changes.truncated, true, 'a cut-off list is flagged truncated');
    const known = new Set(names);
    const bogus = result.changes.files.filter((f) => !known.has(f.path));
    assert.deepEqual(bogus.map((f) => f.path.length), [], 'no file entry is a cut-off piece of a path');
    assert.ok(result.changes.files.length > 1000, `the whole rows before the cut are kept, got ${result.changes.files.length}`);
  } finally {
    cleanup(path.dirname(folder));
  }
});

// A git run cut off by the buffer must be over, not still running, when runGit returns: on Windows a child that is
// still alive holds its working folder open, so the folder cannot be deleted (EBUSY).
test('a git run cut off by the buffer has exited when runGit returns (AC3)', async () => {
  const folder = makeFolder(tempDir('worker-git-'), 'proj');
  try {
    git(folder, ['init', '-q', '-b', 'main']);
    // Many commits with long messages, made by one fast-import: `git log` of them is over the 5 MB buffer.
    const lines: string[] = [];
    const total = 40000;
    const message = `message ${'x'.repeat(200)}`;
    for (let i = 1; i <= total; i += 1) {
      lines.push('commit refs/heads/main', `mark :${i}`, `committer t <t@example.invalid> ${1700000000 + i} +0000`, `data ${message.length}`, message);
      if (i > 1) lines.push(`from :${i - 1}`);
      lines.push('');
    }
    execFileSync('git', ['-C', folder, ...NO_AUTO_MAINTENANCE, 'fast-import', '--quiet'], { input: lines.join('\n') });
    const before = Date.now();
    const run = await runGit(folder, ['log', '--format=%H %B']);
    assert.equal(run.overflow, true, 'the log is longer than the 5 MB buffer');
    assert.ok(Date.now() - before < 9000, 'a cut-off run returns long before the 10 s timeout');
    // The folder can be removed at once: nothing still holds it.
    fs.rmSync(folder, { recursive: true, force: false });
    assert.equal(fs.existsSync(folder), false);
  } finally {
    cleanup(path.dirname(folder));
  }
});

// A git planted in the project folder must never run: a relative or empty PATH entry is searched from the cwd.
const POSIX_ONLY = process.platform === 'win32' ? 'the planted-git script is POSIX-only' : false;

test('a git planted in the project folder is never run, through "." or an empty PATH entry', { skip: POSIX_ONLY }, async () => {
  const folder = makeFolder(tempDir('worker-planted-'), 'proj');
  git(folder, ['init', '-q', '-b', 'main']);
  const marker = path.join(folder, 'PLANTED-RAN');
  const planted = path.join(folder, 'git');
  fs.writeFileSync(planted, `#!/bin/sh\necho ran > "${marker}"\nexit 0\n`);
  fs.chmodSync(planted, 0o755);
  const saved = process.env.PATH ?? '';
  try {
    for (const lead of ['.', '', './', 'nowhere']) {
      process.env.PATH = `${lead}:${saved}`;
      resetGitPathCache();
      const run = await runGit(folder, ['rev-parse', '--is-inside-work-tree']);
      assert.equal(fs.existsSync(marker), false, `the planted git ran with PATH starting "${lead}"`);
      assert.equal(run.code, 0, 'the real git answered');
      assert.equal(run.stdout.trim(), 'true', 'the real git answered');
    }
  } finally {
    process.env.PATH = saved;
    resetGitPathCache();
    cleanup(folder);
  }
});

test('resolveGit takes only absolute PATH entries and gives null when none holds git', { skip: POSIX_ONLY }, () => {
  const bin = tempDir('worker-bin-');
  const file = path.join(bin, 'git');
  fs.writeFileSync(file, '#!/bin/sh\n');
  fs.chmodSync(file, 0o755);
  try {
    assert.equal(resolveGit(`.${path.delimiter}${path.delimiter}rel${path.delimiter}${bin}`), file);
    assert.equal(resolveGit(`.${path.delimiter}${path.delimiter}rel`), null);
    fs.chmodSync(file, 0o644);
    assert.equal(resolveGit(bin), null, 'a file without an executable bit is not git');
  } finally {
    cleanup(bin);
  }
});

test('unwrapGitLauncher resolves cmd or bin launchers to the sibling real git binary when present', () => {
  const root = tempDir('worker-launcher-');
  const exe = process.platform === 'win32' ? 'git.exe' : 'git';
  const cmdLauncher = path.join(root, 'cmd', exe);
  const binLauncher = path.join(root, 'bin', exe);
  const real = path.join(root, 'mingw64', 'bin', exe);
  const other = path.join(root, 'other', exe);
  try {
    for (const f of [cmdLauncher, binLauncher, other]) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, '#!/bin/sh\n');
      if (process.platform !== 'win32') fs.chmodSync(f, 0o755);
    }
    assert.equal(unwrapGitLauncher(cmdLauncher), cmdLauncher, 'without a sibling binary, cmd launcher is kept');
    assert.equal(unwrapGitLauncher(binLauncher), binLauncher, 'without a sibling binary, bin launcher is kept');

    fs.mkdirSync(path.dirname(real), { recursive: true });
    fs.writeFileSync(real, '#!/bin/sh\n');
    if (process.platform !== 'win32') fs.chmodSync(real, 0o755);
    assert.equal(unwrapGitLauncher(cmdLauncher), real, 'cmd/<exe> unwraps to sibling mingw64/bin/<exe>');
    assert.equal(unwrapGitLauncher(binLauncher), real, 'bin/<exe> unwraps to sibling mingw64/bin/<exe>');
    assert.equal(unwrapGitLauncher(other), other, 'a non-cmd/bin path is left alone');
    assert.equal(unwrapGitLauncher(real), real, 'already-unwrapped mingw64/bin/<exe> stays itself');
  } finally {
    cleanup(root);
  }
});

// A branch with each kind of file that has no lines, or a name git treats with care.
function repoOfKinds(): string {
  const folder = makeFolder(tempDir('worker-git-'), 'proj');
  const put = (name: string, text: string | Buffer) => fs.writeFileSync(path.join(folder, name), text);
  git(folder, ['init', '-q', '-b', 'main']);
  put('old name.txt', 'one\ntwo\nthree\n');
  put('gone.txt', 'gone\n');
  put('script.sh', 'echo hi\n');
  git(folder, ['add', '-A']);
  git(folder, ['commit', '-q', '-m', 'base']);
  git(folder, ['checkout', '-q', '-b', 'feature/x']);
  git(folder, ['mv', 'old name.txt', 'new name.txt']);
  fs.rmSync(path.join(folder, 'gone.txt'));
  put('empty.txt', '');
  put('logo.bin', Buffer.from([0, 1, 2, 0, 255]));
  put('café über.txt', 'sample\n');
  git(folder, ['add', '-A']);
  git(folder, ['update-index', '--chmod=+x', 'script.sh']);
  git(folder, ['commit', '-q', '-m', 'kinds']);
  return folder;
}

test("the person's git settings do not take a file's section out of the patch (AC5)", async () => {
  const folder = repoOfKinds();
  try {
    const settings = [
      ['diff.noprefix', 'true'], ['diff.mnemonicPrefix', 'true'], ['diff.submodule', 'log'], ['diff.interHunkContext', '50'],
      ['diff.orderFile', 'no-such-order-file'], ['diff.external', 'no-such-program'], ['diff.algorithm', 'histogram'],
      ['diff.context', '0'], ['diff.suppressBlankEmpty', 'true'], ['diff.relative', 'true'], ['color.diff', 'always'],
    ];
    for (const [name, value] of settings) git(folder, ['config', name as string, value as string]);
    const result = await branchChanges(folder, 'main', 'feature/x');
    assert.ok(result.changes, `changes are given: ${result.reason ?? ''}`);
    const names = result.changes.files.map((file) => file.path);
    assert.deepEqual([...names].sort(), [
      'café über.txt', 'empty.txt', 'gone.txt', 'logo.bin', 'new name.txt', 'old name.txt', 'script.sh',
    ].sort());
    const lines = result.changes.patch.split('\n');
    assert.deepEqual(names.filter((name) => !lines.includes(`diff --git a/${name} b/${name}`)), [], 'names with no section');
  } finally {
    cleanup(path.dirname(folder));
  }
});
