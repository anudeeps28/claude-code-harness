// POST /api/features/<project>/<fid>/finished?need=<id> and .../more?need=<id>: the person's Yes or No to "Is it
// finished?". It is saved only while that question is the one on the card, one at a time for each Feature.
import { loadFeature } from './board-files.js';
import { ASKED } from './board-types.js';
import type { BoardCard } from './board-types.js';
import { cardOrKey } from './control-routes.js';
import { readFinished, saveAnswer } from './finished-file.js';
import type { Answer } from './finished-file.js';
import { allows, HttpError, sendJson } from './http-json.js';
import type { Project } from './projects.js';
import { proveFeature } from './proof.js';
import { actionPath, featureOf } from './run-routes.js';
import type { RunRouteRequest } from './run-routes.js';
import type { Scheduler } from './scheduler.js';

const ANSWERS: Readonly<Record<string, Answer['answer']>> = { finished: 'yes', more: 'more' };
const CHANGED = 'The question on this card has changed since it was shown: look at it again';
// Well under the app's own limit, so that the app never says a press failed which is saved afterwards.
export const ANSWER_WITHIN_MS = 10_000;
const SLOW = 'GitHub is slow to answer, so nothing was saved. Press again.';

export interface FinishedAround {
  readonly scheduler: Scheduler;
  // The Feature's card as the board has it now.
  readonly card: (project: Project, fid: string) => Promise<BoardCard | undefined>;
  // The Feature's card may have changed.
  readonly changed: (project: string, fid: string) => void;
}

interface Click {
  readonly home: string;
  readonly project: Project;
  readonly fid: string;
  readonly answer: Answer['answer'];
  readonly need: string;
  // By when it is decided (ms); past it nothing is saved.
  readonly by: number;
}

// The work's result, or a 503 once the time is up. The work goes on, and what it gives then is dropped.
async function within<T>(work: Promise<T>, by: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new HttpError(503, SLOW)), Math.max(0, by - Date.now()));
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

// The need on the card once every lookup has answered, so that the card is compared with what is true now and the answer
// covers what is known now.
async function askedNow({ project, fid }: Click, { card }: FinishedAround) {
  const facts = loadFeature(project.path, project.id, fid).value;
  if (facts?.hasState === true) await proveFeature(project, facts);
  return (await card(project, fid))?.need;
}

// Saves the answer and gives back the card as it now stands.
async function take(click: Click, around: FinishedAround): Promise<unknown> {
  const { home, project, fid, answer, need, by } = click;
  const { problem } = readFinished(home);
  if (problem !== undefined) throw new HttpError(500, problem);
  const asked = await within(askedNow(click, around), by);
  const covered = asked?.[ASKED];
  if (asked?.kind !== 'finished' || covered === undefined || asked.ids[0] !== need) {
    console.warn(`finished: ${project.id}/${fid}: an answer to a question that is not on the card was refused`);
    throw new HttpError(409, CHANGED);
  }
  saveAnswer(home, { ...covered, project: project.path, fid, answer, at: Date.now() });
  // A Yes may let a waiting Feature start: the scheduler looks again at once.
  around.scheduler.runEnded();
  around.changed(project.id, fid);
  return cardOrKey(around.card, project, fid);
}

// One at a time for each Feature, so that two presses save one answer.
function inTurn(): <T>(key: string, work: () => Promise<T>) => Promise<T> {
  let last: ReadonlyMap<string, Promise<unknown>> = new Map();
  return <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const next = (last.get(key) ?? Promise.resolve()).then(work);
    // The one after it starts however this one ends; its caller is told of a failure.
    const over = next.catch(() => undefined).finally(() => {
      if (last.get(key) === over) last = new Map([...last].filter(([other]) => other !== key));
    });
    last = new Map([...last, [key, over]]);
    return next;
  };
}

// The handler is false when the path is not one of the two; nothing has been answered then.
export function createFinishedRoutes(limitMs = ANSWER_WITHIN_MS): (request: RunRouteRequest, around: FinishedAround) => Promise<boolean> {
  const turn = inTurn();
  return async (request, around) => {
    const path = actionPath(request.rest, (action) => Object.hasOwn(ANSWERS, action));
    if (path === null) return false;
    const { projectId, fid, action } = path;
    const { res, home } = request;
    if (!allows(res, request.method, 'POST')) return true;
    const project = featureOf(home, projectId, fid);
    const click = { home, project, fid, answer: ANSWERS[action] as Answer['answer'], need: request.query.get('need') ?? '', by: Date.now() + limitMs };
    sendJson(res, 202, await turn(`${projectId}/${fid}`, () => take(click, around)));
    return true;
  };
}
