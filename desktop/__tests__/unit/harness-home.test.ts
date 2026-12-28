// @vitest-environment node
import path from 'node:path';
import { expect, test } from 'vitest';
import { harnessHome } from '../../lib/main/harness-home.js';

test('the harness home is HARNESS_HOME, else .harness in the home of the person (P9)', () => {
  const home = path.join(path.sep, 'people', 'sample');
  expect(harnessHome({}, home)).toBe(path.join(home, '.harness'));
  expect(harnessHome({ HARNESS_HOME: '' }, home), 'an empty one is none').toBe(path.join(home, '.harness'));
  expect(harnessHome({ HARNESS_HOME: path.join(path.sep, 'elsewhere') }, home)).toBe(path.join(path.sep, 'elsewhere'));
});
