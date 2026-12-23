// The worker's dot as the app's status dot and the word that goes with it.
import type { CardDot } from '../../worker-client/index.js';
import type { Status } from '../shared/Dot.js';

const DOTS: Readonly<Record<CardDot, { readonly status: Status; readonly word: string }>> = {
  ask: { status: 'needs', word: 'needs you' },
  live: { status: 'working', word: 'working' },
  stuck: { status: 'stuck', word: 'stuck' },
  pr: { status: 'pr', word: 'PR open' },
  hollow: { status: 'waiting', word: 'waiting' },
  done: { status: 'done', word: 'done' },
};

export const dotOf = (dot: CardDot) => DOTS[dot] ?? DOTS.hollow;
