// Reads one Feature folder's files into plain facts. Missing files are normal; unreadable or malformed ones become warnings.
// A warning names the project id and a path relative to the project, plus the error code, never an absolute path.
import fs from 'node:fs';
import path from 'node:path';
import { readFeatureState } from './readers/feature-state.js';
import type { FeatureState } from './readers/feature-state.js';
import { readPhaseMarker } from './readers/phase-marker.js';
import type { PhaseMarker } from './readers/phase-marker.js';
import { readProgressLog } from './readers/progress-log.js';
import type { ProgressLine } from './readers/progress-log.js';
import { readQuestions } from './readers/questions.js';
import type { Question } from './readers/questions.js';

export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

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
  // Times (ms) of the other signs of life `feature-state.js live` counts: the test-lock heartbeat and the claim.
  readonly signals: readonly number[];
  readonly openQuestions: readonly Question[];
}

const EMPTY_STATE: FeatureState = { header: {}, stories: [], warnings: [] };

// A display label, relative to the project; never a file path.
function rel(...parts: readonly string[]): string {
  return parts.join('/');
}

function codeOf(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? 'ERROR';
}

// The text of a file: null with no warning when it is absent, null with a warning for any other failure.
function readText(file: string, label: string): Read<string | null> {
  try {
    return { value: fs.readFileSync(file, 'utf8').replace(/^﻿/, ''), warnings: [] };
  } catch (error) {
    const code = codeOf(error);
    return { value: null, warnings: code === 'ENOENT' ? [] : [`${label} cannot be read (${code})`] };
  }
}

export function featureFolders(projectDir: string): readonly string[] {
  try {
    return fs
      .readdirSync(path.join(projectDir, 'tasks', 'features'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && ID_PATTERN.test(e.name))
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

function heartbeatTime(dir: string): readonly number[] {
  try {
    return [fs.statSync(path.join(dir, 'heartbeat')).mtimeMs];
  } catch {
    return [];
  }
}

function claimTime(dir: string): readonly number[] {
  const text = readText(path.join(dir, 'claim.md'), '').value;
  const at = Date.parse((text ?? '').match(/^claimed:\s*(\S+)/m)?.[1] ?? '');
  return Number.isFinite(at) ? [at] : [];
}

function storyMarkers(projectDir: string, projectId: string, fid: string, state: FeatureState): Read<readonly PhaseMarker[]> {
  const reads = state.stories
    .filter((s) => s.status === 'running' && ID_PATTERN.test(s.sid))
    .map((s) => readMarker(path.join(projectDir, 'tasks', 'stories', s.sid, 'phase.md'), `${projectId}: ${rel('tasks', 'stories', s.sid, 'phase.md')}`, fid));
  return { value: reads.flatMap((r) => r.value), warnings: reads.flatMap((r) => r.warnings) };
}

function openQuestionsOf(dir: string, label: string): Read<readonly Question[]> {
  const read = readText(path.join(dir, 'questions.json'), rel(label, 'questions.json'));
  if (read.value === null) return { value: [], warnings: read.warnings };
  const parsed = readQuestions(read.value);
  return { value: parsed.questions.filter((q) => q.answer === null), warnings: parsed.warnings.map((w) => rel(label, w)) };
}

// Null (and a warning) when feature-state.md exists but cannot be read; a missing one is a Feature still being planned.
export function loadFeature(projectDir: string, projectId: string, fid: string): Read<FeatureFacts | null> {
  const dir = path.join(projectDir, 'tasks', 'features', fid);
  const label = `${projectId}: ${rel('tasks', 'features', fid)}`;
  const stateRead = readText(path.join(dir, 'feature-state.md'), rel(label, 'feature-state.md'));
  if (stateRead.warnings.length > 0) return { value: null, warnings: stateRead.warnings };
  const state = stateRead.value === null ? EMPTY_STATE : readFeatureState(stateRead.value);
  const log = readText(path.join(dir, 'progress.log'), rel(label, 'progress.log'));
  const own = readMarker(path.join(dir, 'phase.md'), rel(label, 'phase.md'), fid);
  const stories = storyMarkers(projectDir, projectId, fid, state);
  const questions = openQuestionsOf(dir, label);
  return {
    value: {
      fid,
      hasState: stateRead.value !== null,
      state,
      log: log.value === null ? [] : readProgressLog(log.value),
      markers: [...own.value, ...stories.value],
      signals: [...heartbeatTime(dir), ...claimTime(dir)],
      openQuestions: questions.value,
    },
    warnings: [
      ...state.warnings.map((w) => `${rel(label, 'feature-state.md')}: ${w}`),
      ...log.warnings,
      ...own.warnings,
      ...stories.warnings,
      ...questions.warnings,
    ],
  };
}
