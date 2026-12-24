// Loaded with --require into a process that saves a run. SAVE_HOOK says where it stops: "die" exits while it writes
// runs.json, holding the lock; "write" waits there; "takeover" waits just before it first removes part of the lock.
// A wait writes the file at-<SAVE_NAME> in SAVE_SIGNALS and lasts until go-<SAVE_NAME> is there.
const fs = require('node:fs');
const path = require('node:path');
const { syncBuiltinESMExports } = require('node:module');

const { SAVE_HOOK: hook, SAVE_NAME: name, SAVE_SIGNALS: signals } = process.env;
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const exists = fs.existsSync;
const write = fs.writeFileSync;

function pause() {
  write(path.join(signals, `at-${name}`), '');
  const until = Date.now() + 20000;
  while (!exists(path.join(signals, `go-${name}`)) && Date.now() < until) Atomics.wait(sleeper, 0, 0, 10);
}

let paused = false;
function wrap(method, matches, action) {
  const real = fs[method];
  fs[method] = (...args) => {
    if (!paused && matches(args.map(String))) {
      paused = true;
      action();
    }
    return real(...args);
  };
}

const writesRuns = ([, to]) => /[\\/]runs\.json$/.test(to);
const removesLock = ([file]) => /[\\/]runs\.json\.lock($|[\\/])/.test(file);
if (hook === 'die') wrap('renameSync', writesRuns, () => process.exit(7));
if (hook === 'write') wrap('renameSync', writesRuns, pause);
if (hook === 'takeover') for (const method of ['rmSync', 'unlinkSync', 'rmdirSync', 'renameSync']) wrap(method, removesLock, pause);
syncBuiltinESMExports();
