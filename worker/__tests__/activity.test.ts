// GET /api/activity over the built worker and real progress logs, in the shapes `skills/implement/bin/progress.js`
// writes them. The sentences are the prototype's event wording, and the story's own where it has none.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, postJson, request, spawnWorker, tempHome } from './helpers.js';
import type { Reply, Worker } from './helpers.js';
import { addFeature, emptyProject } from './board-world.js';
import type { Story } from './board-world.js';

interface Event {
  readonly ts: string;
  readonly project: string;
  readonly fid: string;
  readonly kind: string;
  readonly text: string;
}

const folders: string[] = [];
const workers: Worker[] = [];

after(async () => {
  await Promise.all(workers.map((w) => w.stop()));
  cleanup(...folders);
});

function newProject(name: string): string {
  const project = emptyProject(name);
  folders.push(path.dirname(project));
  return project;
}

async function workerOver(...projects: string[]): Promise<Worker> {
  const home = tempHome();
  folders.push(path.dirname(home));
  const worker = await spawnWorker({ home });
  workers.push(worker);
  for (const project of projects) {
    const added = await postJson(worker.port, '/api/projects', { path: project });
    assert.equal(added.status, 201, added.text);
  }
  return worker;
}

async function activity(worker: Worker, query = ''): Promise<Event[]> {
  const reply = await request(worker.port, 'GET', `/api/activity${query}`);
  assert.equal(reply.status, 200, `GET /api/activity${query}: ${reply.text}`);
  const body = reply.json as { events: Event[] };
  assert.deepEqual(Object.keys(body), ['events']);
  return body.events;
}

const STORIES: readonly Story[] = [
  { sid: 's10', status: 'committed' }, { sid: 's20', status: 'committed' }, { sid: 's30', status: 'running', step: 'code' },
];

const stamp = (time: string): string => `2026-12-15T${time}Z`;
const line = (time: string, rest: string): string => `ts=${stamp(time)} ${rest}`;
const committed = (time: string, sid: string) => line(time, `story=${sid} event=story-committed phase=coding detail="committed"`);
const started = (time: string, sid: string) => line(time, `story=${sid} event=story-started phase=coding detail="started"`);
const prOpened = (time: string, detail: string) => line(time, `event=pr-opened phase=shipping detail="${detail}"`);

const event = (time: string, project: string, fid: string, kind: string, text: string): Event =>
  ({ ts: stamp(time), project, fid, kind, text });

// Two logs whose times interleave, with 12 kept events between them. Lines the list must leave out are newer than
// the newest kept one, so any of them that got in would be first. The logs are not in time order either: a resumed
// run can write an older time after a newer one.
let both: Worker;
let alpha: string;
let beta: string;

before(async () => {
  alpha = newProject('alpha');
  beta = newProject('beta');
  addFeature(alpha, 'billing', {
    title: 'Usage billing', stories: STORIES,
    log: [
      started('09:00:00', 's10'), committed('09:20:00', 's10'), started('09:40:00', 's20'), committed('10:00:00', 's20'),
      started('10:40:00', 's30'), prOpened('10:20:00', 'PR #101'),
      line('11:00:00', 'story=s30 event=step phase=coding detail="code written"'),
      line('11:01:00', 'event=phase phase=testing detail="Prove it"'),
      line('11:02:00', 'event=review-done phase=reviewing detail="round 1: 3 findings"'),
      line('11:03:00', 'story=s30 event=interface-written phase=coding detail="approved lines written"'),
      line('11:04:00', 'event=branch-pushed phase=shipping detail="an event nobody knows"'),
      line('11:05:00', 'event=step phase=coding detail="a detail that says event=story-committed is still a step"'),
      line('11:06:00', 'event=step phase=planning detail="plan being revised before the plan gate"'),
    ],
  });
  addFeature(beta, 'search', {
    title: 'Search page', stories: STORIES,
    log: [
      started('09:10:00', 's10'), committed('09:30:00', 's10'), started('09:50:00', 's20'), committed('10:10:00', 's20'),
      started('10:30:00', 's30'), prOpened('10:50:00', 'PR 97'),
    ],
  });
  // No valid time: no `ts=` at all, a word in its place, and a date that does not exist. Then a line of noise.
  fs.appendFileSync(path.join(beta, 'tasks', 'features', 'search', 'progress.log'), [
    '[harness] feature=search story=s30 event=story-committed phase=coding detail="no time"',
    '[harness] ts=yesterday feature=search story=s30 event=story-committed phase=coding detail="not a time"',
    '[harness] ts=2026-13-45T99:99:99Z feature=search story=s30 event=story-committed phase=coding detail="no such time"',
    'not a progress line at all',
    '',
  ].join('\r\n'));
  both = await workerOver(alpha, beta);
});

const NEWEST_8: readonly Event[] = [
  event('10:50:00', 'beta', 'search', 'pr', 'Search page opened PR #97'),
  event('10:40:00', 'alpha', 'billing', 'live', 'Usage billing started story 3'),
  event('10:30:00', 'beta', 'search', 'live', 'Search page started story 3'),
  event('10:20:00', 'alpha', 'billing', 'pr', 'Usage billing opened PR #101'),
  event('10:10:00', 'beta', 'search', 'done', 'Search page: story 2 committed'),
  event('10:00:00', 'alpha', 'billing', 'done', 'Usage billing: story 2 committed'),
  event('09:50:00', 'beta', 'search', 'live', 'Search page started story 2'),
  event('09:40:00', 'alpha', 'billing', 'live', 'Usage billing started story 2'),
];

test('newest 8 events, in plain words (AC3)', async () => {
  // Of the 12 kept events the four oldest (09:00 to 09:30) are left out: the ninth is the 09:30 one.
  assert.deepEqual(await activity(both), NEWEST_8);
});

test('?project= gives that project\'s newest 8 (AC3, AC4)', async () => {
  // Alpha has six kept events, two of them older than anything in the list over both projects.
  assert.deepEqual(await activity(both, '?project=alpha'), [
    event('10:40:00', 'alpha', 'billing', 'live', 'Usage billing started story 3'),
    event('10:20:00', 'alpha', 'billing', 'pr', 'Usage billing opened PR #101'),
    event('10:00:00', 'alpha', 'billing', 'done', 'Usage billing: story 2 committed'),
    event('09:40:00', 'alpha', 'billing', 'live', 'Usage billing started story 2'),
    event('09:20:00', 'alpha', 'billing', 'done', 'Usage billing: story 1 committed'),
    event('09:00:00', 'alpha', 'billing', 'live', 'Usage billing started story 1'),
  ]);
});

test('an unknown project is 404 and a bad id 400, as on the board (AC3)', async () => {
  const get = (query: string) => request(both.port, 'GET', `/api/activity${query}`);
  const known = await get('?project=alpha');
  assert.equal(known.status, 200, known.text);
  const unknown = await get('?project=gamma');
  assert.equal(unknown.status, 404, unknown.text);
  assert.deepEqual(unknown.json, { error: 'unknown project: gamma' });
  for (const bad of ['..%2F..', 'a%20b', '']) {
    const reply = await get(`?project=${bad}`);
    assert.equal(reply.status, 400, `?project=${bad}: ${reply.text}`);
    assert.deepEqual(reply.json, { error: 'project must be a project id' });
  }
});

test('the wrong caller is refused: another method, Origin or Host (AC3)', async () => {
  const get = (method: string, headers?: Record<string, string>) =>
    request(both.port, method, '/api/activity', headers === undefined ? {} : { headers });
  const refused = (reply: Reply, status: number) => {
    assert.equal(reply.status, status, reply.text);
    assert.ok(!reply.text.includes('Usage billing'), 'no event is in a refusal');
  };
  const app = await get('GET', { origin: 'app://harness' });
  assert.equal(app.status, 200, app.text);
  assert.ok(app.text.includes('Usage billing'), 'the events are there to be refused');
  assert.equal(app.headers['access-control-allow-origin'], 'app://harness');
  assert.equal(app.headers['vary'], 'Origin');

  for (const method of ['POST', 'PUT', 'DELETE']) {
    const reply = await get(method);
    refused(reply, 405);
    assert.equal(reply.headers['allow'], 'GET');
  }
  for (const origin of ['http://example.invalid', 'null', 'app://other']) {
    const reply = await get('GET', { origin });
    refused(reply, 403);
    assert.equal(reply.headers['access-control-allow-origin'], undefined);
  }
  refused(await get('GET', { host: 'example.invalid' }), 403);
});

test('a resumed, started, paused and finished run each say so in words (AC3)', async () => {
  const project = newProject('gamma');
  addFeature(project, 'exports', {
    title: 'CSV export', stories: STORIES,
    log: [
      line('08:00:00', 'event=run-started phase=planning detail="3 stories"'),
      line('08:10:00', 'story=s10 event=run-paused phase=coding detail="pause-1: commands without an allow rule"'),
      line('08:20:00', 'event=run-resumed phase=coding detail="pause-1 answered"'),
      line('08:30:00', 'event=run-finished phase=shipping detail="PR #102 open"'),
      prOpened('08:40:00', 'opened'),
    ],
  });
  const worker = await workerOver(project);
  const events = await activity(worker);
  assert.deepEqual(events.map((e) => [e.ts, e.kind]), [
    [stamp('08:40:00'), 'pr'], [stamp('08:30:00'), 'done'], [stamp('08:20:00'), 'live'], [stamp('08:10:00'), 'ask'],
    [stamp('08:00:00'), 'live'],
  ]);
  const [pr, ...rest] = events.map((e) => e.text) as [string, ...string[]];
  // No number in the line: none is made up.
  assert.match(pr, /^CSV export opened (a )?PR$/);
  assert.deepEqual(rest, ['CSV export finished', 'CSV export resumed', 'CSV export is waiting for you', 'CSV export started']);
});

// A stuck story writes both lines: `story-stuck` for the story and `run-paused` for the wait. The number of tries is in
// no line, and the reason is not shown.
test('a stuck story is its own event, beside the pause, without the detail (AC3)', async () => {
  const project = newProject('theta');
  addFeature(project, 'search', {
    title: 'Search page', stories: STORIES,
    log: [
      line('04:00:00', 'story=s20 event=story-stuck phase=coding detail="SAMPLE_KEY is missing from .env.test"'),
      line('04:01:00', 'event=run-paused phase=coding detail="pause-1: SAMPLE_KEY is missing"'),
      line('04:02:00', 'story=s30 event=story-stuck phase=testing detail=""'),
    ],
  });
  const worker = await workerOver(project);
  assert.deepEqual(await activity(worker), [
    event('04:02:00', 'theta', 'search', 'stuck', 'Search page stuck on story 3'),
    event('04:01:00', 'theta', 'search', 'ask', 'Search page is waiting for you'),
    event('04:00:00', 'theta', 'search', 'stuck', 'Search page stuck on story 2'),
  ]);
});

// A run can write two lines in one second: the one written later is the newer event.
test('of two events with one time, the later line comes first (AC3)', async () => {
  const project = newProject('iota');
  addFeature(project, 'themes', {
    title: 'Themes', stories: STORIES,
    log: [prOpened('03:00:00', 'PR #7'), line('03:00:00', 'event=run-finished phase=shipping detail="PR #7 open"')],
  });
  const worker = await workerOver(project);
  assert.deepEqual(await activity(worker), [
    event('03:00:00', 'iota', 'themes', 'done', 'Themes finished'),
    event('03:00:00', 'iota', 'themes', 'pr', 'Themes opened PR #7'),
  ]);
});

// The shapes in which real progress logs record that the plan gate was shown: there is no event of its own, only a
// `step` or a `run-paused` line whose detail says so.
test('the plan gate being shown is an event, from a step or a pause line (AC3)', async () => {
  const project = newProject('delta');
  const shapes = [
    'event=step phase=planning detail="plan gate shown: 4 stories, 27 criteria"',
    'event=run-paused phase=planning detail="plan gate shown, waiting for answers"',
    'event=run-paused phase=planning detail="Plan gate shown: 5 stories, 69 questions"',
    'event=run-paused phase=planning detail="Revised plan gate shown: 8 stories, one push at the end"',
    'event=step phase=planning detail="plan checks passed, gate shown"',
  ];
  addFeature(project, 'themes', {
    title: 'Themes', approved: false,
    log: [
      line('07:00:00', 'event=step phase=planning detail="brief and goals saved, planner starting"'),
      ...shapes.map((shape, i) => line(`07:0${i + 1}:00`, shape)),
      line('07:30:00', 'event=step phase=planning detail="owner answered every question; plan being revised"'),
    ],
  });
  // The same words in a step of another phase, and in another planning event, show no gate.
  fs.appendFileSync(path.join(project, 'tasks', 'features', 'themes', 'progress.log'), [
    'event=step phase=coding detail="e2e gate shown failing"',
    'event=review-done phase=planning detail="plan gate shown: checked"',
  ].map((rest) => `[harness] ${line('07:40:00', rest)}\n`).join(''));
  const worker = await workerOver(project);
  const events = await activity(worker);
  // One event a line, also for a `run-paused` one: it is not told a second time as a wait.
  assert.deepEqual(events, [5, 4, 3, 2, 1].map((i) =>
    event(`07:0${i}:00`, 'delta', 'themes', 'ask', 'Themes: plan ready for you')));
});

test('a Feature or story without a title still reads well, and a title is returned as it is (AC3)', async () => {
  const project = newProject('epsilon');
  const hostile = '<img src=x onerror=window.sample=1>';
  addFeature(project, 'markup', { title: hostile, stories: STORIES, log: [committed('06:00:00', 's20')] });
  addFeature(project, 'bare', { stories: STORIES, log: [committed('06:10:00', 's10'), started('06:20:00', 's99')] });
  const state = path.join(project, 'tasks', 'features', 'bare', 'feature-state.md');
  // Neither the Feature nor its stories have a title.
  fs.writeFileSync(state, fs.readFileSync(state, 'utf8').replace(/^title: .*\n/m, '').replace(/ title=Title of s\d+/g, ''));
  const worker = await workerOver(project);
  const events = await activity(worker);
  assert.deepEqual(events.map((e) => [e.fid, e.ts]), [
    ['bare', stamp('06:20:00')], ['bare', stamp('06:10:00')], ['markup', stamp('06:00:00')],
  ]);
  const [unlisted, first, marked] = events.map((e) => e.text) as [string, string, string];
  assert.equal(marked, `${hostile}: story 2 committed`);
  assert.match(first, /^[^\s:].*: story 1 committed$/);
  assert.match(unlisted, /^[^\s:].* started (a )?story$/, 'a story the state does not list has no number');
  for (const text of [first, unlisted]) assert.doesNotMatch(text, /undefined|null|NaN| {2}|story 0/);
});

test('a linked Feature folder is not read (AC3)', async () => {
  const project = newProject('zeta');
  const elsewhere = newProject('outside');
  addFeature(project, 'real', { title: 'Real feature', stories: STORIES, log: [committed('05:00:00', 's10')] });
  addFeature(elsewhere, 'linked', { title: 'Linked feature', stories: STORIES, log: [committed('05:10:00', 's10')] });
  // A junction needs no privilege on Windows; elsewhere the type is ignored.
  fs.symlinkSync(
    path.join(elsewhere, 'tasks', 'features', 'linked'), path.join(project, 'tasks', 'features', 'linked'), 'junction',
  );
  const worker = await workerOver(project);
  assert.deepEqual(await activity(worker), [event('05:00:00', 'zeta', 'real', 'done', 'Real feature: story 1 committed')]);
});

test('with no project, or nothing that happened, the list is empty (AC3)', async () => {
  const none = await workerOver();
  assert.deepEqual(await activity(none), []);
  const project = newProject('eta');
  addFeature(project, 'quiet', { title: 'Quiet' });
  const worker = await workerOver(project);
  assert.deepEqual(await activity(worker), []);
});
