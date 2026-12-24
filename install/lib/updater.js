'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { walk } = require('../../hooks/lib/walk.js');
const { copyDirsWithLog, copyFilesWithLog, copyGlob, chmodExecutables, ensureCommonJs, seedSelfCheck } = require('./copy.js');
const {
  toUnixPath, substituteInTree, substituteText, buildSettings,
  buildManifest, subsFromManifest, ADO_VALUES, adoValuesUsed, adoValueProblem, usableAdoValue, isLink, throughLink,
} = require('./substitution.js');
const {
  DEFAULT_REPO_URL, normalizeUpdateConfig, resolveSource, migrateUpdateConfig,
} = require('./source.js');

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

// Agents only the enterprise pack's skills spawn. The story-understand / -pr
// agents are NOT here: /implement (in both packs) spawns them by name, so
// skipping them in solo left it pointing at agents that were never installed.
const ENTERPRISE_ONLY_AGENTS = new Set([
  'sprint-plan-gap-analyzer.md',
  'sprint-plan-docs-reader.md',
  'sprint-plan-tracker-reader.md',
]);

// Skills that only exist in the enterprise pack. Previously every skill was copied
// to every install, so solo users got /sprint-plan — which spawns the
// enterprise-only agents above and cannot work in a solo install.
const ENTERPRISE_ONLY_SKILLS = new Set([
  'sprint-plan',
]);

// Retired by F7 (ADR-0001): /implement is the one build skill, and /implement --resume
// replaced /run-tasks. An upgrade removes them from an install that still has them, in
// both packs, and says so (docs/story-retirement-inventory.md lists where each behaviour went).
// /to-issues retired 2026-10-06: /plan-features replaced it (and ClaudeSkills' prd-to-stories).
// F73 #83 retired the story executor with its waves, /troubleshoot with its investigator (a failed e2e
// gate goes to /debug and the prover's diagnose job), and the plan-lint hook, which checked executor waves.
const RETIRED_SKILLS = ['story', 'run-tasks', 'to-issues', 'troubleshoot'];
const RETIRED_AGENTS = ['story-plan-agent.md', 'story-runner-agent.md', 'story-executor-agent.md', 'troubleshoot-investigator.md'];
// Hook files (paths under hooks/) removed from an old install. plan-lint-check.js stays in
// HARNESS_HOOK_SCRIPTS so reconcileSettings strips it from an installed settings.json.
const RETIRED_HOOKS = ['plan-lint-check.js', 'lib/plan-lint.js'];
// story-runner-agent retired with the per-story worktrees (F72 #79): stories are built one at a time
// on the Feature branch by the main session. Only story-plan-agent marks an old install as enterprise.
const ENTERPRISE_MARKER_AGENTS = new Set(['story-plan-agent.md']);

// What took each retired skill's place, said when it is removed.
const REPLACED_BY = { story: '/implement', 'run-tasks': '/implement --resume', 'to-issues': '/plan-features', troubleshoot: '/debug' };

// How a retired item is known to be the harness's own when the previous install did not record it:
// its main file carries the harness's own description (or header). A user's own skill or agent of the
// same name does not, so it is left alone (S5).
const HARNESS_TEXT = {
  'skills/story': /Goal-driven story execution/,
  'skills/run-tasks': /Execute XML tasks from the story plan wave by wave/,
  'skills/to-issues': /Decompose planning artifacts into tracker tasks/,
  'skills/troubleshoot': /Deep behavioral bug investigation/,
  'agents/story-plan-agent.md': /Phase 2 of \/story/,
  'agents/story-runner-agent.md': /Builds one story of a Feature inside its own git worktree/,
  'agents/story-executor-agent.md': /The wave executor of \/implement/,
  'agents/troubleshoot-investigator.md': /Deep investigation agent for behavioral bugs/,
  'hooks/plan-lint-check.js': /lints tasks\/stories\/<id>\/plan\.md/i,
  'hooks/lib/plan-lint.js': /Lints a <tasks> XML plan/,
};

// The files the previous install recorded (relative, forward slashes), from the target's manifest. A
// backfilled manifest (backfillManifest lists whatever it finds, whoever wrote it) records nothing
// about who installed a file, so it is not trusted: those items must carry the harness's own text.
function recordedFiles(target) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(target, '.harness-manifest.json'), 'utf8'));
    if (m.backfilled === true) return [];
    return Array.isArray(m.installedFiles) ? m.installedFiles : [];
  } catch { return []; }
}

/**
 * Remove retired skills, agents and hooks from an install, only those that are the harness's own: the
 * previous install recorded them, or they carry the harness's own text. Anything else is left, with a
 * note naming it. Only paths inside the target are touched, never through a symlink that leads
 * elsewhere. Returns the names it removed.
 */
function removeRetired(target) {
  const removed = [];
  const recorded = recordedFiles(target);
  const isOurs = (rel, p, st) => {
    if (recorded.some((f) => f === rel || f.startsWith(`${rel}/`))) return true;
    const pattern = HARNESS_TEXT[rel];
    if (!pattern) return false;
    try {
      const file = st.isDirectory() ? path.join(p, 'SKILL.md') : p;
      return pattern.test(fs.readFileSync(file, 'utf8'));
    } catch { return false; }
  };
  const inside = (p) => {
    try {
      const real = fs.realpathSync(path.dirname(p));
      return real === fs.realpathSync(target) || real.startsWith(fs.realpathSync(target) + path.sep);
    } catch { return false; }
  };
  const drop = (p, label, rel) => {
    let st;
    try { st = fs.lstatSync(p); } catch { return; }
    if (!inside(p) || throughLink(target, p) || isFolderLink(p)) return;
    if (!isOurs(rel, p, st)) {
      console.log(`    Retired: left ${rel} in place, it is not this harness's own (remove it yourself if you do not want it)`);
      return;
    }
    if (st.isSymbolicLink() || st.isFile()) fs.unlinkSync(p);
    else fs.rmSync(p, { recursive: true, force: true });
    removed.push(label);
  };
  for (const skill of RETIRED_SKILLS) drop(path.join(target, 'skills', skill), `/${skill}`, `skills/${skill}`);
  for (const agent of RETIRED_AGENTS) drop(path.join(target, 'agents', agent), agent.replace(/\.md$/, ''), `agents/${agent}`);
  for (const hook of RETIRED_HOOKS) drop(path.join(target, 'hooks', ...hook.split('/')), hook, `hooks/${hook}`);
  if (removed.length) {
    const replaced = RETIRED_SKILLS.filter((s) => removed.includes(`/${s}`)).map((s) => `/${s} → ${REPLACED_BY[s]}`);
    console.log(`    Retired: removed ${removed.join(', ')}${replaced.length ? ` (${replaced.join(', ')})` : ''}`);
  }
  return removed;
}

// Paths a harness rename left behind in an old install (story 6j2mgp3qGcrM58q2, rules/modules.md "Every
// module has the same shape"): old path (a file, or a folder with everything in it) -> new path. A file
// moved with its content unchanged, so it is the harness's own while it equals the source's file at the
// new path. hooks/SECURITY.md has no new file; the third item is the sha256 of its content at the base
// release (321f444), the only content the harness ever shipped there.
const RENAMED = [
  ['skills/plan-features/references', 'skills/plan-features/reference'],
  ['skills/ralph-prd/ralph.sh', 'skills/ralph-prd/bin/ralph.sh'],
  ['skills/ralph-prd/ralph.ps1', 'skills/ralph-prd/bin/ralph.ps1'],
  ['skills/local-test/examples', 'skills/local-test/templates'],
  ['hooks/SECURITY.md', 'hooks/README.md', '29839468d9f8ac9b5565374bc5b8a8a776396329dcd49e424a93cbfc1d0cf106'],
];

// A recorded old path is not the harness's own once it has been renamed: it is never written into a manifest.
const isRenamedOld = (rel) => RENAMED.some(([old]) => rel === old || rel.startsWith(`${old}/`));
const withoutRenamedOld = (files) => files.filter((f) => !isRenamedOld(f));

/**
 * Remove what a rename left behind: each old file that is the harness's own content (byte-equal to the
 * source's copy at the new path with the installer's placeholder values filled in (`subs`), or to the base release's file when there is no new copy), never through
 * a link, then the old folders that are left empty. An edited file stays, with a note naming it; a manifest
 * is not consulted, so a backfilled one removes the same files. Prints `moved: <old> -> <new>` per file.
 * Returns the old files it removed.
 */
function removeRenamed(target, sourceDir = path.resolve(__dirname, '..', '..'), subs = [], renamed = RENAMED) {
  const removed = [];
  const linked = linkedDirs(target);
  const filesUnder = (abs, rel) => {
    const st = fs.lstatSync(abs);
    if (!st.isDirectory()) return [rel];
    return fs.readdirSync(abs).sort().flatMap((n) => filesUnder(path.join(abs, n), `${rel}/${n}`));
  };
  const isOurs = (abs, newPath, sha) => {
    try {
      if (fs.lstatSync(abs).isSymbolicLink()) return false;
      const content = fs.readFileSync(abs);
      if (sha) return crypto.createHash('sha256').update(content).digest('hex') === sha;
      // The installer fills placeholders into the copy it installs, so compare with the source as installed.
      const srcFile = path.join(sourceDir, ...newPath.split('/'));
      const expected = substituteText(srcFile, fs.readFileSync(srcFile, 'utf8'), subs);
      return content.equals(Buffer.from(expected, 'utf8'));
    } catch { return false; }
  };
  for (const [oldRel, newRel, sha] of renamed) {
    const oldAbs = path.join(target, ...oldRel.split('/'));
    let isDir;
    try { isDir = fs.lstatSync(oldAbs).isDirectory(); } catch { continue; }
    // A link serves the source or the person's own folder; never delete through it.
    if (isUnderLinked(oldRel, linked) || throughLink(target, oldAbs)) continue;
    for (const rel of filesUnder(oldAbs, oldRel)) {
      const abs = path.join(target, ...rel.split('/'));
      const newPath = `${newRel}${rel.slice(oldRel.length)}`;
      if (!isOurs(abs, newPath, sha)) {
        console.log(`    Renamed: left ${rel} in place, it is not the harness's own content (remove it yourself if you do not want it)`);
        continue;
      }
      fs.rmSync(abs, { force: true });
      removed.push(rel);
      console.log(`    moved: ${rel} → ${newPath}`);
    }
    if (isDir) pruneEmpty(oldAbs);
  }
  return removed;
}

// Remove a folder tree that holds no files, leaving it alone when anything is in it.
function pruneEmpty(dir) {
  for (const n of fs.readdirSync(dir)) {
    const sub = path.join(dir, n);
    if (fs.lstatSync(sub).isDirectory()) pruneEmpty(sub);
  }
  if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
}

// The dirs an install manages that a linked install (`npm run dogfood`, scripts/dogfood-links.js)
// may point back into the harness source.
const LINKABLE_DIRS = [
  'skills', 'agents', 'hooks', 'rules',
  'trackers/active', 'trackers/lib', 'code-platform/active', 'code-platform/lib',
];
const COPY_ROOTS = ['skills', 'agents', 'hooks', 'rules', 'trackers', 'code-platform'];

/**
 * The managed dirs of `target` reached through a symlink or junction, as relative paths. A linked dir
 * IS the source, so an update must never copy, substitute, prune or snapshot through it: copying a
 * source dir onto itself throws, and the substitution and orphan removal that follow would rewrite or
 * delete the harness's own source files. Resolved by realpath, so a linked parent counts too.
 */
function linkedDirs(target) {
  const linked = new Set();
  let realTarget;
  try { realTarget = fs.realpathSync(target); } catch { return linked; }
  for (const rel of LINKABLE_DIRS) {
    const parts = rel.split('/');
    let real;
    try { real = fs.realpathSync(path.join(target, ...parts)); } catch { continue; }
    if (real !== path.join(realTarget, ...parts)) linked.add(rel);
  }
  return linked;
}

function isUnderLinked(rel, linked) {
  for (const d of linked) if (rel === d || rel.startsWith(`${d}/`)) return true;
  return false;
}

// A link to a folder, or a dangling one with no file extension.
function isFolderLink(file) {
  if (!isLink(file)) return false;
  try { return fs.statSync(file).isDirectory(); } catch { return !path.extname(file); }
}

// The linked folders at any depth inside the roots that hold real copies, as relative paths. They are the
// person's own and are left as they are; the links of a dogfood install, in `linked`, are not among them.
function linkedInside(target, linked) {
  const below = (rel) => fs.readdirSync(path.join(target, ...rel.split('/')), { withFileTypes: true }).flatMap((e) => {
    const child = `${rel}/${e.name}`;
    if (linked.has(child)) return [];
    if (e.isDirectory()) return below(child);
    return isFolderLink(path.join(target, ...child.split('/'))) ? [child] : [];
  });
  return copiedRoots(target, linked).flatMap(below);
}

/**
 * The relative dirs of `target` that hold real copies: each copy root, or, when some of its children
 * are linked, only its children that are not. These are what an update may substitute in and snapshot.
 */
function copiedRoots(target, linked) {
  const roots = [];
  for (const top of COPY_ROOTS) {
    if (linked.has(top)) continue;
    const kids = LINKABLE_DIRS.filter((d) => d.startsWith(`${top}/`));
    if (kids.some((k) => linked.has(k))) roots.push(...kids.filter((k) => !linked.has(k)));
    else roots.push(top);
  }
  return roots.filter((rel) => fs.existsSync(path.join(target, ...rel.split('/'))));
}

/**
 * A project upgrade leaves a user-level (~/.claude) install alone, but its old /story and
 * /run-tasks would still be offered in every project. Say so, rather than reach outside the target.
 */
function warnRetiredElsewhere(target, home = os.homedir()) {
  const userDir = path.join(home, '.claude');
  let same = false;
  try { same = fs.realpathSync(userDir) === fs.realpathSync(target); } catch { /* no user install */ }
  if (same) return [];
  const left = RETIRED_SKILLS.filter((s) => fs.existsSync(path.join(userDir, 'skills', s)));
  if (left.length) {
    console.log(`  [NOTE]    your user-level install (~/.claude) still has ${left.map((s) => `/${s}`).join(' and ')}; update it too (install with --global) so they are removed there`);
  }
  return left;
}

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
        matchingNew.hooks = [...matchingNew.hooks, ...userGroup.hooks];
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

// Placeholder tokens that are intentional runtime sentinels (compared against as
// literals in code), not unfilled template values — excluded from the scan below.
// `YOUR_ADO_*` is the pattern the ADO and Azure Repos guards compare with.
const SENTINEL_PLACEHOLDERS = ['YOUR_TODOIST_PROJECT', 'YOUR_ADO_*'];

// Returns null if `rel` (relative to `target`) is a present, non-empty regular file;
// otherwise a short reason string ('missing', 'empty', 'not a file') for the caller to
// report. A dangling symlink reports as 'missing' — statSync throws following it.
function checkRequiredFile(target, rel) {
  let stat;
  try {
    stat = fs.statSync(path.join(target, rel));
  } catch {
    return 'missing';
  }
  if (!stat.isFile()) return 'not a file';
  if (stat.size === 0) return 'empty';
  return null;
}

// The .claude/package.json install writes ("type": "commonjs", copy.js ensureCommonJs) is not a leak; the
// harness's own dev manifest (name "claude-code-harness", with scripts) is.
function isCommonJsMarker(file) {
  try {
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
    return pkg.type === 'commonjs' && pkg.name !== 'claude-code-harness' && !pkg.devDependencies;
  } catch { return false; }
}

function verifyInstall(target, sedDirs, workflowPack = 'enterprise') {
  console.log('  Verifying installation...');
  let fail = 0;
  const required = [
    // The one build skill, in both packs (ADR-0001).
    'skills/implement/SKILL.md',
    ...(workflowPack === 'enterprise' ? ['skills/sprint-plan/SKILL.md'] : []),
    // Spawned by /implement, so required in BOTH packs.
    'agents/story-understand-agent.md',
    'agents/story-pr-agent.md',
    'agents/implement-planner-agent.md',
    // The Feature panel's fifth reviewer (F6 #58).
    'agents/loosened-reviewer-agent.md',
    // Proves each Feature criterion on the real system, in the scratch copy (F72 #80).
    'agents/prover.md',
    // The story agents and their test rules (F72 #76).
    'agents/story-builder.md',
    'agents/story-reviewer.md',
    'agents/suite-runner.md',
    // Runs every card move and deferral item on Haiku (F72 #75).
    'agents/tracker-helper.md',
    'skills/implement/reference/test-rules.md',
    // The reviewers and the diagnosis agent in SKILL.md's model table (F72 #81); none is enterprise-only.
    'agents/evaluator-agent.md',
    'agents/acceptance-test-agent.md',
    'agents/architect-reviewer-agent.md',
    'agents/security-reviewer-agent.md',
    'agents/debug-agent.md',
    // The closing check /implement runs when a run completes a coverage table.
    'skills/coverage-audit/SKILL.md',
    'agents/coverage-auditor-agent.md',
    'harness-roles.json',
    'hooks/safety-check.js',
    'rules/code-style.md',
    'rules/agent-handoff.md',
    'trackers/active/get-issue.sh',
    'trackers/lib/retry.sh',
    'code-platform/active/get-pr-review-threads.sh',
    'code-platform/lib/retry.sh',
  ];
  for (const rel of required) {
    const reason = checkRequiredFile(target, rel);
    if (reason) {
      console.log(`  [MISSING] ${rel} (${reason})`);
      fail++;
    }
  }

  // Roster drift check: parse harness-roles.json (if present and readable) and derive
  // the role-identity agent files it points at — a renamed/missing roles.*.agent is
  // roster drift, not just a missing hardcoded filename.
  const rosterReason = checkRequiredFile(target, 'harness-roles.json');
  if (!rosterReason) {
    const rosterPath = path.join(target, 'harness-roles.json');
    let roster = null;
    try {
      roster = JSON.parse(fs.readFileSync(rosterPath, 'utf8'));
    } catch (e) {
      console.log(`  [ROSTER] harness-roles.json is not valid JSON: ${e.message}`);
      fail++;
    }
    if (roster) {
      if (roster.schemaVersion !== 2) {
        console.log(`  [ROSTER] harness-roles.json schemaVersion ${roster.schemaVersion} is not supported (expected 2)`);
        fail++;
      }
      const pipeline = Array.isArray(roster.pipeline) ? roster.pipeline : [];
      const roles = roster.roles && typeof roster.roles === 'object' ? roster.roles : {};
      const roleAgentFiles = [];
      for (const roleKey of pipeline) {
        const role = roles[roleKey];
        if (!role || typeof role.agent !== 'string' || !role.agent) {
          console.log(`  [ROSTER] pipeline entry "${roleKey}" has no matching roles.${roleKey}.agent`);
          fail++;
          continue;
        }
        roleAgentFiles.push(`agents/${role.agent}.md`);
      }
      for (const rel of roleAgentFiles) {
        const reason = checkRequiredFile(target, rel);
        if (reason) {
          console.log(`  [MISSING] ${rel} (${reason}) — referenced by harness-roles.json roster`);
          fail++;
        }
      }
    }
  }

  const forbidden = ['package.json', 'node_modules', 'eslint.config.js', '__tests__', 'coverage'];
  for (const name of forbidden) {
    if (name === 'package.json' && isCommonJsMarker(path.join(target, name))) continue;
    if (fs.existsSync(path.join(target, name))) {
      console.log(`  [LEAKED]  ${name} — dev-only artefact found in install`);
      fail++;
    }
  }
  // A linked skills dir is the source, which holds every pack's skills by design: not a pack leak.
  if (workflowPack === 'solo' && !linkedDirs(target).has('skills')) {
    for (const skill of ENTERPRISE_ONLY_SKILLS) {
      if (fs.existsSync(path.join(target, 'skills', skill))) {
        console.log(`  [PACK]    skills/${skill} — enterprise-only skill in a solo install`);
        fail++;
      }
    }
  }
  for (const skill of RETIRED_SKILLS) {
    if (fs.existsSync(path.join(target, 'skills', skill))) {
      console.log(`  [RETIRED] skills/${skill} — retired; ${REPLACED_BY[skill]} replaces it`);
      fail++;
    }
  }
  if (fail === 0) console.log('  [OK] All critical files present, no dev artefacts leaked');

  console.log('  Scanning for unresolved placeholders...');
  let orphans = 0;
  const scanExt = /\.(md|sh|js|json|yaml|yml)$/i;
  for (const dir of sedDirs) {
    const files = walk(dir, { match: (full) => scanExt.test(full) });
    for (const file of files) {
      if (orphans >= 20) break;
      let text;
      try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        // Strip sentinel literals before testing — runtime code compares against
        // these on purpose, so they are not unfilled placeholders.
        let probe = lines[i];
        for (const sentinel of SENTINEL_PLACEHOLDERS) probe = probe.split(sentinel).join('');
        if (probe.includes('YOUR_')) {
          console.log(`  [PLACEHOLDER] ${file}:${i + 1}: ${lines[i].trim()}`);
          orphans++;
          if (orphans >= 20) break;
        }
      }
    }
  }
  if (orphans === 0) console.log('  [OK] All placeholders resolved');
  else {
    console.log('');
    console.log(`  [WARN] ${orphans} unresolved placeholder(s) found.`);
    console.log('  Fill them non-interactively by re-running with the matching CLI flags');
    console.log('  (e.g. --name, --project-name; run with --help for the full list),');
    console.log('  or edit the files manually. See CONFIGURE.md for the placeholder reference.');
  }
  console.log('');
  return fail;
}

const TEAM_FLAGS = {
  orgName: '--org', leadDev: '--lead-dev', infraPerson: '--infra-person', devopsPerson: '--devops-person',
  qaPerson: '--qa-person',
};

// The flags of the values this install uses and was not given.
function unfilledFlags({ workflowPack, tracker, codePlatform, answers = {} }) {
  const used = adoValuesUsed(tracker, codePlatform);
  const flags = {
    userName: '--name',
    projectName: '--project-name',
    ...(workflowPack === 'enterprise' ? TEAM_FLAGS : {}),
  };
  const filled = (key) => answers[key] && !answers[key].startsWith('YOUR_');
  return [
    ...ADO_VALUES.filter((v) => used.has(v.key) && !usableAdoValue(answers[v.key])).map((v) => v.flag),
    ...Object.entries(flags).filter(([key]) => !filled(key)).map(([, flag]) => flag),
  ];
}

// No recorded value or URL is printed: one could hold a token.
function reportUnfilled(manifest) {
  noteMissingAdoValues(manifest);
  const missing = unfilledFlags(manifest).filter((flag) => !flag.startsWith('--ado-'));
  if (!missing.length) return;

  console.log(`  Note: Some values were left at their defaults: ${missing.join(' ')}`);
  console.log('  Running the installer again to set them needs every flag you used this time as well.');
  console.log('  Or edit the files manually — see CONFIGURE.md.\n');
}

// Says which ADO values the installed scripts use and lack, with the one command that sets them.
function noteMissingAdoValues(manifest) {
  const missing = unfilledFlags(manifest).filter((flag) => flag.startsWith('--ado-'));
  if (!missing.length) return;
  const where = manifest.installMode === 'global' ? '--global' : '--project "<project folder>"';
  console.log(`  Note: the ADO scripts will say "not configured" until ${missing.join(' ')} are set. In the harness folder, run:`);
  console.log(`    node install/install.js --update ${where} ${missing.map((flag) => `${flag} "..."`).join(' ')}`);
}

// The text of a script, or null when the entry is not a readable regular file (a folder, a dangling link).
function readScript(file) {
  try { return fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf8') : null; } catch { return null; }
}

// The .sh scripts of an installed adapter folder.
function installedScripts(target, dir) {
  const abs = path.join(target, ...dir.split('/'));
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs).filter((f) => f.endsWith('.sh')).sort()
    .map((name) => ({ file: `${dir}/${name}`, text: readScript(path.join(abs, name)) }))
    .filter((script) => script.text !== null);
}

// The marks only one tracker's adapter scripts carry.
const TRACKER_MARKS = {
  ado: /\baz boards\b/,
  github: /\bcheck_auth_github\b|\bgh issue\b/,
  todoist: /\bcheck_auth_todoist\b|\btd task\b/,
  local: /\bcheck_auth_local\b|\bLOCAL_ISSUES_DIR\b/,
};

// The tracker of the adapter scripts in place, or null when they do not show exactly one.
function installedTracker(target) {
  // The PR scripts an old install has here belong to the code platform.
  const text = installedScripts(target, 'trackers/active').filter((s) => !/-pr-/.test(s.file)).map((s) => s.text).join('\n');
  const found = Object.keys(TRACKER_MARKS).filter((name) => TRACKER_MARKS[name].test(text));
  return found.length === 1 ? found[0] : null;
}

// The code platform of the PR scripts in place (an install from before code-platform/ had them in
// trackers/active/): null when there are scripts it cannot name.
function installedCodePlatform(target) {
  let scripts = installedScripts(target, 'code-platform/active');
  if (!scripts.length) scripts = installedScripts(target, 'trackers/active').filter((s) => /-pr-/.test(s.file));
  const text = scripts.map((s) => s.text).join('\n');
  if (/\baz (repos|devops)\b/.test(text)) return 'azure-repos';
  if (/\bgh (pr|api)\b/.test(text)) return 'github';
  return !scripts.length || text.includes('No code platform configured') ? 'none' : null;
}

// What --backfill could not name (null) is left as it is, never replaced by a guess.
function keepUnnamed(m, linked) {
  const adapters = [
    ['trackers/active', m.backfilled && m.tracker === null, 'tracker', 'Set it with --switch-tracker.'],
    ['code-platform/active', m.codePlatform === null, 'code platform', 'Set "codePlatform" in .harness-manifest.json to github, azure-repos or none.'],
  ];
  for (const [dir, unnamed, what, how] of adapters) {
    if (!unnamed) continue;
    linked.add(dir);
    console.log(`  [WARN] The ${what} of this install is not recorded, so ${dir}/ was left as it is. ${how}`);
  }
}

// What a script line NAME=... holds: the text of one quoted string, on its own or before a comment.
function typedValue(text, name) {
  const line = new RegExp(`^${name}=(.*?)\\r?$`, 'm').exec(text)?.[1];
  if (line === undefined) return null;
  const quoted = /^(?:"((?:\\.|[^"\\])*)"|'([^']*)')(?:[ \t]*|[ \t]+#.*)$/.exec(line);
  return quoted ? { value: quoted[1] ?? quoted[2] } : { problem: 'is not a quoted value on its own' };
}

// What the installed scripts hold for one ADO value: each usable value, and each reason a line cannot be
// kept, with the first script that has it. Empty values and the placeholder are not values.
function typedValues(scripts, name) {
  const usable = new Map();
  const refused = new Map();
  for (const { file, text } of scripts) {
    const typed = typedValue(text, name);
    if (!typed || typed.value === '' || typed.value === `YOUR_${name}`) continue;
    const problem = typed.problem || adoValueProblem(typed.value);
    const [seen, entry] = problem ? [refused, problem] : [usable, typed.value];
    if (!seen.has(entry)) seen.set(entry, file);
  }
  return { usable, refused };
}

// ADO values a person typed into the installed scripts, kept when the scripts are replaced. A value given
// by flag wins, then a usable recorded one; scripts that disagree are not guessed between. A typed value
// that is not kept, typed or recorded, is named with the reason. Returns the answers with the kept and given
// values.
function answersWithScriptValues(answers = {}, target, given = {}) {
  warnRefusedValues(answers);
  const scripts = [...installedScripts(target, 'code-platform/active'), ...installedScripts(target, 'trackers/active')];
  const found = {};
  for (const { key, flag, name } of ADO_VALUES) {
    const winner = given[key] || (usableAdoValue(answers[key]) ? answers[key] : null);
    const { usable, refused } = typedValues(scripts, name);
    const notKept = (file, why) => console.log(`  [WARN] The ${flag} value in ${file} was not kept: ${why}.`);
    for (const [problem, file] of refused) notKept(file, `it ${problem}`);
    if (winner) {
      for (const [value, file] of usable) if (value !== winner && value !== answers[key]) notKept(file, 'the recorded or given value wins');
    } else if (usable.size === 1) {
      [found[key]] = usable.keys();
    } else if (usable.size > 1) {
      const both = [...usable].map(([value, file]) => `"${value}" in ${file}`).join(', ');
      console.log(`  [WARN] The scripts disagree on ${flag}: ${both}. None was recorded: give ${flag}.`);
    }
  }
  return { ...answers, ...found, ...given };
}

// Says which recorded values are refused, so they are not written into the scripts.
function warnRefusedValues(answers = {}) {
  for (const { key, flag, name } of ADO_VALUES) {
    const problem = answers[key] && answers[key] !== `YOUR_${name}` && adoValueProblem(answers[key]);
    if (problem) console.log(`  [WARN] The recorded value of ${flag} ${problem}. It was left out of the scripts.`);
  }
}

function printDryRun(ctx, repoDir) {
  console.log('  ── DRY RUN (no files will be modified) ──\n');
  console.log(`  Mode:          ${ctx.mode}`);
  console.log(`  Target:        ${ctx.target}`);
  console.log(`  Workflow pack: ${ctx.workflowPack}`);
  console.log(`  Tracker:       ${ctx.tracker}`);
  console.log(`  User:          ${ctx.userName}`);
  console.log(`  Project name:  ${ctx.projectName}`);
  const used = adoValuesUsed(ctx.tracker, ctx.codePlatform);
  if (used.has('adoProject')) console.log(`  ADO project:   ${ctx.adoProject}`);
  if (used.has('adoRepo')) console.log(`  ADO repo:      ${ctx.adoRepo}`);
  if (used.has('adoOrgPath')) console.log(`  ADO org path:  ${ctx.adoOrgPath}`);
  if (ctx.mode === 'global') console.log(`  Work root:     ${ctx.workRoot}`);
  console.log('');
  const count = (p, m = () => true) => {
    if (!fs.existsSync(p)) return 0;
    return fs.readdirSync(p, { withFileTypes: true }).filter(m).length;
  };
  const skillCount   = count(path.join(repoDir, 'skills'),  (e) => e.isDirectory());
  const agentCount   = count(path.join(repoDir, 'agents'),  (e) => e.isFile() && e.name.endsWith('.md'));
  const hookCount    = count(path.join(repoDir, 'hooks'),   (e) => e.isFile());
  const ruleCount    = count(path.join(repoDir, 'rules'),   (e) => e.isFile() && e.name.endsWith('.md'));
  const trackerCount = count(path.join(repoDir, 'trackers', ctx.tracker), (e) => e.isFile() && e.name.endsWith('.sh'));
  console.log('  Would copy:');
  console.log(`    ${skillCount} skills → ${ctx.target}/skills/`);
  console.log(`    ${agentCount} agents → ${ctx.target}/agents/`);
  console.log(`    ${hookCount} hooks → ${ctx.target}/hooks/`);
  console.log(`    ${ruleCount} rules → ${ctx.target}/rules/`);
  console.log(`    ${trackerCount} tracker scripts (${ctx.tracker}) → ${ctx.target}/trackers/active/`);
  if (ctx.mode === 'project') console.log(`    task templates → ${ctx.projectDir}/tasks/`);
  if (ctx.mode === 'project') console.log(`    self-check list → ${ctx.projectDir}/docs/self-check.md (only when absent)`);
  console.log('');
  console.log(`  Would generate: ${ctx.target}/settings.json`);
  console.log('  Would replace placeholders: YOUR_NAME, YOUR_PROJECT_NAME, YOUR_ADO_*\n');
  console.log('  Run without --dry-run to install.');
}

function runCheck(target, opts = {}) {
  const manifestPath = path.join(target, '.harness-manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return { error: 'no-manifest', message: 'No .harness-manifest.json found. Run the installer first, or use --update to backfill.' };
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    return { error: 'invalid-manifest', message: `Cannot parse .harness-manifest.json: ${e.message}` };
  }

  // Migrate the legacy persistent-clone shape in memory. The change is persisted
  // on the next --update, not during a read-only check.
  const { manifest: m } = migrateUpdateConfig(manifest);
  const update = normalizeUpdateConfig(m.update);

  // Resolve the harness source: a caller-supplied --source dir (already materialized,
  // e.g. by the update-harness skill) is used as-is; otherwise fetch on demand.
  // Always cleaned up before returning.
  let src;
  if (opts.sourceDir) {
    if (!fs.existsSync(path.join(opts.sourceDir, 'VERSION'))) {
      return { error: 'invalid-source', message: `--source ${opts.sourceDir} is not a harness checkout (no VERSION file).` };
    }
    src = { dir: opts.sourceDir, cleanup: () => {}, ephemeral: false, channel: update.channel };
  } else {
    try {
      src = resolveSource(update);
    } catch (e) {
      return { error: 'fetch-failed', message: e.message, channel: update.channel };
    }
  }

  try {
    const currentVersion = m.harnessVersion;
    const latestVersion = fs.readFileSync(path.join(src.dir, 'VERSION'), 'utf8').trim();
    const updateAvailable = currentVersion !== latestVersion;

    let changelogExcerpt = '';
    const changelogPath = path.join(src.dir, 'CHANGELOG.md');
    if (fs.existsSync(changelogPath)) {
      const cl = fs.readFileSync(changelogPath, 'utf8');
      const unreleasedMatch = cl.match(/## \[Unreleased\]\s*\n([\s\S]*?)(?=\n## \[|$)/i);
      if (unreleasedMatch) changelogExcerpt = unreleasedMatch[1].trim().slice(0, 2000);
    }

    // A file reached through a link is the source itself: it cannot drift and is never an orphan.
    const linked = linkedDirs(target);
    const orphans = [];
    const sourceFiles = new Set();
    for (const dir of ['skills', 'agents', 'hooks', 'rules']) {
      const srcDir = path.join(src.dir, dir);
      if (!fs.existsSync(srcDir)) continue;
      const files = walk(srcDir, { match: () => true });
      for (const f of files) sourceFiles.add(`${dir}/${path.relative(srcDir, f).split(path.sep).join('/')}`);
    }
    // A backfilled list is what was found, not what the harness installed: nothing on it is an orphan.
    for (const installed of (m.backfilled ? [] : m.installedFiles || [])) {
      if (installed === 'settings.json') continue;
      if (installed === 'harness-roles.json') continue; // generated by the installer, not copied from a source dir
      if (installed.startsWith('trackers/')) continue;
      if (installed.startsWith('code-platform/')) continue;
      if (isUnderLinked(installed, linked) || throughLink(target, path.join(target, installed))) continue;
      if (!sourceFiles.has(installed)) orphans.push(installed);
    }

    const subs = subsFromManifest(m, target);
    const drifted = [];
    for (const rel of (m.installedFiles || [])) {
      if (rel === 'settings.json') continue;
      if (isUnderLinked(rel, linked) || throughLink(target, path.join(target, rel))) continue;
      const installedPath = path.join(target, rel);
      const sourcePath = path.join(src.dir, rel);
      if (!fs.existsSync(installedPath) || !fs.existsSync(sourcePath)) continue;
      const installedHash = crypto.createHash('sha256').update(fs.readFileSync(installedPath)).digest('hex');
      let sourceContent = fs.readFileSync(sourcePath);
      if (/\.(md|sh|js|json|yaml|yml)$/i.test(rel)) {
        let text = sourceContent.toString('utf8');
        for (const [key, value] of subs) text = text.split(key).join(value);
        sourceContent = Buffer.from(text, 'utf8');
      }
      const sourceHash = crypto.createHash('sha256').update(sourceContent).digest('hex');
      if (installedHash !== sourceHash) drifted.push(rel);
    }

    return {
      channel: src.channel, currentVersion, latestVersion, updateAvailable,
      changelogExcerpt, orphans, drifted, manifestPath,
    };
  } finally {
    src.cleanup();
  }
}

// D22-D24: Handle the first update crossing into the modes era.
// Mutates manifest in place with the new fields; caller writes it later.
function handleModeCrossing(manifest, target, nonInteractive) {
  const projectRoot = path.dirname(target);

  // D22: Record mode. Non-interactive defaults to "both" (existing tracker + mirror).
  if (nonInteractive) {
    manifest.trackerMirror = true;
    console.log('  Mode crossing: defaulting to "both" mode (tracker + local mirror).');
  } else {
    // In interactive mode we'd ask, but runUpdate is currently synchronous.
    // Default to "both" for the existing tracker (preserves old behavior where
    // todo.md was hand-written alongside an external tracker).
    manifest.trackerMirror = true;
    console.log('  Mode crossing: setting trackerMirror=true (existing tracker + local mirror).');
    console.log('  To change later, re-run the installer with --switch-tracker.');
  }

  // D23: Archive old hand-written todo.md before regeneration overwrites it.
  const todoPath = path.join(projectRoot, 'tasks', 'todo.md');
  const backupPath = path.join(projectRoot, 'tasks', 'todo-manual-backup.md');
  if (fs.existsSync(todoPath) && !fs.existsSync(backupPath)) {
    fs.renameSync(todoPath, backupPath);
    console.log('  Archived: tasks/todo.md → tasks/todo-manual-backup.md');
    console.log('  The next session will offer assisted item-by-item conversion.');
  }

  // D24: Detect committed task files and report (never mutate git index).
  const managedPatterns = [
    'tasks/issues/', 'tasks/todo.md', 'tasks/lessons.md', 'tasks/pr-queue.md',
    'tasks/flags-and-notes.md', 'tasks/people.md', 'tasks/admin.md',
    'tasks/tracker-config.md', 'tasks/stories/',
    'grill-summary.md', 'operator-state.md',
  ];
  try {
    const result = spawnSync('git', ['ls-files', '--', ...managedPatterns], {
      cwd: projectRoot, encoding: 'utf8', timeout: 5000,
    });
    if (result.status === 0 && result.stdout.trim()) {
      const tracked = result.stdout.trim().split('\n').filter(Boolean);
      if (tracked.length > 0) {
        console.log('');
        console.log('  ⚠ The following task files are tracked in git:');
        for (const f of tracked) console.log(`    ${f}`);
        console.log('');
        console.log('  To untrack (keeps local copies but removes from repo):');
        console.log(`    git rm --cached ${tracked.join(' ')}`);
        console.log('');
        console.log('  Warning: untracking removes these files from teammates\' clones on pull.');
      }
    }
  } catch { /* non-critical — skip if git not available */ }
}

function runUpdate(target, { cliArgs = [], sourceDir = null, channelOverride = null, givenAnswers = {} } = {}) {
  const manifestPath = path.join(target, '.harness-manifest.json');
  if (!fs.existsSync(manifestPath)) {
    console.error('  Error: No .harness-manifest.json found at ' + target);
    console.error('  Run the installer first, or use /update-harness to backfill.');
    process.exit(1);
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    console.error(`  Error: Cannot parse .harness-manifest.json: ${e.message}`);
    process.exit(1);
  }

  // Migrate the legacy persistent-clone shape; persisted when we write the manifest below.
  const migration = migrateUpdateConfig(manifest);
  const m = migration.manifest;
  if (migration.changed) {
    console.log('  Migrated update config → fetch-on-demand channel "latest" (no local clone needed).');
  }
  // A --pin / --latest / --local flag re-points the channel as part of this update.
  if (channelOverride) {
    m.update = channelOverride;
    console.log(`  Update channel set to "${channelOverride.channel}"${channelOverride.channel === 'pinned' ? ` (${channelOverride.pinnedVersion})` : ''}.`);
  }
  const update = normalizeUpdateConfig(m.update);

  // Resolve the harness source BEFORE any mutation, so a fetch failure aborts before
  // we touch the install. A caller-supplied --source dir is used as-is (no fetch,
  // no cleanup); otherwise fetch on demand and remove it in the finally.
  let src;
  if (sourceDir) {
    if (!fs.existsSync(path.join(sourceDir, 'VERSION'))) {
      console.error(`  Error: --source ${sourceDir} is not a harness checkout (no VERSION file).`);
      process.exit(1);
    }
    src = { dir: sourceDir, cleanup: () => {}, ephemeral: false, channel: update.channel };
  } else {
    try {
      src = resolveSource(update);
    } catch (e) {
      console.error('  Error: ' + e.message);
      process.exit(1);
    }
  }
  console.log(src.ephemeral
    ? `  Fetched harness source (channel: ${src.channel})`
    : `  Using local harness source: ${src.dir}`);

  try {
  // A linked install (`npm run dogfood`) is served straight from the source: nothing is copied,
  // substituted, pruned or snapshotted through a link. Decided before anything is touched.
  const linked = linkedDirs(target);
  for (const d of linked) {
    console.log(`    Linked:     ${d}/ → ${fs.realpathSync(path.join(target, ...d.split('/')))} (served from source, left as is)`);
  }
  const unlessLinked = (rel, copy) => (linked.has(rel) ? [] : copy());
  for (const d of linkedInside(target, linked)) console.log(`    linked folder, left alone: ${d}/`);
  keepUnnamed(m, linked);
  // Read before anything changes: the values typed into the adapter scripts. Values given now beat both.
  m.answers = answersWithScriptValues(m.answers, target, givenAnswers);

  const backupsDir = path.join(os.homedir(), '.claude', '.harness-backups');
  fs.mkdirSync(backupsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 15);
  const snapshotDir = path.join(backupsDir, stamp);
  fs.mkdirSync(snapshotDir, { recursive: true });
  for (const rel of copiedRoots(target, linked)) {
    const parts = rel.split('/');
    fs.cpSync(path.join(target, ...parts), path.join(snapshotDir, ...parts), { recursive: true });
  }
  const settingsFile = path.join(target, 'settings.json');
  if (fs.existsSync(settingsFile)) fs.copyFileSync(settingsFile, path.join(snapshotDir, 'settings.json'));
  fs.copyFileSync(manifestPath, path.join(snapshotDir, '.harness-manifest.json'));
  console.log(`  Snapshot saved to: ${snapshotDir}`);

  const allSnapshots = fs.readdirSync(backupsDir).sort();
  while (allSnapshots.length > 3) {
    const old = allSnapshots.shift();
    fs.rmSync(path.join(backupsDir, old), { recursive: true, force: true });
  }

  // No git pull here: a fetched shallow clone is already at the target ref, and the
  // local channel intentionally uses the working tree as-is (dogfood development).

  const installedFiles = [];
  const { workflowPack, tracker } = m;
  const codePlatform = m.codePlatform || 'none';
  for (const d of ['skills', 'agents', 'hooks', 'rules', 'trackers/active', 'code-platform/active']) {
    fs.mkdirSync(path.join(target, d), { recursive: true });
  }

  const skillSkip = workflowPack === 'solo' ? ENTERPRISE_ONLY_SKILLS : null;
  installedFiles.push(...unlessLinked('skills', () => copyDirsWithLog(path.join(src.dir, 'skills'), path.join(target, 'skills'), 'skills', skillSkip)));

  // Migrate: installs made before skills were pack-filtered carry enterprise-only
  // skill directories. Per-file orphan removal empties them but leaves the dir, so
  // prune the whole directory. Harness-managed path only; the snapshot backs it up.
  // Never through a link: that would delete the source's own skill.
  if (skillSkip && !linked.has('skills')) {
    for (const skill of skillSkip) {
      const skillDir = path.join(target, 'skills', skill);
      if (fs.existsSync(skillDir) && !isLink(skillDir)) {
        fs.rmSync(skillDir, { recursive: true, force: true });
        console.log(`    Migrated: removed skills/${skill} (enterprise-only)`);
      }
    }
  }
  removeRetired(target);
  ensureCommonJs(target);
  removeRenamed(target, src.dir, subsFromManifest(m, target));
  warnRetiredElsewhere(target);
  installedFiles.push(...unlessLinked('trackers/active', () => {
    const copied = copyGlob(path.join(src.dir, 'trackers', tracker || 'github'), path.join(target, 'trackers/active'), /\.sh$/, 'trackers/active');
    chmodExecutables(path.join(target, 'trackers/active'));
    return copied;
  }));

  const trackerLibSrc = path.join(src.dir, 'trackers/lib');
  if (fs.existsSync(trackerLibSrc) && !linked.has('trackers/lib')) {
    fs.mkdirSync(path.join(target, 'trackers/lib'), { recursive: true });
    installedFiles.push(...copyGlob(trackerLibSrc, path.join(target, 'trackers/lib'), /\.sh$/, 'trackers/lib'));
  }

  // Migrate: remove old PR scripts from trackers/active/ (now in code-platform/)
  // With an unknown code platform they have not moved anywhere, so they stay.
  const oldPrScripts = linked.has('trackers/active') || m.codePlatform === null
    ? []
    : ['get-pr-review-threads.sh', 'reply-pr-thread.sh', 'resolve-pr-thread.sh'];
  for (const script of oldPrScripts) {
    const oldPath = path.join(target, 'trackers/active', script);
    if (fs.existsSync(oldPath)) {
      fs.rmSync(oldPath, { force: true });
      console.log(`    Migrated: removed trackers/active/${script} (now in code-platform/)`);
    }
  }

  // Copy code-platform adapter
  const codePlatformSrcDir = path.join(src.dir, 'code-platform', codePlatform);
  if (fs.existsSync(codePlatformSrcDir) && !linked.has('code-platform/active')) {
    installedFiles.push(...copyGlob(codePlatformSrcDir, path.join(target, 'code-platform/active'), /\.sh$/, 'code-platform/active'));
    chmodExecutables(path.join(target, 'code-platform/active'));
  }

  const codePlatformLibSrc = path.join(src.dir, 'code-platform/lib');
  if (fs.existsSync(codePlatformLibSrc) && !linked.has('code-platform/lib')) {
    fs.mkdirSync(path.join(target, 'code-platform/lib'), { recursive: true });
    installedFiles.push(...copyGlob(codePlatformLibSrc, path.join(target, 'code-platform/lib'), /\.sh$/, 'code-platform/lib'));
  }

  const agentSkip = workflowPack === 'solo' ? ENTERPRISE_ONLY_AGENTS : null;
  installedFiles.push(...unlessLinked('agents', () => copyFilesWithLog(path.join(src.dir, 'agents'), path.join(target, 'agents'), /\.md$/, 'agents', false, agentSkip)));

  const rosterSrc = path.join(src.dir, `templates/harness-roles.${workflowPack}.json`);
  if (fs.existsSync(rosterSrc)) {
    fs.copyFileSync(rosterSrc, path.join(target, 'harness-roles.json'));
    installedFiles.push('harness-roles.json');
    console.log('    Updated:   harness-roles.json');
  }

  installedFiles.push(...unlessLinked('hooks', () => {
    const copied = copyFilesWithLog(path.join(src.dir, 'hooks'), path.join(target, 'hooks'), null, 'hooks', true);
    const hooksLibSrc = path.join(src.dir, 'hooks/lib');
    if (fs.existsSync(hooksLibSrc) && !isFolderLink(path.join(target, 'hooks/lib'))) {
      fs.mkdirSync(path.join(target, 'hooks/lib'), { recursive: true });
      copied.push(...copyGlob(hooksLibSrc, path.join(target, 'hooks/lib'), /\.js$/, 'hooks/lib'));
    }
    return copied;
  }));

  installedFiles.push(...unlessLinked('rules', () => copyFilesWithLog(path.join(src.dir, 'rules'), path.join(target, 'rules'), /\.md$/, 'rules')));

  const mode = m.installMode || 'project';
  if (mode === 'project') seedSelfCheck(path.dirname(target), src.dir);
  const substitutions = subsFromManifest(m, target);
  // Real copies only: substituting through a link would write the person's values into the source.
  const sedDirs = copiedRoots(target, linked).map((rel) => path.join(target, ...rel.split('/')));
  for (const dir of sedDirs) substituteInTree(dir, substitutions);

  // A backfilled list is what was found, the person's own files included: never a reason to delete one.
  const oldFiles = new Set(m.backfilled ? [] : m.installedFiles || []);
  const newFiles = new Set(installedFiles);
  let orphansRemoved = 0;
  for (const old of oldFiles) {
    if (old === 'settings.json') continue;
    if (newFiles.has(old)) continue;
    const fullPath = path.join(target, old);
    // A link serves the source or the person's own folder; never delete through it.
    if (isUnderLinked(old, linked) || throughLink(target, fullPath)) continue;
    if (fs.existsSync(fullPath)) {
      fs.rmSync(fullPath, { force: true });
      console.log(`    Removed orphan: ${old}`);
      orphansRemoved++;
    }
  }
  if (orphansRemoved > 0) console.log(`  Removed ${orphansRemoved} orphaned file(s)`);

  const hooksUnix = mode === 'global'
    ? `${os.homedir().replace(/\\/g, '/')}/.claude/hooks`
    : toUnixPath(path.join(target, 'hooks'));
  const sessionStartMsg = workflowPack === 'solo'
    ? 'SESSION START: Before doing anything else — read tasks/notes.md and tasks/todo.md'
    : 'SESSION START: Before doing anything else — read tasks/lessons.md, todo.md, pr-queue.md, and flags-and-notes.md';
  const newHarnessSettings = buildSettings({
    hooksUnix, workflowPack: workflowPack || 'solo', sessionStartMsg,
    workRoot: m.answers?.workRoot || '', isGlobal: mode === 'global',
  });

  if (fs.existsSync(settingsFile)) {
    fs.copyFileSync(settingsFile, `${settingsFile}.bak`);
    let existingSettings;
    try { existingSettings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch { existingSettings = {}; }
    const reconciled = reconcileSettings(existingSettings, newHarnessSettings);
    fs.writeFileSync(settingsFile, JSON.stringify(reconciled, null, 2) + '\n', 'utf8');
    console.log('  Settings reconciled (backup: settings.json.bak)');
  } else {
    fs.writeFileSync(settingsFile, JSON.stringify(newHarnessSettings, null, 2) + '\n', 'utf8');
    console.log('  Generated settings.json');
  }
  installedFiles.push('settings.json');

  const verifyFailures = verifyInstall(target, sedDirs, workflowPack);

  // ── Mode crossing (D22-D24): first update into the modes era ──────────────
  // Last, after every copy has succeeded: it moves tasks/todo.md, so an update that fails part-way
  // must not have archived the person's board already.
  const nonInteractive = cliArgs.includes('--yes') || cliArgs.includes('-y');
  if (!('trackerMirror' in m)) {
    handleModeCrossing(m, target, nonInteractive);
  }

    const newVersion = fs.readFileSync(path.join(src.dir, 'VERSION'), 'utf8').trim();
    // This update's list is real, so the manifest stops being a backfilled one. With no tracker recorded it
    // stays marked, so a later update still leaves the adapter scripts alone.
    const { backfilled, ...installed } = m;
    const updatedManifest = {
      ...(m.tracker === null ? m : installed),
      harnessVersion: newVersion,
      installedFiles: withoutRenamedOld(installedFiles).sort(),
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(manifestPath, JSON.stringify(updatedManifest, null, 2) + '\n', 'utf8');

    if (verifyFailures > 0) {
      console.log('');
      console.log('  ══════════════════════════════════════════════════════════════');
      console.log(`  ⚠ install verification FAILED — ${verifyFailures} problem(s) above`);
      console.log('  ══════════════════════════════════════════════════════════════');
    }

    console.log(`\n  Updated: ${m.harnessVersion} → ${newVersion}`);
    console.log(`  Restore: cp -r "${snapshotDir}/"* "${target}/"`);
    noteMissingAdoValues(updatedManifest);

    if (!updatedManifest.tracker) {
      console.log('');
      console.log('  ⚠ Tracker not configured for this project.');
      console.log('  Set it with: node install/install.js --switch-tracker <github|todoist|ado> --project ' + path.dirname(target));
    }
  } finally {
    src.cleanup();
  }
}

// Replaces trackers/active/ (and refreshes trackers/lib/) with the adapter from the harness source.
function copyTrackerAdapter(target, tracker, m) {
  // A linked trackers/active is the source: removing and writing its files would change the source.
  const linked = linkedDirs(target);
  const activeDir = path.join(target, 'trackers', 'active');
  if (linked.has('trackers/active')) {
    console.error(`  Error: ${activeDir} is a link into the harness source, so it was left as it is. Remove the link (the link only, not what it points to), then switch again.`);
    process.exit(1);
  }

  // Adapter scripts come from the harness source, fetched on demand.
  const src = resolveSource(normalizeUpdateConfig(m.update));
  try {
    const trackerSrcDir = path.join(src.dir, 'trackers', tracker);
    if (!fs.existsSync(trackerSrcDir)) {
      console.error(`  Error: Tracker adapter source not found at ${trackerSrcDir}`);
      process.exit(1);
    }

    fs.mkdirSync(activeDir, { recursive: true });
    for (const f of fs.readdirSync(activeDir)) {
      const file = path.join(activeDir, f);
      if (f.endsWith('.sh') && !fs.lstatSync(file).isDirectory()) fs.unlinkSync(file);
    }

    copyGlob(trackerSrcDir, activeDir, /\.sh$/, 'trackers/active');
    chmodExecutables(activeDir);
    console.log(`  Copied ${tracker} adapter scripts to trackers/active/`);
    // The new scripts get the recorded values. The PR scripts stay, so only their placeholders are filled.
    const prDir = path.join(target, 'code-platform', 'active');
    const filled = m.codePlatform !== null && !linked.has('code-platform/active') && fs.existsSync(prDir);
    for (const dir of filled ? [activeDir, prDir] : [activeDir]) substituteInTree(dir, subsFromManifest(m, target));

    const libSrc = path.join(src.dir, 'trackers', 'lib');
    if (fs.existsSync(libSrc) && !linked.has('trackers/lib')) {
      const libDest = path.join(target, 'trackers', 'lib');
      fs.mkdirSync(libDest, { recursive: true });
      copyGlob(libSrc, libDest, /\.sh$/);
    }
  } finally {
    src.cleanup();
  }
}

function runSwitchTracker(target, tracker, { adoValues = {} } = {}) {
  const VALID_TRACKERS = new Set(['github', 'todoist', 'ado', 'local', 'none']);
  if (!VALID_TRACKERS.has(tracker)) {
    console.error(`  Error: Invalid tracker "${tracker}". Choose: github, todoist, ado, local, none`);
    process.exit(1);
  }

  const manifestPath = path.join(target, '.harness-manifest.json');
  if (!fs.existsSync(manifestPath)) {
    console.error('  Error: No .harness-manifest.json found. Run the installer first.');
    process.exit(1);
  }

  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch (e) {
    console.error(`  Error: Cannot parse manifest: ${e.message}`);
    process.exit(1);
  }

  // Migrate legacy shape so the tracker switch also persists the fetch-on-demand config.
  const { manifest: m } = migrateUpdateConfig(manifest);
  const oldTracker = m.tracker || '(none)';

  // Before the old scripts go: the values typed into them.
  m.answers = answersWithScriptValues(m.answers, target, adoValues);
  if (tracker !== 'none') copyTrackerAdapter(target, tracker, m);

  m.tracker = tracker === 'none' ? null : tracker;
  // Switching to local clears mirror; switching to external preserves it
  if (tracker === 'local') m.trackerMirror = false;
  m.updatedAt = new Date().toISOString();
  fs.writeFileSync(manifestPath, JSON.stringify(m, null, 2) + '\n', 'utf8');

  console.log(`  Tracker switched: ${oldTracker} → ${tracker}`);
  noteMissingAdoValues(m);

  // D25: mode-switch reuses archive flow — archive old todo.md for assisted conversion
  const projectRoot = path.dirname(target);
  const todoPath = path.join(projectRoot, 'tasks', 'todo.md');
  const backupPath = path.join(projectRoot, 'tasks', 'todo-manual-backup.md');
  if (fs.existsSync(todoPath) && !fs.existsSync(backupPath)) {
    fs.renameSync(todoPath, backupPath);
    console.log('  Archived: tasks/todo.md → tasks/todo-manual-backup.md');
    console.log('  Use /sync-tracker --import-backup to convert items to the new tracker.');
  }

  // Create tasks/issues/ for local mode
  if (tracker === 'local') {
    const issuesDir = path.join(projectRoot, 'tasks', 'issues');
    fs.mkdirSync(issuesDir, { recursive: true });
    console.log('  Created: tasks/issues/');
  }

  const trackerConfigPath = path.join(projectRoot, 'tasks', 'tracker-config.md');
  if (fs.existsSync(trackerConfigPath)) {
    try {
      let content = fs.readFileSync(trackerConfigPath, 'utf8');
      const label = tracker === 'todoist' ? 'Todoist' : tracker === 'ado' ? 'ADO' : tracker === 'local' ? 'Local' : 'GitHub';
      content = content.replace(/\*\*Type:\*\*\s*\[?[^\]\n]*/i, `**Type:** ${label}`);
      fs.writeFileSync(trackerConfigPath, content, 'utf8');
      console.log('  Updated tasks/tracker-config.md');
    } catch { /* non-critical */ }
  }
}

function backfillManifest(target, opts = {}) {
  const agentsDir = path.join(target, 'agents');
  let workflowPack = 'solo';
  if (fs.existsSync(agentsDir)) {
    const agents = fs.readdirSync(agentsDir);
    // story-plan-agent is retired, but an old enterprise install still carries it.
    if (agents.some(a => ENTERPRISE_ONLY_AGENTS.has(a) || ENTERPRISE_MARKER_AGENTS.has(a))) workflowPack = 'enterprise';
  }

  const tracker = installedTracker(target);

  const installedFiles = [];
  for (const dir of ['skills', 'agents', 'hooks', 'rules', 'trackers']) {
    const fullDir = path.join(target, dir);
    if (!fs.existsSync(fullDir)) continue;
    const files = walk(fullDir, { match: () => true });
    for (const f of files) installedFiles.push(`${dir}/${path.relative(fullDir, f).split(path.sep).join('/')}`);
  }
  if (fs.existsSync(path.join(target, 'settings.json'))) installedFiles.push('settings.json');

  const harnessVersion = opts.harnessVersion || 'unknown';
  const prdMode = opts.prdMode || 'file';

  const now = new Date().toISOString();
  const codePlatform = installedCodePlatform(target);
  const manifest = buildManifest({
    harnessVersion,
    installMode: opts.installMode || (target === path.join(os.homedir(), '.claude') ? 'global' : 'project'),
    workflowPack,
    tracker,
    prdMode,
    answers: {
      userName: 'YOUR_NAME',
      projectName: 'YOUR_PROJECT_NAME',
      ...(opts.answers || {}),
    },
    update: opts.update || { repoUrl: DEFAULT_REPO_URL, channel: 'latest', pinnedVersion: null, localPath: null },
    installedFiles: installedFiles.sort(),
    now,
  });
  manifest.backfilled = true; // it lists what was found, not what the harness installed
  // null stays null: buildManifest would turn an unknown code platform into 'none'.
  manifest.codePlatform = codePlatform;
  manifest.tracker = tracker;

  const manifestPath = path.join(target, '.harness-manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  return { manifest, manifestPath, detected: { workflowPack, tracker, codePlatform } };
}

module.exports = {
  isHarnessHook, reconcileSettings, verifyInstall, reportUnfilled, printDryRun,
  runCheck, runUpdate, runSwitchTracker, backfillManifest,
  HARNESS_HOOK_SCRIPTS, ENTERPRISE_ONLY_AGENTS, ENTERPRISE_ONLY_SKILLS,
  RETIRED_SKILLS, RETIRED_AGENTS, RETIRED_HOOKS, removeRetired, removeRenamed, RENAMED, withoutRenamedOld, warnRetiredElsewhere, HARNESS_TEXT,
  linkedDirs, linkedInside, copiedRoots, LINKABLE_DIRS,
};
