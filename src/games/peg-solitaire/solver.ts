// Peg solitaire solver behind the page's hints, run in solver.worker.ts. Given the pegs on the
// board, it searches depth-first for jumps that leave one peg (preferring the centre) within a
// time budget.
//
// Two things keep it quick:
// - The "rule of three": colour the board along diagonals in three classes.
//   Every jump takes one peg from each class and puts one back in one class,
//   flipping all three counts, so their pairwise parities never change. That
//   rules out most squares as the final one before any search starts.
// - Symmetry: a position that fails also fails when rotated or mirrored, so
//   failures are stored under the smallest of the 8 equivalent positions.

import { CENTRE, holes, type Cell, type Kind } from './game';

/**
 * The order the search tries jumps in: `grid` by the jumping peg's cell, row by row; `outward`
 * landing furthest from the centre first. Neither is faster on every position, so the page runs
 * one solver of each at once and takes the first way through found.
 */
export type Order = 'grid' | 'outward';

/** A hint search for one position, sent to the solver worker. */
export interface SolveRequest {
  /** Echoed in the result so the page can ignore answers to a position it has left. */
  id: number;
  kind: Kind;
  order: Order;
  /** The cells that hold a peg. */
  pegs: Cell[];
  /** Wall-clock limit for the whole search, centre attempt included. */
  budgetMs: number;
}

/**
 * The solver's answer. `found` carries the jumps to one peg as `[from, to]` pairs, starting from
 * the requested position, and whether the last peg ends in the centre. `none` is a proof that one
 * peg cannot be reached; `timeout` means the budget ran out first.
 */
export type SolveResult =
  | { id: number; status: 'found'; path: [Cell, Cell][]; centre: boolean }
  | { id: number; status: 'none' | 'timeout' };

class OutOfTime extends Error {}

/** The 8 rotations and reflections of the 7x7 grid as (row, col) maps; both boards are unchanged by all of them. */
const SYMMETRIES: ((r: number, c: number) => [number, number])[] = [
  (r, c) => [r, c],
  (r, c) => [c, 6 - r],
  (r, c) => [6 - r, 6 - c],
  (r, c) => [6 - c, r],
  (r, c) => [r, 6 - c],
  (r, c) => [6 - r, c],
  (r, c) => [c, r],
  (r, c) => [6 - c, 6 - r],
];

/** The holes that could hold the last peg, judged by the rule of three; empty means one peg is unreachable. */
export function possibleFinals(kind: Kind, pegs: Cell[]): Cell[] {
  const cls = (cell: Cell, dir: 1 | -1) => (((Math.floor(cell / 7) + dir * (cell % 7)) % 3) + 3) % 3;
  const parities = (cells: Cell[], dir: 1 | -1) => {
    const n = [0, 0, 0];
    cells.forEach((c) => n[cls(c, dir)]++);
    return [(n[0] + n[1]) % 2, (n[0] + n[2]) % 2];
  };
  const now = [...parities(pegs, 1), ...parities(pegs, -1)];
  return holes(kind).filter((cell) => {
    const one = [...parities([cell], 1), ...parities([cell], -1)];
    return one.every((v, i) => v === now[i]);
  });
}

/**
 * Depth-first search for a one-peg finish on one board. Positions it proves unsolvable are
 * remembered across calls, so keep one instance per board and order for the whole game: later
 * hints from the same game then cut off quickly.
 */
export class Solver {
  /** The board's holes; a hole's position in this list is its bit in a position. */
  private cells: Cell[];
  private index: Map<Cell, number>;
  /**
   * Every jump on the board in the order the search tries them, as bit masks for its from, over
   * and to holes. A position is split into a low word (holes 0-31) and a high word (holes 32 and
   * up), so each hole has a `l` mask and a `h` mask, one of them zero.
   */
  private jumps: { fl: number; fh: number; ol: number; oh: number; tl: number; th: number; from: Cell; to: Cell }[] = [];
  /**
   * `symTables[s][b][v]`: what byte `b` of a position contributes to the position mapped by
   * symmetry `s` when that byte's value is `v`. Summing over the bytes gives the mapped position.
   */
  private symTables: Float64Array[][];
  /**
   * Canonical positions proved to have no finish: `[0]` for any single peg, `[1]` for a single peg
   * in the centre. A position is added only after its search completes, so a timeout never records
   * a false failure.
   */
  private failed = [new Set<number>(), new Set<number>()];
  readonly kind: Kind;

  constructor(kind: Kind, order: Order) {
    this.kind = kind;
    this.cells = holes(kind);
    this.index = new Map(this.cells.map((c, i) => [c, i]));
    for (const cell of this.cells) {
      const r = Math.floor(cell / 7);
      const c = cell % 7;
      for (const [dr, dc] of [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ]) {
        const [r2, c2] = [r + 2 * dr, c + 2 * dc];
        const over = (r + dr) * 7 + (c + dc);
        const to = r2 * 7 + c2;
        if (r2 >= 0 && r2 <= 6 && c2 >= 0 && c2 <= 6 && this.index.has(over) && this.index.has(to)) {
          const [fl, fh] = this.bit(this.index.get(cell)!);
          const [ol, oh] = this.bit(this.index.get(over)!);
          const [tl, th] = this.bit(this.index.get(to)!);
          this.jumps.push({ fl, fh, ol, oh, tl, th, from: cell, to });
        }
      }
    }
    if (order === 'outward') {
      // Jumps landing furthest from the centre first.
      const far = (cell: Cell) => Math.abs(Math.floor(cell / 7) - 3) + Math.abs((cell % 7) - 3);
      this.jumps.sort((a, b) => far(b.to) - far(a.to));
    }
    // Positions are numbers with one bit per hole (up to 37 bits, still exact
    // in a double). For each symmetry, map each byte of a position at once.
    const bytes = Math.ceil(this.cells.length / 8);
    this.symTables = SYMMETRIES.map((sym) =>
      Array.from({ length: bytes }, (_, b) => {
        const table = new Float64Array(256);
        for (let v = 0; v < 256; v++) {
          let out = 0;
          for (let k = 0; k < 8; k++) {
            const i = b * 8 + k;
            if (i >= this.cells.length || !(v & (1 << k))) continue;
            const cell = this.cells[i];
            const [r, c] = sym(Math.floor(cell / 7), cell % 7);
            out += 2 ** this.index.get(r * 7 + c)!;
          }
          table[v] = out;
        }
        return table;
      }),
    );
  }

  /** The bit for hole index `i`, as [low word, high word] masks. */
  private bit(i: number): [number, number] {
    return i < 32 ? [(1 << i) >>> 0, 0] : [0, 1 << (i - 32)];
  }

  /** The smallest of the 8 symmetric forms of a position, as one exact number (37 bits fit a double). */
  private canonical(lo: number, hi: number): number {
    let best = Infinity;
    const b0 = lo & 255;
    const b1 = (lo >>> 8) & 255;
    const b2 = (lo >>> 16) & 255;
    const b3 = lo >>> 24;
    const b4 = hi & 255;
    for (const t of this.symTables) {
      const out = t[0][b0] + t[1][b1] + t[2][b2] + t[3][b3] + (t[4] ? t[4][b4] : 0);
      if (out < best) best = out;
    }
    return best;
  }

  /**
   * Searches from `req.pegs`: first for a centre finish, with up to half the budget, when the rule
   * of three allows one; then for any one-peg finish until the budget is spent.
   */
  solve(req: SolveRequest): SolveResult {
    const finals = possibleFinals(this.kind, req.pegs);
    if (!finals.length) return { id: req.id, status: 'none' };

    let lo0 = 0;
    let hi0 = 0;
    for (const p of req.pegs) {
      const [l, h] = this.bit(this.index.get(p)!);
      lo0 = (lo0 | l) >>> 0;
      hi0 |= h;
    }
    const [cl, ch] = this.bit(this.index.get(CENTRE)!);
    const deadline = performance.now() + req.budgetMs;

    const attempt = (centreOnly: boolean, until: number): [Cell, Cell][] | null => {
      const failed = this.failed[centreOnly ? 1 : 0];
      const path: [Cell, Cell][] = [];
      let nodes = 0;
      const dfs = (lo: number, hi: number, count: number): boolean => {
        if (count === 1) return !centreOnly || (lo & cl) !== 0 || (hi & ch) !== 0;
        const key = this.canonical(lo, hi);
        if (failed.has(key)) return false;
        if ((++nodes & 1023) === 0 && performance.now() > until) throw new OutOfTime();
        for (const j of this.jumps) {
          const f = (lo & j.fl) !== 0 || (hi & j.fh) !== 0;
          const o = (lo & j.ol) !== 0 || (hi & j.oh) !== 0;
          const t = (lo & j.tl) !== 0 || (hi & j.th) !== 0;
          if (f && o && !t) {
            path.push([j.from, j.to]);
            const nl = ((lo & ~j.fl & ~j.ol) | j.tl) >>> 0;
            const nh = (hi & ~j.fh & ~j.oh) | j.th;
            if (dfs(nl, nh, count - 1)) return true;
            path.pop();
          }
        }
        failed.add(key);
        return false;
      };
      return dfs(lo0, hi0, req.pegs.length) ? path : null;
    };

    try {
      // Try for a centre finish when the rule of three allows it.
      if (finals.includes(CENTRE)) {
        try {
          const centred = attempt(true, performance.now() + req.budgetMs * 0.5);
          if (centred) return { id: req.id, status: 'found', path: centred, centre: true };
        } catch (e) {
          if (!(e instanceof OutOfTime)) throw e;
        }
      }
      // A full search that finds nothing proves one peg can't be reached.
      const any = attempt(false, deadline);
      if (any) return { id: req.id, status: 'found', path: any, centre: false };
      return { id: req.id, status: 'none' };
    } catch (e) {
      if (e instanceof OutOfTime) return { id: req.id, status: 'timeout' };
      throw e;
    }
  }
}
