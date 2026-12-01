// Builds figures/example.json, the worked example the Chopsticks companion is drawn from: how many
// positions there are with and without the symmetries the table uses, the moves of a few example
// positions, a cycle of positions, the solution table over every position, how many positions
// each sweep of the retrograde analysis decides and what the sweeps cost, the value of every first
// move, a lost position's moves, a forced win and a drawn game ended by repetition, each played
// out move by move. main.typ reads it for the PDF's pictures; the page's live figures run the same
// solution. Run with `npm run engines:figures`.

import { writeFileSync } from 'node:fs';
import { apply, bestMove, isDead, key, legalMoves, moveValue, outcome, rank, solve, type Hands, type Move, type Outcome } from '../../games/chopsticks/game';

/** Every hand pair with at least one live hand, smaller hand first: the table's rows and columns. */
const live: Hands[] = [];
for (let a = 0; a <= 4; a++) for (let b = a; b <= 4; b++) if (a || b) live.push([a, b]);

/** A move in words, from the mover's hands `me` and the opponent's `op`. */
const say = (me: Hands, op: Hands, m: Move) =>
  m.kind === 'split' ? `split to ${m.into.join('·')}` : `${me[m.from]} onto ${op[m.to]}`;

/**
 * Every distinct legal move with its value, best first: fastest win, then draws, then slowest
 * loss. Moves that read the same (one hand of 1 · 1 or the other) are listed once.
 */
function ranked(me: Hands, op: Hands) {
  const moves = legalMoves(me, op).map((move) => ({ move, words: say(me, op, move), ...moveValue(me, op, move) }));
  return moves
    .filter((m, i) => moves.findIndex((n) => n.words === m.words && n.result === m.result && n.plies === m.plies) === i)
    .sort((a, b) => rank(b) - rank(a));
}

/**
 * The game from `a` (to move) against `b` with both sides perfect: each position as both players'
 * hands, with the move that led to it and who made it (0 for the player who started).
 */
function forcedLine(a: Hands, b: Hands) {
  const line: { hands: [Hands, Hands]; move: string | null; by: number | null }[] = [{ hands: [a, b], move: null, by: null }];
  let hands: [Hands, Hands] = [a, b];
  for (let mover = 0; !isDead(hands[0]) && !isDead(hands[1]); mover = 1 - mover) {
    const [me, op] = [hands[mover], hands[1 - mover]];
    const best = ranked(me, op)[0];
    const [mine, theirs] = apply(me, op, best.move);
    hands = mover === 0 ? [mine, theirs] : [theirs, mine];
    line.push({ hands, move: best.words, by: mover });
  }
  return line;
}

/** The distinct moves of a position (moves that read the same, such as either hand of 1·1, once), in the engine's order. */
function distinct(me: Hands, op: Hands) {
  const seen = new Set<string>();
  return legalMoves(me, op).filter((m) => !seen.has(say(me, op, m)) && Boolean(seen.add(say(me, op, m))));
}

/**
 * Hand pairs and positions counted three ways: as ordered pairs (which hand is which), as sorted
 * pairs (the table's keys), and, for positions, also with a record of whose turn it is, which the
 * table leaves out by always putting the mover's hands first.
 */
function sizes() {
  let ordered = 0;
  let liveOrdered = 0;
  for (let a = 0; a <= 4; a++) for (let b = 0; b <= 4; b++) { ordered++; if (a || b) liveOrdered++; }
  return {
    ordered, liveOrdered, sorted: live.length + 1, liveSorted: live.length,
    positions: live.length ** 2, orderedPositions: liveOrdered ** 2, withTurn: 2 * liveOrdered ** 2,
  };
}

/** A few positions whose moves show the rules: every distinct move, attack or split. */
const ruleExamples = ([
  [[1, 1], [1, 1]],
  [[1, 3], [2, 2]],
  [[0, 4], [1, 1]],
  [[3, 4], [1, 2]],
] as [Hands, Hands][]).map(([me, op]) => ({ me, op, moves: distinct(me, op).map((m) => ({ kind: m.kind, words: say(me, op, m) })) }));

/**
 * The shortest way back to the starting position, 1·1 against 1·1 with the first player to move,
 * found breadth first: each position as both players' hands, with the move that led to it.
 */
function shortestCycle() {
  type Node = { hands: [Hands, Hands]; mover: number; line: { hands: [Hands, Hands]; move: string | null; by: number | null }[] };
  const start: [Hands, Hands] = [[1, 1], [1, 1]];
  const id = (h: [Hands, Hands], mover: number) => `${mover}:${key(h[mover], h[1 - mover])}`;
  const queue: Node[] = [{ hands: start, mover: 0, line: [{ hands: start, move: null, by: null }] }];
  const seen = new Set([id(start, 0)]);
  while (queue.length) {
    const { hands, mover, line } = queue.shift()!;
    for (const m of distinct(hands[mover], hands[1 - mover])) {
      const [mine, theirs] = apply(hands[mover], hands[1 - mover], m);
      if (isDead(theirs)) continue;
      const next: [Hands, Hands] = mover === 0 ? [mine, theirs] : [theirs, mine];
      const step = [...line, { hands: next, move: say(hands[mover], hands[1 - mover], m), by: mover }];
      if (id(next, 1 - mover) === id(start, 0)) return step;
      if (!seen.has(id(next, 1 - mover))) {
        seen.add(id(next, 1 - mover));
        queue.push({ hands: next, mover: 1 - mover, line: step });
      }
    }
  }
  throw new Error('no way back to the start');
}

/**
 * The retrograde analysis with one change: each sweep reads the table it is writing instead of a
 * snapshot of the previous sweep's. Returns the sweeps it takes, whether its table agrees with the
 * engine's, and, for its second sweep, the lengths of the wins and losses it labels (in the
 * engine's analysis a sweep labels one length).
 */
function inPlace() {
  const positions = live.flatMap((me) => live.map((op) => [me, op] as [Hands, Hands]));
  const table = new Map<string, Outcome>();
  const lengths: number[][] = [];
  for (let changed = true; changed; ) {
    changed = false;
    const labelled: number[] = [];
    for (const [me, op] of positions) {
      const k = key(me, op);
      if (table.has(k)) continue;
      const children = legalMoves(me, op).map((m) => {
        const [mine, theirs] = apply(me, op, m);
        return isDead(theirs) ? ({ result: 'L', plies: 0 } as Outcome) : table.get(key(theirs, mine));
      });
      const losses = children.filter((c) => c?.result === 'L');
      let o: Outcome | null = null;
      if (losses.length) o = { result: 'W', plies: 1 + Math.min(...losses.map((c) => c!.plies)) };
      else if (children.every((c) => c?.result === 'W')) o = { result: 'L', plies: 1 + Math.max(...children.map((c) => c!.plies)) };
      if (o) { table.set(k, o); labelled.push(o.plies); changed = true; }
    }
    lengths.push(labelled);
  }
  const second = lengths[1];
  const agrees = positions.every(([me, op]) => {
    const a = table.get(key(me, op)) ?? { result: 'D', plies: 0 };
    const b = outcome(me, op);
    return a.result === b.result && a.plies === b.plies;
  });
  return { sweeps: lengths.length, agrees, second: { from: Math.min(...second), to: Math.max(...second), count: second.length } };
}

const table = live.map((me) => live.map((op) => outcome(me, op)));
const all = table.flat();
const longest = Math.max(...all.map((o) => o.plies));

/** The forced win that starts the worked example; the first player to move wins in five moves. */
const START: [Hands, Hands] = [[1, 1], [1, 4]];

// The parity of every length: a win ends on the winner's own move, so it takes an odd number of
// plies, and a loss an even number. Checked here so the document can state it.
for (const o of all) {
  if (o.result === 'W' && o.plies % 2 !== 1) throw new Error('a win of even length');
  if (o.result === 'L' && o.plies % 2 !== 0) throw new Error('a loss of odd length');
}

// What the analysis costs: each sweep looks at every move of every position it has not labelled
// yet, and one more sweep finds nothing new. A win or loss of length n is labelled on sweep n.
const sweepsRun = longest + 1;
const positions = live.flatMap((me) => live.map((op) => [me, op] as [Hands, Hands]));
let lookups = 0;
for (let n = 1; n <= sweepsRun; n++) {
  for (const [me, op] of positions) {
    const o = outcome(me, op);
    if (o.result === 'D' || o.plies >= n) lookups += legalMoves(me, op).length;
  }
}
const RUNS = 50;
const started = performance.now();
for (let r = 0; r < RUNS; r++) solve();
const solveMs = (performance.now() - started) / RUNS;

/** The lost position with the widest spread between its quickest and slowest loss, among those with the most moves. */
const lost = positions
  .filter(([me, op]) => outcome(me, op).result === 'L')
  .map(([me, op]) => {
    const ps = legalMoves(me, op).map((m) => moveValue(me, op, m).plies);
    return { me, op, spread: Math.max(...ps) - Math.min(...ps), moves: distinct(me, op).length };
  })
  .sort((a, b) => b.moves * 100 + b.spread - (a.moves * 100 + a.spread))[0];

// The engine breaks ties with Math.random, seeded here so the PDF's game is the same on every build.
let seed = 2026;
Math.random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/**
 * A game between two perfect players from the start, counted as the page counts it: each position
 * (with whose turn it is) after every move, the starting one included, and a draw when one comes
 * up for the third time.
 */
function repetitionGame() {
  let hands: [Hands, Hands] = [[1, 1], [1, 1]];
  const seen = new Map<string, number>([[`0:${key(hands[0], hands[1])}`, 1]]);
  const line: { hands: [Hands, Hands]; move: string | null; by: number | null; count: number }[] = [{ hands, move: null, by: null, count: 1 }];
  for (let mover = 0; ; mover = 1 - mover) {
    const [me, op] = [hands[mover], hands[1 - mover]];
    const m = bestMove(me, op);
    const [mine, theirs] = apply(me, op, m);
    hands = mover === 0 ? [mine, theirs] : [theirs, mine];
    if (isDead(theirs)) throw new Error('a perfect player lost from the start');
    const id = `${1 - mover}:${key(hands[1 - mover], hands[mover])}`;
    const count = (seen.get(id) ?? 0) + 1;
    seen.set(id, count);
    line.push({ hands, move: say(me, op, m), by: mover, count });
    if (count >= 3) return line;
  }
}

/** The chance of a random move on Easy, as the Chopsticks page plays it. */
const EASY = 0.5;

const example = {
  sizes: sizes(),
  rules: ruleExamples,
  moveCounts: (() => {
    const n = positions.map(([me, op]) => distinct(me, op).length);
    return { min: Math.min(...n), max: Math.max(...n), mean: Math.round((n.reduce((a, b) => a + b) / n.length) * 10) / 10 };
  })(),
  cycle: shortestCycle(),
  inPlace: inPlace(),
  cost: { sweeps: sweepsRun, lookups, ms: Math.max(1, Math.round(solveMs)) },
  lost: { me: lost.me, op: lost.op, moves: ranked(lost.me, lost.op).map(({ words, result, plies }) => ({ words, result, plies })) },
  repetition: repetitionGame(),
  easy: { randomness: EASY, entries: legalMoves([1, 1], [1, 1]).length, distinct: distinct([1, 1], [1, 1]).length },
  hands: live,
  table: table.map((row) => row.map((o) => (o.result === 'D' ? 'D' : `${o.result}${o.plies}`))),
  counts: { W: all.filter((o) => o.result === 'W').length, L: all.filter((o) => o.result === 'L').length, D: all.filter((o) => o.result === 'D').length },
  // A win or loss in n moves is decided on the analysis's nth sweep.
  sweeps: Array.from({ length: longest }, (_, k) => ({
    sweep: k + 1,
    W: all.filter((o) => o.result === 'W' && o.plies === k + 1).length,
    L: all.filter((o) => o.result === 'L' && o.plies === k + 1).length,
  })),
  opening: ranked([1, 1], [1, 1]).map(({ words, result, plies }) => ({ words, result, plies })),
  example: {
    me: START[0],
    op: START[1],
    moves: ranked(...START).map(({ words, result, plies }) => ({ words, result, plies })),
    line: forcedLine(...START),
  },
};
// Run from the repository root (as run-ts-tool requires), so paths are relative to it.
writeFileSync('src/engines/chopsticks/figures/example.json', JSON.stringify(example, null, 2) + '\n');
console.log(`Chopsticks: ${example.counts.W} wins, ${example.counts.L} losses, ${example.counts.D} draws; longest forced win ${longest} moves.`);
