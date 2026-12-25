// <home>/pull-requests.json: the last answer about each Feature branch's PRs, so that it is still there after a restart.
// A file that cannot be read is said on the board and made again.
import fs from 'node:fs';
import path from 'node:path';
import { stripBom } from './common.js';
import { withLock } from './lock.js';
import { writeFileAtomic } from './settings.js';

export type PrState = 'open' | 'merged' | 'closed';

export interface Pr {
  readonly number: number;
  readonly state: PrState;
  // The last commit of the PR.
  readonly headSha: string;
  // The branch it goes into; null when the script does not say.
  readonly base: string | null;
  readonly createdAt: string | null;
  readonly mergedAt: string | null;
}

export interface PrAnswer {
  readonly prs: readonly Pr[];
  // When it was asked (ms).
  readonly asked: number;
  // False when only the merged PRs were listed (get-merged-pr.sh): whether one is open is then not known from it.
  readonly complete: boolean;
}

export interface StoredAnswer extends PrAnswer {
  // The project's folder.
  readonly project: string;
  readonly branch: string;
}

export interface PrsRead {
  readonly answers: readonly StoredAnswer[];
  readonly problem?: string;
}

const fileOf = (home: string): string => path.join(home, 'pull-requests.json');

export const isPrState = (value: unknown): value is PrState => value === 'open' || value === 'merged' || value === 'closed';

const textOrNull = (value: unknown): boolean => value === null || typeof value === 'string';

export function isPr(value: unknown): value is Pr {
  const pr = value as Partial<Record<keyof Pr, unknown>> | null;
  return Number.isInteger(pr?.number) && isPrState(pr?.state) && typeof pr?.headSha === 'string' &&
    textOrNull(pr.base) && textOrNull(pr.createdAt) && textOrNull(pr.mergedAt);
}

function isStored(value: unknown): value is StoredAnswer {
  const entry = value as Partial<Record<keyof StoredAnswer, unknown>> | null;
  return typeof entry?.project === 'string' && typeof entry.branch === 'string' && typeof entry.asked === 'number' &&
    typeof entry.complete === 'boolean' && Array.isArray(entry.prs) && entry.prs.every(isPr);
}

const unreadable = (why: string): PrsRead =>
  ({ answers: [], problem: `pull-requests.json in the worker home cannot be read (${why}); it is made again` });

export function readPrsFile(home: string): PrsRead {
  try {
    const parsed = JSON.parse(stripBom(fs.readFileSync(fileOf(home), 'utf8'))) as { answers?: unknown } | null;
    if (!Array.isArray(parsed?.answers) || !parsed.answers.every(isStored)) return unreadable('not understood');
    return { answers: parsed.answers };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' ? { answers: [] } : unreadable(code ?? 'not valid JSON');
  }
}

// Puts one answer in the file, keeping those of other branches and of other workers on the home. A file that cannot be
// read is made again from `known`, the answers this worker has; why it could not be read is given back.
export function writePrsAnswer(home: string, answer: StoredAnswer, known: readonly StoredAnswer[]): string | undefined {
  return withLock(fileOf(home), () => {
    const read = readPrsFile(home);
    const kept = read.problem === undefined ? read.answers : known;
    const others = kept.filter((a) => a.project !== answer.project || a.branch !== answer.branch);
    writeFileAtomic(fileOf(home), JSON.stringify({ answers: [...others, answer] }, null, 2));
    return read.problem;
  });
}
