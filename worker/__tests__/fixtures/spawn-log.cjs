// Loaded with --require into a worker under test: for every program the worker starts, appends to the file named in
// SPAWN_LOG one JSON line with the program's name and which of the two key variables it was given. Never a value.
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');

const log = process.env.SPAWN_LOG;

if (log && /main\.js$/.test(process.argv[1] ?? '')) {
  for (const name of ['spawn', 'execFile']) {
    const real = childProcess[name];
    childProcess[name] = (program, args, options, ...rest) => {
      const env = options?.env ?? process.env;
      const line = {
        program: path.basename(program),
        args: args.map((arg) => path.basename(String(arg))),
        claudeKey: env.ANTHROPIC_API_KEY !== undefined,
        namedKey: env.PERSONS_KEY !== undefined,
      };
      fs.appendFileSync(log, `${JSON.stringify(line)}\n`);
      return real(program, args, options, ...rest);
    };
  }
  syncBuiltinESMExports();
}
