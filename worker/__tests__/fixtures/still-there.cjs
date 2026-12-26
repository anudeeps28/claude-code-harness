// Which programs that had an id at a known moment are still there. Windows gives the id of an ended program to a new one
// at once, so a process that started after that moment is another one.
const { execFile, spawnSync } = require('node:child_process');

const WINDOWS = process.platform === 'win32';
// `ps` gives whole seconds, and Linux works them out from the time it was started.
const SLACK_MS = WINDOWS ? 100 : 2000;
// From 1601, where Windows counts from, to 1970.
const FILETIME_EPOCH_MS = 11644473600000;

const exists = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return error.code === 'EPERM';
  }
};

// The program that says when each of these processes started: one call for all of them, as PowerShell takes about a
// second to start.
function lookup(pids) {
  const query = `Get-CimInstance Win32_Process -Filter '${pids.map((pid) => `ProcessId=${pid}`).join(' or ')}' | Where-Object CreationDate | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.CreationDate.ToFileTimeUtc() }`;
  const [program, args] = WINDOWS
    ? [`${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, ['-NoProfile', '-NonInteractive', '-Command', query]]
    : ['/bin/ps', ['-o', 'pid=,lstart=', '-p', pids.join(',')]];
  return [program, args, { encoding: 'utf8', timeout: 15000, windowsHide: true, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }];
}

// What it printed: the start of each process, in ms, by its id; one that could not be read is left out.
const startTimes = (stdout) => new Map([...(stdout ?? '').matchAll(/^ *(\d+) +(\S.*?)\s*$/gm)].map(([, pid, at]) =>
  [Number(pid), WINDOWS ? Number(at) / 10000 - FILETIME_EPOCH_MS : Date.parse(`${at} UTC`)]));

const existing = (known) => known.filter(({ pid }) => exists(pid));
const datedIds = (there) => there.filter(({ at }) => at !== undefined).map(({ pid }) => pid);
// One without a start time has ended meanwhile, or could not be read: then only its id is there to go by.
const oldEnough = (there, started) =>
  there.filter(({ pid, at }) => (at !== undefined && started.has(pid) ? started.get(pid) <= at + SLACK_MS : exists(pid)));

// Those of `known` that are still there. `at`: when, in ms, the program was on; without it any process with the id counts.
module.exports.stillThere = (known) => {
  const there = existing(known);
  const ids = datedIds(there);
  return oldEnough(there, ids.length === 0 ? new Map() : startTimes(spawnSync(...lookup(ids)).stdout));
};

// The same, without holding up this program meanwhile.
module.exports.stillThereSoon = async (known) => {
  const there = existing(known);
  const ids = datedIds(there);
  // `ps` fails when one of the ids has gone, and has still printed the others.
  const stdout = ids.length === 0 ? '' : await new Promise((resolve) => execFile(...lookup(ids), (_error, printed) => resolve(printed)));
  return oldEnough(there, startTimes(stdout));
};
