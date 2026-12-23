// What a text loses before it is written to the log. The desktop app has its own copy: neither module may
// import the other.
// Every pattern is linear in the length of the text, and a long text is cut before it is matched.

const LEFT_OUT = '[left out]';
const TEXT_LIMIT = 256 * 1024;
// Dropped from the end of a text that was cut, so that half a key cannot slip past its pattern.
const CUT_EDGE = 4 * 1024;
// Shorter than this, a "secret" would take ordinary words with it.
const SHORTEST_SECRET = 4;
const CAUSE_LIMIT = 10;

// What to find, what to put there, and a text without which there is nothing to find: looking for that first
// is far cheaper than trying the pattern at every quote.
type Replacement = readonly [find: RegExp, put: string, onlyWith?: string];

const BEFORE_NAMES: readonly Replacement[] = [
  // A key block, to its end line or, without one, to the end of the text.
  [/-----BEGIN [A-Z0-9 ]{0,40}-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}-----|$)/g, LEFT_OUT],
  [/-----END [A-Z0-9 ]{0,40}-----/g, LEFT_OUT],
  // The piece of file text that a JSON error quotes.
  [/(?:\.\.\.)?"[\s\S]{0,200}?"(?:\.\.\.)?(?= is not valid JSON)/g, LEFT_OUT, ' is not valid JSON'],
  [/\b(Bearer\s{1,8})[^\s"',;]+/gi, `$1${LEFT_OUT}`],
];

const AFTER_NAMES: readonly Replacement[] = [
  [
    /(\bAuthorization["']?[ \t]{0,3}(?::|=(?!>))[ \t]{0,3}["']?(?:Basic|Digest|token|ApiKey)[ \t]{1,8})[^\s"',;]+/gi,
    `$1${LEFT_OUT}`,
  ],
  // Without a scheme, or with one not named above: the rest of the value. One in quotes or brackets is not for here.
  [
    /(\bAuthorization["']?[ \t]{0,3}(?::|=(?!>))[ \t]{0,3}["']?)(?!(?:Bearer|Basic|Digest|token|ApiKey)[ \t]|\[left out\]|\\{0,15}["'`]|[\[{])[^\s"',;][^\n"',;]*/gi,
    `$1${LEFT_OUT}`,
  ],
  // The same after the arrow of a Map. A bracket stays, for restAt.
  [/(\bAuthorization["']?[ \t]{0,3}=>(?![ \t\\]*["'])[ \t]{0,3}[[{]?)[^\n"',;]+/gi, `$1${LEFT_OUT}`],
  // A password in an address.
  [/(:\/\/)[^\s/?#]*@/g, `$1${LEFT_OUT}@`],
  [/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{10,}/g, LEFT_OUT],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, LEFT_OUT],
  [/\bxox[abeoprs]-[A-Za-z0-9-]{8,}/g, LEFT_OUT],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}/g, LEFT_OUT],
];

// A name and what parts it from its value. The quote that may close the name may be escaped.
const NAMED =
  /(password|passwd|pwd|token|secret|key|authorization)(?:(?:\\{0,15}["'`])?\s{0,3}=\s{0,3}|\\{0,15}["'`]\s{0,3}:\s{0,3}|[ \t]{0,3}:[ \t]{0,3})/gi;
// The same names in an inspected Map, `'name' => value`, and as an option of a command line, `--name value`.
const MAP_OR_OPTION =
  /(?:password|passwd|pwd|token|secret|key|authorization)(?:(?:\\{0,15}["'`])?[ \t]{0,3}=>[ \t]{0,3}|(?<=(?<![\w-])--[\w-]{0,40})[ \t]{1,8}(?!\s|--|[:=]))/iy;
const ANY_NAME = new RegExp(`${MAP_OR_OPTION.source}|${NAMED.source}`, 'gi');
// A quote, and the backslashes it is escaped by.
const QUOTE = /(\\{0,15})(["'`])/y;
// Without a quote or a bracket. An Authorization value of this kind is left to the patterns for it.
const BARE = /[^\s&"'`,;]+/y;
// The same up to the next name, with the scheme before it and any backtick or left-out piece in it.
const WHOLE = new RegExp(
  `(?:(?!${ANY_NAME.source})(?:Basic|Digest|ApiKey)[ \\t]{1,8}(?![:=]))?(?:(?!${ANY_NAME.source})(?:\\[left out\\]|[^\\s&"',;]))+`, 'iy',
);
// Before a name that is part of an Authorization value: the patterns for that take all of it.
const IN_HEADER = /(?<=\bAuthorization["']?[ \t]{0,3}[:=][^\n"',;]{0,200})/iy;
// A value that is gone already, all but its scheme.
const GONE = /(?:(?:Bearer|Basic|Digest|token|ApiKey)[ \t]{1,8})?\[left out\]/iy;
// What may follow a value and is no part of it.
const CLOSING = /[)\]}.:>`]*(?=[\s&"',;]|$)/y;
// A line that goes on with a list or an object: indented or closing it, and not a line of a stack.
const GOES_ON = /\n(?![ \t]*at )[ \t\]}]/y;

function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

// Where the string opened just before `from` ends: after the quote escaped as the opening one was, or,
// never closed, at the end of the line.
function stringEnd(text: string, from: number, escapes: number, quote: string): number {
  let slashes = 0;
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === '\n') return at;
    if (text[at] === quote && slashes % (2 * escapes + 2) === escapes) return at + 1;
    slashes = text[at] === '\\' ? slashes + 1 : 0;
  }
  return text.length;
}

// Where the list or object opened at `from` ends. Never closed, it takes the lines that go on with it.
function bracketEnd(text: string, from: number): number {
  let depth = 0;
  let at = from;
  while (at < text.length) {
    const quoted = matchAt(QUOTE, text, at);
    if (quoted) {
      at = stringEnd(text, at + quoted[0].length, quoted[1]!.length, quoted[2]!);
      continue;
    }
    const here = text[at]!;
    if (here === '[' || here === '{') depth += 1;
    else if (here === ']' || here === '}') depth -= 1;
    else if (here === '\n' && !matchAt(GOES_ON, text, at)) return at;
    at += 1;
    if (depth === 0) return at;
  }
  return at;
}

function lengthAt(pattern: RegExp, text: string, at: number): number {
  return matchAt(pattern, text, at)?.[0].length ?? 0;
}

// Where a value ends, and where to look for the next name.
type Value = readonly [end: number, next: number];

// The value that starts at `from`; it ends there when there is none to take here.
function valueAt(text: string, from: number, name: string, nameAt: number): Value {
  const upTo = (end: number): Value => [end, end];
  if (text.startsWith(LEFT_OUT, from)) return upTo(from);
  if (text[from] === '[' || text[from] === '{') return upTo(bracketEnd(text, from));
  const quoted = matchAt(QUOTE, text, from);
  if (quoted) return upTo(stringEnd(text, from + quoted[0].length, quoted[1]!.length, quoted[2]!));
  if (name.toLowerCase() === 'authorization') return upTo(from);
  const end = from + lengthAt(BARE, text, from);
  // One that holds another name or goes on further stays as it is, for the patterns after this and restAt. Not
  // over two lines, as the second may go as a line of a patch, and not with an @, which may end an address.
  const stays = (lengthAt(WHOLE, text, from) !== end - from || matchAt(MAP_OR_OPTION, text, nameAt))
    && !/[\n@]/.test(text.slice(nameAt, end)) && !matchAt(IN_HEADER, text, nameAt);
  return [stays ? from : end, end];
}

// What valueAt let stay, and what comes straight after a value in quotes or brackets.
function restAt(text: string, from: number, name: string, nameAt: number): Value {
  const gone = lengthAt(GONE, text, from);
  const opens = gone === 0 && (/[[{]/.test(text[from] ?? '') || matchAt(QUOTE, text, from) !== null);
  const first = opens ? valueAt(text, from, name, nameAt)[0] : from + gone;
  const end = first > from && matchAt(CLOSING, text, first) ? first : first + lengthAt(WHOLE, text, first);
  return gone > 0 && end === first ? [from, from] : [end, end];
}

// The value of each name that says it is a secret, in whatever shape it is written.
function withoutValues(text: string, named: RegExp, find: typeof valueAt): string {
  const names = new RegExp(named);
  const parts: string[] = [];
  let kept = 0;
  for (let found = names.exec(text); found; found = names.exec(text)) {
    const from = names.lastIndex;
    const [end, next] = find(text, from, found[1] ?? '', found.index);
    if (end > from) {
      parts.push(text.slice(kept, from), LEFT_OUT);
      kept = end;
    }
    names.lastIndex = next;
  }
  return parts.join('') + text.slice(kept);
}

function replaced(text: string, patterns: readonly Replacement[]): string {
  return patterns.reduce((left, [pattern, put, onlyWith]) =>
    (onlyWith !== undefined && !left.includes(onlyWith) ? left : left.replace(pattern, put)), text);
}

const DIFF_START = /^diff --git |@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/;
// What an error's head puts before the first line of its message.
const ERROR_NAME = /^(?:Caused by: )?[\w$]{0,80}Error(?: \[\w+\])?: /;
const STACK_LINE = /^\s+at \S.*(?::\d+:\d+\)?|\(<anonymous>\)|\(native\))$/;

// Lines that start with + or - are left out, and after the head of a patch its other lines too.
function withoutDiffs(text: string): string {
  let inPatch = false;
  const kept = text.split('\n').reduce<string[]>((lines, line) => {
    const named = ERROR_NAME.exec(line)?.[0] ?? '';
    const said = line.slice(named.length);
    const head = DIFF_START.test(said);
    const inside = inPatch && !STACK_LINE.test(line) && (line === '' || /^[ +\-\\]/.test(line));
    inPatch = head || inside;
    if (!head && !inside && !/^[+-]/.test(said)) lines.push(line);
    else if (named) lines.push(`${named}${LEFT_OUT}`);
    else if (lines.at(-1) !== LEFT_OUT) lines.push(LEFT_OUT);
    return lines;
  }, []);
  return kept.join('\n');
}

// secrets: exact texts to leave out, such as the worker's access key.
export function clean(text: string, secrets: readonly string[] = []): string {
  const cut = text.length > TEXT_LIMIT;
  const known = secrets.filter((secret) => secret.length >= SHORTEST_SECRET)
    .reduce((left, secret) => left.replaceAll(secret, LEFT_OUT), cut ? text.slice(0, TEXT_LIMIT) : text);
  const named = withoutValues(replaced(known.replaceAll('\r\n', '\n'), BEFORE_NAMES), NAMED, valueAt);
  // Last, so that it can only take more: nothing it takes can hide a value from the steps before it.
  const cleaned = withoutValues(withoutDiffs(replaced(named, AFTER_NAMES)), ANY_NAME, restAt);
  return cut ? `${cleaned.slice(0, -CUT_EDGE)}\n(cut)` : cleaned;
}

function oneError(error: unknown): string {
  if (!(error instanceof Error)) {
    try {
      // With a head line, so that the desktop app knows it for an error.
      return `Error: thrown, not an Error: ${String(error)}`;
    } catch {
      return '(a value that cannot be shown)';
    }
  }
  const head = `${error.name}: ${error.message}`;
  const { stack } = error;
  if (!stack) return head;
  return stack.includes(error.message) ? stack : `${head}\n${stack}`;
}

// An error's name, message, stack and causes, and no other property of it.
export function errorText(error: unknown): string {
  const seen = new Set<unknown>([error]);
  const parts = [oneError(error)];
  let next = error instanceof Error ? error.cause : undefined;
  while (next !== undefined && !seen.has(next) && seen.size <= CAUSE_LIMIT) {
    seen.add(next);
    parts.push(`Caused by: ${oneError(next)}`);
    next = next instanceof Error ? next.cause : undefined;
  }
  return parts.join('\n');
}
