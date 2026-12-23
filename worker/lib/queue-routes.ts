// GET and PUT /api/queue. POST .../start, in run-routes.ts, is what adds to the list.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { HttpError, readJsonBody, sendError, sendJson } from './http-json.js';
import { isQueueKey, readQueue } from './queue.js';
import type { Scheduler } from './scheduler.js';

export async function queueRoute(
  request: { readonly req: IncomingMessage; readonly res: ServerResponse; readonly home: string; readonly method: string },
  scheduler: Scheduler,
  bodyLimit: number,
): Promise<void> {
  const { req, res, home, method } = request;
  if (method !== 'GET' && method !== 'PUT') {
    res.setHeader('allow', 'GET, PUT');
    return sendError(res, 405, `method ${method} is not allowed here`);
  }
  if (method === 'PUT') {
    const body = (await readJsonBody(req, bodyLimit)) as { items?: unknown } | null;
    if (!Array.isArray(body?.items) || !body.items.every(isQueueKey)) {
      throw new HttpError(400, 'the body must be {"items":[{"project","fid"}]}');
    }
    scheduler.reorder(body.items.map(({ project, fid }) => ({ project, fid })));
  }
  const { problem } = readQueue(home);
  if (problem !== undefined) throw new HttpError(409, problem);
  sendJson(res, 200, { items: scheduler.list() });
}
