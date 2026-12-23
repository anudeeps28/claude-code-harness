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
}

type Session = Pick<RunRequest, 'sessionId' | 'resume'>;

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

// The project's own `feature-state.js live`: has the Feature shown a sign of life in the last 30 minutes?
async function isLive(project: Project, fid: string): Promise<boolean> {
  const script = findHarnessScript(project.path, 'implement', 'feature-state.js');
  if (script === null) throw refuse("the harness's feature-state.js is not installed in the project or in ~/.claude");
  const run = await runHarnessScript(project.path, script, ['live', '--feature', fid, '--root', project.path]);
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
  waits?: Waits,
): Promise<Prepared> {
  const settings = settingsOf(home);
  checkApproved(project, fid);
  const claim = claimOf(project, fid);
  const session = await sessionFor(project, fid, claim?.holder ?? null, saved);
  const adapter = claudeAdapter({ claudePath: settings.claudePath ?? 'claude', ...(waits === undefined ? {} : { waits }) });
  const ready = await adapter.check();
  if (!ready.ok) throw refuse(ready.reason ?? 'claude cannot be run');
  const env = claudeEnv(process.env, { apiKey: apiKeyOf(settings), acceptUnlistedCommands: settings.acceptUnlistedCommands });
  const claimBefore = claim?.mark === undefined ? {} : { claimBefore: claim.mark };
  return { adapter, request: { cwd: project.path, env, ...session }, settings, ...claimBefore };
}

// Throws when what `prepareRun` allowed no longer holds. It never waits, so the program can start right after it.
export function recheck(home: string, project: Project, fid: string, prepared: Prepared): void {
  const settings = settingsOf(home);
  checkApproved(project, fid);
  if (claimOf(project, fid)?.mark !== prepared.claimBefore) throw refuse(`another session has just claimed ${fid}`);
  if (!isDeepStrictEqual(settings, prepared.settings)) throw refuse('settings.json was changed during the start: it is tried again');
}
