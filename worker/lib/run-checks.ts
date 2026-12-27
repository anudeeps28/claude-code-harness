// Whether a build or a planning run may start, and with what: each refusal is a 409 that says why.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { claudeAdapter, claudeEnv } from './agents/claude.js';
import type { Waits } from './agents/claude.js';
import type { AgentAdapter, RunRequest } from './agents/adapter.js';
import { loadFeature } from './board-files.js';
import type { Claim } from './claim.js';
import { HttpError } from './http-json.js';
import { claimOf, isLive } from './implement-scripts.js';
import type { Project } from './projects.js';
import type { RunEntry } from './runs-file.js';
import { readRunSettings, withoutHome } from './settings.js';
import type { RunSettings } from './settings.js';

export interface Prepared {
  readonly adapter: AgentAdapter;
  readonly request: RunRequest;
  // What the request was made from.
  readonly settings: RunSettings;
  // The claim as it stood before this start.
  readonly claimBefore?: string;
  // That claim is one of an ended run of the worker's: the new run takes it over.
  readonly takeOver?: boolean;
}

type Session = Pick<RunRequest, 'sessionId' | 'resume'> & { readonly takeOver?: boolean };

export interface PrepareOptions {
  readonly waits?: Waits | undefined;
  // A paused, parked or stopped build is carried on, or any run follows a planning run: in a new session.
  readonly resumes?: boolean;
  // A planning run; absent for a build.
  readonly kind?: 'plan' | undefined;
}

const refuse = (why: string): HttpError => new HttpError(409, why);

function settingsOf(home: string, kind: PrepareOptions['kind']): RunSettings {
  let settings: RunSettings;
  try {
    settings = readRunSettings(home);
  } catch (error) {
    throw refuse(withoutHome(home, (error as Error).message));
  }
  // Planning commits nothing, so it needs no consent and is given none (below).
  if (kind !== 'plan' && !settings.allowCommitPush) throw refuse('"allowCommitPush" is off in settings.json: a build commits and pushes, so it cannot start');
  return settings;
}

// A build needs the approval; a planning run is only for a plan that has none.
function checkApproval(project: Project, fid: string, kind: PrepareOptions['kind']): void {
  if (kind === 'plan') {
    const { value, warnings } = loadFeature(project.path, project.id, fid);
    // No folder is nothing to read; a state that is there and cannot be read may hold an approval.
    if (value === null && warnings.length > 0) throw refuse(`the files of ${fid} cannot be read`);
    if (value?.state.header['plan-approved'] === 'yes') throw refuse(`the plan of ${fid} is already approved`);
    return;
  }
  const state = loadFeature(project.path, project.id, fid).value?.state;
  if (state === undefined) throw refuse(`the files of ${fid} cannot be read`);
  if (state.header['plan-approved'] !== 'yes') throw refuse(`the plan of ${fid} is not approved yet`);
}

// The claim names the session that builds the Feature. A live one that is not the worker's own is a terminal's; the
// worker's own live one is carried on, so that /implement finds its claim.
async function sessionFor(project: Project, fid: string, holder: string | null, saved: RunEntry | undefined): Promise<Session> {
  if (holder !== null && (await isLive(project, fid))) {
    if (holder !== saved?.run) throw refuse(`a terminal session holds the claim on ${fid} and is still active`);
    return { sessionId: holder, resume: true };
  }
  return { sessionId: randomUUID(), resume: false };
}

// The session of a build that is carried on. It takes the claim over only from a run the worker started and saw end;
// any other claim is judged as for every start. (Resume refuses a claim a terminal has taken: lib/run-control.ts.)
async function resumedSession(project: Project, fid: string, claim: Claim | null, saved: RunEntry | undefined): Promise<Session> {
  const holder = claim?.holder ?? null;
  if (holder === null) return { sessionId: randomUUID(), resume: false };
  const ours = saved !== undefined && (holder === saved.run || (saved.ownClaim === true && claim?.mark === saved.claimBefore));
  return ours ? { sessionId: randomUUID(), resume: false, takeOver: true } : sessionFor(project, fid, holder, saved);
}

function apiKeyOf(settings: RunSettings): string | null {
  if (settings.auth !== 'apiKeyEnv') return null;
  const key = process.env[settings.apiKeyEnv as string];
  if (key === undefined || key === '') throw refuse(`the environment variable ${settings.apiKeyEnv} named by "apiKeyEnv" is not set for the worker`);
  return key;
}

// What the files alone allow: the settings a run is started with, or a refusal that stays until they are changed.
function allowedByFiles(home: string, project: Project, fid: string, kind: PrepareOptions['kind']): RunSettings {
  const settings = settingsOf(home, kind);
  checkApproval(project, fid, kind);
  apiKeyOf(settings);
  return settings;
}

// Why a start would be refused for as long as the files stay as they are, or null. It starts nothing and never waits.
export function refusedByFiles(home: string, project: Project, fid: string, kind: PrepareOptions['kind']): string | null {
  try {
    allowedByFiles(home, project, fid, kind);
    return null;
  } catch (error) {
    if (error instanceof HttpError) return error.message;
    throw error;
  }
}

export async function prepareRun(
  home: string,
  project: Project,
  fid: string,
  saved: RunEntry | undefined,
  { waits, resumes = false, kind }: PrepareOptions = {},
): Promise<Prepared> {
  const settings = allowedByFiles(home, project, fid, kind);
  const claim = claimOf(project, fid);
  const { takeOver, ...session } = resumes
    ? await resumedSession(project, fid, claim, saved)
    : await sessionFor(project, fid, claim?.holder ?? null, saved);
  const adapter = claudeAdapter({ claudePath: settings.claudePath ?? 'claude', ...(waits === undefined ? {} : { waits }) });
  const ready = await adapter.check();
  if (!ready.ok) throw refuse(ready.reason ?? 'claude cannot be run');
  const { acceptUnlistedCommands } = settings;
  const allowCommitPush = kind !== 'plan' && settings.allowCommitPush;
  const env = claudeEnv(process.env, { apiKey: apiKeyOf(settings), acceptUnlistedCommands, allowCommitPush });
  const claimBefore = claim?.mark === undefined ? {} : { claimBefore: claim.mark };
  return { adapter, request: { cwd: project.path, env, ...session }, settings, ...claimBefore, ...(takeOver === true ? { takeOver } : {}) };
}

// Throws when what `prepareRun` allowed no longer holds. It never waits, so the program can start right after it.
export function recheck(home: string, project: Project, fid: string, prepared: Prepared, kind: PrepareOptions['kind']): void {
  const settings = allowedByFiles(home, project, fid, kind);
  if (claimOf(project, fid)?.mark !== prepared.claimBefore) throw refuse(`another session has just claimed ${fid}`);
  if (!isDeepStrictEqual(settings, prepared.settings)) throw refuse('settings.json was changed during the start: it is tried again');
}
