// Four in a Row rules and engines: the bitboard position, a perfect-play
// solver after Pascal Pons' Connect-4 solver (negamax with alpha-beta, a
// transposition table, null-window bisection on the score and threat-ordered
// moves), and a depth-limited heuristic search for the weaker levels and for
// openings too early to prove. Used by the computer player (ai.ts), the
// coach's worker and the opening-book tool.
//
// A board is 49 bits: seven columns of seven bits, the top bit of each
// column a sentinel. Bit (col * 7 + row) is row `row` of column `col`, row 0
// at the bottom. JavaScript bitwise operators work on 32 bits, so every
// bitboard is kept as two halves: `lo` holds columns 0-3 (28 bits) and `hi`
// columns 4-6 (21 bits). Shifts carry bits across the halves.
//
// Hot paths return bitboards through module-level registers (RH/RL, WH/WL)
// instead of allocating pairs, so the methods that write them are only
// meaningful to code inside this module, and nothing here is re-entrant.

/** Number of columns; columns are numbered 0-6 from the left everywhere in this game. */
export const WIDTH = 7;
/** Number of rows; row 0 is the bottom. */
export const HEIGHT = 6;
const H1 = HEIGHT + 1;
/** Cells on the board, and so the most moves a game can last. */
export const CELLS = WIDTH * HEIGHT;
const LO_BITS = 28;
const LO_MASK = 0x0fffffff;
const HI_MASK = 0x1fffff;
const SPLIT = 2 ** LO_BITS;

// One bit at the bottom of every column, and every playable cell.
let bottomLo = 0;
let bottomHi = 0;
for (let c = 0; c < WIDTH; c++) {
  if (c < 4) bottomLo |= 1 << (c * H1);
  else bottomHi |= 1 << ((c - 4) * H1);
}
const boardLo = Math.imul(bottomLo, (1 << HEIGHT) - 1) & LO_MASK;
const boardHi = Math.imul(bottomHi, (1 << HEIGHT) - 1) & HI_MASK;

// Shift results, and the results of possible() and nonLosingMoves(), land
// here to avoid allocating pairs in the hot loops.
let RL = 0;
let RH = 0;
function shl(hi: number, lo: number, n: number) {
  RH = ((hi << n) | (lo >>> (LO_BITS - n))) & HI_MASK;
  RL = (lo << n) & LO_MASK;
}
function shr(hi: number, lo: number, n: number) {
  RL = ((lo >>> n) | (hi << (LO_BITS - n))) & LO_MASK;
  RH = hi >>> n;
}

function popcount(x: number): number {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24);
}

/** Whether a player's stones (hi, lo) hold four aligned bits in any direction. */
function hasFour(hi: number, lo: number): boolean {
  for (const d of [1, H1 - 1, H1, H1 + 1]) {
    shr(hi, lo, d);
    const mh = hi & RH;
    const ml = lo & RL;
    shr(mh, ml, 2 * d);
    if ((mh & RH) | (ml & RL)) return true;
  }
  return false;
}

// Output of winningCells() in (WH, WL), and its accumulator (AH, AL).
let WH = 0;
let WL = 0;
let AH = 0;
let AL = 0;
/** Adds to (AH, AL) every cell that completes a line of four along bit stride `d` for stones (ph, pl). */
function lineCells(ph: number, pl: number, d: number) {
  shl(ph, pl, d); let ah = RH; let al = RL;
  shl(ph, pl, 2 * d); ah &= RH; al &= RL;
  shl(ph, pl, 3 * d); AH |= ah & RH; AL |= al & RL;
  shr(ph, pl, d); AH |= ah & RH; AL |= al & RL;
  let bh = RH; let bl = RL;
  shr(ph, pl, 2 * d); bh &= RH; bl &= RL;
  shl(ph, pl, d); AH |= bh & RH; AL |= bl & RL;
  shr(ph, pl, 3 * d); AH |= bh & RH; AL |= bl & RL;
}
/**
 * Sets (WH, WL) to the empty cells, reachable now or not, that would complete four for the
 * player whose stones are (ph, pl); (mh, ml) is every stone on the board.
 */
function winningCells(ph: number, pl: number, mh: number, ml: number) {
  // Vertical: three stones directly below.
  shl(ph, pl, 1); AH = RH; AL = RL;
  shl(ph, pl, 2); AH &= RH; AL &= RL;
  shl(ph, pl, 3); AH &= RH; AL &= RL;
  lineCells(ph, pl, H1);
  lineCells(ph, pl, H1 - 1);
  lineCells(ph, pl, H1 + 1);
  WH = AH & (boardHi ^ mh);
  WL = AL & (boardLo ^ ml);
}

/**
 * A position as two split bitboards (see the module comment): the stones of the player to move
 * and every stone on the board. Mutable; the solver plays moves in place and restores them.
 */
export class Position {
  /** Stones of the player to move, columns 4-6. */
  ch = 0;
  /** Stones of the player to move, columns 0-3. */
  cl = 0;
  /** Every stone on the board, columns 4-6. */
  mh = 0;
  /** Every stone on the board, columns 0-3. */
  ml = 0;
  /** Stones on the board; even when the first player is to move. */
  moves = 0;

  /**
   * The position after playing `sequence` (columns 0-6, first move first) from the empty board.
   * Does not stop at a finished game.
   * @throws Error when a move goes into a full column.
   */
  static from(sequence: readonly number[]): Position {
    const p = new Position();
    for (const col of sequence) {
      if (!p.canPlay(col)) throw new Error(`Column ${col} is full`);
      p.play(col);
    }
    return p;
  }

  clone(): Position {
    const p = new Position();
    p.ch = this.ch; p.cl = this.cl; p.mh = this.mh; p.ml = this.ml; p.moves = this.moves;
    return p;
  }

  /** Whether column `col` (0-6, not range-checked) has room for another coin. */
  canPlay(col: number): boolean {
    return col < 4
      ? (this.ml & (1 << (col * H1 + HEIGHT - 1))) === 0
      : (this.mh & (1 << ((col - 4) * H1 + HEIGHT - 1))) === 0;
  }

  /** Drops a coin for the player to move and passes the turn; the caller checks canPlay first. */
  play(col: number) {
    this.ch ^= this.mh;
    this.cl ^= this.ml;
    if (col < 4) this.ml |= this.ml + (1 << (col * H1));
    else this.mh |= this.mh + (1 << ((col - 4) * H1));
    this.moves++;
  }

  /** Plays a move given as the single bit (bh, bl) it occupies, which must be a column's lowest empty cell. */
  playBit(bh: number, bl: number) {
    this.ch ^= this.mh;
    this.cl ^= this.ml;
    this.mh |= bh;
    this.ml |= bl;
    this.moves++;
  }

  /** Sets the module's (RH, RL) to the lowest empty cell of every column that is not full. */
  possible() {
    RH = (this.mh + bottomHi) & boardHi;
    RL = (this.ml + bottomLo) & boardLo;
  }

  /** Whether the player to move completes four by playing `col`; false for a full column. */
  isWinningMove(col: number): boolean {
    winningCells(this.ch, this.cl, this.mh, this.ml);
    this.possible();
    const inLo = col < 4 ? 0x7f << (col * H1) : 0;
    const inHi = col < 4 ? 0 : 0x7f << ((col - 4) * H1);
    return ((WH & RH & inHi) | (WL & RL & inLo)) !== 0;
  }

  /** Whether the player to move has a move that completes four right now. */
  canWinNext(): boolean {
    winningCells(this.ch, this.cl, this.mh, this.ml);
    this.possible();
    return ((WH & RH) | (WL & RL)) !== 0;
  }

  /**
   * Sets the module's (RH, RL) to the moves that do not hand the opponent an immediate win: the
   * forced block if there is one, and never the cell under an opponent's winning cell. Empty when
   * every move loses at once. Assumes the player to move cannot win immediately.
   */
  nonLosingMoves() {
    this.possible();
    const ph = RH;
    const pl = RL;
    winningCells(this.ch ^ this.mh, this.cl ^ this.ml, this.mh, this.ml);
    const oh = WH;
    const ol = WL;
    let mh = ph;
    let ml = pl;
    const fh = WH & ph;
    const fl = WL & pl;
    if (fh | fl) {
      // Two cells to block at once: the game is lost.
      if (popcount(fh) + popcount(fl) > 1) { RH = 0; RL = 0; return; }
      // One: the move must block it.
      mh = fh;
      ml = fl;
    }
    // Never play directly under a cell where the opponent would win.
    shr(oh, ol, 1);
    RH = mh & ~RH;
    RL = ml & ~RL;
  }

  /**
   * Move-ordering score: how many empty cells would complete four for the player to move once
   * they also hold the cell (bh, bl). Counts all such cells, not only the ones this move adds.
   */
  moveScore(bh: number, bl: number): number {
    winningCells(this.ch | bh, this.cl | bl, this.mh, this.ml);
    return popcount(WH) + popcount(WL);
  }

  /**
   * A number below 2^49 that identifies the position exactly: (player-to-move stones + all stones)
   * adds a bit above each column's stack, so the sum encodes both who owns each stone and the
   * column heights.
   */
  key(): number {
    return (this.ch + this.mh) * SPLIT + (this.cl + this.ml);
  }
}

/**
 * Columns from the centre outwards, the order every search and tie-break tries them in:
 * central moves are usually best, so searching them first prunes much more.
 */
export const ORDER = [3, 2, 4, 1, 5, 0, 6];
const colLo = ORDER.map((c) => (c < 4 ? 0x7f << (c * H1) : 0));
const colHi = ORDER.map((c) => (c < 4 ? 0 : 0x7f << ((c - 4) * H1)));

// Transposition table: the key's low 32 bits plus its slot (key mod a prime
// of at least 2^17) identify a 49-bit key exactly, by the Chinese remainder
// theorem, so no full key is stored.
const TT_SIZE = 4194301; // prime
/** The lowest possible score, a loss to the opponent's fourth coin; table values are offset by it. */
const MIN_SCORE = -(CELLS / 2) + 3;
// Candidate moves at each depth: bits and ordering scores. Shared by every
// Solver in the thread, which is safe because searches never interleave.
const MH = new Int32Array((CELLS + 1) * WIDTH);
const ML = new Int32Array((CELLS + 1) * WIDTH);
const SC = new Int32Array((CELLS + 1) * WIDTH);

/**
 * The perfect-play solver. Its transposition table (about 20 MB) persists between calls, so
 * keeping one Solver for a whole session makes later positions faster to solve.
 *
 * Scores are from the player to move: a win with that player's n-th coin of the game scores
 * 22 - n, a loss to the opponent's n-th coin scores n - 22, and a draw 0, so quicker wins and
 * slower losses score higher.
 */
export class Solver {
  private keys = new Uint32Array(TT_SIZE);
  /** Upper bound on each stored position's score, offset by MIN_SCORE - 1 so that 0 means empty. */
  private values = new Uint8Array(TT_SIZE);
  /** Positions searched since the solver was created; never reset. */
  nodes = 0;
  /**
   * When set, solve() appends each null-window search it runs as [med, result]: the search asks
   * whether the score is above med, and the result is a bound on that side. Off (null) in play.
   */
  trace: [number, number][] | null = null;
  private deadline = Infinity;

  /** Empties the transposition table. */
  reset() {
    this.keys.fill(0);
    this.values.fill(0);
  }

  private get(key: number): number {
    const i = key % TT_SIZE;
    return this.keys[i] === key >>> 0 ? this.values[i] : 0;
  }

  private put(key: number, value: number) {
    const i = key % TT_SIZE;
    this.keys[i] = key >>> 0;
    this.values[i] = value;
  }

  /**
   * The score if it lies within (alpha, beta), else a bound beyond the window on that side.
   * Assumes the player to move cannot win at once. Plays moves on `p` and restores them, except
   * when it throws OUT_OF_TIME (checked every 4096 positions).
   */
  private negamax(p: Position, alpha: number, beta: number): number {
    if ((++this.nodes & 4095) === 0 && performance.now() > this.deadline) throw OUT_OF_TIME;
    p.nonLosingMoves();
    const nh = RH;
    const nl = RL;
    if (!(nh | nl)) return -((CELLS - p.moves) >> 1);
    if (p.moves >= CELLS - 2) return 0;

    let min = -((CELLS - 2 - p.moves) >> 1);
    if (alpha < min) {
      alpha = min;
      if (alpha >= beta) return alpha;
    }
    let max = (CELLS - 1 - p.moves) >> 1;
    const key = p.key();
    const stored = this.get(key);
    if (stored) max = stored + MIN_SCORE - 1;
    if (beta > max) {
      beta = max;
      if (alpha >= beta) return beta;
    }

    // Order the candidate moves by the threats they create, centre first on
    // ties. Each depth has its own slice of the move buffers.
    const base = p.moves * WIDTH;
    let n = 0;
    for (let i = WIDTH - 1; i >= 0; i--) {
      const bh = nh & colHi[i];
      const bl = nl & colLo[i];
      if (!(bh | bl)) continue;
      const s = p.moveScore(bh, bl);
      let j = n++;
      for (; j > 0 && SC[base + j - 1] > s; j--) {
        MH[base + j] = MH[base + j - 1]; ML[base + j] = ML[base + j - 1]; SC[base + j] = SC[base + j - 1];
      }
      MH[base + j] = bh; ML[base + j] = bl; SC[base + j] = s;
    }

    const { ch, cl, mh, ml, moves } = p;
    for (let k = n - 1; k >= 0; k--) {
      p.playBit(MH[base + k], ML[base + k]);
      const score = -this.negamax(p, -beta, -alpha);
      p.ch = ch; p.cl = cl; p.mh = mh; p.ml = ml; p.moves = moves;
      if (score >= beta) return score;
      if (score > alpha) alpha = score;
    }
    this.put(key, alpha - MIN_SCORE + 1);
    return alpha;
  }

  /**
   * Exact score of an unfinished position for the player to move (see the class comment for the
   * scale). `position` is left unchanged.
   * @param deadline - a performance.now() time.
   * @throws OUT_OF_TIME once the deadline has passed.
   */
  solve(position: Position, deadline = Infinity): number {
    this.deadline = deadline;
    // The search plays moves in place; a timeout would leave them on the board.
    const p = position.clone();
    if (p.canWinNext()) return (CELLS + 1 - p.moves) >> 1;
    let min = -((CELLS - p.moves) >> 1);
    let max = (CELLS + 1 - p.moves) >> 1;
    while (min < max) {
      let med = min + Math.trunc((max - min) / 2);
      if (med <= 0 && Math.trunc(min / 2) < med) med = Math.trunc(min / 2);
      else if (med >= 0 && Math.trunc(max / 2) > med) med = Math.trunc(max / 2);
      const r = this.negamax(p, med, med + 1);
      this.trace?.push([med, r]);
      if (r <= med) max = r;
      else min = r;
    }
    return min;
  }

  /**
   * Win (1), draw (0) or loss (-1) for the player to move in an unfinished position: a single
   * search with the window (-1, 1), much cheaper than the exact score.
   * @throws OUT_OF_TIME once `deadline` (a performance.now() time) has passed.
   */
  outcome(position: Position, deadline = Infinity): number {
    this.deadline = deadline;
    const p = position.clone();
    if (p.canWinNext()) return 1;
    return Math.sign(this.negamax(p, -1, 1));
  }

  /**
   * Exact score of each column for the player to move, indexed by column, from that player's
   * view; null for a full column. Each column is solved against the same deadline.
   * @throws OUT_OF_TIME once `deadline` (a performance.now() time) has passed.
   */
  scores(p: Position, deadline = Infinity): (number | null)[] {
    return Array.from({ length: WIDTH }, (_, col) => {
      if (!p.canPlay(col)) return null;
      if (p.isWinningMove(col)) return (CELLS + 1 - p.moves) >> 1;
      const next = p.clone();
      next.play(col);
      return -this.solve(next, deadline);
    });
  }
}

/** Thrown by the Solver methods when their deadline passes; callers catch it and fall back. */
export const OUT_OF_TIME = Symbol('out of time');

// ---- A quick heuristic for the easier levels and as a fallback ----

/**
 * Static evaluation from the player to move's side: every window of four holding coins of only
 * one side scores its threes and twos, the opponent's threes a little more heavily, plus a bonus
 * per coin in the centre column.
 */
function heuristic(p: Position): number {
  const grid = toGrid(p);
  const me = 1;
  let score = 0;
  for (let r = 0; r < HEIGHT; r++) if (grid[3][r] === me) score += 3; else if (grid[3][r] === 2) score -= 3;
  const lines: [number, number][] = [[1, 0], [0, 1], [1, 1], [1, -1]];
  for (let c = 0; c < WIDTH; c++) {
    for (let r = 0; r < HEIGHT; r++) {
      for (const [dc, dr] of lines) {
        const ec = c + 3 * dc;
        const er = r + 3 * dr;
        if (ec >= WIDTH || er < 0 || er >= HEIGHT) continue;
        let mine = 0;
        let theirs = 0;
        for (let k = 0; k < 4; k++) {
          const v = grid[c + k * dc][r + k * dr];
          if (v === me) mine++;
          else if (v === 2) theirs++;
        }
        if (mine && theirs) continue;
        if (mine === 3) score += 12;
        else if (mine === 2) score += 3;
        if (theirs === 3) score -= 14;
        else if (theirs === 2) score -= 3;
      }
    }
  }
  return score;
}

/**
 * Depth-limited alpha-beta negamax on the heuristic, from the player to move's side; `p` is left
 * unchanged. Forced results dominate: about +1e6 for a win and -1e6 for a loss within the
 * horizon (quicker wins and slower losses score higher), 0 for a full board, otherwise the
 * heuristic, which stays far below that. Only moves that do not lose at once are searched.
 * @param depth - plies to search before evaluating.
 */
export function searchScore(p: Position, depth: number, alpha = -1e9, beta = 1e9): number {
  if (p.canWinNext()) return 1e6 + (CELLS - p.moves);
  if (p.moves >= CELLS) return 0;
  p.nonLosingMoves();
  const nh = RH;
  const nl = RL;
  if (!(nh | nl)) return -1e6 + p.moves;
  if (depth === 0) return heuristic(p);
  let best = -1e9;
  for (let i = 0; i < WIDTH; i++) {
    const bh = nh & colHi[i];
    const bl = nl & colLo[i];
    if (!(bh | bl)) continue;
    const next = p.clone();
    next.playBit(bh, bl);
    const s = -searchScore(next, depth - 1, -beta, -alpha);
    if (s > best) best = s;
    if (s > alpha) alpha = s;
    if (alpha >= beta) break;
  }
  return best;
}

/**
 * Who sits in each cell, as grid[col][row] with row 0 at the bottom: 1 the player to move,
 * 2 the opponent, 0 empty. (The coach's Grid numbers players by move order instead.)
 */
export function toGrid(p: Position): number[][] {
  return Array.from({ length: WIDTH }, (_, c) => Array.from({ length: HEIGHT }, (_, r) => {
    const bit = c < 4 ? [0, 1 << (c * H1 + r)] : [1 << ((c - 4) * H1 + r), 0];
    const filled = (p.mh & bit[0]) | (p.ml & bit[1]);
    if (!filled) return 0;
    return (p.ch & bit[0]) | (p.cl & bit[1]) ? 1 : 2;
  }));
}

/** Whether the player who just moved has four in a row, i.e. the game ended on that move. */
export function lastMoverWon(p: Position): boolean {
  return hasFour(p.ch ^ p.mh, p.cl ^ p.ml);
}
