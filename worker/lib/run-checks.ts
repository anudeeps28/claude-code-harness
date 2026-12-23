// Whether a build may start, and with what: each refusal is a 409 that says why.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { claudeAdapter, claudeEnv } from './agents/claude.js';
import type { Waits } from './agents/claude.js';
import type { AgentAdapter, RunRequest } from './agents/adapter.js';
import { loadFeature } from './board-files.js';
import { readClaim } from './claim.js';
import type { Claim } from './claim.js';
import { findHarnessScript, runHarnessScript } from './harness-scripts.js';
import { HttpError } from './http-json.js';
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
  // A paused or parked build is carried on, in a new session.
  readonly resumes?: boolean;
}

const refuse = (why: string): HttpError => new HttpError(409, why);

function settingsOf(home: string): RunSettings {
  let settings: RunSettings;
  try {
    settings = readRunSettings(home);
  } catch (error) {
    throw refuse(withoutHome(home, (error as Error).message));
  }
  if (!settings.allowCommitPush) throw refuse('"allowCommitPush" is off in settings.json: a build commits and pushes, so it cannot start');
  return settings;
}

function checkApproved(project: Project, fid: string): void {
  const state = loadFeature(project.path, project.id, fid).value?.state;
  if (state === undefined) throw refuse(`the files of ${fid} cannot be read`);
  if (state.header['plan-approved'] !== 'yes') throw refuse(`the plan of ${fid} is not approved yet`);
}

function claimOf(project: Project, fid: string): Claim | null {
  const claim = readClaim(project.path, fid);
  if (claim?.warning !== undefined) throw refuse(claim.warning);
  return claim;
}

// One command of the project's own `feature-state.js`.
async function featureState(project: Project, args: readonly string[]) {
  const script = findHarnessScript(project.path, 'implement', 'feature-state.js');
  if (script === null) throw refuse("the harness's feature-state.js is not installed in the project or in ~/.claude");
  return runHarnessScript(project.path, script, [...args, '--root', project.path]);
}

// Clears the stories' hang counts, so that /implement does not ask whether a build that was paused is stuck.
export async function clearHangs(project: Project, fid: string): Promise<void> {
  const stories = loadFeature(project.path, project.id, fid).value?.state.stories ?? [];
  for (const story of stories.filter((s) => Number(s['hangs']) > 0)) {
    const run = await featureState(project, ['set', '--feature', fid, '--story', story.sid, 'hangs=0']);
    if (run.code !== 0) throw refuse(`the hang count of ${story.sid} could not be cleared: ${run.stderr.trim()}`);
  }
}

// Takes the claim for `session`, unless it has changed since `before` was read: then another session has it.
export async function takeClaim(project: Project, fid: string, session: string, before: string | undefined): Promise<void> {
  if (claimOf(project, fid)?.mark !== before) throw refuse(`another session has just claimed ${fid}`);
  const run = await featureState(project, ['claim', '--feature', fid, '--session', session, '--take-over']);
  if (run.code !== 0) throw refuse(`the claim on ${fid} could not be taken: ${run.stderr.trim()}`);
}

// The project's own `feature-state.js live`: has the Feature shown a sign of life in the last 30 minutes?
export async function isLive(project: Project, fid: string): Promise<boolean> {
  const run = await featureState(project, ['live', '--feature', fid]);
  if (run.code === 0 && run.stdout.startsWith('live ')) return true;
  if (run.code === 1 && run.stdout.startsWith('idle ')) return false;
  console.warn(`runs: feature-state.js live for ${fid} exited with code ${run.code}: ${run.stderr.trim()}`);
  throw refuse(`could not tell whether another session holds the claim on ${fid}`);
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

export async function prepareRun(
  home: string,
  project: Project,
  fid: string,
  saved: RunEntry | undefined,
  { waits, resumes = false }: PrepareOptions = {},
): Promise<Prepared> {
  const settings = settingsOf(home);
  checkApproved(project, fid);
  const claim = claimOf(project, fid);
  const { takeOver, ...session } = resumes
    ? await resumedSession(project, fid, claim, saved)
    : await sessionFor(project, fid, claim?.holder ?? null, saved);
  const adapter = claudeAdapter({ claudePath: settings.claudePath ?? 'claude', ...(waits === undefined ? {} : { waits }) });
  const ready = await adapter.check();
  if (!ready.ok) throw refuse(ready.reason ?? 'claude cannot be run');
  const env = claudeEnv(process.env, { apiKey: apiKeyOf(settings), acceptUnlistedCommands: settings.acceptUnlistedCommands });
  const claimBefore = claim?.mark === undefined ? {} : { claimBefore: claim.mark };
  return { adapter, request: { cwd: project.path, env, ...session }, settings, ...claimBefore, ...(takeOver === true ? { takeOver } : {}) };
}

// Throws when what `prepareRun` allowed no longer holds. It never waits, so the program can start right after it.
export function recheck(home: string, project: Project, fid: string, prepared: Prepared): void {
  const settings = settingsOf(home);
  checkApproved(project, fid);
  if (claimOf(project, fid)?.mark !== prepared.claimBefore) throw refuse(`another session has just claimed ${fid}`);
  if (!isDeepStrictEqual(settings, prepared.settings)) throw refuse('settings.json was changed during the start: it is tried again');
}
