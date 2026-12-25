// Loaded with --require into a process under test: writes every path it opens to the file named in the variable
// OPEN_LOG, one "<pid> <path>" line each. The stand-in claude is left out.
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { syncBuiltinESMExports } = require('node:module');

const log = process.env.OPEN_LOG;

if (log && !/claude-stub\.mjs$/.test(process.argv[1] ?? '')) {
  const append = fs.appendFileSync.bind(fs);
  const note = (file) => {
    if (typeof file === 'number') return;
    const text = file instanceof URL ? fileURLToPath(file) : String(file);
    // appendFileSync opens through the binding, not through the wrapped functions below.
    append(log, `${process.pid} ${path.resolve(text)}\n`);
  };
  const wrap = (owner, name, count = 1) => {
    const real = owner[name];
    if (typeof real !== 'function') return;
    owner[name] = function wrapped(...args) {
      for (const file of args.slice(0, count)) note(file);
      return real.apply(this, args);
    };
  };
  for (const name of ['open', 'openSync', 'readFile', 'readFileSync', 'createReadStream', 'readlink', 'readlinkSync']) wrap(fs, name);
  for (const name of ['copyFile', 'copyFileSync', 'cp', 'cpSync', 'link', 'linkSync', 'rename', 'renameSync', 'symlink', 'symlinkSync']) wrap(fs, name);
  for (const name of ['open', 'readFile', 'copyFile', 'cp', 'link', 'rename', 'symlink', 'readlink']) wrap(fs.promises, name);
  syncBuiltinESMExports();
}
