// The worker's calls to /implement's scripts, as the project has them installed. A script that says no is a 409 that
// says why (a 400 for an answer), in words with no folder of this machine and no key in them.
import fs from 'node:fs';
import os from 'node:os';
import { loadFeature } from './board-files.js';
import { readClaim } from './claim.js';
import type { Claim } from './claim.js';
import { findHarnessScript, runHarnessScript } from './harness-scripts.js';
import { HttpError } from './http-json.js';
import { maskText } from './mask.js';
import type { Project } from './projects.js';

const refuse = (why: string): HttpError => new HttpError(409, why);

export function claimOf(project: Project, fid: string): Claim | null {
  const claim = readClaim(project.path, fid);
  if (claim?.warning !== undefined) throw refuse(claim.warning);
  return claim;
}

// An approval also moves the Feature's card on the tracker, which talks to the network.
const APPROVE_TIMEOUT_MS = 60 * 1000;

// One command of one of /implement's scripts. Its arguments are never read by a shell.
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

// Takes back an approval a planning run made itself. The gate stays shown, so the person approves as always.
export async function unapprove(project: Project, fid: string): Promise<void> {
  const run = await featureState(project, ['set', '--feature', fid, 'plan-approved=no', 'gate-shown=yes', 'phase=planning']);
  if (run.code !== 0) throw refuse(`the approval of ${fid} by its planning run could not be taken back: ${plainWords(project, run)}`);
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
    if (run.code !== 0) throw refuse(`the hang count of ${story.sid} could not be cleared: ${plainWords(project, run)}`);
  }
}

// Takes the claim for `session`, unless it has changed since `before` was read: then another session has it.
export async function takeClaim(project: Project, fid: string, session: string, before: string | undefined): Promise<void> {
  if (claimOf(project, fid)?.mark !== before) throw refuse(`another session has just claimed ${fid}`);
  const run = await featureState(project, ['claim', '--feature', fid, '--session', session, '--take-over']);
  if (run.code !== 0) throw refuse(`the claim on ${fid} could not be taken: ${plainWords(project, run)}`);
}

// The project's own `feature-state.js live`: has the Feature shown a sign of life in the last 30 minutes?
export async function isLive(project: Project, fid: string): Promise<boolean> {
  const run = await featureState(project, ['live', '--feature', fid]);
  if (run.code === 0 && run.stdout.startsWith('live ')) return true;
  if (run.code === 1 && run.stdout.startsWith('idle ')) return false;
  console.warn(`runs: feature-state.js live for ${fid} exited with code ${run.code}: ${run.stderr.trim()}`);
  throw refuse(`could not tell whether another session holds the claim on ${fid}`);
}
