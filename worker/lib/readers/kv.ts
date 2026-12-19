// Shared scanner for `key=value` runs. A value is "quoted" (to the closing quote, \" allowed) or bare.
// A bare value stops at the next whitespace ('word') or, when `spaced`, at the next ` key=` ('spaced').
const KEY = /^([A-Za-z][A-Za-z0-9_-]*)=/;
const NEXT_KEY = /\s[A-Za-z][A-Za-z0-9_-]*=/;

function readQuoted(text: string, from: number): { value: string; end: number } {
  let value = '';
  let i = from + 1;
  while (i < text.length && text[i] !== '"') {
    if (text[i] === '\\' && i + 1 < text.length) i += 1;
    value += text[i];
    i += 1;
  }
  return { value, end: i + 1 };
}

function readBare(text: string, from: number, spaced: boolean): { value: string; end: number } {
  const rest = text.slice(from);
  const stop = spaced ? rest.search(NEXT_KEY) : rest.search(/\s/);
  const end = stop === -1 ? text.length : from + stop;
  return { value: text.slice(from, end).trim(), end };
}

// Returns the pairs in order, or null when the text does not start with a `key=`.
export function scanPairs(text: string, spaced: boolean): Array<[string, string]> | null {
  const pairs: Array<[string, string]> = [];
  let pos = 0;
  while (pos < text.length) {
    while (pos < text.length && /\s/.test(text[pos] as string)) pos += 1;
    if (pos >= text.length) break;
    const match = KEY.exec(text.slice(pos));
    if (match === null) return pairs.length === 0 ? null : pairs;
    pos += match[0].length;
    const read = text[pos] === '"' ? readQuoted(text, pos) : readBare(text, pos, spaced);
    pairs.push([match[1] as string, read.value]);
    pos = read.end;
  }
  return pairs;
}
