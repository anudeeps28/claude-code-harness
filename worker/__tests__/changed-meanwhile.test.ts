// What changes while the base branch is being fetched, which can take a minute: the start is given up, and the person's
// folder is left as it is (story 6j2VRh5Jr3ChMJM2: AC1, AC2, AC6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRuns } from '../lib/runs.js';
import { cleanup, git, request, tempHome } from './helpers.js';
import { claimFeature, runProject, startRig, taskFile, writeTask } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { addOrigin, built, cardOf, cardSaying, eventually, queue, queueFile, runOf } from './queue-helpers.js';
import { writeProjectsFile } from './sse.js';
import { makeStub } from './stub.js';

const slashed = (file: string): string => file.split(path.sep).join('/');

// Makes every fetch of `project` wait inside git until `release`. The script ends by itself once `folder` is gone.
function holdFetch(project: string, folder: string) {
  const at = (name: string): string => path.join(folder, name);
  const quoted = (name: string): string => `'${slashed(at(name))}'`;
  const lines = [
    '#!/bin/sh',
    `: > ${quoted('fetching')}`,
    `while [ -d '${slashed(folder)}' ] && [ ! -f ${quoted('go-on')} ]; do sleep 1; done`,
    'exec git upload-pack "$@"',
    '',
  ];
  fs.writeFileSync(at('upload-pack.sh'), lines.join('\n'));
  git(project, ['config', 'remote.origin.uploadpack', `sh ${quoted('upload-pack.sh')}`]);
  return {
    // A start that was refused instead is held back, so what the card and the worker say is part of the failure.
    begun: async (rig: Rig): Promise<void> => {
      let said = '';
      await eventually(
        async () => {
          if (fs.existsSync(at('fetching'))) return true;
          said = (await cardOf(rig.worker.port, 'shop', 'F1')).status;
          return undefined;
        },
        'the fetch has begun',
        () => `; the card says "${said}"; the worker said: ${rig.worker.output().stderr}`,
      );
    },
    release: () => fs.writeFileSync(at('go-on'), ''),
  };
}

interface Held {
  readonly shop: string;
  readonly rig: Rig;
  // The commit that origin's main has and the project's main has not.
  readonly pushed: string;
}

// F1 of `shop` is in Up next and its fetch is held: `meanwhile` runs, the fetch goes on, and `then` looks.
async function whileFetching(meanwhile: (held: Held) => void | Promise<void>, then: (held: Held) => Promise<void>): Promise<void> {
  const shop = runProject('shop');
  const other = runProject('other', { F2: {} });
  const origin = addOrigin(shop);
  const pushed = origin.push('new.txt');
  const fetch = holdFetch(shop, origin.folder);
  const rig = await startRig({ stub: { hold: true }, projects: { shop, other } });
  try {
    await queue(rig, 'shop', 'F1');
    await fetch.begun(rig);
    await meanwhile({ shop, rig, pushed });
    fetch.release();
    await then({ shop, rig, pushed });
  } finally {
    fetch.release();
    await rig.dispose();
    cleanup(origin.folder);
  }
}

// The Features a run was saved for.
function savedFids(rig: Rig): readonly string[] {
  const file = path.join(rig.home, 'runs.json');
  if (!fs.existsSync(file)) return [];
  return (JSON.parse(fs.readFileSync(file, 'utf8')) as { runs: ReadonlyArray<{ fid: string }> }).runs.map((r) => r.fid);
}

test('AC2 a branch the person switches to during the fetch is not moved, and nothing starts', async () => {
  let before = '';
  await whileFetching(
    ({ shop }) => {
      before = git(shop, ['rev-parse', 'HEAD']);
      git(shop, ['switch', '-q', '-c', 'mine']);
    },
    async ({ shop, rig, pushed }) => {
      await cardSaying(rig.worker.port, 'shop', 'F1', /is on branch mine, switch it to main/);
      assert.equal(git(shop, ['rev-parse', 'refs/remotes/origin/main']), pushed, 'the fetch did bring something new');
      assert.equal(git(shop, ['symbolic-ref', '--short', 'HEAD']), 'mine');
      assert.equal(git(shop, ['rev-parse', 'mine']), before);
      assert.equal(git(shop, ['rev-parse', 'main']), before);
      assert.equal(fs.existsSync(path.join(shop, 'new.txt')), false);
      assert.deepEqual(savedFids(rig), []);
    },
  );
});

test('AC2 a file the person changes during the fetch keeps main where it is, and nothing starts', async () => {
  let before = '';
  await whileFetching(
    ({ shop }) => {
      before = git(shop, ['rev-parse', 'HEAD']);
      fs.writeFileSync(path.join(shop, 'draft.txt'), 'mine\n');
    },
    async ({ shop, rig, pushed }) => {
      await cardSaying(rig.worker.port, 'shop', 'F1', /has uncommitted changes/);
      assert.equal(git(shop, ['rev-parse', 'refs/remotes/origin/main']), pushed, 'the fetch did bring something new');
      assert.equal(git(shop, ['rev-parse', 'HEAD']), before);
      assert.equal(fs.readFileSync(path.join(shop, 'draft.txt'), 'utf8'), 'mine\n');
      assert.deepEqual(savedFids(rig), []);
    },
  );
});

test('AC2 a branch switched to while main is being fast-forwarded is not built from', async () => {
  const shop = runProject('shop');
  const origin = addOrigin(shop);
  const pushed = origin.push('new.txt');
  // Runs inside git's merge, after main was moved.
  fs.writeFileSync(path.join(shop, '.git', 'hooks', 'post-merge'), '#!/bin/sh\ngit switch -q -c mine\n', { mode: 0o755 });
  const rig = await startRig({ stub: { hold: true }, projects: { shop } });
  try {
    await queue(rig, 'shop', 'F1');
    await cardSaying(rig.worker.port, 'shop', 'F1', /is on branch mine, switch it to main/);
    assert.equal(git(shop, ['rev-parse', 'main']), pushed, 'main was fast-forwarded');
    assert.deepEqual(savedFids(rig), []);
  } finally {
    await rig.dispose();
    cleanup(origin.folder);
  }
});

// Only another worker can: this one refuses while it is starting the build. Its removal is written here directly,
// and the entry is left in the list, so that only the check of the project list can hold the start back.
test('AC1 a project removed by another worker on the same home during the fetch is not updated and not built', async () => {
  let before = '';
  await whileFetching(
    async ({ shop, rig }) => {
      before = git(shop, ['rev-parse', 'main']);
      const listed = JSON.parse(fs.readFileSync(path.join(rig.home, 'projects.json'), 'utf8')) as { projects: Array<{ id: string; path: string }> };
      writeProjectsFile(rig.home, listed.projects.filter((p) => p.id !== 'shop'));
      assert.ok(queueFile(rig.home).includes('"F1"'), 'its entry is still in the list');
      await queue(rig, 'other', 'F2');
    },
    async ({ shop, rig, pushed }) => {
      await eventually(() => (git(shop, ['rev-parse', 'refs/remotes/origin/main']) === pushed ? true : undefined), 'the fetch is over');
      // Starts are made one after another, so F1 has been decided on once F2 is built.
      await built(rig, 'F2');
      assert.deepEqual(savedFids(rig), ['F2']);
      assert.equal(runOf(rig, 'F1'), undefined);
      assert.equal(git(shop, ['rev-parse', 'main']), before);
    },
  );
});

// Between the last check and the save only another worker can remove it, so this is held still in this process.
test('AC1 a project that has left the list by the time its run is saved gets no run', async () => {
  const shop = runProject('shop');
  const stub = makeStub({});
  const home = tempHome();
  writeProjectsFile(home, [{ id: 'shop', path: shop }]);
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ claudePath: stub.path }));
  const nothing = (): void => undefined;
  const runs = createRuns({ home, publish: nothing, recorder: () => nothing, changed: nothing, ended: nothing, subscribe: () => nothing });
  try {
    const started = runs.start({ id: 'shop', path: shop }, 'F1', { room: () => true, prepare: async () => writeProjectsFile(home, []) });
    await assert.rejects(started, /its project has been removed/);
    assert.equal(fs.existsSync(path.join(home, 'runs.json')), false, 'no run was saved');
    assert.equal(stub.runs().length, 0, 'no program was started');
  } finally {
    await runs.stopAll();
    stub.dispose();
    cleanup(path.dirname(home), path.dirname(shop));
  }
});

test('a project is not removed by the worker that is starting a build of it', async () => {
  await whileFetching(
    async ({ rig }) => {
      const reply = await request(rig.worker.port, 'DELETE', '/api/projects/shop');
      assert.equal(reply.status, 409, reply.text);
      assert.match(reply.text, /stop F1 first/);
    },
    async ({ rig }) => {
      await built(rig, 'F1');
    },
  );
});

const settings = (rig: Rig, extra: Readonly<Record<string, unknown>>): void =>
  fs.writeFileSync(path.join(rig.home, 'settings.json'), JSON.stringify({ claudePath: rig.stub.path, ...extra }));

function edit(file: string, from: string, to: string): void {
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes(from), `${file} holds "${from}"`);
  fs.writeFileSync(file, text.replace(from, to));
}

const WITHDRAWN: ReadonlyArray<readonly [string, (held: Held) => void, RegExp]> = [
  [
    'the approval of the plan is withdrawn',
    ({ shop }) => edit(path.join(shop, 'tasks', 'features', 'F1', 'feature-state.md'), 'plan-approved: yes', 'plan-approved: no'),
    /the plan of F1 is not approved yet/,
  ],
  ['a terminal session claims the Feature', ({ shop }) => claimFeature(shop, 'terminal-session'), /holds the claim on F1|has just claimed F1/],
  [
    'a blocker is added to its task file',
    ({ shop }) => {
      writeTask(shop, 'B1', 'The first part');
      edit(taskFile(shop, 'F1'), 'blocked_by: []', 'blocked_by: [B1]');
    },
    /^Starts after The first part is merged/,
  ],
];

for (const [what, change, says] of WITHDRAWN) {
  test(`AC2 nothing starts when ${what} during the fetch`, async () => {
    await whileFetching(
      async (held) => {
        change(held);
        await queue(held.rig, 'other', 'F2');
      },
      async ({ rig }) => {
        // Starts are made one after another, so F1 has been decided on once F2 is built.
        await built(rig, 'F2');
        assert.deepEqual(savedFids(rig), ['F2']);
        await cardSaying(rig.worker.port, 'shop', 'F1', says);
      },
    );
  });
}

test('AC2 nothing starts when "allowCommitPush" is turned off during the fetch', async () => {
  await whileFetching(
    ({ rig }) => settings(rig, { allowCommitPush: false }),
    async ({ rig }) => {
      await cardSaying(rig.worker.port, 'shop', 'F1', /"allowCommitPush" is off/);
      assert.deepEqual(savedFids(rig), []);
    },
  );
});

test('AC2 a setting changed during the fetch counts for the build', async () => {
  await whileFetching(
    ({ rig }) => settings(rig, { acceptUnlistedCommands: false }),
    async ({ rig }) => assert.equal((await built(rig, 'F1')).env.unlistedAccepted, null),
  );
});
