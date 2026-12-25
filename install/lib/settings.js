'use strict';

// Which hooks in a settings.json are the harness's, and putting the current ones in without touching the
// person's own settings.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BACKUP, fingerprint } = require('./record.js');
const { writeOwn } = require('./top-files.js');
const { buildSettings, isLink, toUnixPath } = require('./substitution.js');

// Where the harness puts each of its hooks, those of older versions too.
const HARNESS_HOOKS = new Map([
  ['safety-check.js', ['PreToolUse', 'Bash|Write']],
  ['inventory-check.js', ['PreToolUse', 'Bash']],
  ['catalog-trigger.js', ['PostToolUse', 'Write|Edit']],
  ['drift-check.js', ['PostToolUse', 'Write|Edit']],
  ['plan-lint-check.js', ['PostToolUse', 'Write|Edit']],
  ['pre-compact.js', ['PreCompact', '*']],
  ['session-start-msg.js', ['SessionStart', '*']],
  ['session-context.js', ['SessionStart', '*']],
  ['session-router.js', ['SessionStart', '*']],
  ['session-log.js', ['SessionEnd', '*']],
  ['tracker-sync.js', [/^Session(Start|End)$/, '*']],
]);
const HARNESS_HOOK_SCRIPTS = new Set(HARNESS_HOOKS.keys());
const START_ECHO = 'echo "SESSION START:';

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isSame = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// An event may have any name, `constructor` too.
const ownValue = (object, key) => (Object.hasOwn(object, key) ? object[key] : undefined);
const listOf = (value) => (Array.isArray(value) ? value : []);

// The harness script a command runs from an installed hooks folder, or null. The project may have moved since, so
// any .claude/hooks counts, but only with exactly that file name.
function harnessScript(command) {
  const name = /(?:^|[\s"'\\/])\.claude[\\/]hooks[\\/]([\w-]+\.js)(?=["'\s;&|]|$)/.exec(command)?.[1];
  return HARNESS_HOOKS.has(name) ? name : null;
}

function isHarnessHook(hookEntry) {
  const command = typeof hookEntry?.command === 'string' ? hookEntry.command : '';
  return command.startsWith(START_ECHO) || harnessScript(command) !== null;
}

// Whether a hook is a harness one exactly as the installer writes it, in its own place.
function isUntouched(hook, event, matcher) {
  if (Object.keys(hook).some((key) => key !== 'type' && key !== 'command') || hook.type !== 'command') return false;
  if (hook.command.startsWith(START_ECHO)) return event === 'SessionStart' && matcher === '*';
  if (!/^node "[^"]*"( start| end)?$/.test(hook.command)) return false;
  const [place, itsMatcher] = HARNESS_HOOKS.get(harnessScript(hook.command));
  return (place instanceof RegExp ? place.test(event) : place === event) && matcher === itsMatcher;
}

// The person's groups of one event: each without its harness hooks, and gone when nothing is left in it.
const ownGroups = (groups) => listOf(groups).flatMap((group) => {
  if (!Array.isArray(group?.hooks)) return group === null || group === undefined ? [] : [group];
  const hooks = group.hooks.filter((hook) => !isHarnessHook(hook));
  return hooks.length ? [{ ...group, hooks }] : [];
});

function mergeGroups(newGroups, userGroups) {
  return userGroups.reduce((merged, userGroup) => {
    const at = merged.findIndex((g) => g.matcher === userGroup.matcher && Array.isArray(userGroup.hooks) && Array.isArray(g.hooks));
    if (at === -1) return [...merged, userGroup];
    return merged.with(at, { ...userGroup, ...merged[at], hooks: [...merged[at].hooks, ...userGroup.hooks] });
  }, newGroups);
}

// The existing settings with the harness's current hooks in place of its old ones.
function reconcileSettings(existingSettings, newHarnessSettings) {
  const existingHooks = isObject(existingSettings.hooks) ? existingSettings.hooks : {};
  const newHooks = newHarnessSettings.hooks || {};
  const events = [...new Set([...Object.keys(existingHooks), ...Object.keys(newHooks)])];
  const hooks = Object.fromEntries(events
    .map((event) => [event, mergeGroups(ownValue(newHooks, event) || [], ownGroups(existingHooks[event]))])
    .filter(([, groups]) => groups.length > 0));
  return { ...existingSettings, hooks };
}

// Whether the merge dropped or changed anything in the hooks that is not a harness hook as the installer wrote it.
function losesSomething(existing, merged) {
  if (existing.hooks === undefined) return false;
  if (!isObject(existing.hooks)) return true;
  return Object.entries(existing.hooks).some(([event, groups]) => !Array.isArray(groups)
    || groups.some((group) => losesInGroup(event, group, listOf(ownValue(merged.hooks, event)))));
}

function losesInGroup(event, group, after) {
  if (after.some((g) => isSame(g, group))) return false;
  if (!isObject(group) || !Array.isArray(group.hooks)) return true;
  const { hooks, matcher, ...extra } = group;
  const now = after.filter((g) => g.matcher === matcher);
  if (Object.entries(extra).some(([key, value]) => !now.some((g) => isSame(g[key], value)))) return true;
  return hooks.some((hook) => !now.some((g) => listOf(g.hooks).some((h) => isSame(h, hook)))
    && !(isHarnessHook(hook) && isUntouched(hook, event, matcher)));
}

function parseSettings(content) {
  try {
    const value = JSON.parse(content);
    return isObject(value) ? value : null;
  } catch { return null; }
}

/**
 * Copies settings.json to settings.json.bak before it is written, keeping a backup there that is not the
 * installer's own. Returns the fingerprint of the new backup.
 */
function backUpSettings(target, keeper) {
  const content = fs.readFileSync(path.join(target, 'settings.json'));
  const backup = path.join(target, BACKUP);
  if (fs.existsSync(backup) && !isLink(backup)) keeper.keepIfTheirs(BACKUP, content);
  if (!keeper.dryRun) writeOwn(backup, content);
  return fingerprint(content);
}

const settingsText = (settings) => JSON.stringify(settings, null, 2) + '\n';

const sessionStartText = (workflowPack) => (workflowPack === 'solo'
  ? 'SESSION START: Before doing anything else — read tasks/notes.md and tasks/todo.md'
  : 'SESSION START: Before doing anything else — read tasks/lessons.md, todo.md, pr-queue.md, and flags-and-notes.md');

function currentSettings(target, m) {
  const isGlobal = (m.installMode || 'project') === 'global';
  const hooksUnix = isGlobal ? `${os.homedir().replace(/\\/g, '/')}/.claude/hooks` : toUnixPath(path.join(target, 'hooks'));
  const workflowPack = m.workflowPack || 'solo';
  return buildSettings({
    hooksUnix, workflowPack, sessionStartMsg: sessionStartText(workflowPack), workRoot: m.answers?.workRoot || '', isGlobal,
  });
}

/**
 * Puts the current hooks into settings.json. Returns the fingerprints of what it wrote, by path: of settings.json
 * only when that holds nothing but the harness's own.
 */
function updateSettings(target, m, keeper) {
  const file = path.join(target, 'settings.json');
  const ours = currentSettings(target, m);
  const text = settingsText(ours);
  if (!fs.existsSync(file)) {
    if (keeper.dryRun) return new Map();
    fs.writeFileSync(file, text, 'utf8');
    console.log('  Generated settings.json');
    return new Map([['settings.json', fingerprint(text)]]);
  }
  const now = fs.readFileSync(file, 'utf8');
  const existing = parseSettings(now);
  const merged = reconcileSettings(existing || {}, ours);
  if (!existing || (keeper.record.stateOf('settings.json', now) !== 'unchanged' && losesSomething(existing, merged))) {
    keeper.keepCopy('settings.json');
    const why = existing ? 'the harness\'s own hooks in it were changed, and are set back' : 'it does not hold a JSON object, and is written new';
    console.log(`    settings.json: ${keeper.dryRun ? why.replace('are set', 'would be set').replace('is written', 'would be written') : why}`);
  }
  const backup = backUpSettings(target, keeper);
  if (keeper.dryRun) return new Map();
  const result = settingsText(merged);
  fs.writeFileSync(file, result, 'utf8');
  console.log('  Settings reconciled (backup: settings.json.bak)');
  return new Map([[BACKUP, backup], ...(result === text ? [['settings.json', fingerprint(text)]] : [])]);
}

module.exports = { HARNESS_HOOK_SCRIPTS, isHarnessHook, reconcileSettings, sessionStartText, settingsText, backUpSettings, updateSettings };
