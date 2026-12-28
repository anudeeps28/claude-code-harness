// Code-platform adapter conformance suite.
//
// Validates that each code-platform adapter (github, azure-repos, none) honours
// the 6-script interface defined in code-platform/README.md:
//   get-pr-review-threads.sh, reply-pr-thread.sh, resolve-pr-thread.sh, get-merged-pr.sh,
//   get-branch-prs.sh, get-pr-checks.sh
//
// The `none` backend must exit non-zero with a helpful message (D16: loud failure).
//
// Mocking strategy: same PATH-override approach as trackers/__tests__/conformance.test.js.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CODE_PLATFORM_DIR = path.join(REPO_ROOT, 'code-platform');
// This module's own stub `gh` (answers only the calls the github adapter makes), not the trackers module's.
const FIXTURES_BIN = path.join(__dirname, 'fixtures', 'bin');

const HAS_BASH = (() => {
  try {
    const r = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' });
    return r.status === 0 && r.stdout.trim() === 'ok';
  } catch { return false; }
})();

function describe(name, fn) {
  if (!HAS_BASH) {
    test(`${name} (skipped: bash not available)`, { skip: true }, () => {});
    return;
  }
  fn();
}

function prepareAdapter(adapter) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `code-platform-${adapter}-`));
  const adapterDir = path.join(tmp, adapter);
  fs.cpSync(path.join(CODE_PLATFORM_DIR, adapter), adapterDir, { recursive: true });
  fs.cpSync(path.join(CODE_PLATFORM_DIR, 'lib'), path.join(tmp, 'lib'), { recursive: true });

  if (adapter === 'azure-repos') {
    for (const file of fs.readdirSync(adapterDir)) {
      const p = path.join(adapterDir, file);
      let txt = fs.readFileSync(p, 'utf8');
      txt = txt.replace(/ADO_PROJECT="YOUR_ADO_PROJECT"/g, 'ADO_PROJECT="TEST_PROJ"');
      txt = txt.replace(/ADO_REPO="YOUR_ADO_REPO"/g, 'ADO_REPO="test-repo"');
      fs.writeFileSync(p, txt);
    }
  }
  return { root: tmp, adapterDir };
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

function runScript(adapter, script, args, { fixtureMode, fixtureAuth } = {}) {
  const { root, adapterDir } = prepareAdapter(adapter);
  try {
    const env = {
      ...process.env,
      PATH: `${FIXTURES_BIN}:${process.env.PATH}`,
      RETRY_BACKOFF_1: '0',
      RETRY_BACKOFF_2: '0',
    };
    if (fixtureMode) env.FIXTURE_MODE = fixtureMode;
    if (fixtureAuth) env.FIXTURE_AUTH = fixtureAuth;
    const result = spawnSync('bash', [path.join(adapterDir, script), ...args], {
      encoding: 'utf8',
      env,
      timeout: 15000,
    });
    return {
      exitCode: result.status,
      stdout: result.stdout || '',
      stderr: result.stderr || '',
    };
  } finally { cleanup(root); }
}

// ── Contract presence ────────────────────────────────────────────────

describe('code-platform-contract-presence', () => {
  const CONTRACT_SCRIPTS = [
    'get-pr-review-threads.sh',
    'reply-pr-thread.sh',
    'resolve-pr-thread.sh',
    'get-merged-pr.sh',
    'get-branch-prs.sh',
    'get-pr-checks.sh',
  ];

  for (const adapter of ['github', 'azure-repos', 'none']) {
    test(`${adapter}_HasAllContractScripts`, () => {
      for (const f of CONTRACT_SCRIPTS) {
        assert.ok(
          fs.existsSync(path.join(CODE_PLATFORM_DIR, adapter, f)),
          `${adapter} missing ${f}`
        );
      }
    });

    test(`${adapter}_AllScriptsSourceSharedLibs`, () => {
      const dir = path.join(CODE_PLATFORM_DIR, adapter);
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.sh')) continue;
        const txt = fs.readFileSync(path.join(dir, f), 'utf8');
        assert.match(txt, /source.*lib\/retry\.sh/, `${f} must source retry.sh`);
        assert.match(txt, /source.*lib\/auth-check\.sh/, `${f} must source auth-check.sh`);
      }
    });
  }
});

// ── Arg validation ───────────────────────────────────────────────────

describe('code-platform-arg-validation', () => {
  for (const adapter of ['github', 'azure-repos']) {
    test(`${adapter}_GetPrThreads_NoArg_Exits1WithJsonError`, () => {
      const r = runScript(adapter, 'get-pr-review-threads.sh', []);
      assert.equal(r.exitCode, 1);
      assert.match(r.stderr, /\{"error":/);
    });

    test(`${adapter}_ReplyPrThread_MissingArgs_Exits1`, () => {
      const r = runScript(adapter, 'reply-pr-thread.sh', ['1']);
      assert.equal(r.exitCode, 1);
    });

    test(`${adapter}_ResolvePrThread_MissingArgs_Exits1`, () => {
      const r = runScript(adapter, 'resolve-pr-thread.sh', ['1']);
      assert.equal(r.exitCode, 1);
    });
  }
});

// ── `none` backend: loud failure (D16) ──────────────────────────────

describe('code-platform-none-loud-failure', () => {
  const CONTRACT_SCRIPTS = [
    'get-pr-review-threads.sh',
    'reply-pr-thread.sh',
    'resolve-pr-thread.sh',
    'get-merged-pr.sh',
    'get-branch-prs.sh',
    'get-pr-checks.sh',
  ];

  for (const script of CONTRACT_SCRIPTS) {
    test(`none_${script}_ExitsNonZeroWithHelpfulMessage`, () => {
      const r = runScript('none', script, ['42', 'thread-1', 'text']);
      assert.notEqual(r.exitCode, 0, `${script} must exit non-zero`);
      assert.match(r.stderr, /No code platform configured/i,
        `${script} must print a helpful error about no code platform`);
      assert.match(r.stderr, /Re-run the installer/i,
        `${script} must suggest re-running the installer`);
    });
  }
});

// ── get-merged-pr: the merged PRs of one branch ─────────────────────

// Written here by hand from the stand-ins' data: feature/squashed is the only branch with a merged PR.
const MERGED = {
  github: { number: 102, headSha: '2222222222222222222222222222222222222222', mergedAt: '2026-12-01T10:00:00Z' },
  'azure-repos': { number: 202, headSha: '5555555555555555555555555555555555555555', mergedAt: '2026-12-02T10:00:00Z' },
};

describe('code-platform-get-merged-pr', () => {
  for (const [adapter, merged] of Object.entries(MERGED)) {
    const lookup = (args, options) => runScript(adapter, 'get-merged-pr.sh', args, options);
    const listed = (branch) => {
      const r = lookup([branch]);
      assert.equal(r.exitCode, 0, `${branch}: non-zero exit: ${r.stderr}`);
      return JSON.parse(r.stdout);
    };

    test(`AC5 get-merged-pr on every platform: ${adapter} lists a squash-merged PR in the shared shape`, () => {
      assert.deepEqual(listed('feature/squashed'), [merged]);
    });

    test(`AC5 get-merged-pr on every platform: ${adapter} prints [] for an open, a closed and an unknown branch`, () => {
      for (const branch of ['feature/open', 'feature/closed', 'feature/none']) assert.deepEqual(listed(branch), [], branch);
    });

    test(`AC5 get-merged-pr on every platform: ${adapter} leaves out a merged PR from a fork`, () => {
      assert.deepEqual(listed('feature/forked'), []);
    });

    test(`AC5 get-merged-pr on every platform: ${adapter} fails, never with a list, when the lookup fails`, () => {
      const r = lookup(['feature/squashed'], { fixtureMode: 'lookup-fails' });
      assert.notEqual(r.exitCode, 0, `it must fail: ${r.stdout}`);
      assert.match(r.stderr, /\{"error":/);
      assert.doesNotMatch(r.stdout, /\[/, 'a failed lookup is never printed as a list');
    });

    test(`AC5 get-merged-pr on every platform: ${adapter} with no branch exits 1 with a JSON error`, () => {
      const r = lookup([]);
      assert.equal(r.exitCode, 1, r.stderr);
      assert.match(r.stderr, /\{"error":/);
    });
  }

  test('AC5 get-merged-pr on every platform: none always fails and says no platform is configured', () => {
    const r = runScript('none', 'get-merged-pr.sh', ['feature/squashed']);
    assert.notEqual(r.exitCode, 0);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /\{"error": *"No code platform configured/);
  });

  // The stand-ins also hold a fork's merged PR from a branch of the same name, and an open PR.
  const listedFor = (adapter, branch) => {
    const r = runScript(adapter, 'get-merged-pr.sh', [branch]);
    assert.equal(r.exitCode, 0, `non-zero exit: ${r.stderr}`);
    return JSON.parse(r.stdout);
  };

  for (const adapter of ['github', 'azure-repos']) {
    test(`${adapter}_GetMergedPr_Merged_ListsTheThreeKeys (AC4)`, () => {
      assert.deepEqual(listedFor(adapter, 'feature/1-x'), [{ number: 7, headSha: 'aaa111', mergedAt: '2026-01-02T03:04:05Z' }]);
    });

    test(`${adapter}_GetMergedPr_OpenPr_IsNotListed (AC4)`, () => {
      assert.deepEqual(listedFor(adapter, 'feature/2-open'), []);
    });

    test(`${adapter}_GetMergedPr_FailedLookup_IsAnErrorNeverAnEmptyList (AC4)`, () => {
      const r = runScript(adapter, 'get-merged-pr.sh', ['feature/1-x'], { fixtureMode: 'fail' });
      assert.notEqual(r.exitCode, 0, `stdout: ${r.stdout}`);
      assert.match(r.stderr, /\{"error":/);
      assert.doesNotMatch(r.stdout, /\[/, 'no array is printed');
    });
  }
});

// ── get-branch-prs: every PR of one branch ──────────────────────────

// Written here by hand from the stand-ins' data: feature/4-many has a closed, a merged and an open PR, and a fork's open
// PR from a branch of the same name. The closed one has a close date, which is no merge date.
const BRANCH_PRS = [
  { number: 20, state: 'closed', headSha: 'c20c20', base: 'main', createdAt: '2026-02-01T00:00:00Z', mergedAt: null },
  { number: 21, state: 'merged', headSha: 'a21a21', base: 'main', createdAt: '2026-02-02T00:00:00Z', mergedAt: '2026-02-03T00:00:00Z' },
  { number: 22, state: 'open', headSha: 'b22b22', base: 'release', createdAt: '2026-02-04T00:00:00Z', mergedAt: null },
];

describe('code-platform-get-branch-prs', () => {
  for (const adapter of ['github', 'azure-repos']) {
    const lookup = (args, options) => runScript(adapter, 'get-branch-prs.sh', args, options);
    const listed = (branch) => {
      const r = lookup([branch]);
      assert.equal(r.exitCode, 0, `${branch}: non-zero exit: ${r.stderr}`);
      return JSON.parse(r.stdout).sort((a, b) => a.number - b.number);
    };

    test(`AC12 ${adapter}: get-branch-prs lists open, merged and closed, never a fork's`, () => {
      assert.deepEqual(listed('feature/4-many'), BRANCH_PRS);
    });

    test(`AC12 ${adapter}: get-branch-prs prints [] for a branch with no PR`, () => {
      assert.deepEqual(listed('feature/none'), []);
    });

    test(`AC12 ${adapter}: get-branch-prs fails, never with a list, when the lookup fails`, () => {
      const r = lookup(['feature/4-many'], { fixtureMode: 'lookup-fails' });
      assert.notEqual(r.exitCode, 0, `it must fail: ${r.stdout}`);
      assert.match(r.stderr, /\{"error":/);
      assert.doesNotMatch(r.stdout, /\[/, 'a failed lookup is never printed as a list');
    });

    test(`AC12 ${adapter}: get-branch-prs with no branch, or an option for one, exits 1 with a JSON error`, () => {
      for (const args of [[], ['--all']]) {
        const r = lookup(args);
        assert.equal(r.exitCode, 1, r.stderr);
        assert.match(r.stderr, /\{"error":/);
      }
    });
  }

  test('AC12 none: get-branch-prs always fails and prints no list', () => {
    const r = runScript('none', 'get-branch-prs.sh', ['feature/4-many']);
    assert.notEqual(r.exitCode, 0);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /\{"error": *"No code platform configured/);
  });
});

// ── GitHub happy-path ────────────────────────────────────────────────

describe('code-platform-github-happy-path', () => {
  test('github_GetPrReviewThreads_HappyPath_ReturnsJsonArrayWithRequiredKeys', () => {
    const r = runScript('github', 'get-pr-review-threads.sh', ['42']);
    assert.equal(r.exitCode, 0, `non-zero exit: ${r.stderr}`);
    const parsed = JSON.parse(r.stdout);
    assert.ok(Array.isArray(parsed), 'expected JSON array');
    for (const t of parsed) {
      assert.ok('id' in t, 'thread missing id');
      assert.ok('threadId' in t, 'thread missing threadId');
      assert.ok('file' in t, 'thread missing file');
      assert.ok('line' in t, 'thread missing line');
      assert.ok('content' in t, 'thread missing content');
      assert.ok('author' in t, 'thread missing author');
    }
  });
});

// ── get-pr-checks.sh ─────────────────────────────────────────────────
// The stubs answer only for PR 42 and for the jobs and builds it has, so an adapter that changes an argument
// gets an error. The `gh` stub exits as the real one does: 1 when a check failed, 8 when one is pending.

describe('code-platform-get-pr-checks', () => {
  const checks = (adapter, args, options) => runScript(adapter, 'get-pr-checks.sh', args, options);
  const listed = (adapter, options) => {
    const r = checks(adapter, ['42'], options);
    assert.equal(r.exitCode, 0, `non-zero exit: ${r.stderr}`);
    return jsonArray(r);
  };
  // Output that is not a JSON array fails as an assertion that shows what the script said, not as a parse error.
  const jsonArray = ({ stdout, stderr }) => {
    let parsed;
    try { parsed = JSON.parse(stdout); } catch { parsed = undefined; }
    assert.ok(Array.isArray(parsed), `stdout is not a JSON array: stdout ${JSON.stringify(stdout)}, stderr ${JSON.stringify(stderr)}`);
    return parsed;
  };
  const assertError = (r) => {
    assert.notEqual(r.exitCode, 0, `stdout: ${r.stdout}`);
    assert.match(r.stderr, /\{"error":/);
    assert.equal(r.stdout.trim(), '', 'no array and no log is printed');
  };
  const rows = (pairs) => pairs.map(([name, state]) => ({ name, state }));

  const EXPECTED = {
    github: rows([
      ['Build', 'pass'], ['E2E (Node 20)', 'fail'], ['e2e-windows', 'pending'], ['e2e', 'pending'], ['Docs', 'skipped'],
      ['Preview', 'skipped'], ['Deploy', 'fail'], ['Lint', 'pending'], ['Timed', 'fail'],
    ]),
    // The jobs of the PR's builds; a build policy with no build yet is pending under its own name. The
    // reviewer policy, stages, phases and tasks are not checks.
    'azure-repos': rows([
      ['E2E (Node 20)', 'pass'], ['Unit', 'fail'], ['e2e-windows', 'pending'], ['e2e', 'pending'], ['Docs', 'skipped'],
      ['Partly', 'fail'], ['Cancelled', 'fail'], ['Dropped', 'fail'], ['Nightly', 'pending'], ['Docs build', 'skipped'],
    ]),
  };

  for (const adapter of ['github', 'azure-repos']) {
    test(`${adapter}_GetPrChecks_NoArg_Exits1WithJsonError (AC4)`, () => {
      const r = checks(adapter, []);
      assert.equal(r.exitCode, 1);
      assert.match(r.stderr, /\{"error":/);
    });

    test(`${adapter}_GetPrChecks_ListsEveryCheckWithOneOfFourStates (AC4)`, () => {
      assert.deepEqual(listed(adapter), EXPECTED[adapter]);
    });

    test(`${adapter}_GetPrChecks_FailedLookup_IsAnErrorNeverAnEmptyList (AC4)`, () => {
      assertError(checks(adapter, ['42'], { fixtureMode: 'fail' }));
      assertError(checks(adapter, ['43']));
      assertError(checks(adapter, ['42', 'e2e'], { fixtureMode: 'fail' }));
    });

    test(`${adapter}_GetPrChecks_UnknownCheck_IsAnError (AC4)`, () => {
      assertError(checks(adapter, ['42', 'E2E']));
    });
  }

  test('github_GetPrChecks_PendingExitOfGhIsNotAFailedLookup (AC4)', () => {
    assert.deepEqual(listed('github', { fixtureMode: 'pending' }), rows([['Build', 'pass'], ['e2e', 'pending']]));
  });

  test('github_GetPrChecks_NoChecksReportedYet_IsAnEmptyList (AC4)', () => {
    assert.deepEqual(listed('github', { fixtureMode: 'nochecks' }), []);
  });

  test('github_GetPrChecks_OneChecksLog (AC4)', () => {
    const r = checks('github', ['42', 'E2E (Node 20)']);
    assert.equal(r.exitCode, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'log of job 222');
  });

  test('azure-repos_GetPrChecks_OneChecksLog (AC4)', () => {
    const r = checks('azure-repos', ['42', 'E2E (Node 20)']);
    assert.equal(r.exitCode, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().split(/\r?\n/), ['build 501 log 11 line 1', 'build 501 log 11 line 2']);
  });

  test('azure-repos_GetPrChecks_UnknownStateOrResult_IsAnErrorNeverAPass (AC4)', () => {
    for (const fixtureMode of ['unknown-result', 'unknown-state', 'no-result']) {
      assertError(checks('azure-repos', ['42'], { fixtureMode }));
    }
  });

  test('github_GetPrChecks_TwoChecksOfOneName_BothLogs (AC4)', () => {
    const r = checks('github', ['42', 'e2e'], { fixtureMode: 'twice' });
    assert.equal(r.exitCode, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().split(/\r?\n/), ['log of job 224', 'log of job 230']);
  });

  test('azure-repos_GetPrChecks_TwoChecksOfOneName_BothLogs (AC4)', () => {
    const r = checks('azure-repos', ['42', 'E2E (Node 20)'], { fixtureMode: 'twice' });
    assert.equal(r.exitCode, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().split(/\r?\n/), [
      'build 501 log 11 line 1', 'build 501 log 11 line 2', 'build 502 log 21 line 1', 'build 502 log 21 line 2',
    ]);
  });

  // CI log text is data: a failed download prints no part of what had arrived, on either stream.
  for (const adapter of ['github', 'azure-repos']) {
    test(`${adapter}_GetPrChecks_LogDownloadBreaksOff_NoPartOfItIsPrinted (AC4)`, () => {
      const r = checks(adapter, ['42', 'E2E (Node 20)'], { fixtureMode: 'log-breaks' });
      assertError(r);
      assert.doesNotMatch(r.stdout + r.stderr, /partial log line/);
    });
  }

  // Build 501 ran the commit before the last push: its jobs, passed or failed, say nothing yet.
  test('azure-repos_GetPrChecks_BuildOfAnOlderCommit_IsPending (AC4)', () => {
    assert.deepEqual(listed('azure-repos', { fixtureMode: 'old-commit' }), rows([
      ['E2E (Node 20)', 'pending'], ['Unit', 'pending'], ['e2e-windows', 'pending'], ['e2e', 'pending'], ['Docs', 'pending'],
      ['Partly', 'pending'], ['Cancelled', 'fail'], ['Dropped', 'fail'], ['Nightly', 'pending'], ['Docs build', 'skipped'],
    ]));
  });

  test('azure-repos_GetPrChecks_CommitCannotBeTold_IsAnError (AC4)', () => {
    for (const fixtureMode of ['no-source', 'show-fail']) assertError(checks('azure-repos', ['42'], { fixtureMode }));
  });

  test('azure-repos_GetPrChecks_OneTimelineFails_NoPartialList (AC4)', () => {
    assertError(checks('azure-repos', ['42'], { fixtureMode: 'timeline-fail' }));
  });

  test('azure-repos_GetPrChecks_FinishedBuildWithNoJobs_IsAnError (AC4)', () => {
    for (const fixtureMode of ['empty-timeline', 'no-records']) assertError(checks('azure-repos', ['42'], { fixtureMode }));
  });

  // A queued or running build must stay in the list, or the PR reads as having nothing left to wait for.
  test('azure-repos_GetPrChecks_UnfinishedBuildNeverVanishes (AC4)', () => {
    const waiting = { name: 'Second build', state: 'pending' };
    for (const fixtureMode of ['no-timeline-yet', 'no-jobs-yet', 'jobs-done-build-running']) {
      const found = listed('azure-repos', { fixtureMode }).filter((c) => c.name === waiting.name);
      assert.deepEqual(found, [waiting], fixtureMode);
    }
  });

  test('azure-repos_GetPrChecks_CheckWithNoLog_IsAnError (AC4)', () => {
    const r = checks('azure-repos', ['42', 'e2e']);
    assertError(r);
    assert.match(r.stderr, /no log/);
  });
});
