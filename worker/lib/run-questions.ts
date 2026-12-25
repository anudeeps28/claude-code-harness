// The questions /implement records while a run is on: each new entry of the Feature's questions.json is reported once.
import path from 'node:path';
import { checkedFolder, readFeatureText } from './feature-file.js';
import { readQuestions } from './readers/questions.js';
import type { Question, QuestionsRead } from './readers/questions.js';

const POLL_MS = 250;

export interface QuestionWatch {
  poll(): void;
  stop(): void;
}

export function questionsOf(projectDir: string, fid: string): QuestionsRead {
  const folder = checkedFolder(projectDir, 'features', fid);
  if (folder.dir === null) return { questions: [], warnings: [] };
  const { text, warning } = readFeatureText(path.join(folder.dir, 'questions.json'), 'questions.json');
  if (text === null) return { questions: [], warnings: warning === undefined ? [] : [warning] };
  return readQuestions(text);
}

const idOf = (question: Question): string => question.id || question.text;

// What is already in the file when the watch starts was asked before this run, and is not reported. Each warning of
// the reader is written to stderr once.
export function watchQuestions(projectDir: string, fid: string, onQuestion: (text: string) => void): QuestionWatch {
  let warned: ReadonlySet<string> = new Set();
  const current = (): readonly Question[] => {
    const { questions, warnings } = questionsOf(projectDir, fid);
    for (const warning of warnings.filter((w) => !warned.has(w))) console.warn(`runs: ${fid}: ${warning}`);
    warned = new Set([...warned, ...warnings]);
    return questions;
  };
  let seen: ReadonlySet<string> = new Set(current().map(idOf));
  const poll = (): void => {
    const added = current().filter((q) => !seen.has(idOf(q)));
    seen = new Set([...seen, ...added.map(idOf)]);
    for (const question of added) onQuestion(question.text);
  };
  const timer = setInterval(poll, POLL_MS);
  timer.unref();
  return { poll, stop: () => clearInterval(timer) };
}
