// Loaded with --require into a worker under test: ending a run's processes throws.
const childProcess = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');

const realKill = process.kill.bind(process);
process.kill = (pid, signal) => {
  if (pid < 0 && signal !== 0) throw Object.assign(new Error('broken kill'), { code: 'EINVAL' });
  return realKill(pid, signal);
};

const realSpawn = childProcess.spawn;
childProcess.spawn = (program, args, options) => {
  if (/taskkill\.exe$/.test(program)) throw new Error('broken kill');
  return realSpawn(program, args, options);
};
syncBuiltinESMExports();
