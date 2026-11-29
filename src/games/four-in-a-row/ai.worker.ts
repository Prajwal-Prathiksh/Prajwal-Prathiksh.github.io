// Runs the Four in a Row computer off the main thread for the page's
// opponent and its Hint button. One solver lives for the whole session, so
// what it learns in one move speeds up the next. Requests are answered one at
// a time, in order, with chooseMove's default thinking time.

import { chooseMove, type Choice, type Level } from './ai';
import { Solver } from './rules';

/** Page to worker: choose a move for the position after `seq`. */
export interface MoveRequest {
  /** Chosen by the page and echoed in the response, to match replies to requests. */
  id: number;
  /** Moves so far as columns 0-6, first move first. */
  seq: number[];
  level: Level;
}

/** Worker to page: the chosen move for the request with the same `id`. */
export interface MoveResponse extends Choice {
  id: number;
}

let solver: Solver | null = null;

self.onmessage = (event: MessageEvent<MoveRequest>) => {
  const { id, seq, level } = event.data;
  solver ??= new Solver();
  self.postMessage({ id, ...chooseMove(seq, level, solver) } satisfies MoveResponse);
};
