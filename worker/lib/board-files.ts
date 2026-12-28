// Reads one Feature folder's files into plain facts. Missing files are normal; unreadable or malformed ones become warnings.
// A warning names the project id and a path relative to the project, plus the error code, never an absolute path.
import fs from 'node:fs';
import path from 'node:path';
import { ID_PATTERN } from './common.js';
import { checkedFolder, readFeatureText } from './feature-file.js';
import { atGate, readFeatureState } from './readers/feature-state.js';
import type { FeatureState } from './readers/feature-state.js';
import { readPhaseMarker } from './readers/phase-marker.js';
import type { PhaseMarker } from './readers/phase-marker.js';
import { readProgressLog } from './readers/progress-log.js';
import type { ProgressLine } from './readers/progress-log.js';
import { readQuestions } from './readers/questions.js';
import { readReviewStatus } from './readers/review-status.js';
import type { Question } from './readers/questions.js';

export interface Read<T> {
  readonly value: T;
  readonly warnings: readonly string[];
}

export interface FeatureFacts {
  readonly fid: string;
  // false when the folder has no feature-state.md yet (the Feature is still being planned).
  readonly hasState: boolean;
  readonly state: FeatureState;
  readonly log: readonly ProgressLine[];
  readonly markers: readonly PhaseMarker[];
  // Times (ms) of the other signs of life `feature-state.js live` counts: the session's heartbeat and the claim.
  readonly signals: readonly number[];
  readonly openQuestions: readonly Question[];
  // plan.md, read only while the Feature waits at the plan gate; null otherwise.
  readonly plan: string | null;
  // Checks of the Feature panel that have reported.
  readonly checksDone: number;
  // False when a file the needs come from could not be read: what it lacks may still be there.
  readonly needsRead: boolean;
}

const EMPTY_STATE: FeatureState = { header: {}, stories: [], warnings: [] };

// A display label, relative to the project; never a file path.
function rel(...parts: readonly string[]): string {
  return parts.join('/');
}

// The text of a file: null with no warning when it is absent, null with a warning for a symlink or any other failure.
function readText(file: string, label: string): Read<string | null> {
  const read = readFeatureText(file, label);
  return { value: read.text, warnings: read.warning === undefined ? [] : [read.warning] };
}

export function featureFolders(projectDir: string): readonly string[] {
  try {
    return fs
      .readdirSync(path.join(projectDir, 'tasks', 'features'), { withFileTypes: true })
      // A symlink is listed too, so that loadFeature can refuse it with a warning.
      .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && ID_PATTERN.test(e.name))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

// A phase marker; one that names another Feature is not this Feature's activity.
function readMarker(file: string, label: string, fid: string): Read<readonly PhaseMarker[]> {
  const read = readText(file, label);
  const marker = read.value === null ? null : readPhaseMarker(read.value);
  const own = marker !== null && (marker.feature === '' || marker.feature === fid);
  return { value: own ? [marker] : [], warnings: read.warnings };
}

// The heartbeat's own mtime; a symlink is never followed (ignored, with a warning).
function heartbeatTime(dir: string, label: string): Read<readonly number[]> {
  try {
    const info = fs.lstatSync(path.join(dir, 'heartbeat'));
    if (info.isSymbolicLink()) return { value: [], warnings: [`${label} is a symbolic link and was not read`] };
    return { value: [info.mtimeMs], warnings: [] };
  } catch {
    return { value: [], warnings: [] };
  }
}

function claimTime(dir: string, label: string): Read<readonly number[]> {
  const read = readText(path.join(dir, 'claim.md'), label);
  const at = Date.parse((read.value ?? '').match(/^claimed:\s*(\S+)/m)?.[1] ?? '');
  return { value: Number.isFinite(at) ? [at] : [], warnings: read.warnings };
}

function storyMarkers(projectDir: string, projectId: string, fid: string, state: FeatureState): Read<readonly PhaseMarker[]> {
  const reads = state.stories
    .filter((s) => s.status === 'running' && ID_PATTERN.test(s.sid))
    .map((s) => {
      const label = `${projectId}: ${rel('tasks', 'stories', s.sid)}`;
      const folder = checkedFolder(projectDir, 'stories', s.sid);
      if (folder.dir === null) return { value: [] as readonly PhaseMarker[], warnings: folder.warning === undefined ? [] : [`${projectId}: ${folder.warning}`] };
      return readMarker(path.join(folder.dir, 'phase.md'), rel(label, 'phase.md'), fid);
    });
  return { value: reads.flatMap((r) => r.value), warnings: reads.flatMap((r) => r.warnings) };
}

function openQuestionsOf(dir: string, label: string): Read<readonly Question[]> {
  const read = readText(path.join(dir, 'questions.json'), rel(label, 'questions.json'));
  if (read.value === null) return { value: [], warnings: read.warnings };
  const parsed = readQuestions(read.value);
  return { value: parsed.questions.filter((q) => q.answer === null), warnings: parsed.warnings.map((w) => rel(label, w)) };
}

// The facts of a Feature that has no folder yet.
export const unmadeFacts = (fid: string, title: string): FeatureFacts => ({
  fid, hasState: false, state: { ...EMPTY_STATE, header: { title } }, log: [], markers: [], signals: [], openQuestions: [],
  plan: null, checksDone: 0, needsRead: false,
});

// Null (and a warning) when feature-state.md exists but cannot be read, or the folder is or lies behind a symlink;
// a missing feature-state.md is a Feature still being planned.
export function loadFeature(projectDir: string, projectId: string, fid: string): Read<FeatureFacts | null> {
  const label = `${projectId}: ${rel('tasks', 'features', fid)}`;
  const folder = checkedFolder(projectDir, 'features', fid);
  if (folder.dir === null) return { value: null, warnings: folder.warning === undefined ? [] : [`${projectId}: ${folder.warning}`] };
  const dir = folder.dir;
  const stateRead = readText(path.join(dir, 'feature-state.md'), rel(label, 'feature-state.md'));
  if (stateRead.warnings.length > 0) return { value: null, warnings: stateRead.warnings };
  const state = stateRead.value === null ? EMPTY_STATE : readFeatureState(stateRead.value);
  const log = readText(path.join(dir, 'progress.log'), rel(label, 'progress.log'));
  const own = readMarker(path.join(dir, 'phase.md'), rel(label, 'phase.md'), fid);
  const stories = storyMarkers(projectDir, projectId, fid, state);
  const questions = openQuestionsOf(dir, label);
  const beat = heartbeatTime(dir, rel(label, 'heartbeat'));
  const claim = claimTime(dir, rel(label, 'claim.md'));
  const plan = atGate(state.header) ? readText(path.join(dir, 'plan.md'), rel(label, 'plan.md')) : { value: null, warnings: [] };
  const review = readReviewStatus(dir, label);
  return {
    value: {
      fid,
      hasState: stateRead.value !== null,
      state,
      log: log.value === null ? [] : readProgressLog(log.value),
      markers: [...own.value, ...stories.value],
      signals: [...beat.value, ...claim.value],
      openQuestions: questions.value,
      plan: plan.value,
      checksDone: review.done,
      // A feature-state.md that is absent or empty is one caught while it was being written.
      needsRead: questions.warnings.length === 0 && log.warnings.length === 0 && state.stories.length > 0,
    },
    warnings: [
      ...state.warnings.map((w) => `${rel(label, 'feature-state.md')}: ${w}`),
      ...log.warnings,
      ...own.warnings,
      ...stories.warnings,
      ...questions.warnings,
      ...beat.warnings,
      ...claim.warnings,
      ...plan.warnings,
      ...review.warnings,
    ],
  };
}
