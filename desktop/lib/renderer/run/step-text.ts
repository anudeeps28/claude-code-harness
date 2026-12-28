// A step shortened for its row: the file or command it was given, the first line of its result and its local time.
// Nothing here changes what is kept of the step.
const SHOWN = 200;
// The inputs that name what a tool works on, the most telling first.
const TARGETS = ['command', 'file_path', 'notebook_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt', 'skill'];

export function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  return value === null || value === undefined ? '' : JSON.stringify(value, null, 2);
}

export function firstLine(text: string): string {
  const start = text.slice(0, SHOWN * 2).trimStart();
  const end = start.indexOf('\n');
  return (end < 0 ? start : start.slice(0, end)).slice(0, SHOWN);
}

export function targetOf(input: unknown): string {
  if (input === null || typeof input !== 'object') return firstLine(textOf(input));
  const fields = input as Readonly<Record<string, unknown>>;
  const named = TARGETS.map((name) => fields[name]).find((value) => typeof value === 'string' && value !== '');
  return firstLine(typeof named === 'string' ? named : JSON.stringify(input));
}

// "10:36:40", or nothing for a time that cannot be read.
export function clockOf(ts: string): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '';
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map((part) => String(part).padStart(2, '0')).join(':');
}
