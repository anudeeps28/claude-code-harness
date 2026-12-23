// The board of the worker the window is connected to.
import { asBoard, type Board } from '../../worker-client/index.js';
import { type Asked, useAsked } from '../shared/useAsked.js';

// `address` is the worker's, only while the window says it is connected.
export function useBoard(address: string | undefined): Asked<Board> {
  return useAsked(address, '/api/board', asBoard, 'a board');
}
