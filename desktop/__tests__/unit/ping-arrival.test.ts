// @vitest-environment node
// Which answers of the system the ping tests take for a notification that arrived.
import { expect, test } from 'vitest';
import { arrivalOf, type Where } from '../e2e/support/arrival.js';

const github: Where = { platform: 'darwin', githubActions: 'true', packaged: true };
// As macOS words it on a computer that was never asked to allow them.
const NOT_ALLOWED = 'The operation couldn’t be completed. (UNErrorDomain error 1.)';
const refused = { shown: 0, failed: NOT_ALLOWED };

test('a notification shown once without a failure has arrived, wherever the test runs', () => {
  for (const where of [github, { platform: 'win32', githubActions: 'true', packaged: true }, { ...github, githubActions: undefined }]) {
    expect(arrivalOf({ shown: 1, failed: null }, where)).toBe('shown');
  }
});

test("on GitHub's Mac the packaged app's refusal for not being allowed is accepted, whatever the apostrophe", () => {
  expect(arrivalOf(refused, github)).toBe('not-allowed');
  expect(arrivalOf({ shown: 0, failed: NOT_ALLOWED.replace('’', "'") }, github)).toBe('not-allowed');
});

test.each([
  'The operation couldn’t be completed. (UNErrorDomain error 10.)',
  'The operation couldn’t be completed. (UNErrorDomain error 11.)',
  'The operation couldn’t be completed. (UNErrorDomain error 2.)',
  'The operation couldn’t be completed. (OtherErrorDomain error 1.)',
  'a made-up refusal',
  '',
])('another refusal is wrong there too: %s', (failed) => {
  expect(arrivalOf({ shown: 0, failed }, github)).toBe('wrong');
});

test.each<[string, Where]>([
  ['on Windows', { ...github, platform: 'win32' }],
  ["on a person's Mac", { ...github, githubActions: undefined }],
  ['where GITHUB_ACTIONS says anything else', { ...github, githubActions: 'false' }],
  ['for the built app', { ...github, packaged: false }],
])('the refusal is wrong %s', (_where, where) => {
  expect(arrivalOf(refused, where)).toBe('wrong');
});

test.each([
  ['shown twice', { shown: 2, failed: null }],
  ['not answered at all', { shown: 0, failed: null }],
  ['shown and refused', { shown: 1, failed: NOT_ALLOWED }],
])('a notification %s is wrong', (_what, answer) => {
  expect(arrivalOf(answer, github)).toBe('wrong');
});
