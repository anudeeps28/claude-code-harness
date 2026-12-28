// The patch of the detail cut into one stretch for each file, as `git diff` prints it, and the name each belongs to.
// A stretch is parsed only when its file is opened.
import parseDiff from 'parse-diff';

export interface FileDiffText {
  readonly binary: boolean;
  readonly chunks: readonly parseDiff.Chunk[];
}

// git quotes a name with unusual letters and ends one with a space in a tab.
export const bare = (name: string): string => name.replace(/\t$/, '').replace(/^"(.*)"$/, '$1');
const unprefixed = (name: string): string => bare(name).replace(/^[a-z]\//, '');

function headerOf(section: string): string {
  const at = section.indexOf('\n@@');
  return at < 0 ? section : section.slice(0, at);
}

function nameOf(section: string): string {
  const header = headerOf(section);
  const line = (start: string) => new RegExp(`^${start} (.*)$`, 'm').exec(header)?.[1];
  const named = [line('\\+\\+\\+'), line('---')].find((name) => name !== undefined && name !== '/dev/null');
  if (named !== undefined) return unprefixed(named);
  // A new, deleted or binary file with no lines: only the first line names it, the same name twice.
  const [first = ''] = header.split('\n');
  return unprefixed(/^(?:diff --git )?("?[a-z]\/(.*?)"?) "?[a-z]\/\2"?$/.exec(first)?.[1] ?? first);
}

// By name; a file whose kind changed has two stretches.
export function sectionsOf(patch: string): ReadonlyMap<string, string> {
  const sections = new Map<string, string>();
  for (const section of patch.split(/^(?=diff --git )/m)) {
    if (section === '') continue;
    const name = nameOf(section);
    sections.set(name, (sections.get(name) ?? '') + section);
  }
  return sections;
}

export const isBinary = (section: string): boolean => /^(Binary files .* differ|GIT binary patch)$/m.test(headerOf(section));

export function readSection(section: string): FileDiffText {
  const binary = isBinary(section);
  return { binary, chunks: parseDiff(section).flatMap((file) => file.chunks) };
}
