// Loaded with --require into a worker under test: reading a process's start time fails, as it does when the system
// refuses it, while command lines are still read. START_READS_REFUSED=<n> refuses only the first n reads; unset, all.
const fs = require('node:fs');
const childProcess = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');

let left = Number(process.env.START_READS_REFUSED ?? Infinity);
const refuse = () => left-- > 0;

const realSpawn = childProcess.spawn;
childProcess.spawn = (program, args, options) =>
  /(^|[\\/])(ps|powershell\.exe)$/.test(program) && args.some((a) => /lstart=|CreationDate/.test(a)) && refuse()
    ? realSpawn(process.execPath, ['-e', 'process.exit(1)'], options)
    : realSpawn(program, args, options);

const realRead = fs.readFileSync;
fs.readFileSync = (file, ...rest) => {
  if (/[\\/]proc[\\/]\d+[\\/]stat$/.test(String(file)) && refuse()) throw Object.assign(new Error('refused'), { code: 'EACCES' });
  return realRead(file, ...rest);
};
syncBuiltinESMExports();
