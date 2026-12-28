// @vitest-environment node
// The words that differ between the two systems. That the window reads the system it runs on is in
// shell.test.tsx and e2e/shell.spec.ts.
import { expect, test } from 'vitest';
import { wording } from '../../lib/renderer/shared/platform.js';

// "macOS" and "Windows" are what navigator.userAgentData.platform says.
test('Mac and Windows wording (AC3)', () => {
  expect(wording('macOS')).toEqual({ searchKey: '⌘K', projects: 'Projects on this Mac' });
  expect(wording('Windows')).toEqual({ searchKey: 'Ctrl K', projects: 'Projects on this PC' });
});
