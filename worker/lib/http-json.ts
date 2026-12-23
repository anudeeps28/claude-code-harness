import type { IncomingMessage, ServerResponse } from 'node:http';

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

export function sendError(res: ServerResponse, status: number, message: string): void {
  sendJson(res, status, { error: message });
}

// True when the method is allowed; otherwise the 405 is already sent.
export function allows(res: ServerResponse, method: string, ...methods: string[]): boolean {
  if (methods.includes(method)) return true;
  res.setHeader('allow', methods.join(', '));
  sendError(res, 405, `method ${method} is not allowed here`);
  return false;
}

// Reads the whole body as JSON. Over the limit (declared or running) it stops keeping data and rejects with 413;
// the caller answers, and the server closes the connection after the reply.
export function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const tooBig = () => new HttpError(413, `request body is over ${limit} bytes`);
    if (Number(req.headers['content-length']) > limit) {
      reject(tooBig());
      return;
    }
    let refused = false;
    req.on('data', (chunk: Buffer) => {
      if (refused) return;
      size += chunk.length;
      if (size > limit) {
        refused = true;
        chunks.length = 0;
        reject(tooBig());
      } else {
        chunks.push(chunk);
      }
    });
    req.on('error', (error) => {
      if (!refused) reject(error);
    });
    req.on('end', () => {
      if (refused) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'request body is not valid JSON'));
      }
    });
  });
}
