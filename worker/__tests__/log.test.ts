// The worker's own log, <HARNESS_HOME>/logs/worker.log: a real worker with no desktop app, and for the sizes
// the log itself.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { clean } from '../lib/log-filter.js';
import { createLog } from '../lib/log.js';
import { cleanup, request, tempDir, tempHome, workerDir } from './helpers.js';
import { startCrashable } from './thrower.js';

const MB = 1024 * 1024;
const TIME = String.raw`\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z`;
// The first line of an event whose name has this word in it. 0.1.0 is the version in worker/package.json.
const line = (word: string) => new RegExp(`^${TIME} worker 0\\.1\\.0 [a-z-]*${word}[a-z-]*\\b`, 'm');

const logFile = (home: string) => path.join(home, 'logs', 'worker.log');
function logText(home: string): string {
  assert.ok(fs.existsSync(logFile(home)), `there is a log: ${logFile(home)}`);
  return fs.readFileSync(logFile(home), 'utf8');
}

test('a worker started by hand writes its start, stop and crash, with time, version and the full error (AC1)', async () => {
  const home = tempHome();
  const from = Date.now();
  try {
    const first = await startCrashable(home);
    try {
      assert.equal(await first.stop(), 0, 'it stops by itself');
    } finally {
      await first.remove();
    }
    let text = logText(home);
    assert.match(text, line('start'));
    assert.match(text, line('stop'));
    const at = Date.parse(text.split(' ')[0]!);
    assert.ok(at >= from - 1000 && at <= Date.now() + 1000, `the time is that of this run: ${text.split(' ')[0]}`);

    for (const how of ['thrown', 'at-start'] as const) {
      const worker = await startCrashable(home, { how, message: `message-${how}`, cause: `cause-${how}`, hanging: 'planted-hanging' });
      try {
        if (how === 'thrown') worker.crash();
        assert.equal(await worker.ended, 1);
      } finally {
        await worker.remove();
      }
      text = logText(home);
      assert.match(text, line('crash'), how);
      const entry = text.split(new RegExp(`^(?=${TIME} )`, 'm')).find((part) => part.includes(`message-${how}`)) ?? '';
      assert.match(entry, line('crash'), `${how}: the error is under the line of the crash: ${text}`);
      assert.match(entry, /^ {2,}at .*thrower\.cjs:\d+:\d+/m, `${how}: a line of the stack, moved in`);
      assert.ok(entry.includes(`cause-${how}`), `${how}: the cause`);
      assert.ok(!text.includes('planted-hanging'), `${how}: nothing else that hangs on the error`);
    }
  } finally {
    cleanup(path.dirname(home));
  }
});

test("passwords, keys, patches and quoted file text are left out of the worker's log (AC3)", async () => {
  // Fake secrets, put together as the test runs.
  const mark = (name: string) => `zq${name}planted`;
  const pad = 'A1'.repeat(20);
  const secrets: Readonly<Record<string, string>> = {
    password: `password=${mark('pw')}`,
    token: `token=${mark('tk')}`,
    secret: `secret=${mark('sc')}`,
    key: `key=${mark('ky')}`,
    address: `https://sample:${mark('url')}@example.invalid/repo.git`,
    github: `ghp_${mark('gh')}${pad}`,
    anthropic: `sk-ant-api03-${mark('an')}${pad}`,
    openai: `sk-${mark('oa')}${pad}`,
    slack: `xoxb-${mark('sl')}-${pad}`,
    aws: ['AKIA', 'ZQAWSPLANTED1234'].join(''),
    // The worker starts only with a token of 64 hex characters.
    access: 'facade'.repeat(11).slice(0, 64),
  };
  let quoted = '';
  try {
    JSON.parse(`${mark('filetext')} {`);
  } catch (error) {
    quoted = (error as Error).message;
  }
  assert.ok(quoted.includes(mark('file').slice(0, 6)), `companion: the JSON error quotes the text: ${quoted}`);
  const home = tempHome();
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'token'), secrets['access']!);
  const message = [
    'harmless-crash-mark', ...Object.values(secrets), quoted,
    ['-----BEGIN ', 'PRIVATE KEY-----'].join(''), mark('block'), ['-----END ', 'PRIVATE KEY-----'].join(''),
  ].join('\n');
  const cause = ['@@ -1 +1 @@', `-const ${mark('removed')} = 1;`, `+const ${mark('added')} = 2;`,
    `Authorization: Bearer ${mark('bearer')}`].join('\n');
  try {
    const worker = await startCrashable(home, { how: 'thrown', message, cause, hanging: mark('property') },
      { HARNESS_SAMPLE_SECRET: mark('environment') });
    try {
      worker.crash();
      assert.equal(await worker.ended, 1);
    } finally {
      await worker.remove();
    }
    const text = logText(home);
    assert.ok(text.includes('harmless-crash-mark'), `companion: the crash is in the log: ${text}`);
    assert.ok(text.includes('[left out]'), 'what is left out is said to be');
    const planted = ['pw', 'tk', 'sc', 'ky', 'url', 'gh', 'an', 'oa', 'sl', 'block', 'removed', 'added',
      'bearer', 'property', 'environment'].map(mark).concat('facade', 'ZQAWSPLANTED', 'zqfile');
    for (const name of fs.readdirSync(path.join(home, 'logs'))) {
      const file = fs.readFileSync(path.join(home, 'logs', name), 'utf8');
      assert.deepEqual(planted.filter((part) => file.includes(part)), [], `${name}: ${file}`);
    }
  } finally {
    cleanup(path.dirname(home));
  }
});

test("the worker's logs stay under 4 MB and the oldest file goes first (AC4)", () => {
  const home = tempDir('worker-log-');
  const folder = path.join(home, 'logs');
  const files = ['worker.3.log', 'worker.2.log', 'worker.1.log', 'worker.log'];
  const sizes = () => (fs.existsSync(folder) ? fs.readdirSync(folder) : [])
    .map((name) => [name, fs.statSync(path.join(folder, name)).size] as const);
  try {
    const log = createLog({ folder, version: '0.1.0', now: () => Date.now() });
    const filler = 'x'.repeat(1000);
    // About 10 MB, all through one log, and the sizes are looked at on the way.
    for (let n = 1; n <= 10_000; n += 1) {
      log.write('worker-started', { mark: `entry-${n}.`, filler });
      if (n % 500 === 0) {
        for (const [name, size] of sizes()) assert.ok(size <= MB, `${name} after ${n} lines is ${size} bytes`);
      }
    }
    console.log(`sizes after 10 MB of lines: ${sizes().map(([name, size]) => `${name}=${size}`).join(' ')}`);
    assert.deepEqual(sizes().map(([name]) => name).sort(), [...files].sort());
    assert.ok(sizes().reduce((sum, [, size]) => sum + size, 0) <= 4 * MB);
    const kept = files.flatMap((name) => [...fs.readFileSync(path.join(folder, name), 'utf8').matchAll(/entry-(\d+)\./g)]
      .map((found) => Number(found[1])));
    assert.ok(kept.length > 2000, `there are entries: ${kept.length}`);
    assert.ok(kept[0]! > 1, 'the oldest ones are gone');
    assert.deepEqual(kept, Array.from({ length: kept.length }, (_, i) => 10_000 - kept.length + 1 + i),
      'from worker.3.log to worker.log: in order, nothing missing, up to the newest');
  } finally {
    cleanup(home);
  }
});

test('a worker that cannot write its log still answers (AC6)', async () => {
  const home = tempHome();
  fs.mkdirSync(home, { recursive: true });
  const folder = path.join(home, 'logs');
  fs.writeFileSync(folder, 'a file where the folder should be');
  try {
    const worker = await startCrashable(home);
    try {
      assert.ok(worker.port !== undefined, `it starts: ${worker.stderr()}`);
      assert.equal((await request(worker.port, 'GET', '/api/health')).status, 200);
      assert.equal(await worker.stop(), 0, 'and stops as ever');
    } finally {
      await worker.remove();
    }
    assert.equal(fs.readFileSync(folder, 'utf8'), 'a file where the folder should be');
  } finally {
    cleanup(path.dirname(home));
  }
});

test("the worker's log knows no network (AC3)", () => {
  const source = fs.readFileSync(path.join(workerDir, 'lib', 'log.ts'), 'utf8');
  const imports = [...source.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^import\s+)['"]([^'"]+)['"]/gm)]
    .map((found) => found[1]!);
  assert.ok(imports.includes('node:fs'), `companion: it writes files: ${imports.join(', ')}`);
  assert.deepEqual(imports.filter((from) => /^(node:)?(http2?|https|net|tls|dgram|dns|child_process)$/.test(from)), []);
  assert.doesNotMatch(source, /\bfetch\s*\(|WebSocket/);
});

test('names with a colon, Basic headers, escaped quotes and a diff line in a message are left out (AC3)', () => {
  // What each sample is, the text, and the part of it that must be gone.
  const cases: [string, string, string][] = [
    ['password: value', 'password: zqaaplanted', 'zqaaplanted'],
    ['token: value', 'token: zqbbplanted', 'zqbbplanted'],
    ['client_secret: value', 'client_secret: zqccplanted', 'zqccplanted'],
    ['apiKey: "value"', 'apiKey: "zqddplanted"', 'zqddplanted'],
    ["an inspected password: 'x'", "{ password: 'zqeeplanted' }", 'zqeeplanted'],
    ['a Basic header', 'Authorization: Basic enFmZnBsYW50ZWQ6cHc=', 'enFmZnBsYW50ZWQ6cHc'],
    ['an inspected Basic header', "{ authorization: 'Basic enFnZ3BsYW50ZWQ6cHc=' }", 'enFnZ3BsYW50ZWQ6cHc'],
    ['an escaped quote', '{"password":"ab\\"zqhhplanted"}', 'zqhhplanted'],
    ['an escaped quote in single quotes', "secret: 'ab\\'zqiiplanted'", 'zqiiplanted'],
    ['a quote never closed', 'password="ab\\"zqjjplanted', 'zqjjplanted'],
    ['a diff line that begins an error', 'Error: +const zqkkplanted = 1;', 'zqkkplanted'],
    ['a removed line that begins a cause', 'Caused by: TypeError: -const zqllplanted = 1;', 'zqllplanted'],
    ['a space before the colon', 'password : zqmmplanted', 'zqmmplanted'],
    ['escaped JSON in a string', '{"body":"{\\"password\\":\\"zqnnplanted\\"}"}', 'zqnnplanted'],
    ['an escaped quote in escaped JSON', '{\\"token\\":\\"ab\\\\\\"zqooplanted\\"}', 'zqooplanted'],
    ['escaped twice', '{\\\\\\"secret\\\\\\":\\\\\\"zqppplanted\\\\\\"}', 'zqppplanted'],
    ['escaped JSON with an Authorization', '{\\"Authorization\\":\\"zqqqplanted\\"}', 'zqqqplanted'],
    ['Authorization with no scheme', 'Authorization: zqrrplanted', 'zqrrplanted'],
    ['an inspected one with no scheme', "{ authorization: 'zqssplanted' }", 'zqssplanted'],
    ['Authorization with another scheme', 'Authorization: Negotiate zqttplanted', 'zqttplanted'],
    ['a value that starts as a scheme does', 'Authorization: token-zquuplanted', 'zquuplanted'],
  ];
  for (const [what, planted, gone] of cases) {
    const cleaned = clean(`harmless before\n${planted}\n    at listen (main.js:12:11)`);
    assert.ok(planted.includes(gone), `${what}: companion, it was there`);
    assert.ok(!cleaned.includes(gone), `${what}: ${cleaned}`);
    assert.ok(cleaned.includes('harmless before'), `${what}: the text around it stays`);
    assert.ok(cleaned.includes('at listen (main.js:12:11)'), `${what}: the stack stays`);
  }
  const sentence = 'Error: the token was not found, and no password is set\n    at getKey (main.js:12:11)';
  assert.equal(clean(sentence), sentence, 'ordinary sentences stay');
});

// Processor time and not the clock: other test files running at the same time do not count. In milliseconds.
function cleaningCost(text: string): number {
  const from = process.cpuUsage();
  clean(text);
  const { user, system } = process.cpuUsage(from);
  return (user + system) / 1000;
}

// Too short a time to say anything about how it grows: Windows counts in steps of 16 ms.
const CHEAP = 100;
// There a measured time may be one whole step short.
const CLOCK_STEP = process.platform === 'win32' ? 16 : 0;

test('cleaning hostile text of 260 KB takes under a second of processor time, growing in step with the text (AC3)', () => {
  for (const piece of ['key="\\"', 'password: \'\\\'', 'token:', 'Authorization: Basic ', 'Error: ', 'password : ', 'Authorization: ', 'password\\":\\"', '\\',
    'password: [', 'token: ["', 'key: {', '[', '\\"', '"', 'password=\\"', 'secret: [\n ',
    'key: Authorization: ', 'password=[a]', '--key ', '--', "'key' => ", 'password=x`', 'key=\\', 'token:\\x']) {
    const filled = (kb: number) => piece.repeat(Math.ceil((kb * 1024) / piece.length));
    // The head makes a long run of one character the value of a name.
    const hostile = (kb: number) => `password\\":\\"${filled(kb)}`;
    const shapes: Readonly<Record<string, (kb: number) => string>> = {
      'as a value': hostile,
      'opened by a bracket': (kb) => `password: [${hostile(kb)}`,
      'as it is': filled,
      // Only then is the pattern for what a JSON error quotes tried at all.
      'after a JSON error': (kb) => ` is not valid JSON ${filled(kb)}`,
    };
    for (const [shape, text] of Object.entries(shapes)) {
      const what = `${JSON.stringify(piece)} ${shape}`;
      let small = Infinity;
      let large = Infinity;
      // The least of a few tries, the two sizes in turn. Four times the text is four times the work, and
      // sixteen times for a pattern that is quadratic.
      for (let tries = 0; tries < 3 && large > CHEAP; tries += 1) {
        small = Math.min(small, cleaningCost(text(65)));
        large = Math.min(large, cleaningCost(text(260)));
      }
      assert.ok(large < 1_000, `${what}: ${large} ms of processor time`);
      if (large > CHEAP) assert.ok(large < 8 * (small + CLOCK_STEP), `${what}: ${small} ms, and ${large} ms for four times the text`);
    }
  }
});

test("one entry of the worker's log is 64 KB at most and says when it was cut (AC4)", () => {
  const home = tempDir('worker-log-');
  const folder = path.join(home, 'logs');
  try {
    const log = createLog({ folder, version: '0.1.0', now: () => Date.now() });
    log.write('worker-crashed', {}, new Error(`begin-${'y'.repeat(200_000)}`));
    const text = fs.readFileSync(path.join(folder, 'worker.log'), 'utf8');
    assert.ok(text.includes('begin-yyyy'), 'the entry is there');
    assert.ok(Buffer.byteLength(text) <= 64 * 1024, `${Buffer.byteLength(text)} bytes`);
    assert.match(text, /\bcut\b/i);
  } finally {
    cleanup(home);
  }
});

test('a rotation that fails loses no older log (AC4)', () => {
  const home = tempDir('worker-log-');
  const folder = path.join(home, 'logs');
  const older = ['worker.1.log', 'worker.2.log', 'worker.3.log'];
  // Which file cannot be renamed, as one held open on Windows cannot.
  try {
    fs.mkdirSync(folder, { recursive: true });
    for (const held of ['worker.log', 'worker.1.log']) {
      for (const name of older) fs.writeFileSync(path.join(folder, name), `kept-${name}`);
      fs.writeFileSync(path.join(folder, 'worker.log'), 'x'.repeat(MB));
      const real = fs.renameSync;
      const rename = mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
        if (path.basename(String(from)) === held) throw new Error('EPERM: held open');
        real(from, to);
      });
      try {
        const log = createLog({ folder, version: '0.1.0', now: () => Date.now() });
        for (let n = 0; n < 5; n += 1) log.write('worker-started', { n });
        assert.ok(rename.mock.callCount() > 0, 'companion: a rotation was tried');
      } finally {
        rename.mock.restore();
      }
      assert.deepEqual(older.map((name) => fs.readFileSync(path.join(folder, name), 'utf8')),
        older.map((name) => `kept-${name}`), `${held} held`);
      assert.equal(fs.statSync(path.join(folder, 'worker.log')).size, MB, `${held} held: the current file`);
    }
  } finally {
    cleanup(home);
  }
});

// Every name a value may be under, times every shape the value may be written in.
const NAMES = ['password', 'passwd', 'pwd', 'token', 'secret', 'key', 'apiKey', 'API_KEY', 'client_secret', 'authorization',
  'Authorization'];
// N is the name, V the planted value.
const SHAPES = [
  'N=V', 'N =V', 'N = V', 'N: V', 'N : V',
  "N='V'", "N: 'V'", "N : 'V'", 'N="V"', 'N: "V"', 'N: `V`', '"N":"V"', "'N': 'V'",
  'N=\\"V\\"', 'N = \\"V\\"', 'N: \\"V\\"', "N=\\'V\\'", 'N=\\"ab\\\\\\"V\\"', '\\"N\\":\\"V\\"', '\\"N\\"=\\"V\\"',
  '\\\\\\"N\\\\\\":\\\\\\"V\\\\\\"', 'N=\\"V',
  "N: [ 'V' ]", 'N=["V"]', "N : [ 'V' ]", 'N: ["x", "V"]', '"N":["V"]', "N: ['a]b', 'V']", "N: [ [ 'x' ], [ 'V' ] ]",
  "N: [\n    'x',\n    'V'\n  ]", '\\"N\\":[\\"x\\",\\"V\\"]', '\\"N\\":[\\"a]b\\",\\"V\\"]',
  "N: { value: 'V' }", '{"N":{"value":"V"}}',
  "N: [ 'Basic V' ]", '"N":"Bearer V"', 'N=\\"Basic V\\"',
  'N: Basic V', 'key: N: V', 'bad token: N: Basic V', 'key: http.extraheader=N: Basic V', 'key: N : V',
  'N=x`V', 'N=[7f]V', 'N={7f}V', 'N=`7f`V', 'N: [ 7f ]V',
  "Map(1) { 'N' => 'V' }", "Map(1) { 'N' => [ 'x', 'V' ] }", 'N => V', 'N=>V',
  'sample --N V', 'sample --N "x V"', "sample --sample-N 'x V'", 'sample --N Basic V', 'bad key: --N V',
];
const PLANTED = 'zqtableplanted';

test('every name in every shape of value loses the value (AC3)', () => {
  const left = NAMES.flatMap((name) => SHAPES.map((shape) => shape.replace('N', name).replace('V', PLANTED)))
    .filter((planted) => {
      const cleaned = clean(`harmless before\n${planted}\nharmless after\n    at listen (main.js:12:11)`);
      assert.ok(planted.includes(PLANTED), 'companion: it was there');
      assert.ok(cleaned.includes('harmless before'), `${planted}: the text before it stays: ${cleaned}`);
      assert.ok(cleaned.includes('at listen (main.js:12:11)'), `${planted}: the stack stays: ${cleaned}`);
      return cleaned.includes(PLANTED);
    });
  assert.deepEqual(left, [], 'where the value stayed');
});

test('what follows a value that was left out stays (AC3)', () => {
  // Each: the text, and what of it must stay.
  const cases: [string, string][] = [
    [`password: [ '${PLANTED}' ] and then it stopped`, 'and then it stopped'],
    [`{\\"token\\":[\\"${PLANTED}\\"]}\n  harmless indented line`, 'harmless indented line'],
    [`secret: [ '${PLANTED}'\nharmless next line`, 'harmless next line'],
    [`key: { value: '${PLANTED}' }, port: 4000`, 'port: 4000'],
    [`password=\\"${PLANTED}\\" for user sample`, 'for user sample'],
    [`password=x\`${PLANTED} host=db`, ' host=db'],
    [`password=[7f]${PLANTED} host=db`, ' host=db'],
    [`Map(2) { 'password' => '${PLANTED}', 'port' => 4000 }`, ", 'port' => 4000 }"],
    [`git clone --token ${PLANTED} --quiet https://example.invalid/repo.git`, ' --quiet https://example.invalid/repo.git'],
    [`run --password --quiet --token ${PLANTED}`, 'run --password --quiet --token '],
  ];
  for (const [planted, stays] of cases) {
    const cleaned = clean(planted);
    assert.ok(!cleaned.includes(PLANTED), `${planted}: ${cleaned}`);
    assert.ok(cleaned.includes(stays), `${planted}: ${cleaned}`);
  }
});

test('a header after a secret name, odd characters in a value, a Map and a command line are left out (AC3)', () => {
  // Each: the text, and all that may be left of it.
  const cases: [string, string][] = [
    ['Error: invalid header key: Authorization: Basic dXNlcjpwYXNz', 'Error: invalid header key: Authorization: Basic [left out]'],
    ['bad token: Authorization: Basic dXNlcjpwYXNz', 'bad token: Authorization: Basic [left out]'],
    ['key: Authorization: abc123def', 'key: Authorization: [left out]'],
    ['key: http.extraheader=AUTHORIZATION: basic dXNlcjpwYXNz', 'key: [left out]AUTHORIZATION: basic [left out]'],
    ['password=x`Kp2vR9 host=db', 'password=[left out] host=db'],
    ['password=[7fK]pQ2m', 'password=[left out]'],
    ['password={7fK}pQ2m', 'password=[left out]'],
    ["Map(1) { 'password' => 'x' }", "Map(1) { 'password' => [left out] }"],
    ['Command failed: sample --password x7 --token y8 push', 'Command failed: sample --password [left out] --token [left out] push'],
  ];
  for (const [planted, left] of cases) assert.equal(clean(planted), left);
  // A quoted option, a name that is only part of one, an option with no value, a dash in a sentence, and an arrow.
  for (const plain of ["error: option '--token' needs a value", 'sample --password-file list.txt --token', 'the old -- key -- is gone',
    'TypeError: (a, b) => a.sort is not a function']) assert.equal(clean(plain), plain);
});
