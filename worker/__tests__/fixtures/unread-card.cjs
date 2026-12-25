// Loaded with --require into a worker under test: projects.json cannot be read while a control's card is put together.
const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');

const realRead = fs.readFileSync;
fs.readFileSync = (file, ...rest) => {
  if (/[\\/]projects\.json$/.test(String(file)) && /\bcardOf\b/.test(new Error().stack)) {
    throw Object.assign(new Error('refused'), { code: 'EACCES' });
  }
  return realRead(file, ...rest);
};
syncBuiltinESMExports();
