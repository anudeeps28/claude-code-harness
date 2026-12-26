#!/usr/bin/env node
// @ts-check
// PreToolUse safety hook — blocks destructive operations.
// Even in --dangerously-skip-permissions mode, exit 2 + decision:deny
// will prevent the tool call from executing.
//
// Threat model and bypass discussion: see the Security section of hooks/README.md.
//
// Two rule sets, applied based on tool name:
//   - BASH_RULES: applied to Bash command strings
//   - WRITE_RULES: applied to Write file content + path (skipped for docs). These look for
//     committed secrets only, so a file that names a blocked command (a test, a doc, a
//     script comment) can still be written (#23).

const { readStdinJson, deny, ask, ok, runHook } = require('./lib/hook-io');
const { blockedPush } = require('./lib/push-check');

// A push to main/master and a force push are never allowed: not a prompt, and no setting lifts it.
// A push it could read but not judge is not let through either.
const BLOCKED_PUSHES = {
  main: { id: 'git-push-main', reason: 'git push to main/master — always blocked: push a work branch (git push -u origin <branch>) and open a PR' },
  force: { id: 'git-push-force', reason: 'git force push — always blocked: add new commits and push the work branch normally; if history must be rewritten, a person runs that push themselves' },
  unread: { id: 'git-push-unread', reason: 'git push — could not read the branch, try again' },
  deep: { id: 'git-push-deep', reason: 'git push — quoted too deeply to check: run the push as a plain command' },
};

// A check that fails must not take the rules below with it.
function judgedPush(command, cwd) {
  try {
    return blockedPush(command, cwd);
  } catch (error) {
    process.stderr.write(JSON.stringify({ error: 'push_check_failed', message: error.message }) + '\n');
    return null;
  }
}

// ── Bash command rules ────────────────────────────────────────────────
// action: 'ask' routes the command to the user's approval prompt (oversight —
// the human signs off in the moment). Everything else hard-denies (destructive,
// never allowed). Destructive denials always win over ask prompts (see checkRules).
const BASH_RULES = [
  // 1. Git: a commit, and any push BLOCKED_PUSHES does not stop. Prompt for approval.
  { id: 'git-commit', re: /\bgit\s+commit\b/i, action: 'ask', reason: 'git commit — approve to let Claude run it' },
  { id: 'git-push',   re: /\bgit\s+push\b/i,   action: 'ask', reason: 'git push — approve to let Claude run it' },

  // 2. Git: destructive operations
  { id: 'git-reset-hard',  re: /\bgit\s+reset\s+--hard\b/i,            reason: 'git reset --hard — destroys uncommitted work' },
  { id: 'git-checkout-dot', re: /\bgit\s+checkout\s+\.\s*$/i,          reason: 'git checkout . — discards all unstaged changes' },
  { id: 'git-checkout-dd', re: /\bgit\s+checkout\s+--\s/i,             reason: 'git checkout -- — discards file changes' },
  { id: 'git-clean',       re: /\bgit\s+clean\s+-[a-z]*f/i,            reason: 'git clean -f — deletes untracked files permanently' },
  // Force-delete = -D in any flag cluster, or any delete flag (-d/--delete)
  // combined with any force flag (-f/--force) in either order.
  { id: 'git-branch-D',    re: /\bgit\s+branch\b(?:(?=.*\s-\w*D\b)|(?=.*\s(?:--delete\b|-[a-z]*d[a-z]*\b))(?=.*\s(?:--force\b|-[a-z]*f[a-z]*\b)))/, reason: 'git branch force-delete — discards a branch without merge check' },
  { id: 'git-rebase-main', re: /\bgit\s+rebase\b.*(master|main)\b/i,   reason: 'git rebase on master/main — dangerous' },
  { id: 'git-restore-dot', re: /\bgit\s+restore\s+\.\s*$/i,            reason: 'git restore . — discards all unstaged changes' },

  // 3. File deletion (rm -rf for /temp/acr-build is allowlisted below)
  { id: 'rm-rf',           re: /\brm\s+-[a-z]*r[a-z]*f/i,              reason: 'rm -rf — recursive force delete' },
  { id: 'rm-f',            re: /\brm\s+-[a-z]*f/i,                     reason: 'rm -f — force delete' },
  { id: 'rm-r',            re: /\brm\s+-r\b/i,                         reason: 'rm -r — recursive delete' },
  { id: 'remove-item-recurse', re: /remove-item.*-recurse/i,           reason: 'Remove-Item -Recurse — recursive delete' },
  { id: 'remove-item-force',   re: /remove-item.*-force/i,             reason: 'Remove-Item -Force — force delete' },
  { id: 'del-f',           re: /\bdel\s+\/[a-z]*f/i,                   reason: 'del /f — force delete' },
  { id: 'rmdir-s',         re: /\brmdir\s+\/s/i,                       reason: 'rmdir /s — recursive directory delete' },

  // 4. Azure resource destruction
  { id: 'az-group-delete',         re: /\baz\s+group\s+delete\b/i,             reason: 'az group delete — deletes entire resource group' },
  { id: 'az-webapp-delete',        re: /\baz\s+webapp\s+delete\b/i,            reason: 'az webapp delete — deletes web app' },
  { id: 'az-sql-delete',           re: /\baz\s+sql\s+(db|server)\s+delete\b/i, reason: 'az sql delete — deletes database/server' },
  { id: 'az-containerapp-delete',  re: /\baz\s+containerapp\s+delete\b/i,      reason: 'az containerapp delete — deletes container app' },
  { id: 'az-storage-delete',       re: /\baz\s+storage\s+account\s+delete\b/i, reason: 'az storage account delete — deletes storage' },
  { id: 'az-keyvault-delete',      re: /\baz\s+keyvault\s+delete\b/i,          reason: 'az keyvault delete — deletes Key Vault' },
  { id: 'az-search-delete',        re: /\baz\s+search\s+service\s+delete\b/i,  reason: 'az search service delete — deletes AI Search' },
  { id: 'az-functionapp-delete',   re: /\baz\s+functionapp\s+delete\b/i,       reason: 'az functionapp delete — deletes Functions app' },

  // 5. Database destructive SQL (Bash invocations only — running sqlcmd, psql, etc.)
  { id: 'sql-drop',     re: /\bdrop\s+(table|database|index|view|procedure)\b/i, reason: 'DROP statement — destroys database objects' },
  { id: 'sql-truncate', re: /\btruncate\s+table\b/i,                             reason: 'TRUNCATE TABLE — deletes all rows permanently' },
  { id: 'sql-delete',   re: /\bdelete\s+from\b/i,                                reason: 'DELETE FROM — deletes database rows (needs review)' },

  // 6. Credential / secret leakage
  { id: 'curl-creds',  re: /\bcurl\b.*\b(password|secret|key|token)\b/i,                     reason: 'curl with credentials — potential secret leak' },
  { id: 'echo-secrets', re: /\becho\b.*\b(password|secret|api.?key|connection.?string)\b/i,  reason: 'echo with secrets — potential credential exposure' },
  { id: 'printenv',    re: /\bprintenv\b/i,                                                  reason: 'printenv — may expose secrets in environment' },

  // 7. Pipe-to-shell (supply chain risk)
  { id: 'curl-pipe-sh', re: /\bcurl\b.*\|\s*(ba)?sh/i,  reason: 'curl piped to shell — supply chain risk' },
  { id: 'wget-pipe-sh', re: /\bwget\b.*\|\s*(ba)?sh/i,  reason: 'wget piped to shell — supply chain risk' },
  { id: 'iex-web',      re: /\biex\b.*\bweb/i,           reason: 'iex (Invoke-Expression) from web — supply chain risk' },

  // 8. Process killing
  { id: 'taskkill-f',   re: /\btaskkill\s+\/f\b/i,            reason: 'taskkill /f — force-kills a process' },
  { id: 'kill-9',       re: /\bkill\s+-9\b/,                  reason: 'kill -9 — force-kills a process' },
  { id: 'stop-process-force', re: /\bstop-process\s+-force\b/i, reason: 'Stop-Process -Force — force-kills a process' },

  // 9. Package publishing (irreversible)
  { id: 'nuget-push',  re: /\bdotnet\s+nuget\s+push\b/i, reason: 'dotnet nuget push — publishes package (irreversible)' },
  { id: 'npm-publish', re: /\bnpm\s+publish\b/i,         reason: 'npm publish — publishes package (irreversible)' },
];

// Allowlist: rm -rf inside the ACR build staging folder is intentional.
const RM_ACR_ALLOWLIST = /\brm\s+-[a-z]*r[a-z]*f\b.*\/temp\/acr-build/i;

// ── Write content rules ───────────────────────────────────────────────
// Write rules check for *committed secrets*. Destructive-command regexes
// (rm, DROP, etc.) intentionally don't run on Write content because docs
// frequently quote them ("don't run DROP TABLE without a backup").
const WRITE_RULES = [
  // Curl with creds in a file (e.g. an example committed into a script).
  { id: 'curl-creds-file', re: /\bcurl\b.*\b(password|secret|key|token)\b/i,
    reason: 'Write contains curl with credentials — move secrets to a vault' },

  // PEM private key headers — never legitimate to commit.
  { id: 'pem-private-key', re: /-----BEGIN (RSA |EC |DSA |OPENSSH |)PRIVATE KEY-----/,
    reason: 'Write contains a PEM private key — never commit private keys' },
];

// Files where docs commonly quote dangerous commands; skip Write rules entirely.
const DOCS_PATH_RE = /\.(md|mdx|rst|txt)$/i;
const DOCS_DIR_RE = /[\\/]docs[\\/]/i;

function isDocsPath(p) {
  return DOCS_PATH_RE.test(p) || DOCS_DIR_RE.test(p);
}

// Heuristic: a long token + a secret keyword in the same content suggests
// a hardcoded credential. Catches cases the explicit rules miss.
function looksLikeHardcodedSecret(content) {
  const lower = content.toLowerCase();
  const hasLongToken = /[a-z0-9_\-+/=]{32,}/.test(lower);
  const hasSecretWord = /(connectionstring|apikey|api_key|secret|password|bearer|client_secret|access_token|refresh_token)/.test(lower);
  return hasLongToken && hasSecretWord;
}

// SAFETY_ALLOW_GIT_COMMIT_PUSH=1 (set in the "env" block of ~/.claude/settings.json) lets
// Claude commit and push without a prompt. It lifts the ask rules only: every deny rule
// still runs first, so "git commit && rm -rf ..." is blocked either way.
function asksDisabled() {
  return process.env.SAFETY_ALLOW_GIT_COMMIT_PUSH === '1';
}

// `text` is what the rules read; `alsoDeny` is further text the deny and ask rules read too (the raw
// command, when `text` is a rewrite of it).
function checkRules(rules, text, alsoDeny = []) {
  // Destructive denials take precedence: a command that both matches an ask rule
  // and a deny rule (e.g. "git commit && rm -rf") must be hard-blocked, not merely
  // prompted. So run all deny rules first, then the ask prompts.
  for (const t of [text, ...alsoDeny]) {
    for (const rule of rules) {
      if (rule.action === 'ask') continue;
      if (rule.re.test(t)) deny(rule.reason, rule.id);
    }
  }
  if (asksDisabled()) return;
  // The ask rules read the raw text too: a commit or push hidden in a dropped option value still asks.
  for (const t of [text, ...alsoDeny]) {
    for (const rule of rules) {
      if (rule.action !== 'ask') continue;
      if (rule.re.test(t)) ask(rule.reason, rule.id);
    }
  }
}

// The run's git wrapper (`node ".../worktree.js" git -- [-C <dir>] <args>`) is judged as the git
// command it runs, so commit and push still ask and a denied form still denies. Global git options
// that sit before the subcommand (`-C <dir>`, `-c <k=v>`) are dropped for the judgement too, so
// `git -C <dir> commit` is a commit whether or not the wrapper carries it. The deny rules also read
// the raw command, and so do the ask rules, because the dropped option value is text a shell may run
// (`git -C "$(rm -rf ~)"`, `git -C "$(git push --force origin main)"`).
const WRAPPER_RE = /worktree\.js["']?\s+["']?git["']?\s+["']?--["']?\s+/gi;
const GIT_GLOBAL_OPTS_RE = /\bgit((?:\s+-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+))+)\s+(?=\S)/g;

function judgedAs(command) {
  return command.replace(WRAPPER_RE, ' git ').replace(GIT_GLOBAL_OPTS_RE, 'git ');
}

runHook('safety-check', async () => {
  const input = await readStdinJson();
  const toolName = input.tool_name || '';
  const toolInput = input.tool_input || {};

  if (toolName === 'Bash') {
    const command = toolInput.command || '';
    // Before the allowlist, so that nothing on the same line can carry a blocked push through.
    const push = judgedPush(command, input.cwd || null);
    if (push) deny(BLOCKED_PUSHES[push].reason, BLOCKED_PUSHES[push].id);
    if (RM_ACR_ALLOWLIST.test(command)) return ok();
    checkRules(BASH_RULES, judgedAs(command), [command]);
    return ok();
  }

  if (toolName === 'Write') {
    const filePath = toolInput.file_path || '';
    if (isDocsPath(filePath)) return ok();
    const content = toolInput.content || '';
    checkRules(WRITE_RULES, content);
    if (looksLikeHardcodedSecret(content)) {
      deny('Write contains what looks like a hardcoded secret — use Key Vault or user-secrets', 'hardcoded-secret');
    }
    return ok();
  }

  // Non-Bash / non-Write tools (Read, Edit, Glob, Grep, etc.) are out of scope.
  return ok();
});

