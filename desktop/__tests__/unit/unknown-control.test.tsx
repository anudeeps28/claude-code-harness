// A worker newer than the app may say a `control` the app does not know. Its board is still shown, and that card says
// nothing of a control and offers no button for one (P7). And the words for a paused run (P10).
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { liveLine } from '../../lib/renderer/run/live-line.js';
import { pillOf } from '../../lib/renderer/run/pill.js';
import { FeatureActions } from '../../lib/renderer/shared/FeatureActions.js';
import type { BoardCard, FeatureDetail } from '../../lib/worker-client/index.js';

afterEach(cleanup);

const card = (more: Partial<BoardCard>): BoardCard => ({
  project: 'proj', fid: 'F1', title: 'Sample', dot: 'live', stories: [], readOnly: false, readOnlyReason: null,
  line: 'sample', status: 'Building', lane: 'running', waitsOn: null, need: null, control: null, ...more,
});
const detail = { featureLine: [] } as unknown as FeatureDetail;
const unknown = 'resting' as BoardCard['control'];

test('a card with a control the app does not know shows no control state and no button for one (P7)', () => {
  expect(pillOf(card({ control: unknown }))).toEqual({ words: 'Building', tone: 'live' });
  expect(liveLine(card({ control: unknown }), detail)).toEqual({ words: 'working …', moving: true });

  // A red card with no control offers Park: the companion that the button can be drawn here.
  const red = { dot: 'stuck' as const, status: 'Stopped · holds a slot' };
  render(<FeatureActions card={card(red)} className="sample" />);
  expect(screen.getAllByRole('button')).toHaveLength(1);
  cleanup();
  render(<FeatureActions card={card({ ...red, control: unknown })} className="sample" />);
  expect(screen.queryAllByRole('button')).toEqual([]);
});

test('a paused run is not said to be paused by the person: a closed app or a crash pauses one too (P10)', () => {
  expect(liveLine(card({ control: 'paused' }), detail))
    .toEqual({ words: 'Paused. Resume carries on from there.', moving: false });
});
