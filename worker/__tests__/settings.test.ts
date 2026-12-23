import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { harnessHome, readSettings } from '../lib/settings.js';
import { tempHome, cleanup } from './helpers.js';

test('harnessHome defaults to ~/.harness (AC2)', () => {
  assert.equal(harnessHome({}), path.join(os.homedir(), '.harness'));
  const custom = path.join(os.tmpdir(), 'somewhere');
  assert.equal(harnessHome({ HARNESS_HOME: custom }), custom);
});

test('readSettings writes {"port":4000} when absent and the env port wins (AC4)', () => {
  const home = tempHome();
  try {
    assert.deepEqual(readSettings(home, {}), { port: 4000, slots: 5 });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8')), { port: 4000 });
    assert.deepEqual(readSettings(home, { HARNESS_WORKER_PORT: '4555' }), { port: 4555, slots: 5 });
    assert.deepEqual(readSettings(home, { HARNESS_WORKER_PORT: '0' }), { port: 0, slots: 5 });
  } finally {
    cleanup(path.dirname(home));
  }
});

test('readSettings names the key of an invalid port (AC4)', () => {
  const home = tempHome();
  try {
    assert.throws(() => readSettings(home, { HARNESS_WORKER_PORT: 'abc' }), /HARNESS_WORKER_PORT/);
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ port: 'x' }));
    assert.throws(() => readSettings(home, {}), /"port"|\bport\b/);
  } finally {
    cleanup(path.dirname(home));
  }
});

test('slots comes from settings.json, is 5 without it, and the file is left as it is (AC3)', () => {
  const home = tempHome();
  try {
    fs.mkdirSync(home, { recursive: true });
    const file = path.join(home, 'settings.json');
    fs.writeFileSync(file, '{"port":4100}');
    assert.equal(readSettings(home, {}).slots, 5, 'the default');
    assert.equal(fs.readFileSync(file, 'utf8'), '{"port":4100}', 'the file is not rewritten');
    fs.writeFileSync(file, '{"slots":3}');
    assert.equal(readSettings(home, {}).slots, 3);
    assert.equal(readSettings(home, { HARNESS_WORKER_PORT: '4555' }).slots, 3, 'the port variable changes no slot');
  } finally {
    cleanup(path.dirname(home));
  }
});

test('readSettings names slots when it is not a whole number from 1 (AC3)', () => {
  const home = tempHome();
  try {
    fs.mkdirSync(home, { recursive: true });
    for (const bad of ['0', '-1', '1.5', '"many"', 'null']) {
      fs.writeFileSync(path.join(home, 'settings.json'), `{"slots":${bad}}`);
      assert.throws(() => readSettings(home, {}), /slots/, `slots: ${bad}`);
    }
  } finally {
    cleanup(path.dirname(home));
  }
});
