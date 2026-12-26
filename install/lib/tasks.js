'use strict';

// What an update or a tracker switch does to a project's own task files. With `dryRun` it is only said.

const fs = require('node:fs');
const path = require('node:path');
const { isFile } = require('./substitution.js');

const LABELS = { todoist: 'Todoist', ado: 'ADO', local: 'Local', github: 'GitHub', none: 'None' };
const WORD = '(?:GitHub Issues|GitHub|Azure DevOps|ADO|Todoist|Local|None)';
// The tracker word of the line, or the template's list of them in brackets. The rest of the line is the person's.
const HAS_TYPE = /\*\*Type:\*\*/i;
const TYPE = new RegExp(`(\\*\\*Type:\\*\\*[ \\t]*)(?:\\[\\s*${WORD}(?:\\s*[/|]\\s*${WORD})*\\s*\\](?!\\()|(\\[?)${WORD}(?![\\w-]))`, 'i');

// Moves a hand-written board aside before it is generated anew. Returns whether there was one to move.
function archiveTodo(projectRoot, dryRun) {
  const todo = path.join(projectRoot, 'tasks', 'todo.md');
  const backup = path.join(projectRoot, 'tasks', 'todo-manual-backup.md');
  if (!fs.existsSync(todo) || fs.existsSync(backup)) return false;
  if (!dryRun) fs.renameSync(todo, backup);
  console.log(`  ${dryRun ? 'Would archive' : 'Archived'}: tasks/todo.md → tasks/todo-manual-backup.md`);
  return true;
}

// Read and written as latin1, so every other byte stays.
function setTrackerType(projectRoot, tracker, dryRun) {
  const file = path.join(projectRoot, 'tasks', 'tracker-config.md');
  if (!isFile(file)) return;
  const old = fs.readFileSync(file, 'latin1');
  if (!HAS_TYPE.test(old)) return;
  if (!TYPE.test(old)) {
    console.log(`  tasks/tracker-config.md is left as it is: its **Type:** line names no tracker the harness knows. Set it to ${LABELS[tracker]} yourself.`);
    return;
  }
  const text = old.replace(TYPE, (_, label, bracket = '') => `${label}${bracket}${LABELS[tracker]}`);
  if (text === old) return;
  try { if (!dryRun) fs.writeFileSync(file, text, 'latin1'); } catch (e) {
    console.log(`  Could not write tasks/tracker-config.md: ${e.message}. Set its **Type:** line to ${LABELS[tracker]} yourself.`);
    return;
  }
  console.log(`  ${dryRun ? 'Would update' : 'Updated'} tasks/tracker-config.md`);
}

function moveTasksToTracker(projectRoot, tracker, dryRun) {
  if (archiveTodo(projectRoot, dryRun)) console.log('  Use /sync-tracker --import-backup to convert items to the new tracker.');
  if (tracker === 'local') {
    if (!dryRun) fs.mkdirSync(path.join(projectRoot, 'tasks', 'issues'), { recursive: true });
    console.log(`  ${dryRun ? 'Would create' : 'Created'}: tasks/issues/`);
  }
  setTrackerType(projectRoot, tracker, dryRun);
}

module.exports = { archiveTodo, moveTasksToTracker };
