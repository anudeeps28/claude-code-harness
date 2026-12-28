// What the saved steps say of each agent. A busy run has tens of thousands of steps and the run screen asks again
// and again, so only what was appended since the last look is read.
import fs from 'node:fs';
import path from 'node:path';
import { eachLine, openSteps, recordOf } from './steps-file.js';
import type { StepRecord } from './step-record.js';

export interface AgentSteps {
  // The number of its first step, for the order the agents first worked in.
  readonly first: number;
  // Its latest step, and the run that saved it.
  readonly ts: string;
  readonly step: string | null;
}

// The reviewers of one type that are at work together, or were last.
export interface Round {
  // The run they are of: a run that is carried on counts its own reviewers only.
  readonly run: string;
  readonly story: string | null;
  readonly ids: readonly string[];
  // No other sub-agent has worked since.
  readonly open: boolean;
}

export interface StepSummary {
  readonly agents: ReadonlyMap<string, AgentSteps>;
  // The newest round of each reviewer type.
  readonly rounds: ReadonlyMap<string, Round>;
  // The agent of the latest step; null with no step.
  readonly last: string | null;
  // The run of the latest step.
  readonly run: string | null;
}

export const isReviewer = (agent: string): boolean => agent.endsWith('reviewer');

const EMPTY: StepSummary = { agents: new Map(), rounds: new Map(), last: null, run: null };

function roundsAfter(rounds: ReadonlyMap<string, Round>, { agent, agentId, story, run }: StepRecord): ReadonlyMap<string, Round> {
  if (agent === 'orchestrator') return rounds;
  const closed = new Map([...rounds].map(([type, round]) => [type, type === agent ? round : { ...round, open: false }]));
  if (!isReviewer(agent)) return closed;
  const held = rounds.get(agent);
  const ids = held?.open === true && held.run === run && held.story === story ? held.ids : [];
  const id = agentId ?? agent;
  return closed.set(agent, { run, story, ids: ids.includes(id) ? ids : [...ids, id], open: true });
}

function after(summary: StepSummary, record: StepRecord): StepSummary {
  const { agent, ts, step, n } = record;
  if (typeof agent !== 'string') return summary;
  const first = summary.agents.get(agent)?.first ?? n;
  return {
    agents: new Map(summary.agents).set(agent, { first, ts, step }),
    rounds: roundsAfter(summary.rounds, record),
    last: agent,
    run: record.run,
  };
}

interface Seen {
  // Where the last whole line read ends, and the bytes just before it.
  readonly offset: number;
  readonly tail: Buffer;
  readonly summary: StepSummary;
}

const TAIL = 256;
const NOTHING: Seen = { offset: 0, tail: Buffer.alloc(0), summary: EMPTY };
let cache: ReadonlyMap<string, Seen> = new Map();

function bytesBefore(fd: number, offset: number): Buffer {
  const bytes = Buffer.alloc(Math.min(offset, TAIL));
  fs.readSync(fd, bytes, 0, bytes.length, offset - bytes.length);
  return bytes;
}

// The file was only appended to since it was seen: a shorter or rewritten one is read from its start.
const grown = (fd: number, seen: Seen): boolean =>
  fs.fstatSync(fd).size >= seen.offset && bytesBefore(fd, seen.offset).equals(seen.tail);

export function stepSummary(projectDir: string, fid: string): StepSummary {
  const fd = openSteps(projectDir, fid);
  if (fd === null) return EMPTY;
  const key = path.join(projectDir, fid);
  try {
    const held = cache.get(key);
    const seen = held !== undefined && grown(fd, held) ? held : NOTHING;
    let summary = seen.summary;
    const offset = eachLine(fd, seen.offset, (line) => {
      const record = recordOf(line);
      if (record !== null) summary = after(summary, record);
    });
    cache = new Map(cache).set(key, { offset, tail: bytesBefore(fd, offset), summary });
    return summary;
  } finally {
    fs.closeSync(fd);
  }
}
