// Reads phase.md per rules/phase-markers.md: first occurrence of a key wins, unknown keys are ignored,
// a missing phase or a schemaVersion other than 1 is null. A key the marker does not carry is the empty string.
export interface PhaseMarker {
  readonly schemaVersion: 1;
  readonly phase: string;
  readonly role: string;
  readonly updated: string;
  readonly skill: string;
  readonly detail: string;
  readonly feature: string;
  readonly story: string;
}

const KNOWN = ['schemaVersion', 'phase', 'role', 'updated', 'skill', 'detail', 'feature', 'story'];

export function readPhaseMarker(text: string): PhaseMarker | null {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf(':');
    if (at <= 0) continue;
    const key = line.slice(0, at).trim();
    if (KNOWN.includes(key) && !values.has(key)) values.set(key, line.slice(at + 1).trim());
  }
  const get = (key: string): string => values.get(key) ?? '';
  if (get('schemaVersion') !== '1' || get('phase') === '') return null;
  return {
    schemaVersion: 1,
    phase: get('phase'),
    role: get('role'),
    updated: get('updated'),
    skill: get('skill'),
    detail: get('detail'),
    feature: get('feature'),
    story: get('story'),
  };
}
