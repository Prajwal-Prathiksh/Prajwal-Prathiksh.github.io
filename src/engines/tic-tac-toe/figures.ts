// Builds figures/example.json, the worked example the Tic-tac-toe companion is drawn from: how
// many games and positions there are, depth by depth; how much a full minimax search visits and
// what a memory of positions would save; the value of every square in the example positions; a
// small game tree with minimax values at every node and the search's steps through it; the game
// two Hard computers play; and matches between the levels. main.typ reads it for the PDF's
// pictures; the page's live figures run the same engine. Run with `npm run engines:figures`.

import { writeFileSync } from 'node:fs';
import { computerSquare, minimax, squareValues, winner, type Mark } from '../../games/tic-tac-toe/game';
import { minimaxTrace } from './live/trace';

const empty = (): Mark[] => Array(9).fill(null);
const other = (p: 'X' | 'O') => (p === 'X' ? 'O' : 'X');
/** A board as nine characters, `.` for an empty square. */
const text = (b: Mark[]) => b.map((m) => m ?? '.').join('');
const parse = (s: string): Mark[] => [...s].map((c) => (c === '.' ? null : (c as Mark)));
const swap = (b: Mark[]): Mark[] => b.map((m) => (m === 'X' ? 'O' : m === 'O' ? 'X' : null));
const factorial = (n: number): number => (n <= 1 ? 1 : n * factorial(n - 1));

// Every game, by walking the whole tree: each finished game once, each position once.
let games = 0;
const ends = { X: 0, O: 0, draw: 0 };
const positions = new Set<string>();
/**
 * Depth by depth (plies played, 0-9): positions of the tree counted once per way of reaching them
 * (`paths`), the different boards among them (`distinct`), and the games that end there.
 */
const byDepth = Array.from({ length: 10 }, (_, depth) => ({ depth, paths: 0, distinct: new Set<string>(), X: 0, O: 0, draw: 0 }));
/** For each board, how many move orders reach it. */
const orders = new Map<string, number>();
/** Positions with three empty squares and X to move, nobody having won, in the order met. */
const late: Mark[][] = [];
(function walk(b: Mark[], p: 'X' | 'O', depth: number) {
  const k = text(b);
  positions.add(k);
  orders.set(k, (orders.get(k) ?? 0) + 1);
  const row = byDepth[depth];
  row.paths++;
  row.distinct.add(k);
  const w = winner(b);
  if (w) {
    games++;
    ends[w.mark ?? 'draw']++;
    row[w.mark ?? 'draw']++;
    return;
  }
  if (p === 'X' && b.filter((m) => !m).length === 3) late.push([...b]);
  for (let i = 0; i < 9; i++) {
    if (b[i]) continue;
    b[i] = p;
    walk(b, other(p), depth + 1);
    b[i] = null;
  }
})(empty(), 'X', 0);

// Every unfinished position is reached by exactly (X's marks)! x (O's marks)! orders: checked here
// over the whole game, so the document can state it.
for (const [k, n] of orders) {
  const b = parse(k);
  if (winner(b)) continue;
  const xs = b.filter((m) => m === 'X').length;
  const os = b.filter((m) => m === 'O').length;
  if (n !== factorial(xs) * factorial(os)) throw new Error(`${k} is reached in ${n} orders`);
}

// The whole search from the empty board, as the computer would run it if it had to.
let nodes = 0;
const started = performance.now();
const value = minimax(empty(), 'X', 0, () => nodes++);
const ms = Math.round(performance.now() - started);

/**
 * The tree below `b` with `p` to move, every node with its minimax value from O's side (`depth`
 * counts plies from the tree's root) and the square played to reach it.
 */
interface Node { board: string; square: number | null; value: number; children: Node[] }
function tree(b: Mark[], p: 'X' | 'O', depth: number, square: number | null): Node {
  const v = minimax(b, p, depth);
  const children: Node[] = [];
  if (!winner(b)) {
    for (let i = 0; i < 9; i++) {
      if (b[i]) continue;
      b[i] = p;
      children.push(tree(b, other(p), depth + 1, i));
      b[i] = null;
    }
  }
  return { board: text(b), square, value: v, children };
}

// The tree's root: the first late position where X's three moves win, draw and lose, so the
// picture shows every kind of leaf.
const root = late.find((b) => {
  const values = squareValues(b, 'X').filter((v) => v !== null) as number[];
  return values.some((v) => v > 0) && values.some((v) => v === 0) && values.some((v) => v < 0);
});
if (!root) throw new Error('no late position with a win, a draw and a loss for X');
const trace = minimaxTrace(text(root), 'X');

const corner = empty();
corner[0] = 'X';
const trap = empty();
[trap[0], trap[4], trap[8]] = ['X', 'O', 'X'];

/**
 * A position's squares two ways: on minimax's scale (`values`, from the mover's side) and with
 * the win/draw/loss score alone (`plain`: 1, 0 or -1, the sign of the value). `depthAware` is the
 * square the computer plays; `plainChoice` the one a search scoring only win, draw or loss would
 * play, taking the first of equals as the computer does.
 */
function plainVersusDepth(board: string, mark: 'X' | 'O') {
  const b = parse(board);
  const values = squareValues(b, mark);
  const open = b.flatMap((m, i) => (m ? [] : [i]));
  const top = Math.max(...open.map((i) => Math.sign(values[i]!)));
  return {
    board, mark, values,
    plain: values.map((v) => (v === null ? null : Math.sign(v))),
    plainChoice: open.find((i) => Math.sign(values[i]!) === top)!,
    depthAware: computerSquare(b, mark),
  };
}

/**
 * X's values on `board` two ways: searched directly (X plays a square, then minimax scores the
 * rest from O's side, and the value is turned round), and as the engine does it, on the board with
 * the marks swapped. They must agree.
 */
function swapped(board: string) {
  const b = parse(board);
  const direct = b.map((m, i) => {
    if (m) return null;
    b[i] = 'X';
    const v = -minimax(b, 'O', 1);
    b[i] = null;
    return v;
  });
  const viaSwap = squareValues(b, 'X');
  if (direct.some((v, i) => v !== viaSwap[i])) throw new Error(`swapping marks changes X's values on ${board}`);
  return { board, swapped: text(swap(b)), values: direct };
}

/** A game from `start` with both sides played by Hard: each position and the square played to reach it. */
function hardGame(start: Mark[], p: 'X' | 'O') {
  const b = [...start];
  const line: { board: string; square: number | null; mark: string | null }[] = [{ board: text(b), square: null, mark: null }];
  for (; !winner(b); p = other(p)) {
    const s = computerSquare(b, p);
    b[s] = p;
    line.push({ board: text(b), square: s, mark: p });
  }
  return { line, result: winner(b)!.mark ?? 'draw' };
}

/** How many positions Hard's search visits for each move of the game two Hard computers play. */
function costPerMove() {
  const b = empty();
  const cost: { ply: number; open: number; nodes: number }[] = [];
  for (let p: 'X' | 'O' = 'X', ply = 1; !winner(b); p = other(p), ply++) {
    let n = 0;
    squareValues(b, p, () => n++);
    cost.push({ ply, open: b.filter((m) => !m).length, nodes: n });
    b[computerSquare(b, p)] = p;
  }
  return cost;
}

/** For X's first move on `square`: how many of O's replies keep the draw and how many lose. */
function replies(square: number) {
  const b = empty();
  b[square] = 'X';
  const v = squareValues(b, 'O').filter((x) => x !== null) as number[];
  return { square, draw: v.filter((x) => x === 0).length, lose: v.filter((x) => x < 0).length, values: squareValues(b, 'O') };
}

// The trap: O answers X's opposite corners with a corner, and Hard plays both sides from there.
const trapped = [...trap];
trapped[2] = 'O';
// Hard's games come before Math.random is seeded below, so the matches' numbers do not depend on them.
const trapLine = hardGame(trapped, 'X');
const hardPlay = hardGame(empty(), 'X');
const cost = costPerMove();

// Games between the computer's levels and a player who picks squares at random. The engine draws
// its randomness from Math.random, seeded here so the PDF's numbers are the same on every build.
let seed = 2026;
Math.random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
/** How often each side wins in `n` games; each player is the chance of a random square, 0 to 1. */
function match(x: number, o: number, n = 1000) {
  const tally = { X: 0, draw: 0, O: 0 };
  for (let g = 0; g < n; g++) {
    const b = empty();
    let p: 'X' | 'O' = 'X';
    while (!winner(b)) {
      b[computerSquare(b, p, p === 'X' ? x : o)] = p;
      p = other(p);
    }
    tally[winner(b)!.mark ?? 'draw']++;
  }
  return tally;
}
/** The chance of a random square for each kind of player: Hard, Easy (as the page plays it) and random. */
const LEVELS = { hard: 0, easy: 0.6, random: 1 };

const example = {
  games,
  ends,
  positions: positions.size,
  /** Every order of nine moves, ignoring that games stop early: 9!. */
  orderings: factorial(9),
  byDepth: byDepth.map(({ distinct, ...row }) => ({ ...row, distinct: distinct.size })),
  nodes,
  ms,
  value,
  /** Move orders reaching the tree's root: 3! x 3!, since it has three of each mark. */
  rootOrders: orders.get(text(root))!,
  first: squareValues(empty(), 'X'),
  corner: { board: text(corner), values: squareValues(corner, 'O') },
  trap: { board: text(trap), values: squareValues(trap, 'O') },
  trapLine,
  replies: [0, 1, 4].map(replies),
  quick: plainVersusDepth('XOOX.....', 'X'),
  slow: plainVersusDepth('XO..X....', 'O'),
  swap: swapped('X.......O'),
  tree: tree(root, 'X', 0, null),
  trace: trace.steps.map((s) => ({ kind: s.kind, board: s.board, square: s.square, node: s.node })),
  hardGame: hardPlay,
  cost,
  easy: LEVELS.easy,
  matches: ([['random', 'hard'], ['random', 'easy'], ['hard', 'easy'], ['hard', 'hard']] as const).map(([x, o]) => ({
    x, o, ...match(LEVELS[x], LEVELS[o], x === 'hard' && o === 'hard' ? 1 : 1000),
  })),
};
// Run from the repository root (as run-ts-tool requires), so paths are relative to it.
writeFileSync('src/engines/tic-tac-toe/figures/example.json', JSON.stringify(example) + '\n');
console.log(`Tic-tac-toe: ${games} games, ${positions.size} positions; a full search visits ${nodes} (${ms} ms). Tree root ${text(root)}.`);
