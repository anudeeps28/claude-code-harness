#!/usr/bin/env node
// panel-status.js — one status line per Feature panel check (D17.5).
//
// Usage:
//   node panel-status.js [--root <dir>] --feature <fid> <check> <findings> <result>
//   node panel-status.js [--root <dir>] --feature <fid> list
//
// <check> is one of the seven report names, <findings> an integer of 0 or more, <result> is clean
// (only at 0 findings), findings (only above 0) or failed (the check did not report).
// Writes <root>/tasks/features/<fid>/review/status.log, one line per check:
//   check=<name> findings=<n> result=<r> updated=<iso>
// A re-check replaces that check's earlier line. Bad values, a bad --feature id and a failed write exit 1
// (nothing written); usage exits 2.

const fs = require('node:fs');
const path = require('node:path');
const { validId, writeFileAtomic } = require('./questions');

const CHECKS = ['security', 'architecture', 'acceptance', 'evaluator-complexity', 'evaluator-dead-code', 'evaluator-made-false', 'loosened'];
const RESULTS = ['clean', 'findings', 'failed'];

function usage() {
  process.stderr.write('usage: panel-status.js [--root <dir>] --feature <fid> <check> <findings> <result> | list\n');
  process.exit(2);
}

function problem(check, findings, result) {
  if (!CHECKS.includes(check)) return `unknown check "${check}" (one of ${CHECKS.join(', ')})`;
  if (!/^\d+$/.test(findings)) return `bad findings "${findings}": write an integer of 0 or more`;
  if (!RESULTS.includes(result)) return `bad result "${result}" (one of ${RESULTS.join(', ')})`;
  if (result === 'clean' && Number(findings) !== 0) return 'result clean needs 0 findings';
  if (result === 'findings' && Number(findings) === 0) return 'result findings needs more than 0 findings';
  return null;
}

function main(argv) {
  let root = process.cwd();
  let feature = null;
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root') root = argv[++i];
    else if (argv[i] === '--feature') feature = argv[++i];
    else rest.push(argv[i]);
  }
  if (!feature || !root) usage();
  if (!validId(feature)) {
    process.stderr.write(`bad --feature id "${feature}": letters, digits, . _ - only, no ".."\n`);
    process.exit(1);
  }
  const dir = path.join(root, 'tasks', 'features', feature, 'review');
  const file = path.join(dir, 'status.log');
  let existing = [];
  if (fs.existsSync(file)) {
    try {
      existing = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    } catch (e) {
      process.stderr.write(`cannot read ${file}: ${e.code || e.message}\n`);
      process.exit(1);
    }
  }
  if (rest.length === 1 && rest[0] === 'list') {
    if (existing.length) process.stdout.write(existing.join('\n') + '\n');
    return;
  }
  if (rest.length !== 3) usage();
  const [check, findings, result] = rest;
  const bad = problem(check, findings, result);
  if (bad) {
    process.stderr.write(`${bad}\n`);
    process.exit(1);
  }
  const updated = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const line = `check=${check} findings=${Number(findings)} result=${result} updated=${updated}`;
  const kept = existing.filter((l) => !l.startsWith(`check=${check} `));
  try {
    writeFileAtomic(file, [...kept, line].join('\n') + '\n');
  } catch (e) {
    process.stderr.write(`cannot write ${file}: ${e.code || e.message}\n`);
    process.exit(1);
  }
}

if (require.main === module) main(process.argv.slice(2));
