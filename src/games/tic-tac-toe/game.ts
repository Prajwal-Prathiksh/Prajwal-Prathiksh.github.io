// Rules and computer player for Tic-tac-toe, used by the Tic-tac-toe page and its companion
// (src/engines/tic-tac-toe). The board is nine squares in row-major order, 0 at the top left;
// X always moves first.

/** A square's mark; null while it is empty. */
export type Mark = 'X' | 'O' | null;

/** The eight lines of three: rows, columns, then the two diagonals. */
export const LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

/** The winning mark and its line; `mark: null` with no line for a full board without a winner; undefined while play goes on. */
export function winner(b: Mark[]) {
  for (const line of LINES) {
    const [a, c, d] = line;
    if (b[a] && b[a] === b[c] && b[a] === b[d]) return { mark: b[a], line };
  }
  return b.every(Boolean) ? { mark: null, line: [] as number[] } : undefined;
}

/**
 * The value of `b` with `player` to move, from O's side: 10 minus the plies to an O win, minus that
 * for an X win, 0 for a draw, so O prefers faster wins and slower losses. `depth` is the plies
 * already played since the search began. It fills squares of `b` while searching and clears them
 * again before returning. `visit`, if given, is called once per position searched, on entry, with
 * the board as the search sees it (the same array throughout, so copy it to keep it) and `depth`.
 */
export function minimax(b: Mark[], player: 'X' | 'O', depth: number, visit?: (b: Mark[], depth: number) => void): number {
  visit?.(b, depth);
  const result = winner(b);
  if (result) return result.mark === 'O' ? 10 - depth : result.mark === 'X' ? depth - 10 : 0;
  const scores = b.flatMap((m, i) => {
    if (m) return [];
    b[i] = player;
    const s = minimax(b, player === 'O' ? 'X' : 'O', depth + 1, visit);
    b[i] = null;
    return [s];
  });
  return player === 'O' ? Math.max(...scores) : Math.min(...scores);
}

/**
 * Each open square's value for `mark` if it plays there, on minimax's scale but from `mark`'s
 * side (10 minus the plies to its win, the plies to its loss minus 10, 0 for a draw); null for a
 * filled square. X is searched with the marks swapped, since minimax scores from O's side.
 * `visit` is passed on to every minimax call, so it sees the searched board, marks swapped for X.
 */
export function squareValues(board: Mark[], mark: 'X' | 'O', visit?: (b: Mark[], depth: number) => void): (number | null)[] {
  const view: Mark[] = mark === 'O' ? [...board] : board.map((m) => (m === 'X' ? 'O' : m === 'O' ? 'X' : null));
  return view.map((m, i) => {
    if (m) return null;
    view[i] = 'O';
    const s = minimax(view, 'X', 1, visit);
    view[i] = null;
    return s;
  });
}

/**
 * The square `mark` plays: with probability `randomness` (0-1) a random open square, otherwise
 * the best by minimax, the first square among equals.
 */
export function computerSquare(board: Mark[], mark: 'X' | 'O', randomness = 0): number {
  const open = board.flatMap((m, i) => (m ? [] : [i]));
  if (Math.random() < randomness) return open[Math.floor(Math.random() * open.length)];
  const values = squareValues(board, mark);
  let best = open[0];
  for (const i of open) if (values[i]! > values[best]!) best = i;
  return best;
}
