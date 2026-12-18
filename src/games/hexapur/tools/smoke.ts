// Hexapur smoke test: plays games between computer players of every level to the end, checks the
// rules' invariants after every action (goods are neither made nor lost, no negative hands,
// pieces within each supply, no two buildings on neighbouring corners, a winner with enough
// points), checks that a game replays exactly from its seed, and reports actions per second.
// npm run hexapur:smoke

import { BANK_STOCK, EDGES, N_GOODS, N_VERTICES, PIECES, VERTEX_NEIGHBOURS, WIN_POINTS } from '../board';
import { makeComputer, type Level } from '../ai';
import { act, newGame, piecesLeft, points, whoActs, type State } from '../rules';

const fail = (message: string): never => { throw new Error(message); };

function check(s: State, g: number) {
  for (let good = 0; good < N_GOODS; good++) {
    const total = s.bank[good] + s.hoard[good] + s.hands.reduce((n, h) => n + h[good], 0);
    if (total !== BANK_STOCK) fail(`game ${g}: ${total} of good ${good} exist`);
  }
  if (s.hands.some((h) => h.some((n) => n < 0)) || s.bank.some((n) => n < 0)) fail(`game ${g}: a negative count of goods`);
  s.names.forEach((_, p) => {
    const left = piecesLeft(s, p);
    if (left.track < 0 || left.gaon < 0 || left.nagar < 0 || left.gaon > PIECES.gaon) fail(`game ${g}: player ${p} used more pieces than they have`);
  });
  for (let v = 0; v < N_VERTICES; v++) if (s.vOwner[v] >= 0 && VERTEX_NEIGHBOURS[v].some((u) => s.vOwner[u] >= 0)) fail(`game ${g}: buildings on neighbouring corners`);
  for (let e = 0; e < EDGES.length; e++) if (s.eOwner[e] >= 0 && s.vLevel[EDGES[e][0]] < 0) fail('unreachable');
  if (s.phase === 'over' && points(s, s.winner) < WIN_POINTS) fail(`game ${g}: won with ${points(s, s.winner)} points`);
}

function play(seed: number, players: number, levels: Level[], verify: boolean) {
  let r = seed * 7919 + 1;
  const rnd = () => { r = (Math.imul(r, 1103515245) + 12345) >>> 0; return r / 4294967296; };
  const s = newGame(Array.from({ length: players }, (_, i) => ({ name: `P${i + 1}` })), seed);
  const seats = levels.map((level) => makeComputer(level, { random: rnd }));
  let actions = 0;
  while (s.phase !== 'over' && actions < 20_000) {
    const p = whoActs(s);
    const a = seats[p](s, p);
    if (!act(s, p, a, null)) fail(`game ${seed}: P${p + 1} chose an illegal ${JSON.stringify(a)} in phase ${s.phase}`);
    actions++;
    if (verify) check(s, seed);
  }
  return { s, actions };
}

// 1. Invariants, across player counts and levels.
const LEVELS: Level[] = ['easy', 'medium', 'hard'];
const games = 300;
let finished = 0, turns = 0;
const wins: Record<Level, number> = { easy: 0, medium: 0, hard: 0 };
for (let g = 1; g <= games; g++) {
  const n = 3 + (g % 2);
  const levels = Array.from({ length: n }, (_, i) => LEVELS[(g + i) % 3]);
  const { s } = play(g, n, levels, true);
  if (s.phase === 'over') { finished++; turns += s.turn; wins[levels[s.winner]]++; }
}
if (finished < games) fail(`only ${finished} of ${games} games finished`);

// 2. A seeded game replays exactly.
const a = play(42, 4, ['hard', 'hard', 'medium', 'easy'], false).s;
const b = play(42, 4, ['hard', 'hard', 'medium', 'easy'], false).s;
if (JSON.stringify(a) !== JSON.stringify(b)) fail('the same seed played differently');

// 3. Speed.
const start = performance.now();
let actions = 0;
for (let g = 1000; g < 1100; g++) actions += play(g, 4, ['hard', 'hard', 'hard', 'hard'], false).actions;
const secs = (performance.now() - start) / 1000;

console.log(`${games} games finished, ${(turns / finished).toFixed(0)} turns on average; wins by level: ${JSON.stringify(wins)}`);
console.log(`replay ok; ${Math.round(actions / secs).toLocaleString()} actions a second with Hard computers`);
