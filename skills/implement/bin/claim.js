// claim.js — which session works a Feature (ADR-0006): the `claim` and `live` commands. Private to this bin/:
// feature-state.js owns the commands, and their usage is in its header.
//
// cmdClaim and cmdLive take feature-state.js's own reader and output helpers as `deps` = { readState, clean,
// out, fail, hangMinutes } (passed in so the two files do not require each other).

const fs = require('node:fs');
const path = require('node:path');

// The events after which a run is over, or waits for a person: its claim is free at once.
const ENDED = ['run-finished', 'run-paused'];

// {at (ms), what: the event} of the last progress.log line, or null.
function lastLogLine(root, fid) {
  const log = path.join(root, 'tasks', 'features', fid, 'progress.log');
  if (!fs.existsSync(log)) return null;
  const lines = fs.readFileSync(log, 'utf8').replace(/\r/g, '').split('\n').filter((l) => / ts=\S+/.test(l));
  const last = lines[lines.length - 1];
  if (!last) return null;
  const at = Date.parse(last.match(/ ts=(\S+)/)[1]);
  const ev = last.match(/ event=(\S+)/);
  return Number.isFinite(at) ? { at, what: ev ? ev[1] : 'progress' } : null;
}

// True when the holder's run finished or paused after it claimed, and nothing has stirred since. A session
// that claimed or wrote anything later is live, and is never taken.
function runEnded(root, fid, claimedAt, act) {
  const last = lastLogLine(root, fid);
  return Boolean(last) && ENDED.includes(last.what) && last.at > Date.parse(claimedAt) && (!act || act.at <= last.at);
}

// The newest sign of life of a Feature: its last progress.log line, its phase.md, the phase.md of the
// story running now, the heartbeat this Feature's session keeps while it waits for the test lock, runs a
// long command or follows CI, and the claim itself. Returns {at (ms), what} or null.
function lastActivity(deps, root, fid, claimedAt) {
  const dir = path.join(root, 'tasks', 'features', fid);
  const found = [];
  const logged = lastLogLine(root, fid);
  if (logged) found.push(logged);
  const phaseOf = (file, label) => {
    if (!fs.existsSync(file)) return;
    const text = fs.readFileSync(file, 'utf8');
    const u = text.match(/^updated: (\S+)/m);
    const d = text.match(/^detail: (.*)$/m);
    const at = u ? Date.parse(u[1]) : NaN;
    if (Number.isFinite(at)) found.push({ at, what: (d && d[1].trim()) || label });
  };
  phaseOf(path.join(dir, 'phase.md'), 'phase.md');
  const state = deps.readState(root, fid);
  for (const s of state ? state.stories.filter((x) => x.status === 'running') : []) {
    phaseOf(path.join(root, 'tasks', 'stories', s.id, 'phase.md'), `story ${s.id} phase.md`);
  }
  try {
    found.push({ at: fs.statSync(path.join(dir, 'heartbeat')).mtimeMs, what: 'test lock or CI wait' });
  } catch { /* no heartbeat: this session never waited on the test lock or on CI */ }
  const c = Date.parse(claimedAt);
  if (Number.isFinite(c)) found.push({ at: c, what: 'claimed' });
  return found.sort((a, b) => b.at - a.at)[0] || null;
}

const claimPath = (root, fid) => path.join(root, 'tasks', 'features', fid, 'claim.md');
const holderOf = (text) => ((text || '').match(/^session: (.*)$/m) || [])[1];
const claimedAtOf = (text) => ((text || '').match(/^claimed: (\S+)/m) || [])[1];

// The claim's text, or null when there is no claim file at all.
function readClaim(file) {
  try { return fs.readFileSync(file, 'utf8').replace(/\r/g, ''); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

// Writes the claim only when there is none (of two sessions only one create succeeds); false when there is.
function createClaim(file, body) {
  try { fs.writeFileSync(file, body, { flag: 'wx' }); return true; } catch (e) { if (e.code === 'EEXIST') return false; throw e; }
}

// Replaces an existing claim in one step: write a temp file, rename it over the claim. The temp file is
// removed on failure; a rename that Windows refuses for a moment (EPERM/EBUSY) is retried.
function replaceClaim(file, body) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, body);
    for (let i = 1; ; i++) {
      try { fs.renameSync(tmp, file); return; } catch (e) {
        if ((e.code !== 'EPERM' && e.code !== 'EBUSY') || i >= 5) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * i);
      }
    }
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`cannot replace the claim ${file}: ${e.message}`);
  }
}

// What the holder's claim is worth: {busy: line} while its session is live, else {tookOver: line}.
function judge(deps, ask, text) {
  const { root, fid, now } = ask;
  const claimedAt = claimedAtOf(text);
  const act = lastActivity(deps, root, fid, claimedAt);
  const minutes = act ? Math.floor((now - act.at) / 60000) : Infinity;
  const ended = runEnded(root, fid, claimedAt, act);
  const holder = deps.clean(holderOf(text));
  if (!ended && minutes < deps.hangMinutes) return { busy: `busy ${fid}: session ${holder}, last activity ${minutes}m ago (${deps.clean(act.what)})` };
  const idle = Number.isFinite(minutes) ? `${minutes}m` : 'for an unknown time';
  return { tookOver: `took over ${fid} from session ${holder}, ${ended ? 'its run had finished or paused' : `idle ${idle}`}` };
}

// Takes over another session's claim, `text` being the one that was judged: of two sessions renaming the same
// claim aside only one succeeds; the loser (ENOENT) reads again. The moved file must be the claim that was
// judged: if it is another one, it is put back. Returns 'taken', 'again' (the claim went) or 'lost'.
function moveClaim(file, body, text) {
  const taken = `${file}.taken-${process.pid}`;
  try { fs.renameSync(file, taken); } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return readClaim(file) === null ? 'again' : 'lost';
  }
  if (fs.readFileSync(taken, 'utf8').replace(/\r/g, '') !== text) {
    if (fs.existsSync(file)) fs.rmSync(taken, { force: true }); else fs.renameSync(taken, file);
    return 'lost';
  }
  try {
    return createClaim(file, body) ? 'taken' : 'lost';
  } finally {
    fs.rmSync(taken, { force: true });
  }
}

// One try on the claim as it was read: {free, tookOver?}, {busy?} to give up, or {again: true}.
function tryClaim(deps, ask, text) {
  const { file, body, session } = ask;
  if (text === null) return createClaim(file, body) ? { free: true } : { again: true };
  const holder = holderOf(text);
  if (holder && holder.trim() !== session) {
    const verdict = ask.takeOver ? {} : judge(deps, ask, text);
    if (verdict.busy) return { busy: verdict.busy };
    const moved = moveClaim(file, body, text);
    if (moved === 'taken') return { free: true, tookOver: verdict.tookOver };
    return moved === 'again' ? { again: true } : {};
  }
  replaceClaim(file, body);
  // Two sessions may have replaced at once: the one the file names now holds the claim.
  const after = holderOf(readClaim(file));
  return after !== undefined && after.trim() === session ? { free: true } : { again: true };
}

function busyLine(deps, ask) {
  const text = readClaim(ask.file);
  const act = lastActivity(deps, ask.root, ask.fid, claimedAtOf(text));
  const ago = act ? Math.floor((ask.now - act.at) / 60000) : '?';
  return `busy ${ask.fid}: session ${deps.clean(holderOf(text) || 'unknown')}, last activity ${ago}m ago (${act ? deps.clean(act.what) : 'unknown'})`;
}

// One session builds a Feature at a time (ADR-0006): the claim names the session that does.
// `hooks.afterRead` (tests only) runs once, right after the first read of the claim file.
function cmdClaim(deps, root, opts, hooks = {}) {
  const session = opts.session === undefined ? '' : deps.clean(opts.session);
  if (!session || session.includes('${')) return deps.fail(2, 'no session id: --session is empty or still reads ${CLAUDE_SESSION_ID} (not substituted); the claim is refused, nothing was written');
  const now = opts.now ? Date.parse(opts.now) : Date.now();
  if (!Number.isFinite(now)) return deps.fail(2, `bad --now: ${opts.now}`);
  const file = claimPath(root, opts.feature);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = `session: ${session}\nclaimed: ${new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z')}\n`;
  const ask = { root, fid: opts.feature, now, file, body, session, takeOver: opts['take-over'] === 'true' };
  let afterRead = hooks.afterRead;
  let got = { again: true };
  for (let attempt = 0; attempt < 3 && got.again; attempt++) {
    const text = readClaim(file);
    if (afterRead) { const f = afterRead; afterRead = null; f(); }
    got = tryClaim(deps, ask, text);
  }
  if (got.free) {
    if (got.tookOver) deps.out(got.tookOver);
    deps.out('free');
    return 0;
  }
  deps.out(got.busy || busyLine(deps, ask));
  return 1;
}

// Is another session working on this Feature right now? "live <fid>: idle <n>m" (exit 0) when its last
// activity (the same reading `claim` uses, the claim's own time included) is under 30 minutes old; else
// "idle <fid>: <n>m" (exit 1). A Feature with no record at all is idle.
function cmdLive(deps, root, opts) {
  const { out, fail } = deps;
  const now = opts.now ? Date.parse(opts.now) : Date.now();
  if (!Number.isFinite(now)) return fail(2, `bad --now: ${opts.now}`);
  const file = claimPath(root, opts.feature);
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* no claim */ }
  const act = lastActivity(deps, root, opts.feature, (text.match(/^claimed: (\S+)/m) || [])[1]);
  if (!act) { out(`idle ${opts.feature}: no activity recorded`); return 1; }
  const idle = Math.max(0, Math.floor((now - act.at) / 60000));
  if (now - act.at < deps.hangMinutes * 60000) { out(`live ${opts.feature}: idle ${idle}m`); return 0; }
  out(`idle ${opts.feature}: ${idle}m`);
  return 1;
}

module.exports = { cmdClaim, cmdLive };
