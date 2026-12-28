// What a card that needs you carries. The sentences are the plan's and the prototype's, written by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildBoard } from '../lib/board.js';
import type { Board } from '../lib/board.js';
import { MINUTE, T0, addFeature, atStep, cardOf, emptyProject, question } from './board-world.js';
import type { Story } from './board-world.js';
import { cleanup } from './helpers.js';

const ANSWERS = [
  { id: 'home', label: "That version's home", recommended: true },
  { id: 'search', label: 'A search page', recommended: false },
];
const FIVE: readonly Story[] = [1, 2, 3, 4, 5].map((n) => ({ sid: `s${n}0`, status: 'pending' as const }));

const boardOf = (project: string): Promise<Board> =>
  buildBoard([{ id: 'proj', path: project }], { now: new Date(T0 + 5 * MINUTE), workerRuns: new Set() });

// A plan whose Coverage table has these "Mapped to" cells; a later table is not part of it.
const plan = (mapped: readonly string[]): string => [
  '# Plan', '', '## Coverage', '', '| Id | Requirement | Mapped to |', '|---|---|---|',
  ...mapped.map((m, i) => `| R${i + 1} | Requirement ${i + 1} | ${m} |`),
  '', '## Story #s10 — First', '', '| Name | Value |', '|---|---|', '| R9 | |', '',
].join('\n');

test('a question carries its text, how many are open and its answers, recommended first (AC5)', async () => {
  const project = emptyProject('proj');
  try {
    addFeature(project, 'asks', {
      stories: atStep('code'),
      questions: [question('q1', 'Answered already?', 'home'), question('q2', 'Where should the jump go?'), question('q3', 'And then?')],
    });
    const need = cardOf(await boardOf(project), 'asks').need;
    assert.equal(need?.kind, 'question');
    assert.equal(need?.text, 'Where should the jump go?');
    assert.match(need?.body ?? '', /1 of 2 open questions/);
    assert.deepEqual(need?.answers, ANSWERS);
  } finally {
    cleanup(path.dirname(project));
  }
});

test('a plan gate counts its stories, its spec lines and its open questions (AC5)', async () => {
  const project = emptyProject('proj');
  const gate = (fid: string, mapped: readonly string[], questions: readonly unknown[]) =>
    addFeature(project, fid, { approved: false, stories: FIVE, plan: plan(mapped), questions });
  try {
    gate('covered', ['#s10 AC1', 'Out of scope — a later Feature has it'], [question('q1', 'Which?')]);
    gate('gaps', ['#s10 AC1', '', 'TBD'], [question('q1', 'Which?')]);
    gate('answered', ['#s10 AC1'], [question('q1', 'Which?', 'home')]);
    const board = await boardOf(project);
    for (const fid of ['covered', 'gaps', 'answered']) {
      assert.equal(cardOf(board, fid).need?.kind, 'planGate', fid);
      assert.deepEqual(cardOf(board, fid).need?.answers, [], `${fid}: a plan gate has no answer buttons`);
    }
    assert.equal(cardOf(board, 'covered').need?.body, '5 stories, every spec line covered. 1 question still open.');
    assert.match(cardOf(board, 'gaps').need?.body ?? '', /^5 stories, 2 spec lines not covered\. 1 question still open\.$/);
    assert.equal(cardOf(board, 'answered').need?.body, '5 stories, every spec line covered. All questions answered.');
  } finally {
    cleanup(path.dirname(project));
  }
});

test('a stuck story carries the detail of its story-stuck line, or "Stuck" (AC5)', async () => {
  const project = emptyProject('proj');
  const stories: readonly Story[] = [{ sid: 's10', status: 'committed' }, { sid: 's20', status: 'stuck' }];
  try {
    addFeature(project, 'cause', {
      stories,
      log: [
        'story=s20 event=step phase=coding detail="tests written"',
        'story=s20 event=story-stuck phase=coding detail="failed 3 times: SAMPLE_KEY is missing from .env.test"',
        'story=s10 event=step phase=coding detail="about another story"',
      ],
    });
    addFeature(project, 'silent', { stories, log: ['story=s20 event=story-stuck phase=coding'] });
    const board = await boardOf(project);
    assert.equal(cardOf(board, 'cause').need?.kind, 'stuck');
    assert.equal(cardOf(board, 'cause').need?.body, 'failed 3 times: SAMPLE_KEY is missing from .env.test');
    assert.deepEqual(cardOf(board, 'cause').need?.answers, []);
    assert.equal(cardOf(board, 'silent').need?.body, 'Stuck');
  } finally {
    cleanup(path.dirname(project));
  }
});

test("only the Coverage section's first table is counted, and nothing inside a code fence (AC5)", async () => {
  const project = emptyProject('proj');
  const table = (mapped: string): readonly string[] => ['| Id | Requirement | Mapped to |', '|---|---|---|', `| R1 | One | ${mapped} |`];
  const gate = (fid: string, lines: readonly string[]) =>
    addFeature(project, fid, { approved: false, stories: FIVE, plan: ['# Plan', '', ...lines, ''].join('\n') });
  try {
    gate('notes', ['## Coverage', '', ...table('#s10 AC1'), '', 'Notes:', '', '| Note | Why |', '|---|---|', '| a | b |']);
    gate('fenced', ['## Coverage', '', '```', ...table(''), '```', '', ...table('#s10 AC1')]);
    gate('fenced-heading', ['```', '## Coverage', '', ...table(''), '```', '', '## Coverage', '', ...table('#s10 AC1')]);
    const board = await boardOf(project);
    const covered = '5 stories, every spec line covered. All questions answered.';
    assert.deepEqual(['notes', 'fenced', 'fenced-heading'].map((fid) => cardOf(board, fid).need?.body), [covered, covered, covered]);
  } finally {
    cleanup(path.dirname(project));
  }
});

test('a card that needs nothing has need null (AC5)', async () => {
  const project = emptyProject('proj');
  try {
    addFeature(project, 'ready', {});
    addFeature(project, 'code', { stories: atStep('code') });
    const board = await boardOf(project);
    assert.equal(cardOf(board, 'ready').need, null);
    assert.equal(cardOf(board, 'code').need, null);
  } finally {
    cleanup(path.dirname(project));
  }
});

const idsOf = (board: Board, fid: string): readonly string[] | undefined => {
  const ids = cardOf(board, fid).need?.ids;
  return ids === undefined ? undefined : [...ids].sort();
};

test('a need carries one lasting id for each open question, plan gate and stuck story (AC3)', async () => {
  const project = emptyProject('proj');
  const stories: readonly Story[] = [{ sid: 's10', status: 'stuck' }, { sid: 's20', status: 'stuck' }];
  const line = (sid: string, ts: string) => `ts=${ts} story=${sid} event=story-stuck phase=coding detail="x"`;
  const gate = (plan: string) =>
    addFeature(project, 'gate', { approved: false, stories: FIVE, plan, questions: [question('q9', 'Which?')] });
  try {
    addFeature(project, 'asks', {
      stories: atStep('code'),
      questions: [question('q1', 'Answered?', 'home'), question('q2', 'Where?'), question('q3', 'And then?')],
    });
    gate('# Plan\n');
    addFeature(project, 'stuck', {
      stories,
      log: [line('s10', '2026-12-10T10:00:00Z'), line('s20', '2026-12-10T10:01:00Z'), line('s10', '2026-12-10T10:02:00Z')],
    });
    const board = await boardOf(project);
    assert.deepEqual(idsOf(board, 'asks'), ['proj/asks/question:q2', 'proj/asks/question:q3']);
    assert.deepEqual(idsOf(board, 'gate'), ['proj/gate/planGate', 'proj/gate/question:q9']);
    // s10 got stuck a second time: its latest line gives the id.
    assert.deepEqual(idsOf(board, 'stuck'), [
      'proj/stuck/stuck:s10:2026-12-10T10:02:00Z', 'proj/stuck/stuck:s20:2026-12-10T10:01:00Z',
    ]);
    gate('# Plan\n\nEdited while it waits.\n');
    assert.deepEqual(idsOf(await boardOf(project), 'gate'), ['proj/gate/planGate', 'proj/gate/question:q9']);
  } finally {
    cleanup(path.dirname(project));
  }
});

test('waiting on you carries the last message (AC2)', async () => {
  const project = emptyProject('proj');
  const message = 'Shall I keep the <b>old</b> names?';
  try {
    addFeature(project, 'asks', { title: 'Asking feature', stories: atStep('code') });
    const boardWith = (lastMessage: string) => buildBoard([{ id: 'proj', path: project }], {
      now: new Date(T0 + 5 * MINUTE), workerRuns: new Set(['proj/asks']), live: new Map([['proj/asks', { kind: 'waiting', lastMessage }]]),
    });
    const board = await boardWith(message);
    const need = cardOf(board, 'asks').need;
    assert.deepEqual([need?.kind, need?.text, need?.answers], ['waiting', message, []]);
    assert.equal(need?.ids.length, 1);
    assert.match(need?.ids[0] ?? '', /^proj\/asks\//);
    assert.deepEqual(idsOf(await boardWith(message), 'asks'), need?.ids, 'the same wait keeps its id');
    assert.notDeepEqual(idsOf(await boardWith('And the new ones?'), 'asks'), need?.ids, 'another wait has another id');
  } finally {
    cleanup(path.dirname(project));
  }
});
