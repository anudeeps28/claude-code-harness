// <home>/finished.json: the person's last answer to "Is it finished?" for each Feature, and whether a saved Yes still
// holds. Only the two button routes write it (lib/finished-routes.ts). A file that cannot be read frees nobody, is said
// on the board and is never written over.
import fs from 'node:fs';
import path from 'node:path';
import { stripBom } from './common.js';
import { HttpError } from './http-json.js';
import { withLock } from './lock.js';
import { writeFileAtomic } from './settings.js';

// What a question was asked about, and so what an answer to it covers.
export interface Covered {
  // Every story the plan had, and those of them that were not on the base branch.
  readonly stories: readonly string[];
  readonly leftOut: readonly string[];
  // The last commit of the Feature's branch, here and on origin.
  readonly tips: readonly string[];
  // The highest number of a PR of the branch that was known, or 0.
  readonly pr: number;
  // The stories the app knew were not in; a Yes to "cannot tell" may leave out others that are.
  readonly without?: readonly string[];
  // The code platform's list of PRs was known.
  readonly prListed?: boolean;
  // The `pr-opened` lines of the log, when a PR it names could not be confirmed; else 0.
  readonly logPrs?: number;
}

export interface Answer extends Covered {
  // The project's folder.
  readonly project: string;
  readonly fid: string;
  readonly answer: 'yes' | 'more';
  // When it was given (ms).
  readonly at: number;
}

// What a proof says that may end a Yes (lib/proof.ts).
export interface Now {
  readonly stories: readonly string[];
  // Those on the base branch.
  readonly there: readonly string[];
  readonly prLines?: number;
  readonly openPr: number | null;
  readonly byLog: boolean;
  readonly unread?: string;
  readonly tips?: readonly string[];
  readonly lastPr?: number;
}

export interface FinishedRead {
  readonly answers: readonly Answer[];
  readonly problem?: string;
}

const fileOf = (home: string): string => path.join(home, 'finished.json');

const areTexts = (value: unknown): boolean => Array.isArray(value) && value.every((one) => typeof one === 'string');

function isAnswer(value: unknown): value is Answer {
  const entry = value as Partial<Record<keyof Answer, unknown>> | null;
  return typeof entry?.project === 'string' && typeof entry.fid === 'string' && (entry.answer === 'yes' || entry.answer === 'more') &&
    typeof entry.at === 'number' && typeof entry.pr === 'number' && areTexts(entry.stories) && areTexts(entry.leftOut) && areTexts(entry.tips);
}

// The last thing said in the log about the file, so that each change of it is logged once and not every read.
let logged: string | undefined;

function unreadable(why: string): FinishedRead {
  const problem = `finished.json in the worker home cannot be read (${why}); no Feature is taken as finished by it until it is put right, and it is not written over`;
  if (problem !== logged) console.warn(`finished: ${problem}`);
  logged = problem;
  return { answers: [], problem };
}

function read(answers: readonly Answer[]): FinishedRead {
  logged = undefined;
  return { answers };
}

export function readFinished(home: string): FinishedRead {
  try {
    const parsed = JSON.parse(stripBom(fs.readFileSync(fileOf(home), 'utf8'))) as { answers?: unknown } | null;
    if (!Array.isArray(parsed?.answers) || !parsed.answers.every(isAnswer)) return unreadable('not understood');
    return read(parsed.answers);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' ? read([]) : unreadable(code ?? 'not valid JSON');
  }
}

const isOf = (answer: Answer, project: string, fid: string): boolean => answer.project === project && answer.fid === fid;

export function saveAnswer(home: string, answer: Answer): void {
  withLock(fileOf(home), () => {
    const { answers, problem } = readFinished(home);
    if (problem !== undefined) throw new HttpError(500, problem);
    const others = answers.filter((a) => !isOf(a, answer.project, answer.fid));
    writeFileAtomic(fileOf(home), JSON.stringify({ answers: [...others, answer] }, null, 2));
  });
}

let kept: string | null = null;

// The home whose answers count in this process.
export const keepFinishedIn = (home: string | null): void => void (kept = home);

// The Feature's last answer; `project` is its folder.
export function answerFor(project: string, fid: string): Answer | undefined {
  return kept === null ? undefined : readFinished(kept).answers.find((a) => isOf(a, project, fid));
}

// Every story that was in at the answer, and is still in the plan, still is.
const stillIn = ({ stories, leftOut }: Answer, { stories: planned, there }: Now): boolean =>
  stories.every((sid) => !planned.includes(sid) || leftOut.includes(sid) || there.includes(sid));

// A Yes holds for what it was asked about: a story added, a PR opened or a commit made since ends it, and so does work
// that is no longer on the base. What could not be told when it was given does not: a PR the log named, or a merged PR
// seen later when the list was not known.
export function yesHolds(answer: Answer, now: Now): boolean {
  const newLogPr = now.byLog && (now.prLines ?? 0) > (answer.logPrs ?? 0);
  const newMergedPr = answer.prListed !== false && (now.lastPr ?? 0) > answer.pr;
  return answer.answer === 'yes' && now.unread === undefined && now.openPr === null && !newLogPr && !newMergedPr &&
    stillIn(answer, now) && now.stories.every((sid) => answer.stories.includes(sid)) &&
    (now.tips ?? []).every((sha) => answer.tips.includes(sha));
}
