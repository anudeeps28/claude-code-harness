'use strict';

// Which hooks in a settings.json are the harness's, and putting the current ones in without touching the
// person's own settings.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fingerprint } = require('./record.js');
const { buildSettings, toUnixPath } = require('./substitution.js');

const HARNESS_HOOK_SCRIPTS = new Set([
  'safety-check.js',
  'catalog-trigger.js',
  'drift-check.js',
  'plan-lint-check.js',
  'inventory-check.js',
  'pre-compact.js',
  'session-start-msg.js',
  'session-context.js',
  'session-router.js',
  'session-log.js',
  'tracker-sync.js',
]);

function isHarnessHook(hookEntry) {
  const cmd = hookEntry.command || '';
  if (cmd.startsWith('echo "SESSION START:')) return true;
  for (const script of HARNESS_HOOK_SCRIPTS) {
    if (cmd.includes(script)) return true;
  }
  return false;
}

function reconcileSettings(existingSettings, newHarnessSettings) {
  const result = { ...existingSettings };
  const existingHooks = existingSettings.hooks || {};
  const newHooks = newHarnessSettings.hooks || {};
  const reconciledHooks = {};

  const allEvents = new Set([...Object.keys(existingHooks), ...Object.keys(newHooks)]);

  for (const event of allEvents) {
    const existingGroups = existingHooks[event] || [];
    const newGroups = newHooks[event] || [];

    const userGroups = [];
    for (const group of existingGroups) {
      const userHooksInGroup = (group.hooks || []).filter((h) => !isHarnessHook(h));
      if (userHooksInGroup.length > 0) {
        userGroups.push({ ...group, hooks: userHooksInGroup });
      }
    }

    const merged = [...newGroups];
    for (const userGroup of userGroups) {
      const matchingNew = merged.find((g) => g.matcher === userGroup.matcher);
      if (matchingNew) {
        merged[merged.indexOf(matchingNew)] = { ...matchingNew, hooks: [...matchingNew.hooks, ...userGroup.hooks] };
      } else {
        merged.push(userGroup);
      }
    }

    if (merged.length > 0) {
      reconciledHooks[event] = merged;
    }
  }

  result.hooks = reconciledHooks;
  return result;
}

const settingsText = (settings) => JSON.stringify(settings, null, 2) + '\n';

const sessionStartText = (workflowPack) => (workflowPack === 'solo'
  ? 'SESSION START: Before doing anything else — read tasks/notes.md and tasks/todo.md'
  : 'SESSION START: Before doing anything else — read tasks/lessons.md, todo.md, pr-queue.md, and flags-and-notes.md');

// Puts the current hooks into settings.json. Returns its fingerprint when it holds nothing but the harness's own.
function updateSettings(target, m, keeper) {
  const file = path.join(target, 'settings.json');
  const isGlobal = (m.installMode || 'project') === 'global';
  const hooksUnix = isGlobal ? `${os.homedir().replace(/\\/g, '/')}/.claude/hooks` : toUnixPath(path.join(target, 'hooks'));
  const workflowPack = m.workflowPack || 'solo';
  const ours = buildSettings({
    hooksUnix, workflowPack, sessionStartMsg: sessionStartText(workflowPack), workRoot: m.answers?.workRoot || '', isGlobal,
  });
  const text = settingsText(ours);
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, text, 'utf8');
    console.log('  Generated settings.json');
    return fingerprint(text);
  }
  let existing;
  try { existing = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {
    keeper.keepIfTheirs('settings.json', text);
    existing = {};
  }
  fs.copyFileSync(file, `${file}.bak`);
  const result = settingsText(reconcileSettings(existing, ours));
  fs.writeFileSync(file, result, 'utf8');
  console.log('  Settings reconciled (backup: settings.json.bak)');
  return result === text ? fingerprint(text) : null;
}

module.exports = { HARNESS_HOOK_SCRIPTS, isHarnessHook, reconcileSettings, sessionStartText, settingsText, updateSettings };
