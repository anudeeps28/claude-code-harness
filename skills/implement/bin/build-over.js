// build-over.js — the one rule for "this build is over", for disk-check.js, merged-worktrees.js and pr-target.js.
// A `pr-opened` or `run-finished` line from before work still to do, or done since, does not end the build.
// The worker module keeps the same rule.

const LINE = /^\[harness\] [^"]*? event=(\S+)/;

// The rows still ahead: in no merged PR, and not skipped.
const ahead = (stories) => stories.filter((s) => !s.merged && s.status !== 'skipped');

const eventOf = (line) => (line.match(LINE) || [])[1];
// Written `PR #97` or `PR 97`.
const numberOf = (line) => (line.match(/ detail="[^"]*?(?:#|\bPR )(\d+)/) || [])[1];

// The last `story-added` line whose story still has a row that is work (a dropped one leaves its line behind, and a
// skipped one is never built), or -1.
function lastAdded(lines, stories) {
  const rows = new Set(stories.filter((s) => s.status !== 'skipped').map((s) => s.id));
  return lines.reduce((at, line, i) => {
    if (eventOf(line) !== 'story-added') return at;
    const sid = (line.match(/ story=(\S+) /) || [])[1];
    return !sid || sid === '-' || rows.has(sid) ? i : at;
  }, -1);
}

// The `pr-opened` and `run-finished` events of the log that still end the build. With a story ahead, a PR that a
// row names as merged (and the finish after it) is an earlier one.
function endings(log, stories) {
  const lines = String(log).replace(/\r/g, '').split('\n');
  const added = lastAdded(lines, stories);
  const merged = new Set(ahead(stories).length ? stories.map((s) => s.merged).filter(Boolean) : []);
  const found = lines.reduce(({ events, earlier }, line, i) => {
    const event = eventOf(line);
    if (event !== 'pr-opened' && event !== 'run-finished') return { events, earlier };
    const old = event === 'pr-opened' ? merged.has(numberOf(line)) : earlier;
    return { events: i > added && !old ? [...events, event] : events, earlier: old };
  }, { events: [], earlier: false });
  return found.events;
}

// Whether the Feature goes on after a PR: it has opened one, or has a merged story, and none still ends the build.
function carriedOn(log, stories) {
  if (endings(log, stories).includes('pr-opened') || !ahead(stories).length) return false;
  return / event=pr-opened /.test(log) || stories.some((s) => s.merged);
}

module.exports = { ahead, endings, carriedOn };
