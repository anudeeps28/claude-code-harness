// Known key and token shapes, replaced by `[hidden]`. Every pattern starts at a fixed marker (or at the start of a
// word or the end of an escape) and repeats one character class at a time, so none can run away on a long text.

const HIDDEN = '[hidden]';

// Where a key may start: not in the middle of a longer word, unless the letters before it end an escape: a colour
// code (ESC[32m), a printed \n, \r, \t or \u003d, or a URL escape such as %3D.
const ESCAPE_END = String.raw`(?<=\[[0-9;]{0,20}m)|(?<=\\[nrt])|(?<=\\u[0-9A-Fa-f]{4})|(?<=%[0-9A-Fa-f]{2})`;
const START = `(?:(?<![A-Za-z0-9])|${ESCAPE_END})`;

const shape = (body: string): RegExp => new RegExp(`${START}(?:${body})`, 'g');

const PEM_EDGE = '[A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----';
const PEM_BEGIN = new RegExp(`-----BEGIN ${PEM_EDGE}`, 'g');
const PEM_END = new RegExp(`-----END ${PEM_EDGE}`, 'g');
// How far after a begin line without an end line key lines are looked for: past the headers of an encrypted key.
const PEM_LOOK = 400;
// A very long run of base64, or a shorter one with a digit, "+" or "/" in it that ends its line: a key line, not
// source code.
const KEY_LINE = /(?<![A-Za-z0-9+/])(?:[A-Za-z0-9+/]{40,}|(?=[A-Za-z]*[0-9+/])[A-Za-z0-9+/]{16,}={0,2}[ \t]*(?=$|[\r\n"'`,]|\\[rnt"]))/;
// Nothing but base64 up to the end of the text: a key that was cut off in its first line.
const CUT_OFF = /^(?:\s|\\[rnt])*[A-Za-z0-9+/=]+\s*$/;

const keyFollows = (rest: string): boolean => KEY_LINE.test(rest.slice(0, PEM_LOOK)) || (rest.length < PEM_LOOK && CUT_OFF.test(rest));

// A private key block is hidden to its end line. Without one it is hidden to the end of the text, but only when key
// lines follow: a text may just name the begin line.
function maskKeyBlocks(text: string): string {
  const ends = [...text.matchAll(PEM_END)];
  let nextEnd = 0;
  let done = '';
  let from = 0;
  for (const begin of text.matchAll(PEM_BEGIN)) {
    if (begin.index < from) continue;
    const after = begin.index + begin[0].length;
    while ((ends[nextEnd]?.index ?? Infinity) < after) nextEnd += 1;
    const end = ends[nextEnd];
    if (end === undefined && !keyFollows(text.slice(after, after + PEM_LOOK + 1))) continue;
    done += `${text.slice(from, begin.index)}${HIDDEN}`;
    from = end === undefined ? text.length : end.index + end[0].length;
  }
  return done + text.slice(from);
}

// A JSON web token: it starts a run of its own characters, so a long run is looked at once.
const JWT = new RegExp(String.raw`(?:(?<![A-Za-z0-9_-])|${ESCAPE_END})eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*`, 'g');

const VALUE = '[A-Za-z0-9._~+/=-]+';
// After the authorization header's name its value is hidden whatever it looks like: written plain, as JSON (also
// printed inside a string) or as a `-H` argument. The name and the scheme word stay.
const AFTER_HEADER = new RegExp(String.raw`(authorization\\?["']?[ \t]{0,8}[:=][ \t]{0,8}\\?["']?bearer[ \t]{1,8})${VALUE}`, 'gi');
// The header's value alone, as a field of that name holds it.
const HEADER_VALUE = new RegExp(String.raw`^([ \t]{0,8}bearer[ \t]{1,8})${VALUE}`, 'i');

// A value after the word alone: the word stays.
const AFTER_SCHEME = new RegExp(String.raw`(${START}bearer[ \t]{1,8})([A-Za-z0-9._~+/=-]{16,})`, 'gi');

// Not an ordinary word after "bearer": it has a digit or a capital inside, or is very long.
const mayBeToken = (value: string): boolean => /[0-9]|[a-z][A-Z]/.test(value) || value.length >= 32;

const SHAPES: readonly RegExp[] = [
  JWT,
  // Anthropic and OpenAI.
  shape('sk-[A-Za-z0-9_-]{20,}'),
  // GitHub and GitLab.
  shape('gh[pousr]_[A-Za-z0-9]{20,}'),
  shape('github_pat_[A-Za-z0-9_]{20,}'),
  shape('glpat-[A-Za-z0-9_-]{20,}'),
  // AWS, Slack, Google, Stripe and npm.
  shape('(?:AKIA|ASIA)[A-Z0-9]{16}'),
  shape('xox[abeoprs]-[A-Za-z0-9-]{10,}'),
  shape('AIza[A-Za-z0-9_-]{35}'),
  shape('[rs]k_(?:live|test)_[A-Za-z0-9]{16,}'),
  shape('npm_[A-Za-z0-9]{36}'),
];

export function maskText(text: string): string {
  const shaped = SHAPES.reduce((done, pattern) => done.replace(pattern, HIDDEN), maskKeyBlocks(text));
  const masked = shaped.replace(AFTER_HEADER, `$1${HIDDEN}`);
  return masked.replace(AFTER_SCHEME, (whole, scheme: string, value: string) => (mayBeToken(value) ? `${scheme}${HIDDEN}` : whole));
}

// The value of a field, which may be named after the authorization header.
function maskField(name: string, held: unknown): unknown {
  if (typeof held === 'string' && /authorization$/i.test(name)) return maskText(held.replace(HEADER_VALUE, `$1${HIDDEN}`));
  return maskValue(held);
}

// Every string inside `value`, names of fields included.
export function maskValue(value: unknown): unknown {
  if (typeof value === 'string') return maskText(value);
  if (Array.isArray(value)) return value.map(maskValue);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([name, held]) => [maskText(name), maskField(name, held)]));
}
