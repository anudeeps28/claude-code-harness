// Whether a build may start, and with what: each refusal is a 409 that says why.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { claudeAdapter, claudeEnv } from './agents/claude.js';
import type { Waits } from './agents/claude.js';
import type { AgentAdapter, RunRequest } from './agents/adapter.js';
import { loadFeature } from './board-files.js';
import { readClaim } from './claim.js';
import type { Claim } from './claim.js';
import { findHarnessScript, runHarnessScript } from './harness-scripts.js';
import { maskText } from './mask.js';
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

function claimOf(project: Project, fid: string): Claim | null {
  const claim = readClaim(project.path, fid);
  if (claim?.warning !== undefined) throw refuse(claim.warning);
  return claim;
}

// An approval also moves the Feature's card on the tracker, which talks to the network.
const APPROVE_TIMEOUT_MS = 60 * 1000;

// One command of one of /implement's scripts, as the project has it installed. Its arguments are never read by a shell.
async function implementScript(project: Project, name: string, args: readonly string[], timeoutMs?: number) {
  const script = findHarnessScript(project.path, 'implement', name);
  if (script === null) throw refuse(`the harness's ${name} is not installed in the project or in ~/.claude`);
  return runHarnessScript(project.path, script, [...args, '--root', project.path], timeoutMs);
}

const featureState = (project: Project, args: readonly string[], timeoutMs?: number) =>
  implementScript(project, 'feature-state.js', args, timeoutMs);

function realOf(folder: string): string {
  try {
    return fs.realpathSync.native(folder);
  } catch {
    return folder;
  }
}

// What a script printed, without the folders of this machine and without keys.
export function plainWords(project: Project, { code, stdout, stderr }: { code: number; stdout: string; stderr: string }): string {
  const said = `${stdout}\n${stderr}`.split('\n').map((line) => line.trim()).filter(Boolean).join('; ');
  // As the folders really are first: the name they were given under can be part of that one.
  const folders = [project.path, os.homedir()].flatMap((folder) => [realOf(folder), folder]);
  const local = folders.reduce((text, folder) => text.split(folder).join('.'), said);
  return maskText(local) || `it exited with code ${code}`;
}

export async function answerQuestion(
  project: Project,
  fid: string,
  { question, option, custom }: { readonly question: string; readonly option?: string; readonly custom?: string },
): Promise<void> {
  // Each value follows its flag, where the script takes it as it is, also one that starts with `--`.
  const value = option === undefined ? ['--custom', custom as string] : ['--option', option];
  const run = await implementScript(project, 'questions.js', ['answer', '--question', question, ...value, '--feature', fid]);
  if (run.code !== 0) throw new HttpError(400, plainWords(project, run));
}

export async function approvePlan(project: Project, fid: string): Promise<void> {
  const run = await featureState(project, ['approve', '--feature', fid], APPROVE_TIMEOUT_MS);
  if (run.code !== 0) throw refuse(plainWords(project, run));
}

// Takes back that the gate was shown, so that a planning run that resumes cannot take it as the approval, and makes
// the run an interactive one, so that it cannot approve itself either: only a person approves. A Feature whose planning
// has not begun has no state to write.
export async function hideGate(project: Project, fid: string): Promise<void> {
  if (loadFeature(project.path, project.id, fid).value?.hasState !== true) return;
  const run = await featureState(project, ['set', '--feature', fid, 'gate-shown=no', 'run-mode=interactive']);
  if (run.code !== 0) throw refuse(`the plan gate of ${fid} could not be set back, so nothing is started: ${plainWords(project, run)}`);
}

// Puts back a gate that was hidden for an update that then was not queued.
export async function showGate(project: Project, fid: string): Promise<void> {
  const run = await featureState(project, ['set', '--feature', fid, 'gate-shown=yes']);
  if (run.code !== 0) throw refuse(`the plan gate of ${fid} could not be put back: ${plainWords(project, run)}`);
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
  { waits, resumes = false, kind }: PrepareOptions = {},
): Promise<Prepared> {
  const settings = settingsOf(home, kind);
  checkApproval(project, fid, kind);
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
  const settings = settingsOf(home, kind);
  checkApproval(project, fid, kind);
  if (claimOf(project, fid)?.mark !== prepared.claimBefore) throw refuse(`another session has just claimed ${fid}`);
  if (!isDeepStrictEqual(settings, prepared.settings)) throw refuse('settings.json was changed during the start: it is tried again');
}
