// The Four in a Row coach's solver, off the main thread, for the page's
// coach panel. It answers two kinds of request with one long-lived Solver; it
// cannot be interrupted, so the page terminates the worker to drop a question
// that is no longer wanted.
//
// verdicts: how every column turns out for the player to move, sent one
// column at a time as each is proven, first win/draw/lose and then, time
// permitting, how many coins it takes. Each proof gets 2.5 seconds.
// line: the rest of the game after a given column, both sides playing their
// best (the winner as fast as it can, the loser holding out longest), within
// 8 seconds in all.
//
// Early positions take too long to prove in a browser. The first move is
// known from the published solution, every reply to the centre opening is
// known to lose, the book covers the winner's moves in the opening, and
// anything else that early is reported as unknown or, in a line, played by
// the opening book or the heuristic search and marked as a guess.

import { CELLS, ORDER, OUT_OF_TIME, Position, Solver, lastMoverWon, searchScore } from './rules';
import { bookMove } from './ai';

/**
 * Page to worker. 'verdicts' asks for every column of the position after `seq`; 'line' asks for
 * best play after `seq` followed by `col`. `id` is echoed in every response to the request.
 */
export type CoachRequest =
  | { id: number; kind: 'verdicts'; seq: number[] }
  | { id: number; kind: 'line'; seq: number[]; col: number };

/** How one column turns out for the player to move if both sides then play perfectly. */
export interface Verdict {
  col: number;
  /** For the player to move: 1 wins, 0 draws, -1 loses, null not known. */
  outcome: 1 | 0 | -1 | null;
  /**
   * Exact solver score from the player to move's side when known (Solver's scale: a win with
   * their n-th coin of the game is 22 - n, a loss to the opponent's n-th coin n - 22).
   */
  score: number | null;
  /**
   * Where the outcome comes from: 'proof' solved here, 'theory' the known solution of the
   * opening (the first coin, or any reply to the centre opening), 'book' the opening book, and
   * 'unknown' when it was too early or ran out of time.
   */
  source: 'proof' | 'theory' | 'book' | 'unknown';
}

/**
 * Worker to page. A verdicts request yields one 'verdict' per playable column as it is settled,
 * a second for a column proven here once its exact score is found in time, and then
 * 'verdicts-done'. A line request
 * yields a single 'line': `line[0]` is the requested column, `guessed[i]` marks moves chosen
 * without proof, and `end` says whether the line ends in four ('win'), a full rack ('draw'), or
 * stopped early when time ran out ('open').
 */
export type CoachResponse =
  | { id: number; kind: 'verdict'; verdict: Verdict }
  | { id: number; kind: 'verdicts-done' }
  | { id: number; kind: 'line'; line: number[]; guessed: boolean[]; end: 'win' | 'draw' | 'open' };

// Positions with fewer coins than this are not proven: a proof usually takes
// too long in a browser.
const PROVABLE_FROM = 5;
// The published solution for the first coin: only the middle column wins.
const FIRST_MOVE: (1 | 0 | -1)[] = [-1, -1, 0, 1, 0, -1, -1];

let solver: Solver | null = null;

/** Runs `work`, returning null instead of throwing when the solver runs out of time. */
function withTime<T>(work: () => T): T | null {
  try {
    return work();
  } catch (error) {
    if (error !== OUT_OF_TIME) throw error;
    return null;
  }
}

/** Posts the verdicts for every playable column after `seq`, cheapest first: known results, then outcomes, then exact scores. */
function verdicts(id: number, seq: number[]) {
  solver ??= new Solver();
  const s = solver;
  const p = Position.from(seq);
  const cols = ORDER.filter((c) => p.canPlay(c));
  const post = (verdict: Verdict) => self.postMessage({ id, kind: 'verdict', verdict } satisfies CoachResponse);
  const open: number[] = [];
  for (const col of cols) {
    if (p.isWinningMove(col)) {
      post({ col, outcome: 1, score: (CELLS + 1 - p.moves) >> 1, source: 'proof' });
    } else if (seq.length === 0) {
      post({ col, outcome: FIRST_MOVE[col], score: null, source: 'theory' });
    } else if (seq.length >= 1 && seq.length + 1 < PROVABLE_FROM
      && (seq.length === 1 ? seq[0] === 3 : bookMove(seq.slice(0, -1)) === seq[seq.length - 1])) {
      // The middle opening, and every book move after it, leaves the other
      // side lost: whatever they play next loses.
      post({ col, outcome: -1, score: null, source: seq.length === 1 ? 'theory' : 'book' });
    } else if (seq.length + 1 < PROVABLE_FROM) {
      post(bookMove(seq) === col
        ? { col, outcome: 1, score: null, source: 'book' }
        : { col, outcome: null, score: null, source: 'unknown' });
    } else {
      open.push(col);
    }
  }
  // First pass: win, draw or lose, which is quick. Second pass: exact scores.
  const outcomes = new Map<number, number>();
  for (const col of open) {
    const next = p.clone();
    next.play(col);
    const result = withTime(() => -s.outcome(next, performance.now() + 2500));
    if (result === null) post({ col, outcome: null, score: null, source: 'unknown' });
    else {
      outcomes.set(col, result);
      post({ col, outcome: result as 1 | 0 | -1, score: null, source: 'proof' });
    }
  }
  for (const col of open) {
    if (!outcomes.has(col)) continue;
    const next = p.clone();
    next.play(col);
    const score = withTime(() => -s.solve(next, performance.now() + 2500));
    if (score !== null) post({ col, outcome: Math.sign(score) as 1 | 0 | -1, score, source: 'proof' });
  }
  self.postMessage({ id, kind: 'verdicts-done' } satisfies CoachResponse);
}

/**
 * A move for positions too early to prove: the book's move if it has one, else an immediate win,
 * else the best move by a 6-ply heuristic search that does not hand over an instant win.
 */
function guessMove(seq: number[], p: Position): number {
  const fromBook = bookMove(seq);
  if (fromBook !== null) return fromBook;
  const cols = ORDER.filter((c) => p.canPlay(c));
  const win = cols.find((c) => p.isWinningMove(c));
  if (win !== undefined) return win;
  let best = cols[0];
  let bestScore = -Infinity;
  for (const col of cols) {
    const next = p.clone();
    next.play(col);
    const score = next.canWinNext() ? -1e9 : -searchScore(next, 6);
    if (score > bestScore) { best = col; bestScore = score; }
  }
  return best;
}

/** Plays out and posts best play after `seq` then `first`; stops early on the time limit or a failed proof. */
function line(id: number, seq: number[], first: number) {
  solver ??= new Solver();
  const s = solver;
  const moves = [first];
  const guessed = [false];
  const played = [...seq, first];
  const p = Position.from(played);
  const stop = performance.now() + 8000;
  let end: 'win' | 'draw' | 'open' = 'open';
  while (true) {
    if (lastMoverWon(p)) { end = 'win'; break; }
    if (p.moves >= CELLS) { end = 'draw'; break; }
    if (performance.now() > stop) break;
    let col: number | null = null;
    let guess = false;
    if (p.moves < PROVABLE_FROM) {
      col = guessMove(played, p);
      guess = true;
    } else {
      const scores = withTime(() => s.scores(p, stop));
      if (!scores) break;
      for (const c of ORDER) if (scores[c] !== null && (col === null || scores[c]! > scores[col]!)) col = c;
    }
    if (col === null) break;
    p.play(col);
    played.push(col);
    moves.push(col);
    guessed.push(guess);
  }
  self.postMessage({ id, kind: 'line', line: moves, guessed, end } satisfies CoachResponse);
}

self.onmessage = (event: MessageEvent<CoachRequest>) => {
  const request = event.data;
  if (request.kind === 'verdicts') verdicts(request.id, request.seq);
  else line(request.id, request.seq, request.col);
};
