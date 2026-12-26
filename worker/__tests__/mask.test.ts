// The mask hides keys and leaves ordinary text alone (story 6j2VRfxPc5RRR6W2: AC4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskText, maskValue } from '../lib/mask.js';

// Made-up letters and digits, put together at run time; never a real value.
const filler = (size: number): string => 'Q7xk9Zp2'.repeat(Math.ceil(size / 8)).slice(0, size);
const EDGE = `-----BEGIN RSA PRIVATE ${'KEY'}-----`;
const word = 'Bear' + 'er';

test('AC4 text that only names the private key marker is left as it is', () => {
  const source = [`const marker = '${EDGE}';`, 'const next = readTheFollowingLine(marker);', 'return next;'].join('\n');
  assert.equal(maskText(source), source);
  const prose = `A file that starts with ${EDGE} is refused.\nSee the documentation.`;
  assert.equal(maskText(prose), prose);
});

test('AC4 a private key with no end line is hidden to the end of the text', () => {
  const shapes: Readonly<Record<string, string>> = {
    lines: [EDGE, filler(64), filler(20)].join('\n'),
    firstLineCut: `${EDGE}\n${filler(18)}`,
    cutAtOnce: `${EDGE}\n${filler(8)}`,
    headers: [EDGE, 'Proc-Type: 4,ENCRYPTED', 'DEK-Info: AES-128-CBC,0011', '', filler(64)].join('\n'),
    printed: `${EDGE}\\n${filler(64)}\\n${filler(30)}`,
    oneLine: `${EDGE} ${filler(64)}`,
    numbered: `1:${EDGE}\n2:${filler(64)}`,
  };
  for (const [name, text] of Object.entries(shapes)) {
    const shown = maskText(`before ${text}`);
    assert.ok(shown.startsWith('before ') && shown.includes('[hidden]'), `${name}: ${shown}`);
    assert.equal(shown.includes(filler(8)), false, `${name}: no key line is left: ${shown}`);
  }
});

test('AC4 a cut-off private key on one line with spaces is hidden, whatever follows it', () => {
  const printed = [EDGE, filler(64), filler(64), 'and more'].join(' ');
  const lettersOnly = [EDGE, 'QxkZpqRt'.repeat(8), 'and more'].join(' ');
  for (const [text, key] of [[printed, filler(8)], [lettersOnly, 'QxkZpqRt']] as const) {
    const shown = maskText(`before ${text}`);
    assert.equal(shown, 'before [hidden]', `no key is left of ${key}: ${shown}`);
  }
});

test('AC4 the value after the authorization header name is hidden whatever it looks like', () => {
  const name = 'Author' + 'ization';
  const value = 'qzvkw'.repeat(4);
  const forms = [
    `${name}: ${word} ${value}`,
    `"${name}": "${word} ${value}"`,
    `\\"${name}\\": \\"${word} ${value}\\"`,
    `curl -H "${name}: ${word} ${value}" http://localhost`,
    `curl -H '${name.toLowerCase()}:${word.toLowerCase()} ${value}' http://localhost`,
    `Proxy-${name}: ${word} short`,
  ];
  for (const form of forms) {
    assert.equal(maskText(form), form.replace(value, '[hidden]').replace(/short$/, '[hidden]'), form);
  }
  assert.deepEqual(maskValue({ headers: { [name]: `${word} ${value}` } }), { headers: { [name]: `${word} [hidden]` } });
});

test('AC4 a key right after a printed unicode escape is hidden', () => {
  const key = `${'gh' + 'p_'}${filler(36)}`;
  const escape = '\\' + 'u003d';
  assert.equal(maskText(`q${escape}${key}`), `q${escape}[hidden]`);
});

test('AC4 an ordinary word after the scheme word stays, a value that may be a token is hidden', () => {
  for (const ordinary of ['authentication-based', 'authentication/authorization']) {
    const text = `the ${word.toLowerCase()} ${ordinary} scheme`;
    assert.equal(maskText(text), text);
  }
  const tokens = { digits: filler(20), mixedCase: 'QxkZpqRtvWmnBsdf', long: 'abcdefgh'.repeat(5) };
  for (const [name, token] of Object.entries(tokens)) {
    assert.equal(maskText(`${word} ${token} end`), `${word} [hidden] end`, name);
  }
  assert.equal(maskText(`\u001b[32m${word} ${filler(20)}`), `\u001b[32m${word} [hidden]`, 'after a colour code');
});
