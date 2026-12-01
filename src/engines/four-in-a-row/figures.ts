// Builds figures/example.json, the worked example the Four in a Row companion is drawn from: a
// position, the exact score the solver gives each column there and how much it searched, the
// bitboards behind it, one coin dropped bit by bit, one four in a row found by shifts, the
// narrowing searches that pin down the position's exact score, and the opening book's size.
// main.typ reads it for the PDF's pictures and the page's live figures start from it. Run with
// `npm run engines:figures`.

import { writeFileSync } from 'node:fs';
import book from '../../games/four-in-a-row/data/book.json';
import { gridOf, openLines, ruleOfThumb, threats } from '../../games/four-in-a-row/coach';
import { CELLS, HEIGHT, Position, Solver, WIDTH } from '../../games/four-in-a-row/rules';

/** The example position: the moves played, columns 0-6 from the left, first player first. */
const MOVES = [3, 3, 3, 3, 2, 4, 4, 2, 5, 1];
/** Bits per column: six cells and the spare bit above them. */
const H1 = 7;

const p = Position.from(MOVES);
const solver = new Solver();
const started = performance.now();
const scores = solver.scores(p);
const ms = Math.round(performance.now() - started);
const nodes = solver.nodes;
/** What a score means for the player to move, in words (see Solver's comment for the scale). */
const say = (s: number | null) => s === null ? 'full'
  : s > 0 ? `wins with coin ${CELLS / 2 + 1 - s}` : s < 0 ? `loses to coin ${CELLS / 2 + 1 + s}` : 'draw';

// The position's own exact score, recording the null-window searches that narrow it down.
solver.trace = [];
const score = solver.solve(p);
const trace = solver.trace;
solver.trace = null;

/** A bitboard as a 49-bit integer, from the split halves rules.ts keeps (columns 0-3 low). */
const big = (hi: number, lo: number) => (BigInt(hi) << 28n) | BigInt(lo);
/** A 49-bit integer as 49 characters, bit 0 (column 0, bottom row) first. */
const text = (x: bigint) => Array.from({ length: WIDTH * H1 }, (_, i) => ((x >> BigInt(i)) & 1n).toString()).join('');

// One coin dropped into column 3 of the example, as the bit operations do it.
const DROP = 3;
const m = big(p.mh, p.ml);
const bottom = 1n << BigInt(DROP * H1);
const drop = {
  col: DROP,
  m: text(m),
  bottom: text(bottom),
  sum: text(m + bottom),
  after: text(m | (m + bottom)),
};

// Four in a row along the bottom: the first player's stones after these moves, and the shifts
// that find it. A shift by 7 moves every bit one column over; d = 1, 6 and 8 are the other lines.
const FOUR = [0, 6, 1, 6, 2, 5, 3];
const fp = Position.from(FOUR);
// The second player is to move, so the first player's stones are every stone but theirs.
const s = big(fp.ch ^ fp.mh, fp.cl ^ fp.ml);
const x = s & (s >> 7n);
const four = {
  moves: FOUR,
  stones: text(s),
  shifted: text(s >> 7n),
  pairs: text(x),
  pairsShifted: text(x >> 14n),
  result: text(x & (x >> 14n)),
};

// The columns that do not hand the opponent a win at once, as the computer's first filter.
const safe = Array.from({ length: WIDTH }, (_, c) => c).filter((c) => {
  if (!p.canPlay(c)) return false;
  const next = p.clone();
  next.play(c);
  return !next.canWinNext();
});

// The coach's reading of the example: every empty square that would complete four, and the rule
// of thumb's pick. Lines of four through each square of an empty board, the count the rule uses.
const { grid, heights } = gridOf(MOVES);
const empty = gridOf([]).grid;
const coach = {
  threats: threats(grid, heights),
  pick: ruleOfThumb(grid, heights, MOVES.length % 2),
  lines: Array.from({ length: WIDTH }, (_, c) => Array.from({ length: HEIGHT }, (_, r) => openLines(empty, c, r, 0).open)),
};

const example = {
  moves: MOVES,
  toMove: MOVES.length % 2,
  scores,
  verdicts: scores.map(say),
  score,
  trace,
  nodes,
  ms,
  current: text(big(p.ch, p.cl)),
  mask: text(m),
  drop,
  four,
  book: { positions: Object.keys(book).length, coins: 8 },
  safe,
  coach,
};
// Run from the repository root (as run-ts-tool requires), so paths are relative to it.
writeFileSync('src/engines/four-in-a-row/figures/example.json', JSON.stringify(example, null, 2) + '\n');
console.log(`Four in a Row example: ${example.verdicts.join(', ')} (${nodes} positions, ${ms} ms); score ${score} in ${trace.length} searches.`);
