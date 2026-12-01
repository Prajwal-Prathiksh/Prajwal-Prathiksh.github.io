// Calibration of Silk Board's win chances (outlook.ts): plays headless games on sampled setups,
// records at the end of every turn the chance of winning that the value network and the Medium
// evaluator give every player still in, and measures how well those chances match who won.
// tools/calibrate.ts runs it from the command line in worker threads; the Silk Board companion
// (src/engines/silk-board/) draws its calibration figures from the summary it writes.
//
// A game is drawn from its seed alone: the setup (`sampleSetup`), the computers' levels, their
// random choices and the dice, so every number here can be reproduced game by game.

import { evaluatorJudge, makeComputers, roundsLeft, type Level } from '../ai';
import { MEDIUM } from '../evaluate';
import { MS_PER_TURN, playMatch } from '../match';
import { chances, type NetModel } from '../net';
import { sharpen } from '../outlook';
import { sampleSetup } from '../setups';

/** Who sits at the table: four or so Hard computers, or each seat Easy, Medium or Hard at random. */
export type Mix = 'hard' | 'mixed';
/** `setup`: each game ends as its sampled setup says; `rounds`: every game ends after 10 to 80 rounds. */
export type Ending = 'setup' | 'rounds';

/** One recorded game. Seats are numbered from 0 in turn order. */
export interface GameRecord {
  seed: number;
  mix: Mix;
  players: number;
  /** The game's ending rule. */
  end: 'last' | 'time' | 'rounds';
  levels: Level[];
  winner: number;
  /** True when the game reached the turn cap and was scored by net worth. */
  capped: boolean;
  /** Player turns played. */
  turns: number;
  /** Per recorded end of turn: the player turns played so far (1 after the first turn). */
  turn: number[];
  /** Per recorded end of turn, `players` numbers: the network's raw chance for each seat, 0 for a player who is out. */
  net: number[];
  /** The same for the Medium evaluator. */
  med: number[];
}

/** Turns after which a calibration game is stopped and scored by net worth. */
export const MAX_TURNS = 1200;

/** Mulberry32 from `seed`: numbers in [0, 1), the same sequence for the same seed. */
export function mulberry(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LEVELS: Level[] = ['easy', 'medium', 'hard'];

/**
 * Plays game `seed` and records both judges' chances at the end of every turn. Every seat is a
 * computer as the page makes them, each with its own memory; `mix` picks their levels.
 */
export function playGame(model: NetModel, seed: number, mix: Mix, ending: Ending): GameRecord {
  const random = mulberry(seed * 7919 + (mix === 'hard' ? 1 : 2));
  const setup = sampleSetup(random);
  if (ending === 'rounds') setup.rules = { ...setup.rules, end: { kind: 'rounds', rounds: 10 + Math.floor(random() * 71) } };
  const n = setup.players;
  const levels: Level[] = Array.from({ length: n }, () => (mix === 'hard' ? 'hard' : LEVELS[Math.floor(random() * 3)]));
  const seats = levels.map((level) => makeComputers(level, n, { model, random }));
  const out: GameRecord = { seed, mix, players: n, end: setup.rules.end.kind, levels, winner: -1, capped: false, turns: 0, turn: [], net: [], med: [] };
  const net = new Float64Array(n);
  const med = new Float64Array(n);
  let clock = 0;
  const medium = evaluatorJudge(MEDIUM, () => clock);
  const result = playMatch(seats, setup.rules, seed, {
    maxTurns: MAX_TURNS,
    onTurn: (s, turn) => {
      if (s.phase === 'over') return;
      clock = turn * MS_PER_TURN;
      chances(model, s, roundsLeft(s, clock), net);
      medium(s, med);
      out.turn.push(turn);
      for (let p = 0; p < n; p++) { out.net.push(net[p]); out.med.push(med[p]); }
    },
  });
  out.winner = result.winner;
  out.capped = result.capped;
  out.turns = result.turns;
  return out;
}

// ---- Positions ----

/** The judges a forecast can come from: the network, the Medium evaluator, or even chances. */
export type Source = 'net' | 'med' | 'even';

/**
 * Every recorded end of turn with two or more players still in, flattened. Position `k` has
 * `size[k]` entries from `start[k]` in the per-player arrays, one per player still in, in seat
 * order; `win[k]` is the winner's entry among them.
 */
export interface Positions {
  count: number;
  start: Int32Array;
  size: Uint8Array;
  win: Uint8Array;
  /** How far through its game the position is: turns played over the game's turns. */
  progress: Float32Array;
  /** Per position: 0 an all-Hard table, 1 a mixed one. */
  mix: Uint8Array;
  /** Per position: the ending rule, 0 last standing, 1 timed, 2 rounds. */
  end: Uint8Array;
  capped: Uint8Array;
  /** Per position: the game it comes from, an index into the games collected. */
  game: Int32Array;
  /** Per entry: the network's and the evaluator's raw chance. */
  net: Float32Array;
  med: Float32Array;
  /** Per entry: the player's level, 0 Easy, 1 Medium, 2 Hard. */
  level: Uint8Array;
}

const END_CODE = { last: 0, time: 1, rounds: 2 } as const;

/** Whether player `p` is still in at recorded turn `r`: both judges give a player who is out exactly 0. */
const inGame = (g: GameRecord, r: number, p: number) => g.net[r * g.players + p] > 0 || g.med[r * g.players + p] > 0;

/** Flattens recorded games into positions for analysis. */
export function collect(games: GameRecord[]): Positions {
  let count = 0, entries = 0;
  for (const g of games) {
    for (let r = 0; r < g.turn.length; r++) {
      let alive = 0;
      for (let p = 0; p < g.players; p++) if (inGame(g, r, p)) alive++;
      if (alive >= 2) { count++; entries += alive; }
    }
  }
  const pos: Positions = {
    count: 0, start: new Int32Array(count), size: new Uint8Array(count), win: new Uint8Array(count), progress: new Float32Array(count),
    mix: new Uint8Array(count), end: new Uint8Array(count), capped: new Uint8Array(count), game: new Int32Array(count),
    net: new Float32Array(entries), med: new Float32Array(entries), level: new Uint8Array(entries),
  };
  let e = 0;
  games.forEach((g, gi) => {
    for (let r = 0; r < g.turn.length; r++) {
      const at = e;
      let win = -1;
      for (let p = 0; p < g.players; p++) {
        if (!inGame(g, r, p)) continue;
        if (p === g.winner) win = e - at;
        pos.net[e] = g.net[r * g.players + p];
        pos.med[e] = g.med[r * g.players + p];
        pos.level[e] = LEVELS.indexOf(g.levels[p]);
        e++;
      }
      if (e - at < 2 || win < 0) { e = at; continue; }
      const k = pos.count++;
      pos.start[k] = at;
      pos.size[k] = e - at;
      pos.win[k] = win;
      pos.progress[k] = g.turn[r] / Math.max(1, g.turns);
      pos.mix[k] = g.mix === 'hard' ? 0 : 1;
      pos.end[k] = END_CODE[g.end];
      pos.capped[k] = g.capped ? 1 : 0;
      pos.game[k] = gi;
    }
  });
  return pos;
}

/** A subset of positions to analyse. */
export type Select = (pos: Positions, k: number) => boolean;
const ALL: Select = () => true;

const buffer = new Float64Array(8);

/** The chances position `k` is given by `source` at temperature `t`, in `buffer` (its first `size[k]` entries). */
function forecast(pos: Positions, k: number, source: Source, t: number): Float64Array {
  const n = pos.size[k], at = pos.start[k];
  for (let i = 0; i < n; i++) buffer[i] = source === 'even' ? 1 / n : source === 'net' ? pos.net[at + i] : pos.med[at + i];
  for (let i = n; i < buffer.length; i++) buffer[i] = 0;
  if (t !== 1 && source !== 'even') sharpen(buffer, t);
  return buffer;
}

/** How good a set of forecasts is. All three are averages over positions. */
export interface Scores {
  positions: number;
  /** Squared error summed over the players of a position (0 perfect, 2 the worst). */
  brier: number;
  /** Minus the natural log of the winner's chance (0 perfect; ln n for even chances among n). */
  logLoss: number;
  /** Share of positions where the player given the highest chance won. */
  favourite: number;
}

/** The scores of `source` at temperature `t` over the positions `select` keeps. */
export function scores(pos: Positions, source: Source, t = 1, select: Select = ALL): Scores {
  let n = 0, brier = 0, logLoss = 0, top = 0;
  for (let k = 0; k < pos.count; k++) {
    if (!select(pos, k)) continue;
    const p = forecast(pos, k, source, t), w = pos.win[k];
    let best = 0;
    for (let i = 0; i < pos.size[k]; i++) {
      brier += (p[i] - (i === w ? 1 : 0)) ** 2;
      if (p[i] > p[best]) best = i;
    }
    logLoss -= Math.log(Math.max(p[w], 1e-9));
    if (best === w) top++;
    n++;
  }
  const d = Math.max(1, n);
  return { positions: n, brier: brier / d, logLoss: logLoss / d, favourite: top / d };
}

/** The reliability diagram's bins: forecasts from `lo` (inclusive) to `hi`. */
export const BIN_EDGES = [0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 1];

/** One bin of a reliability diagram: every chance given in [lo, hi) and how often those players won. */
export interface Bin { lo: number; hi: number; said: number; won: number; count: number }

/** A reliability diagram and its expected calibration error. */
export interface Reliability {
  bins: Bin[];
  /**
   * Expected calibration error: the gap between the mean chance said and the share that won in
   * each bin, weighted by the bin's share of all chances given.
   */
  ece: number;
}

/** The reliability diagram of every chance `source` gives (one per player still in) at temperature `t`. */
export function reliability(pos: Positions, source: Source, t = 1, select: Select = ALL): Reliability {
  const m = BIN_EDGES.length - 1;
  const said = new Float64Array(m), won = new Float64Array(m), count = new Float64Array(m);
  let total = 0;
  for (let k = 0; k < pos.count; k++) {
    if (!select(pos, k)) continue;
    const p = forecast(pos, k, source, t);
    for (let i = 0; i < pos.size[k]; i++) {
      let b = 0;
      while (b < m - 1 && p[i] >= BIN_EDGES[b + 1]) b++;
      said[b] += p[i]; won[b] += i === pos.win[k] ? 1 : 0; count[b]++; total++;
    }
  }
  let gap = 0;
  const bins: Bin[] = [];
  for (let b = 0; b < m; b++) {
    if (!count[b]) continue;
    gap += Math.abs(said[b] - won[b]);
    bins.push({ lo: BIN_EDGES[b], hi: BIN_EDGES[b + 1], said: said[b] / count[b], won: won[b] / count[b], count: count[b] });
  }
  return { bins, ece: gap / Math.max(1, total) };
}

/** The temperatures searched: 0.50 to 4.00 in steps of 0.05. */
export const TEMPERATURES = Array.from({ length: 71 }, (_, k) => (10 + k) / 20);

/** The temperature, among {@link TEMPERATURES}, at which `source` has the lowest log loss. */
export function bestTemperature(pos: Positions, source: Source = 'net', select: Select = ALL): { t: number; logLoss: number } {
  let best = { t: 1, logLoss: Infinity };
  for (const t of TEMPERATURES) {
    const l = scores(pos, source, t, select).logLoss;
    if (l < best.logLoss) best = { t, logLoss: l };
  }
  return best;
}

/** Named subsets of positions for the breakdowns. */
export const BREAKDOWNS: [string, Select][] = [
  ['early: first quarter of a game', (p, k) => p.progress[k] < 0.25],
  ['middle half of a game', (p, k) => p.progress[k] >= 0.25 && p.progress[k] < 0.75],
  ['late: last quarter of a game', (p, k) => p.progress[k] >= 0.75],
  ['all-Hard tables', (p, k) => p.mix[k] === 0],
  ['mixed tables', (p, k) => p.mix[k] === 1],
  ['last one standing', (p, k) => p.end[k] === 0],
  ['timed', (p, k) => p.end[k] === 1],
  ['so many rounds', (p, k) => p.end[k] === 2],
  ['games stopped at the turn cap', (p, k) => p.capped[k] === 1],
  ['two players still in', (p, k) => p.size[k] === 2],
  ['three players still in', (p, k) => p.size[k] === 3],
  ['four or more players still in', (p, k) => p.size[k] >= 4],
];

/** The calibration summary that `npm run silk-board:calibrate` prints and can write as JSON. */
export interface Summary {
  games: number;
  positions: number;
  mix: string;
  ending: Ending;
  /** The first game seed; game k of each mix is seed + k. */
  seed: number;
  /** Per source, its scores at temperature 1. */
  scores: Record<Source, Scores>;
  /** Reliability diagrams of the raw network, the Medium evaluator and the network at the best temperature. */
  reliability: { net: Reliability; med: Reliability; best: Reliability };
  best: { t: number; logLoss: number };
  /** The network at every temperature from 0.50 to 1.50 in steps of 0.05. */
  sweep: { t: number; logLoss: number; brier: number; ece: number; bins: Bin[] }[];
  breakdowns: { name: string; network: Scores; medium: Scores; even: Scores; best: number }[];
  /** Mixed tables, by level: the mean chance each judge gave a player of that level and how often such players won. */
  levels: { level: Level; network: number; medium: number; won: number; count: number }[];
  /** How often the network's favourite at the turn nearest half time won its game. */
  halfTime: { won: number; games: number };
}

/** Everything the report shows, for the positions of `games`. */
export function summarise(games: GameRecord[], mix: string, ending: Ending, seed: number): Summary {
  const pos = collect(games);
  const best = bestTemperature(pos);
  const sweep = Array.from({ length: 21 }, (_, k) => {
    const t = (10 + k) / 20;
    const s = scores(pos, 'net', t), r = reliability(pos, 'net', t);
    return { t, logLoss: s.logLoss, brier: s.brier, ece: r.ece, bins: r.bins };
  });
  const breakdowns = BREAKDOWNS.flatMap(([name, select]) => {
    const network = scores(pos, 'net', 1, select);
    if (!network.positions) return [];
    return [{ name, network, medium: scores(pos, 'med', 1, select), even: scores(pos, 'even', 1, select), best: bestTemperature(pos, 'net', select).t }];
  });
  const acc = LEVELS.map(() => ({ network: 0, medium: 0, won: 0, count: 0 }));
  for (let k = 0; k < pos.count; k++) {
    if (!pos.mix[k]) continue;
    for (let i = 0; i < pos.size[k]; i++) {
      const a = acc[pos.level[pos.start[k] + i]];
      a.network += pos.net[pos.start[k] + i]; a.medium += pos.med[pos.start[k] + i]; a.won += i === pos.win[k] ? 1 : 0; a.count++;
    }
  }
  const levels = LEVELS.map((level, i) => {
    const a = acc[i], d = Math.max(1, a.count);
    return { level, network: a.network / d, medium: a.medium / d, won: a.won / d, count: a.count };
  }).filter((l) => l.count);
  // The position nearest the middle of each game.
  const middle = new Map<number, number>();
  for (let k = 0; k < pos.count; k++) {
    const m = middle.get(pos.game[k]);
    if (m === undefined || Math.abs(pos.progress[k] - 0.5) < Math.abs(pos.progress[m] - 0.5)) middle.set(pos.game[k], k);
  }
  let won = 0;
  for (const k of middle.values()) {
    let top = 0;
    for (let i = 1; i < pos.size[k]; i++) if (pos.net[pos.start[k] + i] > pos.net[pos.start[k] + top]) top = i;
    if (top === pos.win[k]) won++;
  }
  return {
    games: games.length, positions: pos.count, mix, ending, seed,
    scores: { net: scores(pos, 'net'), med: scores(pos, 'med'), even: scores(pos, 'even') },
    reliability: { net: reliability(pos, 'net'), med: reliability(pos, 'med'), best: reliability(pos, 'net', best.t) },
    best, sweep, breakdowns, levels, halfTime: { won, games: middle.size },
  };
}

const pct = (x: number) => `${(100 * x).toFixed(1)}%`;

/** The summary as the lines of a plain-text report. */
export function formatSummary(s: Summary): string[] {
  const lines: string[] = [];
  const table = (title: string, r: Reliability) => {
    lines.push('', `${title}: mean calibration error ${(100 * r.ece).toFixed(2)} points`, '  chances given    said     won      count');
    for (const b of r.bins) lines.push(`  ${b.lo.toFixed(2)} to ${b.hi.toFixed(2)}   ${b.said.toFixed(3)}   ${b.won.toFixed(3)}   ${String(b.count).padStart(8)}`);
  };
  const row = (name: string, x: Scores) => `  ${name.padEnd(8)} Brier ${x.brier.toFixed(4)}  log loss ${x.logLoss.toFixed(4)}  favourite won ${pct(x.favourite)}`;
  lines.push(`${s.games} games (${s.mix} tables, ending: ${s.ending}, seeds from ${s.seed}), ${s.positions} positions with two or more players still in`);
  lines.push('', 'All positions:', row('network', s.scores.net), row('Medium', s.scores.med), row('even', s.scores.even));
  table('Reliability of the network', s.reliability.net);
  table('Reliability of the Medium evaluator', s.reliability.med);
  lines.push('', `Best temperature for the network: ${s.best.t.toFixed(2)} (log loss ${s.best.logLoss.toFixed(4)}, ${s.scores.net.logLoss.toFixed(4)} at 1.00)`);
  table(`Reliability of the network at ${s.best.t.toFixed(2)}`, s.reliability.best);
  for (const b of s.breakdowns) {
    lines.push('', `${b.name}: ${b.network.positions} positions, best temperature ${b.best.toFixed(2)}`,
      row('network', b.network), row('Medium', b.medium), row('even', b.even));
  }
  if (s.levels.length) {
    lines.push('', 'Mixed tables, by level: the mean chance given against how often players of that level won');
    for (const l of s.levels) lines.push(`  ${l.level.padEnd(7)} network ${l.network.toFixed(3)}  Medium ${l.medium.toFixed(3)}  won ${l.won.toFixed(3)}  (${l.count} player-positions)`);
  }
  lines.push('', `The network's favourite at half time won ${s.halfTime.won} of ${s.halfTime.games} games (${pct(s.halfTime.won / Math.max(1, s.halfTime.games))}).`);
  return lines;
}
