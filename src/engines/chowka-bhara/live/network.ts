// What the value network (net.ts) sees and does for one position, laid out for drawing: its
// inputs decoded back into board squares and per-player numbers, the hidden layer's activations
// and the output. Uses the game's own encoder and forward pass, so the picture is the network's
// real computation. Used by figures.ts for the PDF and by the live "judge" figure.

import { boardFor, boardOf, type BoardSize, type State } from '../../../games/chowka-bhara/rules';
import { encode, forward, newEncoded, type NetModel } from '../../../games/chowka-bhara/net';
import type { SocialState } from '../../../games/chowka-bhara/social';

/** The names of the six numbers the network gets for each player, in input order. */
export const PLAYER_INPUTS = ['waiting', 'home', 'has hit', 'finished', 'progress', 'inner rings'] as const;
/** The names of the seven inputs about each other player, in input order. */
export const SOCIAL_INPUTS = ['a deal', 'truce ally', 'my target', 'targets me', 'my grudge', 'their grudge', 'their trust'] as const;

/** One occupied square of the board as the network sees it. */
export interface SeenSquare {
  /** Row and column with the viewing player's home edge at the bottom (row 0 at the top). */
  r: number;
  c: number;
  /** Two or more of that player's pawns are there. */
  many: boolean;
  /** A committed pair is there. */
  pair: boolean;
}

/** The inputs about one player, in the viewer's frame. */
export interface SeenPlayer {
  /** The player's number in the game. */
  player: number;
  /** 0 for the viewer, then the others in turn order. */
  slot: number;
  squares: SeenSquare[];
  /** The {@link PLAYER_INPUTS}, each between 0 and 1. */
  numbers: number[];
  /** The {@link SOCIAL_INPUTS} towards this player; all zero for the viewer's own slot. */
  social: number[];
}

/** Everything the network reads and computes for one position from one player's view. */
export interface NetworkView {
  /** How many inputs the network has, and how many are non-zero here. */
  inputs: number;
  on: number;
  /** Indices of the non-zero inputs, so two views can be compared input by input. */
  active: number[];
  players: SeenPlayer[];
  /** Slot of the player who moves next. */
  nextSlot: number;
  /** The hidden units after ReLU: 0 for a unit that is off. */
  hidden: number[];
  /** The output before the sigmoid. */
  z: number;
  /** The output: expected placing, 1 first to 0 last. */
  value: number;
}

/** The network's view of `s` for `player`, with `next` to move after this end of turn. */
export function networkView(model: NetModel, s: State, social: SocialState, player: number, next: number): NetworkView {
  const b = boardOf(s);
  const n = s.players.length;
  const cells = b.size * b.size;
  const x = encode(s, social, player, next, newEncoded(b.size));
  const hidden = new Float64Array(model.hidden);
  const value = forward(model, x, hidden);
  let z = model.b2;
  for (let j = 0; j < model.hidden; j++) z += model.w2[j] * hidden[j];
  const players: SeenPlayer[] = Array.from({ length: n }, (_, slot) => ({
    player: (player + slot) % n, slot, squares: [], numbers: Array(6).fill(0), social: Array(7).fill(0),
  }));
  const squareBase = 4 * cells * 3;
  const nextBase = squareBase + 4 * 6;
  const socialBase = nextBase + 4;
  const setupBase = socialBase + 4 * 7;
  let nextSlot = 0;
  const active: number[] = [];
  for (let k = 0; k < x.count; k++) {
    const i = x.index[k];
    const v = x.value[k];
    active.push(i);
    if (i < squareBase) {
      const cell = Math.floor(i / 3);
      const slot = Math.floor(cell / cells);
      const key = cell % cells;
      const r = Math.floor(key / b.size);
      const c = key % b.size;
      const list = players[slot].squares;
      let sq = list.find((q) => q.r === r && q.c === c);
      if (!sq) list.push(sq = { r, c, many: false, pair: false });
      if (i % 3 === 1) sq.many = true;
      if (i % 3 === 2) sq.pair = true;
    } else if (i < nextBase) {
      players[Math.floor((i - squareBase) / 6)].numbers[(i - squareBase) % 6] = v;
    } else if (i < socialBase) {
      nextSlot = i - nextBase;
    } else if (i < setupBase) {
      players[Math.floor((i - socialBase) / 7)].social[(i - socialBase) % 7] = v;
    }
  }
  return { inputs: model.inputs, on: x.count, active, players, nextSlot, hidden: Array.from(hidden), z, value };
}

/**
 * One input in words, from the viewer's side: which player slot it is about (0 the viewer, then
 * the others in turn order; null for the setup) and what it says. Squares are numbered along the
 * viewer's own path, 0 its home square.
 */
export function describeInput(i: number, size: BoardSize): { slot: number | null; text: string } {
  const b = boardFor(size);
  const cells = size * size;
  const squareBase = 4 * cells * 3;
  const nextBase = squareBase + 4 * 6;
  const socialBase = nextBase + 4;
  const setupBase = socialBase + 4 * 7;
  if (i < squareBase) {
    const cell = Math.floor(i / 3);
    const step = b.path(0).findIndex((sq) => b.key(sq) === cell % cells);
    return { slot: Math.floor(cell / cells), text: `${['a pawn', 'two or more', 'a pair'][i % 3]} on square ${step}` };
  }
  if (i < nextBase) return { slot: Math.floor((i - squareBase) / 6), text: PLAYER_INPUTS[(i - squareBase) % 6] };
  if (i < socialBase) return { slot: i - nextBase, text: 'moves next' };
  if (i < setupBase) return { slot: Math.floor((i - socialBase) / 7), text: SOCIAL_INPUTS[(i - socialBase) % 7] };
  return { slot: null, text: ['pawns enter together', 'pawns enter one by one', 'four players'][i - setupBase] };
}
