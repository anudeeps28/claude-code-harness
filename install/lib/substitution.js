'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DEFAULT_REPO_URL, cleanRepoUrl } = require('./repo-url.js');

const IS_WINDOWS = process.platform === 'win32';

function toUnixPath(p) {
  if (!IS_WINDOWS) return p;
  const norm = p.replace(/\\/g, '/');
  return norm.replace(/^([a-zA-Z]):\//, (_, drv) => `/${drv.toLowerCase()}/`);
}

function toWinPath(p) {
  const m = p.match(/^\/([a-zA-Z])\/(.*)$/);
  if (m) return `${m[1].toUpperCase()}:\\${m[2].replace(/\//g, '\\')}`;
  return p.replace(/\//g, '\\');
}

// The ADO values: the answers key, the flag, the variable in the scripts, and the question asked.
const ADO_VALUES = [
  { key: 'adoProject', flag: '--ado-project', name: 'ADO_PROJECT', question: 'ADO project name                       ' },
  { key: 'adoRepo', flag: '--ado-repo', name: 'ADO_REPO', question: 'ADO repo name                          ' },
  { key: 'adoOrgPath', flag: '--ado-org-path', name: 'ADO_ORG_PATH', question: 'ADO org path (sprint IterationPath)    ' },
];

// The answers keys of the values that the scripts installed by these choices read: the ado tracker's
// scripts and the azure-repos code platform's.
function adoValuesUsed(tracker, codePlatform) {
  return new Set([
    ...(tracker === 'ado' ? ['adoProject', 'adoOrgPath'] : []),
    ...(codePlatform === 'azure-repos' ? ['adoProject', 'adoRepo'] : []),
  ]);
}

// An ADO value is written inside a double-quoted bash assignment. These would end the string, or run or
// expand inside it. Returns why the value is refused, or null.
function adoValueProblem(value) {
  // A later replacement would put another, unchecked, value in its place.
  if (String(value).includes('YOUR_')) return 'cannot hold YOUR_: it is how the installer marks a value that is not filled in';
  return /["$`\r\n]|\\$/.test(value)
    ? 'cannot hold a ", a $, a backtick or a line break, or end with a backslash: it is written into a quoted line of the ADO scripts'
    : null;
}

// Whether an ADO value can be written into the scripts: not empty, not a placeholder, not refused.
const usableAdoValue = (value) => Boolean(value) && !adoValueProblem(value);
// A recorded answer as it may be written into a script: the placeholder when it is missing or refused.
const adoValueOr = (value, placeholder) => (usableAdoValue(value) ? value : placeholder);

function buildSubstitutions(opts) {
  const subs = [
    ['YOUR_PROJECT_ROOT/.claude/hooks', opts.hooksUnix],
    ['YOUR_PROJECT_ROOT\\.claude\\hooks', opts.hooksWin],
    ['YOUR_PROJECT_ROOT', opts.projectRootBash],
    ['YOUR_PROJECT_NAME', opts.projectName],
    ['YOUR_NAME', opts.userName],
    ['YOUR_ADO_PROJECT', opts.adoProject],
    ['YOUR_ADO_REPO', opts.adoRepo],
    ['YOUR_ADO_ORG_PATH', opts.adoOrgPath],
    ['YOUR_ORG', opts.orgName],
    ['YOUR_LEAD_DEV', opts.leadDev],
    ['YOUR_INFRA_PERSON', opts.infraPerson],
    ['YOUR_DEVOPS_PERSON', opts.devopsPerson],
    ['YOUR_QA_PERSON', opts.qaPerson],
    ['YOUR_HARNESS_REPO_PATH', opts.harnessRepoPath],
    // NOTE: YOUR_TODOIST_PROJECT is deliberately NOT substituted tree-wide. It is a
    // literal sentinel in runtime code (hooks/lib/project-state.js, trackers/todoist/*.sh)
    // used to detect an unfilled value — rewriting it there inverts those guards. The real
    // placeholder in the task templates is filled by a separate substituteInFile() pass in
    // install.js, so nothing here needs opts.todoistProject.
    ['YOUR_PRD_MODE', opts.prdMode || 'file'],
  ];
  if (opts.isGlobal && opts.workRoot) {
    subs.push(['C:\\YOUR_WORK_FOLDER', opts.workRoot]);
  }
  return subs;
}

// The files the installer fills placeholders into, by name.
const isSubstituted = (file) => /\.(md|sh|js|json|yaml|yml)$/i.test(file);

// The text of `file` as the installer leaves it: placeholders filled in when it is a file it substitutes.
function substituteText(file, content, subs) {
  if (!isSubstituted(file)) return content;
  let out = content;
  for (const [key, value] of subs) out = out.split(key).join(value);
  return out;
}

// What is at a path, or null when nothing is, a file where one of its folders should be included.
function entryAt(file, stat = fs.lstatSync) {
  try { return stat(file); } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    throw e;
  }
}

const isLink = (file) => Boolean(entryAt(file)?.isSymbolicLink());
const isFile = (file) => Boolean(entryAt(file, fs.statSync)?.isFile());

// Whether a folder between `root` and `file` is a link. A linked folder inside a root is the person's own:
// nothing in it is written, unlinked or removed.
function throughLink(root, file) {
  const parts = path.relative(root, file).split(path.sep).slice(0, -1);
  return parts.some((_, i) => isLink(path.join(root, ...parts.slice(0, i + 1))));
}

function substituteInFile(file, subs) {
  let content;
  try { content = fs.readFileSync(file, 'utf8'); } catch { return; }
  const original = content;
  for (const [key, value] of subs) content = content.split(key).join(value);
  if (content !== original) fs.writeFileSync(file, content, 'utf8');
}

function buildSettings({ hooksUnix, sessionStartMsg: _sessionStartMsg, workRoot, isGlobal }) {
  const nodeCmd = (script) => `node "${hooksUnix}/${script}"`;
  const settings = {
    hooks: {
      PreToolUse: [
        { matcher: 'Bash|Write', hooks: [{ type: 'command', command: nodeCmd('safety-check.js') }] },
        { matcher: 'Bash', hooks: [{ type: 'command', command: nodeCmd('inventory-check.js') }] },
      ],
      PostToolUse: [{
        matcher: 'Write|Edit',
        hooks: [
          { type: 'command', command: nodeCmd('catalog-trigger.js') },
          { type: 'command', command: nodeCmd('drift-check.js') },
        ],
      }],
      PreCompact: [{ matcher: '*', hooks: [{ type: 'command', command: nodeCmd('pre-compact.js') }] }],
      SessionStart: [{ matcher: '*', hooks: [
        { type: 'command', command: nodeCmd('session-start-msg.js') },
        { type: 'command', command: nodeCmd('session-context.js') },
        { type: 'command', command: nodeCmd('session-router.js') },
        { type: 'command', command: nodeCmd('tracker-sync.js') + ' start' },
      ] }],
      SessionEnd: [{ matcher: '*', hooks: [
        { type: 'command', command: nodeCmd('session-log.js') },
        { type: 'command', command: nodeCmd('tracker-sync.js') + ' end' },
      ] }],
    },
  };
  if (isGlobal && workRoot) {
    settings.env = { CLAUDE_HARNESS_WORK_ROOT: workRoot };
  }
  return settings;
}

function buildManifest({ harnessVersion, installMode, workflowPack, tracker, trackerMirror, codePlatform, prdMode, answers, update, installedFiles, now }) {
  const manifest = {
    schemaVersion: 2,
    harnessVersion,
    installMode,
    workflowPack,
    tracker,
    codePlatform: codePlatform || 'none',
    prdMode,
    answers,
    // Fetch-on-demand update config (schemaVersion 2+). Replaces the old
    // answers.harnessRepoPath persistent-clone pointer. See install/lib/source.js.
    update: update || { repoUrl: DEFAULT_REPO_URL, channel: 'latest', pinnedVersion: null, localPath: null },
    installedFiles,
    installedAt: now,
    updatedAt: now,
  };
  // trackerMirror: true only for "both" mode (external tracker + local mirror).
  // Derivation: local → local mode; external + mirror=false → tracker mode; external + mirror=true → both mode.
  if (trackerMirror) manifest.trackerMirror = true;
  return manifest;
}

function subsFromManifest(manifest, target) {
  const answers = manifest.answers || {};
  const update = manifest.update || {};
  const mode = manifest.installMode || 'project';
  // YOUR_HARNESS_REPO_PATH is only meaningful for a local clone (the improve-harness
  // workflow points the user at it). On the fetch-on-demand channels there is no
  // persistent clone, so fall back to the legacy pointer (pre-migration manifests)
  // and finally the repo URL, which still tells the user where to clone from.
  // It is written into a skill, so a URL goes without its login.
  const harnessRepoPath = update.localPath || answers.harnessRepoPath || (cleanRepoUrl(update.repoUrl || DEFAULT_REPO_URL) ?? 'YOUR_HARNESS_REPO_PATH');
  const hooksUnix = mode === 'global'
    ? `${os.homedir().replace(/\\/g, '/')}/.claude/hooks`
    : toUnixPath(path.join(target, 'hooks'));
  const hooksWin = toWinPath(mode === 'global'
    ? path.join(os.homedir(), '.claude', 'hooks')
    : path.join(target, 'hooks'));
  const projectRootBash = mode === 'global' ? '$(pwd)' : toUnixPath(path.dirname(target));
  return buildSubstitutions({
    hooksUnix, hooksWin, projectRootBash,
    projectName: answers.projectName || 'YOUR_PROJECT_NAME',
    userName: answers.userName || 'YOUR_NAME',
    adoProject: adoValueOr(answers.adoProject, 'YOUR_ADO_PROJECT'),
    adoRepo: adoValueOr(answers.adoRepo, 'YOUR_ADO_REPO'),
    adoOrgPath: adoValueOr(answers.adoOrgPath, 'YOUR_ADO_ORG_PATH'),
    orgName: answers.orgName || 'YOUR_ORG',
    leadDev: answers.leadDev || 'YOUR_LEAD_DEV',
    infraPerson: answers.infraPerson || 'YOUR_INFRA_PERSON',
    devopsPerson: answers.devopsPerson || 'YOUR_DEVOPS_PERSON',
    qaPerson: answers.qaPerson || 'YOUR_QA_PERSON',
    harnessRepoPath,
    todoistProject: answers.todoistProject || 'YOUR_TODOIST_PROJECT',
    workRoot: answers.workRoot || '',
    isGlobal: mode === 'global',
    prdMode: manifest.prdMode || 'file',
  });
}

module.exports = {
  toUnixPath, toWinPath, buildSubstitutions, substituteInFile, substituteText, isSubstituted,
  buildSettings, buildManifest, subsFromManifest,
  ADO_VALUES, adoValuesUsed, adoValueProblem, usableAdoValue, entryAt, isFile, isLink, throughLink,
};
