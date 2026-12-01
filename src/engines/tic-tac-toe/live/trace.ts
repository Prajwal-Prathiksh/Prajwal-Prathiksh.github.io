// A minimax search of Tic-tac-toe recorded step by step, for the companion's step-through figure
// ("backup", live/backup.ts) and the still frames figures.ts draws for the PDF. The search is the
// game's own `minimax`: its `visit` hook reports every position as the search enters it, on the
// one board the search fills and clears, and each position's value is the engine's. The steps
// between entries (filling a square, clearing it, choosing among the values) are read off the
// order of entries, which is the engine's order: empty squares from 0 to 8, depth first.

import { minimax, winner, type Mark } from '../../../games/tic-tac-toe/game';

/** A position the search entered, in the order it entered them. */
export interface TraceNode {
  /** The board as nine characters, `.` for an empty square. */
  board: string;
  /** Plies since the search began: 0 for the root. */
  depth: number;
  /** Index of the position this one was reached from; -1 for the root. */
  parent: number;
  /** The square played to reach it from its parent; null for the root. */
  square: number | null;
  /** The minimax value from O's side, with `depth` counted from the root (10 - d for an O win after d plies). */
  value: number;
  /** The mark to move here. */
  player: 'X' | 'O';
  /** Whether the game is over here, so the search scores it without looking further. */
  over: boolean;
  /** Indices of the positions reached from this one, in the order the search tried them. */
  children: number[];
}

/**
 * One step of the search. `start`: the search begins at the root. `play`: a square is filled and
 * the search enters `node`. `end`: `node` is a finished game and is scored. `clear`: back at
 * `node` after a child returned, the square is emptied again. `choose`: every square of `node` has
 * been tried and it takes the best value for its player.
 */
export interface TraceStep {
  kind: 'start' | 'play' | 'end' | 'clear' | 'choose';
  node: number;
  /** The board the search holds after this step. */
  board: string;
  /** The square filled (`play`) or emptied (`clear`); null otherwise. */
  square: number | null;
  /** For `clear`, the child just finished; -1 otherwise. */
  child: number;
  /** The lines of the minimax pseudocode (@alg:minimax, numbered from 1) this step runs. */
  lines: number[];
}

const text = (b: Mark[]) => b.map((m) => m ?? '.').join('');
const parse = (s: string): Mark[] => [...s].map((c) => (c === '.' ? null : (c as Mark)));
const other = (p: 'X' | 'O') => (p === 'X' ? 'O' : 'X');

/**
 * The whole search from `board` with `player` to move, as positions and steps. Meant for small
 * trees (a few empty squares): it scores every position it enters with a search of its own.
 */
export function minimaxTrace(board: string, player: 'X' | 'O'): { nodes: TraceNode[]; steps: TraceStep[] } {
  const entered: { board: string; depth: number }[] = [];
  minimax(parse(board), player, 0, (b, depth) => entered.push({ board: text(b), depth }));

  const nodes: TraceNode[] = [];
  const path: number[] = [];
  for (const { board: b, depth } of entered) {
    path.length = depth;
    const parent = depth ? path[depth - 1] : -1;
    const square = parent < 0 ? null : [...b].findIndex((c, i) => c !== nodes[parent].board[i]);
    const p = depth % 2 ? other(player) : player;
    const cells = parse(b);
    nodes.push({ board: b, depth, parent, square, value: minimax(cells, p, depth), player: p, over: Boolean(winner(cells)), children: [] });
    if (parent >= 0) nodes[parent].children.push(nodes.length - 1);
    path.push(nodes.length - 1);
  }

  const steps: TraceStep[] = [{ kind: 'start', node: 0, board, square: null, child: -1, lines: [1, 2] }];
  const finish = (i: number) => {
    const n = nodes[i];
    if (!n.over) steps.push({ kind: 'choose', node: i, board: n.board, square: null, child: -1, lines: [5] });
    if (n.parent >= 0) steps.push({ kind: 'clear', node: n.parent, board: nodes[n.parent].board, square: n.square, child: i, lines: [4] });
  };
  const stack: number[] = [0];
  for (let i = 1; i < nodes.length; i++) {
    while (nodes[stack[stack.length - 1]].depth >= nodes[i].depth) finish(stack.pop()!);
    steps.push({ kind: 'play', node: i, board: nodes[i].board, square: nodes[i].square, child: -1, lines: [3] });
    if (nodes[i].over) steps.push({ kind: 'end', node: i, board: nodes[i].board, square: null, child: -1, lines: [1] });
    stack.push(i);
  }
  while (stack.length) finish(stack.pop()!);
  return { nodes, steps };
}
