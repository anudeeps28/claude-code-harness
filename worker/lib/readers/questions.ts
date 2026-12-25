// Reads questions.json tolerantly (DATA.md section 3.1): a top-level array or {"questions": [...]}.
// `answer` is null while the question is open. An unparsable file gives no questions and one warning.
import { stripBom } from '../common.js';

export interface Question {
  readonly id: string;
  // As it is written, one the worker does not know included; null when there is none.
  readonly kind: string | null;
  readonly text: string;
  readonly answer: unknown;
  readonly options: readonly unknown[];
}

export interface QuestionsRead {
  readonly questions: readonly Question[];
  readonly warnings: readonly string[];
}

function toQuestion(raw: unknown): Question | null {
  if (raw === null || typeof raw !== 'object') return null;
  const q = raw as Record<string, unknown>;
  return {
    id: typeof q['id'] === 'string' ? q['id'] : '',
    kind: typeof q['kind'] === 'string' ? q['kind'] : null,
    text: typeof q['text'] === 'string' ? q['text'] : '',
    answer: q['answer'] ?? null,
    options: Array.isArray(q['options']) ? q['options'] : [],
  };
}

export function readQuestions(text: string): QuestionsRead {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(text));
  } catch {
    return { questions: [], warnings: ['questions.json is not valid JSON'] };
  }
  const list = Array.isArray(parsed) ? parsed : (parsed as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(list)) return { questions: [], warnings: ['questions.json holds neither an array nor {"questions": [...]}'] };
  return { questions: list.map(toQuestion).filter((q): q is Question => q !== null), warnings: [] };
}
