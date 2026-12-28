// @vitest-environment node
// What a text loses before it is written. Every secret here is a fake one, put together as the test runs.
import { expect, test } from 'vitest';
import { clean, errorText } from '../../lib/main/log-filter.js';

const fake = (prefix: string, part: string, times: number) => `${prefix}${part.repeat(times)}`;

function jsonError(text: string): string {
  try {
    JSON.parse(text);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the sample is valid JSON');
}

test('passwords, keys, patches and quoted file text are left out (AC3)', () => {
  const accessKey = fake('worker-access-', 'k9', 12);
  const block = fake('MIIfake', 'QUJD', 10);
  const header = fake('-----BEGIN RSA ', 'PRIVATE KEY-----', 1);
  const footer = fake('-----END RSA ', 'PRIVATE KEY-----', 1);
  // Each case: what it is, the text, and the parts of it that must be gone.
  const cases: [string, string, string[]][] = [
    ['a key block', `${header}\n${block}\n${footer}`, [block]],
    ['a Bearer value', `Authorization: Bearer ${fake('bearer-', 'v1', 10)}`, [fake('bearer-', 'v1', 10)]],
    ['password=', `password=${fake('pw-', 'aa', 6)}`, [fake('pw-', 'aa', 6)]],
    ['token=', `token=${fake('tk-', 'bb', 6)}`, [fake('tk-', 'bb', 6)]],
    ['secret=', `secret=${fake('sc-', 'cc', 6)}`, [fake('sc-', 'cc', 6)]],
    ['key=', `key=${fake('ky-', 'dd', 6)}`, [fake('ky-', 'dd', 6)]],
    ['a password in an address', `https://sample-user:${fake('urlpw', 'ee', 6)}@example.invalid/repo.git`, [fake('urlpw', 'ee', 6)]],
    ['a GitHub key', fake('ghp_', 'A1', 18), [fake('A1', 'A1', 17)]],
    ['a fine-grained GitHub key', fake('github_pat_', 'B2', 30), [fake('B2', 'B2', 29)]],
    ['an Anthropic key', fake('sk-ant-api03-', 'C3', 30), [fake('C3', 'C3', 29)]],
    ['an OpenAI key', fake('sk-', 'D4', 24), [fake('D4', 'D4', 23)]],
    ['an OpenAI project key', fake('sk-proj-', 'E5', 24), [fake('E5', 'E5', 23)]],
    ['a Slack key', fake('xoxb-', '123456-', 3), ['123456-123456']],
    ['an AWS key', fake('AKIA', 'QZ7W', 4), [fake('QZ7W', 'QZ7W', 3)]],
    ["the worker's access key", `asked with ${accessKey}`, [accessKey]],
    ['diff lines',
      'diff --git a/pay.ts b/pay.ts\n--- a/pay.ts\n+++ b/pay.ts\n@@ -1,3 +1,3 @@\n const zqcontext = 1;\n-const zqremoved = 2;\n+const zqadded = 3;',
      ['zqcontext', 'zqremoved', 'zqadded']],
    ['file text a JSON error quotes', jsonError('zqfiletext {'), ['zqfiletext']],
  ];
  for (const [what, planted, gone] of cases) {
    const cleaned = clean(`harmless before\n${planted}\n    at listen (main.js:12:11)`, [accessKey]);
    expect(cleaned, `${what}: the text around it stays`).toContain('harmless before');
    expect(cleaned, `${what}: the stack stays`).toContain('at listen (main.js:12:11)');
    for (const part of gone) {
      expect(planted, `${what}: companion, it was there`).toContain(part);
      expect(cleaned, what).not.toContain(part);
    }
    expect(cleaned, `${what}: said to be left out`).toContain('[left out]');
  }

  const harmless = [
    'Error: the monkey cannot reach http://127.0.0.1:4000/api/health',
    '    at listen (file:///opt/sample/worker/dist/lib/main.js:12:11)',
    'ENOENT: no such file or directory, open /home/sample/.harness/settings.json',
  ].join('\n');
  expect(clean(harmless, [accessKey]), 'paths, addresses and function names stay').toBe(harmless);
});

test('an error is written with its stack and causes, and nothing else that hangs on it (AC1, AC3)', () => {
  const cause = new Error('the volume is gone', { cause: 'a cause that is only text' });
  const error = Object.assign(new TypeError('the disk is full', { cause }), {
    output: 'what-git-printed', stdout: Buffer.from('more-of-it'),
  });
  const text = errorText(error);
  for (const part of ['TypeError', 'the disk is full', 'the volume is gone', 'a cause that is only text']) {
    expect(text, part).toContain(part);
  }
  expect(text.split('\n').filter((line) => /^\s+at /.test(line)).length, 'lines of the stack').toBeGreaterThan(1);
  expect(text).not.toContain('what-git-printed');
  expect(text).not.toContain('more-of-it');

  expect(errorText('only a text was thrown')).toContain('only a text was thrown');
  const circle = new Error('its own cause');
  (circle as { cause?: unknown }).cause = circle;
  expect(errorText(circle), 'a cause that is itself ends').toContain('its own cause');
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
    expect(planted, `${what}: companion, it was there`).toContain(gone);
    expect(cleaned, what).not.toContain(gone);
    expect(cleaned, `${what}: the text around it stays`).toContain('harmless before');
    expect(cleaned, `${what}: the stack stays`).toContain('at listen (main.js:12:11)');
  }
  const sentence = 'Error: the token was not found, and no password is set\n    at getKey (main.js:12:11)';
  expect(clean(sentence), 'ordinary sentences stay').toBe(sentence);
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
      expect(planted, 'companion: it was there').toContain(PLANTED);
      expect(cleaned, `${planted}: the text before it stays`).toContain('harmless before');
      expect(cleaned, `${planted}: the stack stays`).toContain('at listen (main.js:12:11)');
      return cleaned.includes(PLANTED);
    });
  expect(left, 'where the value stayed').toEqual([]);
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
    expect(cleaned, planted).not.toContain(PLANTED);
    expect(cleaned, planted).toContain(stays);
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
  for (const [planted, left] of cases) expect(clean(planted), planted).toBe(left);
  // A quoted option, a name that is only part of one, an option with no value, a dash in a sentence, and an arrow.
  for (const plain of ["error: option '--token' needs a value", 'sample --password-file list.txt --token', 'the old -- key -- is gone',
    'TypeError: (a, b) => a.sort is not a function']) expect(clean(plain), plain).toBe(plain);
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
      expect(large, `${what}: ms of processor time`).toBeLessThan(1_000);
      if (large > CHEAP) {
        expect(large, `${what}: ms for four times the text of ${small} ms`).toBeLessThan(8 * (small + CLOCK_STEP));
      }
    }
  }
});
