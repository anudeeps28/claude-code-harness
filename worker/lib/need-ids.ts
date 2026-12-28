// The lasting ids of a Feature's needs (each open question, its plan gate, each stuck story, "Is it finished?", wait), the sentence that
// announces each one, and the ids a stream's client says it already knows.
import { createHash } from 'node:crypto';
import type { FeatureFacts } from './board-files.js';
import type { NeedItem } from './board-types.js';
import { HttpError } from './http-json.js';
import { atGate } from './readers/feature-state.js';

const SENTENCE_LIMIT = 200;
const MOST_KNOWN = 200;

// Control characters, line breaks and the marks that turn the direction of text.
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]+/g;

// Text from a project's files, made fit to show outside the app.
export function plainLine(text: string, limit = SENTENCE_LIMIT): string {
  const line = text.replace(UNPRINTABLE, ' ').trim();
  return line.length > limit ? `${line.slice(0, limit)}…` : line;
}

const hashOf = (raw: string): string => createHash('sha256').update(raw).digest('hex').slice(0, 16);

// One part of an id, with no comma or slash: a name that is not plain stands as its hash.
const part = (raw: string): string =>
  (/^[A-Za-z0-9._-]{1,100}$/.test(raw) ? raw : `~${hashOf(raw)}`);

// When the story got stuck: the time of its latest story-stuck line, empty when none is written yet.
function stuckAt(facts: FeatureFacts, sid: string): string {
  const line = facts.log.filter((l) => l.event === 'story-stuck' && l.story === sid).at(-1);
  return (line?.ts ?? '').replace(/[^0-9A-Za-z:.+-]/g, '').slice(0, 40);
}

// What every id of one Feature's needs begins with.
export const leadOf = (project: string, fid: string): string => `${part(project)}/${part(fid)}/`;

// A run that waits for the person, named by what it last said.
export const waitingItem = (project: string, fid: string, lastMessage: string): NeedItem => ({
  id: `${leadOf(project, fid)}waiting:${hashOf(lastMessage)}`, kind: 'waiting', text: plainLine(`Waiting on you: ${lastMessage}`),
});

export function needItems(
  project: string, facts: FeatureFacts, causeOf: (sid: string) => string | null,
): readonly NeedItem[] {
  const lead = leadOf(project, facts.fid);
  const questions = facts.openQuestions.map((q): NeedItem => (
    { id: `${lead}question:${part(q.id || q.text)}`, kind: 'question', text: plainLine(`Question: ${q.text}`) }
  ));
  const gate: readonly NeedItem[] = atGate(facts.state.header)
    ? [{ id: `${lead}planGate`, kind: 'planGate', text: 'The plan is ready for you to review' }]
    : [];
  const stuck = facts.state.stories.flatMap((story, at): NeedItem[] => {
    if (story.status !== 'stuck') return [];
    const cause = causeOf(story.sid);
    const text = plainLine(`Story ${at + 1} is stuck${cause === null ? '' : `: ${cause}`}`);
    return [{ id: `${lead}stuck:${part(story.sid)}:${stuckAt(facts, story.sid)}`, kind: 'stuck', text }];
  });
  return [...questions, ...gate, ...stuck];
}

const PART = '[A-Za-z0-9._~-]{1,255}';
const KNOWN_ID = new RegExp(`^${PART}/${PART}/(?:question:${PART}|planGate|finished:[0-9a-f]{1,64}|waiting:[0-9a-f]{1,64}|stuck:${PART}:[0-9A-Za-z:.+-]{0,40})$`);

// ?known=<id>,<id>: null when it is not sent, none when it is empty.
export function parseKnown(value: string | null): readonly string[] | null {
  if (value === null) return null;
  const ids = value === '' ? [] : value.split(',');
  if (ids.length > MOST_KNOWN || !ids.every((id) => KNOWN_ID.test(id))) {
    throw new HttpError(400, `known must be at most ${MOST_KNOWN} ids of needs, separated by commas`);
  }
  return ids;
}
