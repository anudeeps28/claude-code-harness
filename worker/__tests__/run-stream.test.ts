// A run's event stream keeps a client that reads, however many events come at once, and drops one that does not.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import type { RunEvent } from '../lib/agents/events.js';
import { DRAIN_TIMEOUT_MS } from '../lib/events-fanout.js';
import { createRunStreams } from '../lib/run-stream.js';

const EVENTS = 200;

const textEvent = (index: number): RunEvent => ({
  kind: 'text', text: `message ${index}`, partial: false, agent: 'orchestrator', ts: '2026-12-23T10:00:00Z', project: 'proj', fid: 'F1', run: 'r1',
});

// Its buffer is full from the first event on; `reads` false never takes one.
function clientThat(reads: boolean): { readonly client: Writable; readonly got: () => string } {
  let got = '';
  const client = new Writable({
    highWaterMark: 1,
    write: (chunk: Buffer, _encoding, done) => {
      got += chunk.toString();
      if (reads) setImmediate(done);
    },
  });
  return { client, got: () => got };
}

test('events that all come at once reach a client that reads', async () => {
  const streams = createRunStreams();
  const { client, got } = clientThat(true);
  try {
    streams.add('proj', 'F1', client);
    for (let index = 0; index < EVENTS; index += 1) streams.publish(textEvent(index));
    await new Promise((resolve) => (client.writableNeedDrain ? client.once('drain', resolve).once('close', resolve) : resolve(undefined)));
    assert.equal(client.destroyed, false, 'the client was not dropped');
    assert.equal(got().split('event: run\n').length - 1, EVENTS);
  } finally {
    streams.close();
  }
});

test('a client that takes nothing is dropped after the drain limit', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const streams = createRunStreams();
  const { client } = clientThat(false);
  try {
    streams.add('proj', 'F1', client);
    streams.publish(textEvent(0));
    mock.timers.tick(DRAIN_TIMEOUT_MS - 1);
    assert.equal(client.destroyed, false);
    mock.timers.tick(1);
    assert.equal(client.destroyed, true);
  } finally {
    streams.close();
    mock.timers.reset();
  }
});
