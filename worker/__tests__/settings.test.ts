import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { harnessHome, readHistoryDays, readRunSettings, readSettings } from '../lib/settings.js';
import { tempHome, cleanup } from './helpers.js';

test('harnessHome defaults to ~/.harness (AC2)', () => {
  assert.equal(harnessHome({}), path.join(os.homedir(), '.harness'));
  const custom = path.join(os.tmpdir(), 'somewhere');
  assert.equal(harnessHome({ HARNESS_HOME: custom }), custom);
});

test('readSettings writes {"port":4000} when absent and the env port wins (AC4)', () => {
  const home = tempHome();
  try {
    // Only the port is compared: the settings hold the claude settings too.
    assert.equal(readSettings(home, {}).port, 4000);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8')), { port: 4000 });
    assert.equal(readSettings(home, { HARNESS_WORKER_PORT: '4555' }).port, 4555);
    assert.equal(readSettings(home, { HARNESS_WORKER_PORT: '0' }).port, 0);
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
    assert.equal(readRunSettings(home).slots, 5, 'the default');
    assert.equal(fs.readFileSync(file, 'utf8'), '{"port":4100}', 'the file is not rewritten');
    fs.writeFileSync(file, '{"slots":3}');
    assert.equal(readRunSettings(home).slots, 3);
  } finally {
    cleanup(path.dirname(home));
  }
});

test('slots is refused by name when it is not a whole number from 1 to 5 (AC3)', () => {
  const home = tempHome();
  try {
    fs.mkdirSync(home, { recursive: true });
    for (const bad of ['0', '-1', '1.5', '6', '"many"', 'null']) {
      fs.writeFileSync(path.join(home, 'settings.json'), `{"slots":${bad}}`);
      assert.throws(() => readRunSettings(home), /slots/, `slots: ${bad}`);
    }
  } finally {
    cleanup(path.dirname(home));
  }
});

test('historyDays is 30, 90 (default), 365 or "forever", and anything else is refused by name (AC2)', () => {
  const home = tempHome();
  try {
    fs.mkdirSync(home, { recursive: true });
    const write = (settings: object) => fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify(settings));
    write({});
    assert.equal(readHistoryDays(home), 90);
    for (const value of [30, 90, 365, 'forever']) {
      write({ historyDays: value });
      assert.equal(readHistoryDays(home), value);
    }
    for (const value of [0, 7, '90', 'never', null]) {
      write({ historyDays: value });
      assert.throws(() => readHistoryDays(home), /historyDays/, `${JSON.stringify(value)} is refused`);
    }
  } finally {
    cleanup(path.dirname(home));
  }
});

test('watchdogMinutes is a whole number from 1, 30 by default, and anything else is refused by name (AC2)', () => {
  const home = tempHome();
  try {
    fs.mkdirSync(home, { recursive: true });
    const write = (settings: object) => fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify(settings));
    write({});
    assert.equal(readRunSettings(home).watchdogMinutes, 30);
    for (const value of [1, 5, 240]) {
      write({ watchdogMinutes: value });
      assert.equal(readRunSettings(home).watchdogMinutes, value);
    }
    for (const value of [0, -1, 0.05, '30', null]) {
      write({ watchdogMinutes: value });
      assert.throws(() => readRunSettings(home).watchdogMinutes, /watchdogMinutes/, `${JSON.stringify(value)} is refused`);
    }
  } finally {
    cleanup(path.dirname(home));
  }
});
