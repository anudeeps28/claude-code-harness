// Which lines of the process table belong to a program the worker started. A process is known by its id together with its
// start time, so that a later process with a reused id is never taken for one of them.

export interface Proc {
  readonly pid: number;
  readonly ppid: number;
  // The process group; absent on Windows.
  readonly pgid?: number;
  // When it started, in the system's own unit: only compared with others of the same table.
  readonly started: number;
  // The file name of its program; Windows only.
  readonly name?: string;
}

// Each id seen as part of the family, with the start time of the process that had it.
export type Seen = ReadonlyMap<number, number>;

export interface Family {
  readonly members: readonly Proc[];
  // What to remember for the next look: the members, the program itself and each gone leader of a group still in use.
  readonly seen: Seen;
  // Windows: those started under the id of a member that has ended, by it or by a later process that had the id.
  readonly unsure: readonly Proc[];
}

// What is known of ids whose processes have ended, beyond the table.
export interface Known {
  // The last moment, in the table's own unit, at which `root` had its id.
  readonly until?: number | undefined;
  // Ids that were kept from any other process until the table was read.
  readonly held?: readonly number[];
}

// A member is: a process seen before; the program `root` itself; a child of a member, or a process in a group a member
// leads, that is no older than that member. Outside Windows the parent or leader may have ended since it was seen: the
// system gives an orphan another parent, and keeps the id of a group that is in use. On Windows an orphan keeps the id
// of its dead parent while another process may have it, so there the parent has to be a member still, or an id that was
// `held`, or `root` while it had its id.
// `from`: for a program that was never seen, the earliest it can have started, in the table's own unit (`boundOf`,
// `statStarted`). Without it, a process that only names an absent, never seen `root` as parent or group is not taken.
export function familyOf(table: readonly Proc[], root: number, seen: Seen, self: number = process.pid, from?: number, known: Known = {}): Family {
  const byPid = new Map(table.map((p) => [p.pid, p]));
  const held = new Set(known.held);
  const members = new Map<number, Proc>(
    table.filter((p) => seen.get(p.pid) === p.started || (p.pid === root && !seen.has(root))).map((p) => [p.pid, p]),
  );
  // Since when `id` is one of ours: a member, or one that has gone. An id another process has now is not.
  const since = (id: number): number | undefined => {
    const member = members.get(id);
    if (member !== undefined) return member.started;
    if (byPid.has(id)) return undefined;
    return seen.get(id) ?? (id === root ? from : undefined);
  };
  const noOlder = (p: Proc, id: number | undefined): boolean => {
    const start = id === undefined ? undefined : since(id);
    return start !== undefined && p.started >= start;
  };
  const surely = (p: Proc): boolean =>
    p.pgid !== undefined || members.has(p.ppid) || held.has(p.ppid) || (p.ppid === root && p.started <= (known.until ?? Number.POSITIVE_INFINITY));
  const eligible = (p: Proc): boolean => !members.has(p.pid) && p.pid > 1 && p.pid !== self;
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of table) {
      if (!eligible(p) || !((noOlder(p, p.ppid) && surely(p)) || noOlder(p, p.pgid))) continue;
      members.set(p.pid, p);
      grew = true;
    }
  }
  const unsure = table.filter((p) => eligible(p) && noOlder(p, p.ppid));
  return { members: [...members.values()], seen: remembered(members, root, seen), unsure };
}

// `unsure` and what those have started, and so on, without the members `ours`. One that has gone is kept while no other
// process has its id, as its children still name it.
export function withStarted(table: readonly Proc[], unsure: readonly Proc[], ours: ReadonlySet<number>, self: number = process.pid): readonly Proc[] {
  const byPid = new Map(table.map((p) => [p.pid, p]));
  const still = unsure.filter((u) => !ours.has(u.pid) && (byPid.get(u.pid)?.started ?? u.started) === u.started);
  const found = new Map(still.map((u) => [u.pid, u]));
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of table) {
      const parent = found.get(p.ppid);
      if (parent === undefined || p.started < parent.started || found.has(p.pid) || ours.has(p.pid) || p.pid <= 1 || p.pid === self) continue;
      found.set(p.pid, p);
      grew = true;
    }
  }
  return [...found.values()];
}

// Windows: what was started, and what that started, under the id `pid` of a program that was on at `by` (ms) and has
// ended. Not what a process that has the id now has started.
export function startedUnder(table: readonly Proc[], pid: number, by: number, self: number = process.pid): readonly Proc[] {
  const now = table.find((p) => p.pid === pid)?.started ?? Number.POSITIVE_INFINITY;
  const program: Proc = { pid, ppid: 0, started: boundOf('cim', by - LATER_SLACK_MS) };
  const others = table.filter((p) => p.pid !== pid && (p.ppid !== pid || p.started < now));
  return withStarted(others, [program], new Set(), self).filter((p) => p !== program);
}

// What a person is told of a process: never its command line, which can hold a secret.
export const titleOf = ({ pid, name }: Proc): string =>
  name === undefined ? `process ${pid}` : `${name.replace(/\.exe$/i, '')} (process ${pid})`;

function remembered(members: ReadonlyMap<number, Proc>, root: number, seen: Seen): Seen {
  const leaders = new Set([root, ...[...members.values()].flatMap((p) => (p.pgid === undefined ? [] : [p.pgid]))]);
  return new Map([
    ...[...seen].filter(([pid]) => leaders.has(pid)),
    ...[...members.values()].map((p) => [p.pid, p.started] as const),
  ]);
}

// The lines of `ps -o pid=,ppid=,pgid=,state=,lstart=` in UTC; a process that has ended and waits to be collected is left out.
export function readPs(text: string): readonly Proc[] {
  return text.split('\n').flatMap((line) => {
    const [pid, ppid, pgid, state = '', ...started] = line.trim().split(/\s+/);
    const at = Date.parse(`${started.join(' ')} UTC`);
    return state.startsWith('Z') || Number.isNaN(at) ? [] : [{ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), started: at }];
  });
}

const statFields = (text: string): readonly string[] => text.slice(text.lastIndexOf(')') + 2).split(' ');

// When the process of a stat line started, also one that has ended and waits to be collected.
export function statStarted(text: string): number | undefined {
  const started = statFields(text)[19];
  return started === undefined ? undefined : Number(started);
}

// The clock Windows takes a start time from goes on in steps of about 16 ms, and the one this program reads may be a
// step from it: two of them.
export const CLOCK_STEP_MS = 32;
// Start times come in whole seconds on some systems.
const LATER_SLACK_MS = 1000;
// From 1601, where Windows counts from, to 1970.
const FILETIME_EPOCH_MS = 11644473600000;

// The earliest that a program spawned just after `ms` can have started, as `ps` (whole seconds) or the Windows query
// (tenths of a microsecond) gives start times.
export function boundOf(unit: 'ps' | 'cim', ms: number): number {
  const early = ms - CLOCK_STEP_MS;
  return unit === 'ps' ? Math.floor(early / 1000) * 1000 : cimOf(early);
}

// A moment in ms in the unit of the Windows query, and back.
export const cimOf = (ms: number): number => (ms + FILETIME_EPOCH_MS) * 10000;
export const msOfCim = (started: number): number => started / 10000 - FILETIME_EPOCH_MS;

// Whether something that began at `at` began after `by`; not when that is within the slack, or `at` is not known.
export const isLater = (at: number | undefined, by: number): boolean => at !== undefined && at > by + LATER_SLACK_MS;

// The same from /proc/<pid>/stat: the fields follow the program's name, which is in brackets.
export function readStat(pid: number, text: string): Proc | null {
  const fields = statFields(text);
  if (fields[0] === 'Z' || fields[19] === undefined) return null;
  return { pid, ppid: Number(fields[1]), pgid: Number(fields[2]), started: Number(fields[19]) };
}

// Lines of "<id> <parent id> <creation time> <name>", as the query in lib/windows-kill.ts prints them; the name may hold
// spaces, or be missing.
export function readCim(text: string): readonly Proc[] {
  return text.split('\n').flatMap((line) => {
    const [, pid, ppid, started, name] = /^(\d+) (\d+) (\d+)(?: (.+))?$/.exec(line.trim()) ?? [];
    if (pid === undefined) return [];
    return [{ pid: Number(pid), ppid: Number(ppid), started: Number(started), ...(name === undefined ? {} : { name }) }];
  });
}
