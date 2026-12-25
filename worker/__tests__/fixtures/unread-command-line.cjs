// Loaded with --require into a worker under test: every read of another process's command line or start time fails,
// as it does when the system refuses it.
const fs = require('node:fs');
const childProcess = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');

const realSpawn = childProcess.spawn;
childProcess.spawn = (program, args, options) =>
  /(^|[\\/])(ps|powershell\.exe)$/.test(program)
    ? realSpawn(process.execPath, ['-e', 'process.exit(1)'], options)
    : realSpawn(program, args, options);

const realRead = fs.readFileSync;
fs.readFileSync = (file, ...rest) => {
  if (/[\\/]proc[\\/]\d+[\\/](cmdline|stat)$/.test(String(file))) throw Object.assign(new Error('refused'), { code: 'EACCES' });
  return realRead(file, ...rest);
};
syncBuiltinESMExports();
