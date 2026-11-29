// The computer opponent for Four in a Row, used by the page's worker (and by
// the page itself when workers fail) and, for its opening book, by the coach.
//
// Hard plays perfectly whenever it can prove it in time. Moving first, its
// opening moves come from a small book of solved positions
// (`npm run four-in-a-row:book`); after that the solver proves a winning move
// in the browser, falling back to an 8-ply heuristic search when a proof
// would take too long, as it does for any off-book position in the first few
// moves. Medium searches 6 plies and Easy 2, both choosing at random among
// moves close to the best, so both can be beaten.

import book from './data/book.json';
import { ORDER, OUT_OF_TIME, Position, Solver, WIDTH, searchScore } from './rules';

/** Computer strength, as offered on the page. */
export type Level = 'easy' | 'medium' | 'hard';

/** A move chosen by the computer. */
export interface Choice {
  /** Column to play, 0-6 from the left. */
  col: number;
  /**
   * Hard only: 1 if the move is proven to win, 0 to draw, -1 if every move loses and this one
   * holds out longest; null when it was chosen by search or was the only safe move.
   */
  proof: number | null;
}

const BOOK = book as Record<string, number>;
// Off the book, Hard only tries to prove a move once this many coins are on
// the board; with fewer, a proof usually cannot finish within thinkMs.
const EARLIEST_PROOF = 6;
const mirror = (seq: readonly number[]) => seq.map((c) => WIDTH - 1 - c);

/**
 * The opening book's winning move for the first player in the position after `seq`, looking up
 * the mirror image when the sequence itself is not stored; null when the book does not cover it
 * (any position with the second player to move, or beyond the book's depth).
 */
export function bookMove(seq: readonly number[]): number | null {
  const own = BOOK[seq.join('')];
  if (own !== undefined) return own;
  const flipped = BOOK[mirror(seq).join('')];
  return flipped === undefined ? null : WIDTH - 1 - flipped;
}

const legal = (p: Position) => ORDER.filter((c) => p.canPlay(c));

/** A column that wins at once, centre first; null when there is none. */
function immediate(p: Position): number | null {
  return legal(p).find((c) => p.isWinningMove(c)) ?? null;
}

/** Moves that do not let the opponent win straight away; every legal move when none are safe. */
function safeMoves(p: Position): number[] {
  const all = legal(p);
  const safe = all.filter((c) => {
    const next = p.clone();
    next.play(c);
    return !next.canWinNext();
  });
  return safe.length ? safe : all;
}

/** Each column's searchScore after playing it, from the mover's side; `depth` includes the move itself. */
function searched(p: Position, cols: number[], depth: number): { col: number; score: number }[] {
  return cols.map((col) => {
    const next = p.clone();
    next.play(col);
    return { col, score: -searchScore(next, depth - 1) };
  });
}

const pick = <T>(items: T[], random: () => number) => items[Math.floor(random() * items.length)];

function easy(p: Position, random: () => number): number {
  const win = immediate(p);
  if (win !== null && random() < 0.9) return win;
  const cols = random() < 0.6 ? safeMoves(p) : legal(p);
  const scored = searched(p, cols, 2);
  const best = Math.max(...scored.map((s) => s.score));
  // Anything within a fair margin of the best, so it often misses ideas.
  return pick(scored.filter((s) => s.score >= best - 25).map((s) => s.col), random);
}

function medium(p: Position, random: () => number): number {
  const win = immediate(p);
  if (win !== null) return win;
  const scored = searched(p, safeMoves(p), 6);
  const best = Math.max(...scored.map((s) => s.score));
  return pick(scored.filter((s) => s.score >= best - 4).map((s) => s.col), random);
}

function hard(seq: readonly number[], p: Position, solver: Solver, thinkMs: number): Choice {
  const win = immediate(p);
  if (win !== null) return { col: win, proof: 1 };
  const fromBook = bookMove(seq);
  if (fromBook !== null) return { col: fromBook, proof: 1 };
  const cols = safeMoves(p);
  if (cols.length === 1) return { col: cols[0], proof: null };
  // Off the book in the first few moves a proof takes minutes, so search.
  if (p.moves < EARLIEST_PROOF) {
    return { col: searched(p, cols, 8).sort((x, y) => y.score - x.score)[0].col, proof: null };
  }

  const deadline = performance.now() + thinkMs;
  const draws: number[] = [];
  const unknown: number[] = [];
  for (const col of cols) {
    const next = p.clone();
    next.play(col);
    try {
      const result = -solver.outcome(next, deadline);
      if (result > 0) return { col, proof: 1 };
      if (result === 0) draws.push(col);
    } catch (error) {
      if (error !== OUT_OF_TIME) throw error;
      unknown.push(col, ...cols.slice(cols.indexOf(col) + 1));
      break;
    }
  }
  if (draws.length && !unknown.length) return { col: draws[0], proof: 0 };
  // No proof in time: search the open candidates, keeping a proven draw if
  // the search finds nothing better.
  const open = unknown.length ? unknown : cols;
  const best = searched(p, open, 8).sort((a, b) => b.score - a.score)[0];
  if (draws.length && best.score < 50) return { col: draws[0], proof: 0 };
  // Every move loses against perfect play: resist as long as possible.
  if (!draws.length && !unknown.length) {
    try {
      const scores = solver.scores(p, performance.now() + thinkMs);
      let top = best.col;
      for (const col of cols) if ((scores[col] ?? -99) > (scores[top] ?? -99)) top = col;
      return { col: top, proof: -1 };
    } catch (error) {
      if (error !== OUT_OF_TIME) throw error;
    }
  }
  return { col: best.col, proof: null };
}

/**
 * The computer's move after `seq` (columns 0-6, first move first; the game must not be over).
 * Runs synchronously: Hard can take up to twice `thinkMs` (default 2500 ms) on proofs plus an
 * 8-ply search, so the page calls it from a worker. A proof that runs out of time falls back to
 * search; OUT_OF_TIME never escapes.
 * @param solver - reused across calls so its transposition table carries over; only Hard uses it.
 * @param options - `random` replaces Math.random for Easy and Medium's choice among near-best moves.
 * @throws Error when `seq` plays into a full column.
 */
export function chooseMove(
  seq: readonly number[],
  level: Level,
  solver: Solver,
  options: { thinkMs?: number; random?: () => number } = {},
): Choice {
  const p = Position.from(seq);
  const random = options.random ?? Math.random;
  if (level === 'easy') return { col: easy(p, random), proof: null };
  if (level === 'medium') return { col: medium(p, random), proof: null };
  return hard(seq, p, solver, options.thinkMs ?? 2500);
}
