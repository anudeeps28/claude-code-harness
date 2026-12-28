// @vitest-environment node
// What the app takes for a board in the worker's answer.
import { expect, test } from 'vitest';
import { asBoard } from '../../lib/worker-client/board.js';

const counts = { needsYou: 0, upNext: 0, running: 1, inPr: 0, merged: 0, parked: 0 };
const summary = { dot: 'live', open: 1, counts };
const card = (more: object) => ({
  project: 'proj', fid: 'F1', title: 'Sample', status: 'sample', dot: 'live', stories: [], readOnly: false,
  readOnlyReason: null, stale: false, line: 'sample', lane: 'running', waitsOn: null, position: null, control: null,
  lastMessage: null, started: [], need: null, ...more,
});
const read = (more: object) => asBoard({
  projects: [{ id: 'proj', ...summary }], all: summary, slots: { inUse: 0, total: 5 },
  columns: { needsYou: [], upNext: [], running: [card(more)], inPr: [], merged: [], parked: [] },
});

const started = { project: 'proj', fid: 'F2', title: 'Other', canPause: true };

test('a card with a wrong `control` or `started` is no board this app can show (R22)', () => {
  for (const control of [null, 'pausing', 'paused', 'parked']) expect(read({ control, started: [started] })).toBeDefined();
  for (const wrong of [
    { control: 'stopped' }, { control: true }, { started: {} }, { started: null }, { started: [null] },
    { started: [{ ...started, canPause: 'yes' }] }, { started: [{ ...started, title: 5 }] },
  ]) expect(read(wrong), JSON.stringify(wrong)).toBeUndefined();
});

test('a card with no status is no board this app can show: the worker always sends it (AC2)', () => {
  expect(read({ status: 'Building' })).toBeDefined();
  for (const status of [undefined, null, 5]) expect(read({ status }), String(status)).toBeUndefined();
});
