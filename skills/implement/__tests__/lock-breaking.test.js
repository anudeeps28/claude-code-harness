// Breaking a dead owner's lock (skills/implement/bin/test-lock.js, also the lock of questions.json) never
// moves a live owner's lock, not even for a moment. Each order of events is forced from inside the process:
// the pid check and the rename are the two places where another process gets in.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'test-lock.js');
const { tryTake, judgeStale, breakJudged, release } = require(SCRIPT);

const gonePid = () => spawnSync(process.execPath, ['-e', '']).pid;
const ownerOf = (pid) => `pid: ${pid}\nhost: ${os.hostname()}\nplatform: ${process.platform}\nstart: 2026-11-04T09:00:00Z\n`;
const pidOf = (lock) => Number(/^pid: (\d+)$/m.exec(fs.readFileSync(path.join(lock, 'owner'), 'utf8'))[1]);

function deadLock() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lockbreak-'));
  const lock = path.join(dir, 'x.lock');
  const dead = gonePid();
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'owner'), ownerOf(dead));
  return { dir, lock, dead };
}

const waiter = (lock) => {
  const judged = judgeStale(lock);
  return judged ? breakJudged(lock, judged) : 'waits';
};

// Runs `work` and returns the pids of the live owners whose lock was renamed away from its path meanwhile.
// `before` is called once, just before the first rename of the lock.
function movedLiveLocks(lock, work, before = () => {}) {
  const real = fs.renameSync;
  const moved = [];
  let first = true;
  fs.renameSync = (from, to) => {
    if (from !== lock) return real(from, to);
    if (first) {
      first = false;
      before();
    }
    real(from, to);
    if (fs.existsSync(path.join(to, 'owner')) && pidOf(to) === process.pid) moved.push(process.pid);
    return undefined;
  };
  try {
    work();
  } finally {
    fs.renameSync = real;
  }
  return moved;
}

test('Break_OwnerReleasedAndExitedBetweenTheReadAndThePidCheck_TheNextOwnersLockIsNotMoved', () => {
  const { lock, dead } = deadLock();
  const real = process.kill;
  // The waiter has read the owner; before it asks after the pid, that owner releases and this process takes it.
  process.kill = (pid, signal) => {
    if (pid === dead && pidOf(lock) === dead) {
      fs.rmSync(lock, { recursive: true });
      assert.equal(tryTake(lock), true);
    }
    return real.call(process, pid, signal);
  };
  let moved;
  try {
    moved = movedLiveLocks(lock, () => waiter(lock));
  } finally {
    process.kill = real;
  }
  assert.equal(pidOf(lock), process.pid, 'companion: the new owner holds the lock');
  assert.deepEqual(moved, [], 'the live owner\'s lock was never moved');
});

test('Break_TwoWaitersJudgedOneDeadOwner_TheSecondDoesNotMoveTheFirstOnesNewLock', () => {
  const { dir, lock } = deadLock();
  const one = judgeStale(lock);
  const two = judgeStale(lock);
  assert.ok(one && two, 'companion: both judged it dead');
  assert.equal(breakJudged(lock, one), 'broken');
  assert.equal(tryTake(lock), true);
  const moved = movedLiveLocks(lock, () => breakJudged(lock, two));
  assert.deepEqual(moved, [], 'the live owner\'s lock was never moved');
  assert.equal(pidOf(lock), process.pid);
  assert.deepEqual(fs.readdirSync(dir), ['x.lock'], 'nothing is left aside');
});

test('Break_SecondWaiterWhileTheFirstIsBreaking_LeavesItToTheFirst', () => {
  const { dir, lock } = deadLock();
  const judged = judgeStale(lock);
  let second;
  let first;
  const moved = movedLiveLocks(lock, () => { first = breakJudged(lock, judged); }, () => { second = waiter(lock); });
  assert.equal(second, 'kept', 'only one breaks at a time');
  assert.equal(first, 'broken');
  assert.deepEqual(moved, []);
  assert.deepEqual(fs.readdirSync(dir), [], 'neither lock nor guard is left');
});

test('Break_ABreakerThatDiedMidway_DoesNotBlockTheNext', () => {
  const { dir, lock } = deadLock();
  const dies = `const fs = require('node:fs'); const rename = fs.renameSync;
    fs.renameSync = (a, b) => (a === process.argv[1] ? process.exit(9) : rename(a, b));
    const l = require(process.argv[2]); l.breakJudged(process.argv[1], l.judgeStale(process.argv[1]));`;
  for (let i = 0; i < 2; i += 1) assert.equal(spawnSync(process.execPath, ['-e', dies, lock, SCRIPT]).status, 9, 'it died holding the guard');
  assert.equal(waiter(lock), 'broken');
  assert.deepEqual(fs.readdirSync(dir), [], 'the guards of the dead breakers are gone too');
});

test('Break_EmptyLockReplacedByALiveOne_TheLiveOneIsNotMoved', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lockbreak-'));
  const lock = path.join(dir, 'x.lock');
  fs.mkdirSync(lock);
  const old = new Date(Date.now() - 24 * 60 * 60 * 1000);
  fs.utimesSync(lock, old, old);
  const judged = judgeStale(lock);
  assert.ok(judged, 'companion: an old empty lock is judged stale');
  fs.rmdirSync(lock);
  assert.equal(tryTake(lock), true);
  const moved = movedLiveLocks(lock, () => breakJudged(lock, judged));
  assert.deepEqual(moved, []);
  assert.equal(pidOf(lock), process.pid);
});

// ── releasing and taking ─────────────────────────────────────────────

const lockIn = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lockfree-')), 'x.lock');
const refused = (code) => Object.assign(new Error(code), { code });

// Another process's lock, as it stands at the path.
function takenByAnother(lock) {
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'owner'), ownerOf(1));
}

// Runs `work` with one fs function replaced.
function withFs(name, make, work) {
  const real = fs[name];
  fs[name] = make(real);
  try {
    return work();
  } finally {
    fs[name] = real;
  }
}

test('Release_MovedAsideFolderCannotBeRemoved_TheNextOwnersLockStays', () => {
  const lock = lockIn();
  assert.equal(tryTake(lock), true);
  const rm = (real) => (file, options) => {
    if (!String(file).includes('.done-')) return real(file, options);
    takenByAnother(lock);
    throw refused('EPERM');
  };
  const freed = withFs('rmSync', rm, () => release(lock));
  assert.ok(fs.existsSync(lock), 'the other owner\'s lock is still there');
  assert.equal(pidOf(lock), 1);
  assert.equal(freed, true, 'the lock was freed: only a leftover stayed');
});

test('Release_LockAlreadyGone_ALockTakenJustAfterStays', () => {
  const lock = lockIn();
  const rename = (real) => (from, to) => {
    try {
      return real(from, to);
    } catch (e) {
      if (from === lock) takenByAnother(lock);
      throw e;
    }
  };
  const freed = withFs('renameSync', rename, () => release(lock));
  assert.ok(fs.existsSync(lock), 'the other owner\'s lock is still there');
  assert.equal(pidOf(lock), 1);
  assert.equal(freed, true);
});

test('Release_Refused_TheLockKeepsItsOwnerAndIsBrokenOnceThatProcessEnds', () => {
  const lock = lockIn();
  const stuck = `const fs = require('node:fs'); const lock = process.argv[1]; const l = require(process.argv[2]);
    l.tryTake(lock);
    const refuse = (real) => (file, other) => { if (file === lock) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); return real(file, other); };
    fs.renameSync = refuse(fs.renameSync); fs.rmdirSync = refuse(fs.rmdirSync);
    process.exit(l.release(lock) ? 1 : 0);`;
  assert.equal(spawnSync(process.execPath, ['-e', stuck, lock, SCRIPT]).status, 0, 'release says it could not');
  assert.ok(fs.existsSync(path.join(lock, 'owner')), 'the owner file is still there');
  assert.equal(waiter(lock), 'broken', 'no 20 minute wait: its owner is gone');
});

test('TryTake_HolderReleasedBetweenTheRenameAndTheLook_SaysNotTaken', () => {
  for (const code of ['ENOTEMPTY', 'EEXIST']) {
    const lock = lockIn();
    const rename = (real) => (from, to) => {
      if (to === lock) throw refused(code);
      return real(from, to);
    };
    let taken;
    assert.doesNotThrow(() => { taken = withFs('renameSync', rename, () => tryTake(lock)); });
    assert.equal(taken, false, code);
    assert.deepEqual(fs.readdirSync(path.dirname(lock)), [], 'nothing is left');
  }
});

test('TryTake_TheNewHolderSweepsWhatDeadProcessesLeftBesideTheLock', () => {
  const lock = lockIn();
  const dead = gonePid();
  const plant = (suffix, pid) => {
    fs.mkdirSync(`${lock}.${suffix}`);
    fs.writeFileSync(path.join(`${lock}.${suffix}`, 'owner'), ownerOf(pid));
  };
  const left = [`${dead}.tmp`, `done-${dead}-1`, 'break-0123456789ab-1', `break-0123456789ab-1.${dead}.tmp`];
  for (const suffix of left) plant(suffix, dead);
  plant(`${process.pid}1.tmp`, process.pid); // a live process's
  plant('keep', dead); // not a name the lock makes
  assert.equal(tryTake(lock), true);
  assert.deepEqual(fs.readdirSync(path.dirname(lock)).sort(), ['x.lock', `x.lock.${process.pid}1.tmp`, 'x.lock.keep'].sort());
});

// Windows refuses a rename onto a folder with EPERM, EACCES or EBUSY, and the holder may be gone again by the
// time the refused one looks: `run` must try again, not die as if its command had failed.
function runWhileRefused(code, times) {
  const lock = lockIn();
  const dir = path.dirname(lock);
  const preload = path.join(dir, 'refuse.js');
  const ran = path.join(dir, 'ran.txt');
  fs.writeFileSync(preload, `const fs = require('node:fs'); const rename = fs.renameSync; let left = ${times};
fs.renameSync = (from, to) => {
  if (to === ${JSON.stringify(lock)} && left-- > 0) throw Object.assign(new Error('${code}: refused'), { code: '${code}' });
  return rename(from, to);
};
`);
  const command = [process.execPath, '-e', "require('fs').writeFileSync(process.argv[1], 'ran')", ran];
  const r = spawnSync(process.execPath, ['-r', preload, SCRIPT, 'run', '--lock', lock, '--', ...command], { encoding: 'utf8', timeout: 8000 });
  return { code: r.status, out: r.stdout + r.stderr, ran: fs.existsSync(ran) };
}

test('Run_TakeRefusedForAMoment_TriesAgainAndRunsTheCommand', () => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    const r = runWhileRefused(code, 3);
    assert.equal(r.code, 0, r.out);
    assert.equal(r.ran, true, code);
  }
});

test('Run_TakeRefusedForGood_StillThrowsTheError', () => {
  const started = Date.now();
  const r = runWhileRefused('EPERM', Infinity);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /EPERM: refused/, 'the fault is named');
  assert.equal(r.ran, false);
  assert.ok(Date.now() - started >= 1500, 'it was tried for a while first');
});
