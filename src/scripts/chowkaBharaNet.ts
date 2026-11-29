// Chowka Bhara value network: how well a player is placed, from the board.
//
// It judges end-of-turn positions (afterstates) only: what the turn planner
// (chowkaBharaPlan.ts) needs to choose a turn, and what TD self-play
// (scripts/chowka-td.ts) learns from.
//
// The input is the position seen by one player. The board is turned so that
// player's home is at the bottom, and players are listed in turn order from
// them. For every square and player there are three on/off inputs: at least
// one pawn there, two or more, a committed pair. Then a few numbers per
// player (waiting, home, has hit, finished, progress, inner-ring pawns), who
// moves next, the deals and grudges between this player and each other, and
// the setup. Only a few dozen inputs are on at once, so the first layer just
// adds up the weight columns of the inputs that are on: no move generation,
// a few thousand multiply-adds per position. One hidden layer of ReLU units
// gives a single output: the player's expected placing, 1 first to 0 last.

import netModel5 from '../data/chowka-bhara-net.json';
import netModel7 from '../data/chowka-bhara-net-7x7.json';
import { WAITING, boardOf, classicSteps, finished, type BoardSize, type State } from './chowkaBhara';
import { dealsBetween, truceOf, type SocialState } from './chowkaBharaSocial';

const PER_SQUARE = 3;
const PER_PLAYER = 6;
const PER_OTHER = 7;

export function inputCount(size: BoardSize): number {
  return 4 * size * size * PER_SQUARE + 4 * PER_PLAYER + 4 + 4 * PER_OTHER + 3;
}

export interface NetModel {
  version: 2;
  board: BoardSize;
  inputs: number;
  hidden: number;
  w1: number[]; // inputs x hidden: the hidden-layer column for each input
  b1: number[];
  w2: number[];
  b2: number;
  generation: number;
  games: number;
  metrics?: Record<string, unknown>;
}

export const NET_FILES: Record<BoardSize, string> = { 5: 'src/data/chowka-bhara-net.json', 7: 'src/data/chowka-bhara-net-7x7.json' };
export const validNet = (m: unknown): m is NetModel => {
  const n = m as Partial<NetModel>;
  return n?.version === 2 && (n.board === 5 || n.board === 7) && n.inputs === inputCount(n.board)
    && n.w1?.length === n.inputs * n.hidden! && n.b1?.length === n.hidden && n.w2?.length === n.hidden && Number.isFinite(n.b2);
};

/**
 * A network as shipped: each input's column of first-layer weights stored as
 * 16-bit integers with one scale per input (little-endian, base64), the rest
 * as rounded numbers. About 9 times smaller than plain JSON, with values
 * within about 1e-4 of the original (8 bits moved values by up to 0.013,
 * more than the gains deals are judged by; see docs/chowka-bhara-research.md).
 */
export interface NetFile {
  version: 3;
  board: BoardSize;
  inputs: number;
  hidden: number;
  scale: number[];
  w1: string;
  b1: number[];
  w2: number[];
  b2: number;
  generation: number;
  games: number;
  metrics?: Record<string, unknown>;
}

const round = (x: number) => Number(x.toPrecision(6));
const toBase64 = (bytes: Uint8Array) => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};

function littleEndian(words: Int16Array): Uint8Array {
  const out = new Uint8Array(words.length * 2);
  for (let k = 0; k < words.length; k++) { out[2 * k] = words[k] & 0xff; out[2 * k + 1] = (words[k] >> 8) & 0xff; }
  return out;
}

export function packNet(m: NetModel): NetFile {
  const words = new Int16Array(m.inputs * m.hidden);
  const scale = Array.from({ length: m.inputs }, (_, i) => {
    let peak = 0;
    for (let j = 0; j < m.hidden; j++) peak = Math.max(peak, Math.abs(m.w1[i * m.hidden + j]));
    const step = round(peak / 32767);
    for (let j = 0; j < m.hidden; j++) words[i * m.hidden + j] = step ? Math.max(-32767, Math.min(32767, Math.round(m.w1[i * m.hidden + j] / step))) : 0;
    return step;
  });
  return {
    version: 3, board: m.board, inputs: m.inputs, hidden: m.hidden, scale, w1: toBase64(littleEndian(words)),
    b1: m.b1.map(round), w2: m.w2.map(round), b2: round(m.b2), generation: m.generation, games: m.games, metrics: m.metrics,
  };
}

export function unpackNet(f: unknown): NetModel | null {
  const n = f as Partial<NetFile>;
  if (n?.version !== 3 || (n.board !== 5 && n.board !== 7) || n.inputs !== inputCount(n.board) || typeof n.w1 !== 'string'
    || n.scale?.length !== n.inputs || n.b1?.length !== n.hidden || n.w2?.length !== n.hidden) return null;
  const text = atob(n.w1);
  if (text.length !== 2 * n.inputs * n.hidden!) return null;
  const H = n.hidden!;
  const w1 = new Array<number>(n.inputs * H);
  for (let k = 0; k < w1.length; k++) {
    const word = text.charCodeAt(2 * k) | (text.charCodeAt(2 * k + 1) << 8);
    w1[k] = ((word << 16) >> 16) * n.scale[Math.floor(k / H)];
  }
  return {
    version: 2, board: n.board, inputs: n.inputs, hidden: H, w1, b1: n.b1!, w2: n.w2!, b2: n.b2!,
    generation: n.generation ?? 0, games: n.games ?? 0, metrics: n.metrics,
  };
}

// TEMPORARY while the 7x7 run still writes plain networks.
const loadNet = (f: unknown) => unpackNet(f) ?? (validNet(f) ? f : null);
export const CHOWKA_NETS: Record<BoardSize, NetModel | null> = { 5: loadNet(netModel5), 7: loadNet(netModel7) };
/** The shipped network for this position's board. */
export function netFor(s: State): NetModel {
  const size = boardOf(s).size;
  const model = CHOWKA_NETS[size];
  if (!model) throw new Error(`No trained network for the ${size}x${size} board (${NET_FILES[size]}).`);
  return model;
}

/** A sparse input vector: indices of the inputs that are on, and their values. */
export interface Encoded { count: number; index: Int32Array; value: Float32Array }
export const newEncoded = (size: BoardSize): Encoded =>
  ({ count: 0, index: new Int32Array(inputCount(size)), value: new Float32Array(inputCount(size)) });

// Reused per-square scratch arrays, cleared on each use.
const cellScratch: Uint8Array[] = [];
function scratchCells(length: number, slot: number): Uint8Array {
  let a = cellScratch[slot];
  if (!a || a.length !== length) cellScratch[slot] = a = new Uint8Array(length);
  else a.fill(0);
  return a;
}

/**
 * The position seen by `player`, with `next` to move, into `out`. Cells are
 * keyed in the player's own orientation: another player's pawn on path index
 * i of seat s sits on path index i of seat (s - mine) in that frame.
 */
export function encode(s: State, social: SocialState, player: number, next: number, out: Encoded): Encoded {
  const b = boardOf(s);
  const n = s.players.length;
  const cells = b.size * b.size;
  const mySeat = s.players[player].seat;
  let k = 0;
  const on = (i: number, v = 1) => { if (v) { out.index[k] = i; out.value[k] = v; k++; } };
  const counts = scratchCells(4 * cells, 0);
  const pairs = scratchCells(4 * cells, 1);
  for (let slot = 0; slot < n; slot++) {
    const q = (player + slot) % n;
    const p = s.players[q];
    const keys = b.pathKeys[(p.seat - mySeat + 4) % 4];
    for (let pawn = 0; pawn < p.pawns.length; pawn++) {
      const pos = p.pawns[pawn];
      if (pos < 0 || pos === b.home) continue;
      const cell = slot * cells + keys[pos];
      counts[cell]++;
      if (p.partner[pawn] >= 0 && pos > b.pairSquare) pairs[cell] = 1;
    }
  }
  for (let c = 0; c < 4 * cells; c++) {
    if (counts[c]) on(c * PER_SQUARE);
    if (counts[c] > 1) on(c * PER_SQUARE + 1);
    if (pairs[c]) on(c * PER_SQUARE + 2);
  }
  const base = 4 * cells * PER_SQUARE;
  for (let slot = 0; slot < n; slot++) {
    const q = (player + slot) % n;
    const p = s.players[q];
    let waiting = 0;
    let home = 0;
    let progress = 0;
    let inner = 0;
    for (const pos of p.pawns) {
      if (pos === WAITING) waiting++;
      else if (pos === b.home) home++;
      else {
        progress += classicSteps(b, pos);
        if (pos > b.lastOuter) inner++;
      }
    }
    const o = base + slot * PER_PLAYER;
    on(o, waiting / b.pawns);
    on(o + 1, home / b.pawns);
    on(o + 2, p.hasHit ? 1 : 0);
    on(o + 3, finished(s, q) ? 1 : 0);
    on(o + 4, (progress + home * 24) / (24 * b.pawns));
    on(o + 5, inner / b.pawns);
  }
  const nextBase = base + 4 * PER_PLAYER;
  on(nextBase + ((next - player + n) % n));
  const socialBase = nextBase + 4;
  const mine = truceOf(social, player);
  for (let slot = 1; slot < n; slot++) {
    const q = (player + slot) % n;
    const theirs = truceOf(social, q);
    const o = socialBase + slot * PER_OTHER;
    on(o, dealsBetween(social, player, q).length ? 1 : 0);
    on(o + 1, mine && mine.members.includes(q) ? 1 : 0);
    on(o + 2, mine && mine.target === q ? 1 : 0);
    on(o + 3, theirs && theirs.target === player ? 1 : 0);
    on(o + 4, (social.grudge[player]?.[q] ?? 0) / 3);
    on(o + 5, (social.grudge[q]?.[player] ?? 0) / 3);
    on(o + 6, social.trust[q]?.[player] ?? 0.6);
  }
  const setup = socialBase + 4 * PER_OTHER;
  on(setup, s.entry === 'all' ? 1 : 0);
  on(setup + 1, s.entry === 'each' ? 1 : 0);
  on(setup + 2, n === 4 ? 1 : 0);
  out.count = k;
  return out;
}

const scratch = new Map<number, Float64Array>();
/** The network's output for an encoded position; `hiddenOut` receives the hidden activations if given. */
export function forward(model: NetModel, x: Encoded, hiddenOut?: Float64Array): number {
  const H = model.hidden;
  let h = hiddenOut ?? scratch.get(H);
  if (!h) scratch.set(H, h = new Float64Array(H));
  const { w1, b1, w2 } = model;
  for (let j = 0; j < H; j++) h[j] = b1[j];
  for (let k = 0; k < x.count; k++) {
    const col = x.index[k] * H;
    const v = x.value[k];
    for (let j = 0; j < H; j++) h[j] += w1[col + j] * v;
  }
  let out = model.b2;
  for (let j = 0; j < H; j++) {
    if (h[j] < 0) h[j] = 0;
    out += w2[j] * h[j];
  }
  return 1 / (1 + Math.exp(-out));
}

const encoders = new Map<BoardSize, Encoded>();
/** `player`'s expected placing (1 first, 0 last) from this position, `next` to move. */
export function netValue(model: NetModel, s: State, social: SocialState, player: number, next: number): number {
  const size = boardOf(s).size;
  let e = encoders.get(size);
  if (!e) encoders.set(size, e = newEncoded(size));
  return forward(model, encode(s, social, player, next, e));
}

/** A fresh, untrained network: small random weights. */
export function randomNet(size: BoardSize, hidden: number, random: () => number): NetModel {
  const inputs = inputCount(size);
  return {
    version: 2, board: size, inputs, hidden,
    w1: Array.from({ length: inputs * hidden }, () => (random() * 2 - 1) * 0.1),
    b1: Array.from({ length: hidden }, () => 0.05),
    w2: Array.from({ length: hidden }, () => (random() * 2 - 1) * 0.1),
    b2: 0, generation: 0, games: 0,
  };
}

