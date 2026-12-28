// What the saved steps say of each agent, read a part at a time (story 6jFMvcxCQQRv25q2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stepSummary } from '../lib/step-summary.js';
import { cleanup, makeFolder, tempDir } from './helpers.js';

const record = (n: number, agent: string, agentId: string | null = null): string =>
  JSON.stringify({ v: 1, n, ts: '2026-12-01T09:00:00Z', run: 'run-1', agent, agentId, story: 'S1', step: 'code' });

const lines = (...records: readonly string[]): string => records.map((r) => `${r}\n`).join('');

function withSteps(run: (file: string, read: () => ReturnType<typeof stepSummary>) => void): void {
  const project = makeFolder(tempDir('worker-summary-'), 'proj');
  const dir = path.join(project, 'tasks', 'features', 'F1');
  fs.mkdirSync(dir, { recursive: true });
  try {
    run(path.join(dir, 'steps.jsonl'), () => stepSummary(project, 'F1'));
  } finally {
    cleanup(path.dirname(project));
  }
}

const names = (summary: ReturnType<typeof stepSummary>) => [...summary.agents.keys()].sort();

test('AC1 a second review round after a finished one is counted by itself', () => {
  withSteps((file, read) => {
    fs.writeFileSync(file, lines(
      record(1, 'story-reviewer', 'v1'), record(2, 'story-reviewer', 'v2'), record(3, 'story-builder', 'b1'),
      record(4, 'story-reviewer', 'v3'), record(5, 'story-reviewer', 'v4'),
    ));
    assert.deepEqual(read().rounds.get('story-reviewer')?.ids, ['v3', 'v4']);
  });
});

test('AC5 lines appended between two looks are added, and a half-written one waits for its end', () => {
  withSteps((file, read) => {
    fs.writeFileSync(file, lines(record(1, 'orchestrator')));
    assert.deepEqual(names(read()), ['orchestrator']);
    const half = record(3, 'suite-runner');
    fs.appendFileSync(file, `${record(2, 'story-builder')}\n${half.slice(0, 20)}`);
    assert.deepEqual([names(read()), read().last], [['orchestrator', 'story-builder'], 'story-builder']);
    fs.appendFileSync(file, `${half.slice(20)}\n`);
    assert.deepEqual([names(read()), read().last], [['orchestrator', 'story-builder', 'suite-runner'], 'suite-runner']);
  });
});

test('AC5 a rewritten, shortened or deleted file is read as it now is', () => {
  withSteps((file, read) => {
    fs.writeFileSync(file, lines(record(1, 'orchestrator'), record(2, 'story-builder')));
    read();
    fs.writeFileSync(file, lines(record(1, 'prover'), record(2, 'fix-researcher'), record(3, 'fix-researcher')));
    assert.deepEqual(names(read()), ['fix-researcher', 'prover'], 'rewritten, and longer than before');
    fs.writeFileSync(file, lines(record(1, 'suite-runner')));
    assert.deepEqual(names(read()), ['suite-runner'], 'shorter');
    fs.rmSync(file);
    assert.deepEqual([names(read()), read().last], [[], null]);
  });
});
