// @vitest-environment node
// Which requests of the page Electron lets through.
import { expect, test } from 'vitest';
import { mayRequest } from '../../lib/main/requests.js';

const WORKER = 'http://127.0.0.1:4123';

test("only the app's own address and the worker's current address get through (AC6)", () => {
  for (const url of [
    'app://harness/', 'app://harness/assets/index.js', `${WORKER}/api/health`, `${WORKER}/api/board?project=a`,
  ]) {
    expect(mayRequest(url, WORKER), url).toBe(true);
  }
  for (const url of [
    'http://127.0.0.1:4124/api/health', 'http://127.0.0.1:41230/', 'http://localhost:4123/api/health',
    'http://127.0.0.1:4123.evil.example/', 'http://127.0.0.1.evil.example:4123/', 'http://127.0.0.1:4123@evil.example/',
    'https://127.0.0.1:4123/', 'https://evil.example/', 'file:///etc/hosts', 'app://other/', 'app://harness.evil/', '',
  ]) {
    expect(mayRequest(url, WORKER), url).toBe(false);
  }
  // Before there is a worker, only the app itself.
  expect(mayRequest('app://harness/', null)).toBe(true);
  expect(mayRequest(`${WORKER}/api/health`, null)).toBe(false);
});

test("a worker on port 80, which an address may leave out, gets through (AC6)", () => {
  const address = 'http://127.0.0.1:80';
  expect(mayRequest(`${address}/api/health`, address)).toBe(true);
  expect(mayRequest('http://127.0.0.1/api/health', address)).toBe(true);
  expect(mayRequest('http://127.0.0.1:81/api/health', address)).toBe(false);
});
