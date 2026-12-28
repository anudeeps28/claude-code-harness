// What the token makes without being sent: the proof that answers a challenge, and the pass a client may send in the
// token's place. Both name the port listened on and this run's session; their first lines differ, so that a proof is
// never a pass. The desktop app works both out the same way (worker/README.md's Interface).
import { createHmac } from 'node:crypto';

const hmac = (token: string, lines: readonly (string | number)[]): string =>
  createHmac('sha256', token).update(lines.join('\n')).digest('hex');

export function proofOf(token: string, port: number, session: string, challenge: string): string {
  return hmac(token, ['harness-worker-proof', port, session, challenge]);
}

export function passOf(token: string, port: number, session: string): string {
  return hmac(token, ['harness-worker-pass', port, session]);
}
