// POST /api/features/<project>/<fid>/plan, .../answers, .../revise and .../approve. Answers and the approval are
// written only by the project's own questions.js and feature-state.js.
import type { IncomingMessage } from 'node:http';
import { loadFeature } from './board-files.js';
import { checkedFolder } from './feature-file.js';
import { gateOf, notInPlan, openIds } from './gate.js';
import { allows, HttpError, readJsonBody, sendJson } from './http-json.js';
import { answerQuestion, approvePlan, hideGate, isLive, showGate } from './implement-scripts.js';
import type { Project } from './projects.js';
import { readQueue } from './queue.js';
import { readTrackerItems } from './readers/tracker-local.js';
import type { Question } from './readers/questions.js';
import { inTerminal, ownOrUntouched, workedOn } from './run-control.js';
import { questionsOf } from './run-questions.js';
import { actionPath, featureOf } from './run-routes.js';
import type { RunRouteRequest } from './run-routes.js';
import type { Runs } from './runs.js';
import { entryOf, readRuns, runKey, updateRun, usableRuns } from './runs-file.js';
import type { RunEntry } from './runs-file.js';
import type { Scheduler } from './scheduler.js';
import { featureOver } from './slots.js';

const ANSWER_BYTES = 8 * 1024;

export interface GateContext {
  readonly home: string;
  readonly runs: Runs;
  readonly scheduler: Scheduler;
}

interface Target extends GateContext {
  readonly project: Project;
  readonly fid: string;
}

interface Answer {
  readonly question: string;
  readonly option?: string;
  readonly custom?: string;
}

const refuse = (why: string): HttpError => new HttpError(409, why);
const bad = (why: string): HttpError => new HttpError(400, why);

const savedOf = ({ home, project, fid }: Target): RunEntry | undefined =>
  entryOf(readRuns(home), { project: project.id, fid });

const headerOf = ({ project, fid }: Target): Readonly<Record<string, string>> =>
  loadFeature(project.path, project.id, fid).value?.state.header ?? {};

// A Feature a terminal owns is left alone, as by the run controls, with one difference: a plan that a terminal left at
// its gate, where no story has run, is answered here once that session has gone quiet. A control needs a build of the
// worker's and has no such case.
async function refuseTerminal(target: Target): Promise<void> {
  const { project, fid } = target;
  if (ownOrUntouched(project, fid, savedOf(target))) return;
  if (!workedOn(project, fid) && !(await isLive(project, fid))) return;
  throw inTerminal(fid);
}

// A closed task has nothing to plan, and a run for anything but a Feature never reaches a plan gate. A Feature with no
// local task file is taken at its folder's word.
function refuseUnplannable({ project, fid }: Target): void {
  const item = readTrackerItems(project.path).find((i) => i.id === fid);
  if (item?.state === 'closed') throw refuse(`the task of ${fid} is closed`);
  if (item !== undefined && item.type !== 'Feature') throw refuse(`${fid} is not a Feature: only a Feature is planned`);
}

async function plan(target: Target): Promise<number> {
  refuseUnplannable(target);
  const header = headerOf(target);
  if (header['plan-approved'] === 'yes') throw refuse(`the plan of ${target.fid} is already approved`);
  if (header['gate-shown'] === 'yes') throw refuse(`the plan of ${target.fid} is already written: answer its questions and approve it`);
  return target.scheduler.add(target.project, target.fid, 'plan');
}

async function revise(target: Target): Promise<number> {
  const { project, fid, scheduler } = target;
  const header = headerOf(target);
  if (header['plan-approved'] === 'yes') throw refuse(`the plan of ${fid} is already approved`);
  if (header['gate-shown'] !== 'yes') throw refuse(`no plan gate of ${fid} has been shown, so there is nothing to update`);
  // Before it is queued, so that no resume can take the shown gate as the approval while the update waits.
  return scheduler.add(project, fid, 'plan', async () => {
    keepSlotFree(target);
    await hideGate(project, fid);
    return () => showGate(project, fid);
  });
}

// The gate is shown, so the last planning run holds no slot, and must not again once the gate is hidden. One that had
// not ended at its gate itself has worked no typed answer in.
function keepSlotFree(target: Target): void {
  const saved = savedOf(target);
  if (saved?.kind !== 'plan' || saved.state !== 'ended' || saved.reached === true) return;
  updateRun(target.home, saved, { reached: true, asked: undefined, control: undefined, why: undefined });
}

// The approval, written by feature-state.js, which refuses an open question by itself.
async function writeApproval(target: Target): Promise<void> {
  const { project, fid } = target;
  const { questions } = questionsOf(project.path, fid);
  const typed = notInPlan(project, fid, questions, headerOf(target)['gate-shown'] === 'yes', savedOf(target));
  if (typed.length > 0 && openIds(questions).length === 0) {
    throw refuse(`the typed answer to ${typed.join(', ')} is not in the plan yet: update the plan first`);
  }
  await approvePlan(project, fid);
}

async function approve(target: Target): Promise<number> {
  const { home, project, fid, runs, scheduler } = target;
  if (runs.active(project.id, fid)) throw refuse(`a run is already on: ${fid}`);
  if (readQueue(home).items.some((e) => runKey(e.project, e.fid) === runKey(project.id, fid))) throw refuse(`${fid} is already in Up next`);
  if (headerOf(target)['plan-approved'] !== 'yes') await writeApproval(target);
  else {
    // Approved and never built: the approval was written and the queue was not. What a planning run that approved itself
    // went on to build does not count, while that run is still the saved one.
    const built = workedOn(project, fid) && savedOf(target)?.unapproved !== true;
    if (featureOver(project, fid) || built) throw refuse(`${fid} is already approved and has been built`);
  }
  return scheduler.add(project, fid, undefined, undefined, true);
}

function answerOf(body: unknown): Answer {
  const { question, option, custom } = (body ?? {}) as Readonly<Record<string, unknown>>;
  const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && !value.includes('\0');
  if (!text(question)) throw bad('the body must name the question');
  if ((option === undefined) === (custom === undefined)) throw bad('give exactly one of "option" or "custom"');
  if (option !== undefined) {
    if (!text(option)) throw bad('"option" must be the id of an option');
    return { question, option };
  }
  if (!text(custom)) throw bad('the typed answer is empty or is not text');
  if (Buffer.byteLength(custom) > ANSWER_BYTES) throw bad('the typed answer is over 8 KB');
  return { question, custom };
}

function questionNamed({ project, fid }: Target, id: string): Question {
  const { questions, warnings } = questionsOf(project.path, fid);
  if (warnings.length > 0) throw refuse(`the questions of ${fid} cannot be read: ${warnings.join('; ')}`);
  const found = questions.find((q) => q.id === id);
  if (found === undefined) throw new HttpError(404, `no such question: ${id}`);
  return found;
}

// Saves one answer. With no question left open, a run that waited for it is carried on, and any later answer tries again
// for one that could not be.
async function answer(target: Target, given: Answer) {
  const { project, fid, runs } = target;
  const wasOpen = questionNamed(target, given.question).answer === null;
  await answerQuestion(project, fid, given);
  const open = openIds(questionsOf(project.path, fid).questions);
  if (open.length === 0) await runs.answered(project, fid, wasOpen);
  return gateOf(project, fid, savedOf(target));
}

const QUEUED = { plan, revise, approve } as const;
const ACTIONS: ReadonlySet<string> = new Set([...Object.keys(QUEUED), 'answers']);

// A Feature that has only its task file is known too; a folder that may not be read is never one.
function projectOf({ home }: GateContext, projectId: string, fid: string): Project {
  return featureOf(home, projectId, fid, (project) =>
    checkedFolder(project.path, 'features', fid).warning === undefined &&
    readTrackerItems(project.path).some((i) => i.id === fid));
}

// The handler of the four routes; false when the path is none of them, and nothing has been answered then.
export function createGateRoutes(context: GateContext, bodyLimit: number) {
  // One at a time for each Feature, so that no answer is lost and nothing is queued twice.
  let last: ReadonlyMap<string, Promise<unknown>> = new Map();
  const inTurn = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const next = (last.get(key) ?? Promise.resolve()).then(work, work);
    last = new Map([...last, [key, next.catch(() => undefined)]]);
    return next;
  };
  return async (request: RunRouteRequest, req: IncomingMessage): Promise<boolean> => {
    const path = actionPath(request.rest, (action) => ACTIONS.has(action));
    if (path === null) return false;
    const { projectId, fid, action } = path;
    const { res } = request;
    if (!allows(res, request.method, 'POST')) return true;
    const target: Target = { ...context, project: projectOf(context, projectId, fid), fid };
    const given = action === 'answers' ? answerOf(await readJsonBody(req, bodyLimit)) : null;
    const reply = await inTurn(runKey(projectId, fid), async () => {
      // All but an answer start or approve something, and while runs.json cannot be used, that reason is the one to give.
      if (given === null) usableRuns(context.home);
      await refuseTerminal(target);
      if (given !== null) return { status: 200, body: await answer(target, given) };
      return { status: 202, body: { position: await QUEUED[action as keyof typeof QUEUED](target) } };
    });
    sendJson(res, reply.status, reply.body);
    return true;
  };
}
