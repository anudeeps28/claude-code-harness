'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { walk } = require('../../hooks/lib/walk.js');
const { listFiles, ensureCommonJs, seedSelfCheck } = require('./copy.js');
const {
  substituteText, buildManifest, subsFromManifest, entryAt, isFile, throughLink,
} = require('./substitution.js');
const {
  DEFAULT_REPO_URL, normalizeUpdateConfig, resolveSource, checkSource, leadsOutside, migrateUpdateConfig,
} = require('./source.js');
const { readUpdateLogin, shown } = require('./repo-url.js');
const {
  HARNESS_HOOK_SCRIPTS, isHarnessHook, reconcileSettings, sessionStartText, settingsText, updateSettings,
} = require('./settings.js');
const { fail, manifestProblem, unclearLogin, readManifestOrExit, writeManifest } = require('./manifest.js');
const { runSwitchTracker } = require('./switch.js');
const { reportUnfilled, noteMissingAdoValues, printDryRun } = require('./notices.js');
const { installedTracker, installedCodePlatform, leftUnnamed, answersWithScriptValues } = require('./adapters.js');
const {
  LINKABLE_DIRS, linkedDirs, isUnderLinked, isFolderLink, linkedInside, copiedRoots, blockedForUpdate,
} = require('./links.js');
const {
  ENTERPRISE_ONLY_AGENTS, ENTERPRISE_ONLY_SKILLS, ROSTER, harnessFiles, filesBelow, sameFile, placeFiles, placeRoster,
  filledContent,
} = require('./payload.js');
const { fingerprint, listedFiles, isManaged, readRecord, recordIn, withFiles } = require('./record.js');
const { misplaced } = require('./preflight.js');
const { archiveTodo } = require('./tasks.js');
const { takeSnapshot, restoreCommand } = require('./snapshots.js');
const { createKeeper } = require('./keeper.js');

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

// The harness's own files among those of a retired item: the ones the install recorded, and the item's main
// file when it carries the harness's own text. In an install whose record says nothing, that text speaks for
// the whole item.
function harnessOwn(target, rel, files, record) {
  const main = files.length === 1 && files[0] === rel ? rel : `${rel}/SKILL.md`;
  let worded = false;
  try { worded = Boolean(HARNESS_TEXT[rel]?.test(fs.readFileSync(path.join(target, ...main.split('/')), 'utf8'))); } catch { /* no main file */ }
  return files.filter((f) => record.lists(f) || (worded && (f === main || record.doubtful)));
}

/**
 * Remove retired skills, agents and hooks from an install, only what is the harness's own: the previous
 * install recorded it, or it carries the harness's own text. A file of the person's own is left, with a
 * note naming it, and an edited one is copied to the safe place first (keeper.js). Never through a link.
 * Returns the names it removed.
 */
function removeRetired(target, keeper = createKeeper({ target, record: recordIn(target) })) {
  const removed = [];
  const drop = (rel, label) => {
    const abs = path.join(target, ...rel.split('/'));
    const stat = entryAt(abs);
    if (!stat || throughLink(target, abs) || isFolderLink(abs)) return;
    const files = stat.isDirectory() ? filesBelow(abs).map((f) => `${rel}/${f}`) : [rel];
    const ours = harnessOwn(target, rel, files, keeper.record);
    const theirs = files.filter((f) => !ours.includes(f));
    for (const file of ours) keeper.remove(file);
    if (ours.length) removed.push(label);
    if (theirs.length) {
      const what = ours.length ? theirs.join(', ') : rel;
      console.log(`    Retired: left ${what} in place, it is not this harness's own (remove it yourself if you do not want it)`);
    }
  };
  for (const skill of RETIRED_SKILLS) drop(`skills/${skill}`, `/${skill}`);
  for (const agent of RETIRED_AGENTS) drop(`agents/${agent}`, agent.replace(/\.md$/, ''));
  for (const hook of RETIRED_HOOKS) drop(`hooks/${hook}`, hook);
  if (removed.length) {
    const replaced = RETIRED_SKILLS.filter((s) => removed.includes(`/${s}`)).map((s) => `/${s} → ${REPLACED_BY[s]}`);
    console.log(`    Retired: ${keeper.dryRun ? 'would remove' : 'removed'} ${removed.join(', ')}${replaced.length ? ` (${replaced.join(', ')})` : ''}`);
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

// What earlier releases (v3.0 on) shipped at a renamed path, where that was not what is there now, as sha256: these
// are the harness's own files too.
const RETIRED_CONTENT = [
  ['skills/plan-features/references/story-template.md', ['672793c0a406990013027ac6c9dc8d2eddba47b1b16dd504b9d84f8cfbdf8cff']],
  ['skills/ralph-prd/ralph.sh', ['27441318e98dfb0e6333f9025af5f6724409f579ea8fcb84c27a9903526dfe69']],
  ['skills/ralph-prd/ralph.ps1', ['2e7472c632b0161bcb094b987b0846c1c7d732dc7172ec08aa0817232daa02ec']],
  ['hooks/SECURITY.md', [
    'ede230b1638183807138b40dbc8893cf0f1e819d1284f14f7071f153260f468a', '908c69d16d0e5ebfb48ef976432c8cd6dd9eaa84d146cfe10567e45a820e1e3a',
    '7a085838aa6711cfe7c6a3c834775f07983757ab9a3d3874c0e16a7186af8ee7', '549ac97b1d16a66a4e241c3f73d6a342c3b9db48203723ff83d5cbcc0c52d34a',
  ]],
];

// A recorded old path is not the harness's own once it has been renamed: it is never written into a manifest.
const isRenamedOld = (rel) => RENAMED.some(([old]) => rel === old || rel.startsWith(`${old}/`));
const withoutRenamedOld = (files) => files.filter((f) => !isRenamedOld(f));

/**
 * Remove what a rename left behind: each old file that is the harness's own content (byte-equal to the
 * source's copy at the new path with the installer's placeholder values filled in (`subs`), to the base release's file
 * when there is no new copy, or to what an earlier release shipped (`shipped`)), never through a link, then the old folders that are left empty. An edited file stays, with a note naming it; a manifest
 * is not consulted, so a backfilled one removes the same files. Prints `moved: <old> -> <new>` per file.
 * Returns the old files it removed.
 */
function removeRenamed(target, sourceDir = path.resolve(__dirname, '..', '..'), subs = [], renamed = RENAMED, { dryRun = false, shipped = RETIRED_CONTENT } = {}) {
  const removed = [];
  const linked = linkedDirs(target);
  const filesUnder = (abs, rel) => {
    const st = fs.lstatSync(abs);
    if (!st.isDirectory()) return [rel];
    return fs.readdirSync(abs).sort().flatMap((n) => filesUnder(path.join(abs, n), `${rel}/${n}`));
  };
  const isOurs = (abs, rel, newPath, sha) => {
    try {
      if (fs.lstatSync(abs).isSymbolicLink()) return false;
      const content = fs.readFileSync(abs);
      if (shipped.some(([old, prints]) => old === rel && prints.includes(fingerprint(content)))) return true;
      if (sha) return fingerprint(content) === sha;
      // The installer fills placeholders into the copy it installs, so compare with the source as installed.
      const srcFile = path.join(sourceDir, ...newPath.split('/'));
      const expected = substituteText(srcFile, fs.readFileSync(srcFile, 'utf8'), subs);
      return fingerprint(content) === fingerprint(expected);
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
      if (!isOurs(abs, rel, newPath, sha)) {
        console.log(`    Renamed: left ${rel} in place, it is not the harness's own content (remove it yourself if you do not want it)`);
        continue;
      }
      if (!dryRun) fs.rmSync(abs, { force: true });
      removed.push(rel);
      console.log(`    ${dryRun ? 'would move' : 'moved'}: ${rel} → ${newPath}`);
    }
    if (isDir && !dryRun) pruneEmpty(oldAbs);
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

// `installed` is the files the harness installed, when the caller knows them: a skill or a placeholder word that
// is the person's own is then no problem.
function verifyInstall(target, sedDirs, workflowPack = 'enterprise', installed = null) {
  console.log('  Verifying installation...');
  let fail = 0;
  const isHarnessSkill = (skill) => fs.existsSync(path.join(target, 'skills', skill))
    && (!installed || [...installed].some((f) => f.startsWith(`skills/${skill}/`)));
  const isInstalled = (file) => !installed || installed.has(path.relative(target, file).split(path.sep).join('/'));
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
      if (isHarnessSkill(skill)) {
        console.log(`  [PACK]    skills/${skill} — enterprise-only skill in a solo install`);
        fail++;
      }
    }
  }
  for (const skill of RETIRED_SKILLS) {
    if (isHarnessSkill(skill)) {
      console.log(`  [RETIRED] skills/${skill} — retired; ${REPLACED_BY[skill]} replaces it`);
      fail++;
    }
  }
  if (fail === 0) console.log('  [OK] All critical files present, no dev artefacts leaked');

  console.log('  Scanning for unresolved placeholders...');
  let orphans = 0;
  const scanExt = /\.(md|sh|js|json|yaml|yml)$/i;
  for (const dir of sedDirs) {
    const files = walk(dir, { match: (full) => scanExt.test(full) && isInstalled(full) });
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

  const problem = manifestProblem(manifest);
  if (problem) return { error: 'invalid-manifest', message: problem };

  // Migrate the legacy persistent-clone shape in memory. The change is persisted
  // on the next --update, not during a read-only check.
  const { manifest: m } = migrateUpdateConfig(manifest);
  if (readUpdateLogin(m.update).unclear) return { error: 'unclear-repo-url', message: unclearLogin(target) };
  const update = normalizeUpdateConfig(m.update);

  // Resolve the harness source: a caller-supplied --source dir (already materialized,
  // e.g. by the update-harness skill) is used as-is; otherwise fetch on demand.
  // Always cleaned up before returning.
  let src;
  try { src = openSource(update, opts.sourceDir); } catch (e) {
    return { error: opts.sourceDir ? 'invalid-source' : 'fetch-failed', message: e.message, ...(opts.sourceDir ? {} : { channel: update.channel }) };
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
    const sourceFiles = new Set(listFiles(src.dir, ['skills', 'agents', 'hooks', 'rules']));
    // A backfilled list is what was found, not what the harness installed: nothing on it is an orphan.
    const record = readRecord(m);
    for (const installed of record.files) {
      if (installed === 'settings.json') continue;
      if (installed.startsWith('harness-roles.')) continue; // generated by the installer, not copied from a source dir
      if (installed.startsWith('trackers/')) continue;
      if (installed.startsWith('code-platform/')) continue;
      if (isUnderLinked(installed, linked) || throughLink(target, path.join(target, installed))) continue;
      if (!isManaged(installed) || !isFile(path.join(target, installed))) continue;
      if (!sourceFiles.has(installed) && !maybeTheirs(installed, record, [...sourceFiles])) orphans.push(installed);
    }

    const subs = subsFromManifest(m, target);
    const drifted = [];
    for (const rel of listedFiles(m)) {
      if (!isManaged(rel)) continue;
      if (isUnderLinked(rel, linked) || throughLink(target, path.join(target, rel))) continue;
      const installedPath = path.join(target, rel);
      const sourcePath = path.join(src.dir, rel);
      if (!isFile(installedPath) || !isFile(sourcePath) || leadsOutside(src.dir, rel)) continue;
      if (fingerprint(fs.readFileSync(installedPath)) !== fingerprint(filledContent(sourcePath, subs))) drifted.push(rel);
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
// Returns the manifest with the new fields; the caller writes it later.
function handleModeCrossing(manifest, target, nonInteractive) {
  const projectRoot = path.dirname(target);

  // D22: Record mode. Non-interactive defaults to "both" (existing tracker + mirror).
  if (nonInteractive) {
    console.log('  Mode crossing: defaulting to "both" mode (tracker + local mirror).');
  } else {
    // In interactive mode we'd ask, but runUpdate is currently synchronous.
    // Default to "both" for the existing tracker (preserves old behavior where
    // todo.md was hand-written alongside an external tracker).
    console.log('  Mode crossing: setting trackerMirror=true (existing tracker + local mirror).');
    console.log('  To change later, re-run the installer with --switch-tracker.');
  }

  // D23: Archive old hand-written todo.md before regeneration overwrites it.
  if (archiveTodo(projectRoot, false)) console.log('  The next session will offer assisted item-by-item conversion.');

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
  return { ...manifest, trackerMirror: true };
}

// The harness source to update from: a --source folder as it is, else fetched. A failure throws.
function openSource(update, sourceDir) {
  if (!sourceDir) return resolveSource(update);
  if (!fs.existsSync(path.join(sourceDir, 'VERSION'))) throw new Error(`--source ${shown(sourceDir)} is not a harness checkout (no VERSION file).`);
  checkSource(sourceDir);
  return { dir: sourceDir, cleanup: () => {}, ephemeral: false, channel: update.channel };
}

/**
 * Puts the harness's files in place, for an install, an update and the dry run of either: writes them with their
 * placeholders filled in, and removes what was retired or renamed. Returns the paths of the files it installed and
 * `prints`, their fingerprints.
 */
function placeHarness({ target, sourceDir, choices, subs, keeper, blocked }) {
  const { files, skipped } = harnessFiles({ sourceDir, ...choices });
  const placed = placeFiles({ target, files, skipped, subs, keeper, blocked });
  const roster = placeRoster({ target, sourceDir, workflowPack: choices.workflowPack, keeper });
  removeRetired(target, keeper);
  removeRenamed(target, sourceDir, subs, RENAMED, { dryRun: keeper.dryRun });
  const prints = new Map([...keeper.written, ...(roster.kept ? [[ROSTER, roster.kept]] : [])]);
  return { installed: withoutRenamedOld([...placed, ...roster.files]), prints };
}

// The recorded files this version no longer installs and that are still there.
function orphansOf(target, record, installed, blocked) {
  const current = new Set(installed);
  const byLower = new Map(installed.map((f) => [f.toLowerCase(), f]));
  const at = (rel) => path.join(target, ...rel.split('/'));
  // On a disk that ignores case, a file whose name changed only in case is the one just written.
  const justWritten = (rel) => byLower.has(rel.toLowerCase()) && sameFile(at(rel), at(byLower.get(rel.toLowerCase())));
  return [...record.files].filter((rel) => isManaged(rel) && !current.has(rel) && !isRenamedOld(rel)
    && !blocked(rel) && entryAt(at(rel)) && !justWritten(rel));
}

// An older installer listed every file it found in a skill's folder, the person's own included. Without a
// fingerprint nobody can tell them from the harness's, so inside a skill that is still installed they stay.
const maybeTheirs = (rel, record, installed) => {
  const skill = /^skills\/[^/]+\//.exec(rel)?.[0];
  return Boolean(skill) && !record.prints.has(rel) && installed.some((f) => f.startsWith(skill));
};

function removeOrphans({ target, keeper, installed, blocked }) {
  let count = 0;
  for (const rel of orphansOf(target, keeper.record, installed, blocked)) {
    if (maybeTheirs(rel, keeper.record, installed)) { keeper.leaveInPlace(); continue; }
    if (!keeper.remove(rel)) continue;
    console.log(`    ${keeper.dryRun ? 'Would remove' : 'Removed'} orphan: ${rel}`);
    count++;
  }
  if (count > 0) console.log(`  ${keeper.dryRun ? 'Would remove' : 'Removed'} ${count} orphaned file(s)`);
}

// What an update works from: who wrote what, which folders it leaves alone, and the values to fill in.
function updateContext(target, m, raw, { givenAnswers, sourceDir, dryRun }) {
  const links = linkedDirs(target);
  for (const d of links) {
    console.log(`    Linked:     ${d}/ → ${fs.realpathSync(path.join(target, ...d.split('/')))} (served from source, left as is)`);
  }
  for (const d of linkedInside(target, links)) console.log(`    linked folder, left alone: ${d}/`);
  const linked = new Set([...links, ...leftUnnamed(m)]);
  // Read before anything changes: the values typed into the adapter scripts. Values given now beat both.
  const filled = { ...m, answers: answersWithScriptValues(m.answers, target, givenAnswers) };
  const { workflowPack, tracker } = filled;
  const blocked = blockedForUpdate(target, linked);
  // With an unknown code platform the PR scripts an old install has in trackers/active/ have not moved anywhere.
  const oldPrScript = (rel) => m.codePlatform === null && /^trackers\/active\/.*-pr-/.test(rel);
  return {
    target, sourceDir, linked, m: filled, before: raw,
    choices: { workflowPack, tracker, codePlatform: filled.codePlatform || 'none' },
    subs: subsFromManifest(filled, target),
    keeper: createKeeper({ target, record: readRecord(raw), dryRun }),
    blocked: (rel) => blocked(rel) || oldPrScript(rel),
  };
}

// Copies, removes and rewrites the files of an install. The order matters: tasks/todo.md is moved last, so an
// update that fails part-way has not archived the person's board already.
function applyUpdate(context, cliArgs) {
  const { target, sourceDir, linked, m, before, keeper, blocked } = context;
  const snapshotDir = takeSnapshot({ target, roots: copiedRoots(target, linked), manifest: before });
  console.log(`  Snapshot saved to: ${snapshotDir}`);
  for (const d of ['skills', 'agents', 'hooks', 'rules', 'trackers/active', 'code-platform/active']) {
    fs.mkdirSync(path.join(target, d), { recursive: true });
  }
  const { installed, prints } = placeHarness(context);
  ensureCommonJs(target, keeper);
  warnRetiredElsewhere(target);
  if ((m.installMode || 'project') === 'project') seedSelfCheck(path.dirname(target), sourceDir);
  removeOrphans({ target, keeper, installed, blocked });
  const settingsPrints = updateSettings(target, m, keeper);
  keeper.report();
  const files = [...installed, 'settings.json'];
  const scanned = copiedRoots(target, linked).map((rel) => path.join(target, ...rel.split('/')));
  const failures = verifyInstall(target, scanned, m.workflowPack, new Set(files));
  const crossed = 'trackerMirror' in m ? m : handleModeCrossing(m, target, cliArgs.includes('--yes') || cliArgs.includes('-y'));

  // This update's list is real, so the manifest stops being a backfilled one. With no tracker recorded it
  // stays marked, so a later update still leaves the adapter scripts alone.
  const { backfilled: _backfilled, ...real } = crossed;
  const harnessVersion = fs.readFileSync(path.join(sourceDir, 'VERSION'), 'utf8').trim();
  const updated = withFiles({ ...(m.tracker === null ? crossed : real), harnessVersion }, files,
    new Map([...prints, ...settingsPrints]), new Date().toISOString());
  writeManifest(target, updated);
  return { updated, failures, snapshotDir };
}

function printUpdateResult(target, before, { updated, failures, snapshotDir }) {
  if (failures > 0) {
    console.log('');
    console.log('  ══════════════════════════════════════════════════════════════');
    console.log(`  ⚠ install verification FAILED — ${failures} problem(s) above`);
    console.log('  ══════════════════════════════════════════════════════════════');
  }
  console.log(`\n  Updated: ${before.harnessVersion} → ${updated.harnessVersion}`);
  console.log(`  Restore${process.platform === 'win32' ? ' (in Git Bash)' : ''}: ${restoreCommand(snapshotDir, target)}`);
  noteMissingAdoValues(updated);
  if (!updated.tracker) {
    console.log('');
    console.log('  ⚠ Tracker not configured for this project.');
    console.log('  Set it with: node install/install.js --switch-tracker <github|todoist|ado> --project ' + path.dirname(target));
  }
}

// The first file of this version that a folder or a file in the wrong place keeps out, as a message, or null.
const blockedPlace = ({ target, sourceDir, choices, blocked }) => misplaced(target,
  harnessFiles({ sourceDir, ...choices }).files.map((f) => f.rel).filter((rel) => !blocked(rel)));

function runUpdate(target, { cliArgs = [], sourceDir = null, channelOverride = null, givenAnswers = {} } = {}) {
  const { raw, changed, m: recorded } = readManifestOrExit(target,
    `No .harness-manifest.json found at ${target}\n  Run the installer first, or use /update-harness to backfill.`, { newUrl: channelOverride?.repoUrl });
  if (changed) console.log('  Migrated update config → fetch-on-demand channel "latest" (no local clone needed).');
  // A --pin / --latest / --local flag re-points the channel as part of this update. The repo stays, unless given.
  const m = channelOverride ? { ...recorded, update: { ...recorded.update, ...channelOverride } } : recorded;
  if (channelOverride) {
    console.log(`  Update channel set to "${channelOverride.channel}"${channelOverride.channel === 'pinned' ? ` (${channelOverride.pinnedVersion})` : ''}.`);
  }
  // Resolved before anything changes, so a fetch that fails leaves the install as it was.
  let src;
  try { src = openSource(normalizeUpdateConfig(m.update), sourceDir); } catch (e) { fail(e.message); }
  console.log(src.ephemeral ? `  Fetched harness source (channel: ${src.channel})` : `  Using local harness source: ${src.dir}`);
  let context;
  let problem = null;
  try {
    context = updateContext(target, m, raw, { givenAnswers, sourceDir: src.dir, dryRun: false });
    problem = blockedPlace(context);
    if (!problem) printUpdateResult(target, m, applyUpdate(context, cliArgs));
  } finally {
    context?.keeper.report();
    src.cleanup();
  }
  if (problem) fail(problem);
}

// Names what an update would keep, copy or remove, and writes nothing. An install with no manifest has
// nothing to say, and a source that cannot be fetched is said so. Returns whether the update would go through.
function previewUpdate(target, { sourceDir = null, channelOverride = null, givenAnswers = {} } = {}) {
  if (!fs.existsSync(path.join(target, '.harness-manifest.json'))) return true;
  const { raw, m: recorded } = readManifestOrExit(target, '', { dryRun: true, newUrl: channelOverride?.repoUrl });
  const m = channelOverride ? { ...recorded, update: { ...recorded.update, ...channelOverride } } : recorded;
  let src;
  try { src = openSource(normalizeUpdateConfig(m.update), sourceDir); } catch (e) {
    console.log(`  The files it would keep or copy are not listed: ${e.message}`);
    return true;
  }
  try {
    const context = updateContext(target, m, raw, { givenAnswers, sourceDir: src.dir, dryRun: true });
    const problem = blockedPlace(context);
    if (problem) { console.log(`  The update would stop: ${problem}`); return false; }
    const { installed } = placeHarness(context);
    ensureCommonJs(target, context.keeper);
    removeOrphans({ target, keeper: context.keeper, installed, blocked: context.blocked });
    updateSettings(target, context.m, context.keeper);
    if (!('trackerMirror' in context.m)) archiveTodo(path.dirname(target), true);
    context.keeper.report();
    return true;
  } finally {
    src.cleanup();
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

  const installedFiles = listFiles(target, ['skills', 'agents', 'hooks', 'rules', 'trackers'])
    .concat(fs.existsSync(path.join(target, 'settings.json')) ? ['settings.json'] : []);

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
  RETIRED_SKILLS, RETIRED_AGENTS, RETIRED_HOOKS, removeRetired, removeRenamed, RENAMED, RETIRED_CONTENT, withoutRenamedOld, warnRetiredElsewhere, HARNESS_TEXT,
  linkedDirs, linkedInside, copiedRoots, LINKABLE_DIRS,
  placeHarness, blockedPlace, previewUpdate, sessionStartText, settingsText,
};
