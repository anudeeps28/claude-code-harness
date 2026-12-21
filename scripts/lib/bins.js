'use strict';
// Private to the scripts module: check 2's skill-bin half — every runnable script in skills/<name>/bin/
// must be listed in that skill's SKILL.md Callable parts, while a private helper with no command line stays unlisted.

const fs = require('node:fs');
const path = require('node:path');
const { listModules, readModule } = require('./interface.js');
const { checkOptions, exemptSet, mentions } = require('./common.js');

const JS_EXTS = new Set(['.js', '.cjs', '.mjs']);

function stripJsComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

// A .js/.cjs/.mjs file is runnable when line 1 starts with `#!` or its code (comments stripped) reads process.argv;
// any non-JS file in bin/ (shell, PowerShell, ...) is runnable.
function isRunnableBin(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (!JS_EXTS.has(ext)) return true;
  const text = fs.readFileSync(filePath, 'utf8');
  if (text.startsWith('#!')) return true;
  return /\bprocess\.argv\b/.test(stripJsComments(text));
}

function checkRunnableBins(root, options = {}) {
  checkOptions(options);
  const exe = exemptSet(options);
  const problems = [];
  for (const mod of listModules(root).filter((m) => m.kind === 'skill')) {
    if (exe.has(mod.name)) continue;
    const iface = readModule(root, mod);
    if (!iface || !iface.found) continue;
    const binDir = path.join(root, 'skills', mod.name, 'bin');
    if (!fs.existsSync(binDir)) continue;
    const files = fs.readdirSync(binDir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .sort();
    for (const file of files) {
      if (!isRunnableBin(path.join(binDir, file))) continue;
      if (!mentions(iface.parts.callable, `bin/${file}`)) {
        problems.push(
          `skills/${mod.name}/bin/${file}: a runnable script (shebang or process.argv) not in ` +
          `skills/${mod.name}/SKILL.md Callable parts — list it there, or drop its command line if it is a private helper`,
        );
      }
    }
  }
  return problems;
}

module.exports = { checkRunnableBins };
