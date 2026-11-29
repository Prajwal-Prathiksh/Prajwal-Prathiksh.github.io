// Web worker that runs the peg solitaire hint solver off the main thread. It takes a
// SolveRequest and answers with a SolveResult. It keeps one Solver per board and search order
// for as long as the worker lives, so positions proved unsolvable carry over between hints; the
// page terminates the worker when it abandons a search, which discards that memory.

import { Solver, type SolveRequest } from './solver';

const solvers = new Map<string, Solver>();

self.onmessage = (e: MessageEvent<SolveRequest>) => {
  const { kind, order } = e.data;
  const key = `${kind}-${order}`;
  if (!solvers.has(key)) solvers.set(key, new Solver(kind, order));
  self.postMessage(solvers.get(key)!.solve(e.data));
};
