// GET /api/features/<project>/<fid>/steps: the saved step records, a page at a time.
import type { ServerResponse } from 'node:http';
import { HttpError, sendJson } from './http-json.js';
import { readSteps } from './steps-file.js';

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 1000;

function whole(query: URLSearchParams, name: string, fallback: number, min: number, max: number): number {
  const text = query.get(name);
  if (text === null) return fallback;
  const value = /^\d+$/.test(text) ? Number(text) : NaN;
  if (!(value >= min && value <= max)) throw new HttpError(400, `${name} must be a whole number from ${min} to ${max}`);
  return value;
}

export function sendSteps(res: ServerResponse, projectDir: string, fid: string, query: URLSearchParams): void {
  const after = whole(query, 'after', 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = whole(query, 'limit', DEFAULT_LIMIT, 1, MAX_LIMIT);
  sendJson(res, 200, readSteps(projectDir, fid, after, limit));
}
