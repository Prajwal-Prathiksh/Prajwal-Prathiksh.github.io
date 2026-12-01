// Background thread for the "solver" live figure: proves the exact score of every column of a
// position with the game's own solver, keeping one Solver (and its transposition table) between
// requests so each new position reuses what earlier ones found.

import { OUT_OF_TIME, Position, Solver } from '../../../games/four-in-a-row/rules';

/** A request: the moves so far and how long a proof may take, in milliseconds. */
export interface SolveRequest { id: number; moves: number[]; budget: number }
/** The answer: each column's score (null when full), or `timedOut`. */
export interface SolveReply { id: number; scores?: (number | null)[]; timedOut?: boolean; nodes: number; ms: number; moves: number }

const solver = new Solver();

onmessage = (e: MessageEvent<SolveRequest>) => {
  const { id, moves, budget } = e.data;
  const started = performance.now();
  const before = solver.nodes;
  const reply: SolveReply = { id, nodes: 0, ms: 0, moves: moves.length };
  try {
    reply.scores = solver.scores(Position.from(moves), started + budget);
  } catch (error) {
    if (error !== OUT_OF_TIME) throw error;
    reply.timedOut = true;
  }
  reply.nodes = solver.nodes - before;
  reply.ms = Math.round(performance.now() - started);
  postMessage(reply);
};
