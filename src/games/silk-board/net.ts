// Silk Board's value network: every player's chance of winning from a position, for any number
// of players and any setup. The Hard computer judges with it (through decide.ts), and
// tools/train.ts trains it by self-play.
//
// The network maps a position seen by one player (features.ts) to that player's strength: one
// hidden layer of ReLU units, a linear output, added to the Medium evaluator's own judgement of
// that player (`baseLogit`). The network learns a correction to Medium rather than a judge from
// scratch: with its output layer at zero it plays exactly like Medium, and training (which
// penalises large corrections) keeps it close to Medium in positions it has seen little of, where
// a freely learned judge would be wrong and the decision search would pick its mistakes. It runs once per player still in the game, and a
// softmax over the strengths gives the chances, so they always sum to 1 and one model judges
// every seat's view, which is what weighing a trade from both sides needs. The first layer only
// adds up the weight columns of the inputs that are on (about a hundred of ~900).

import { INPUTS, MAX_ACTIVE, baseLogit, encode, encodeView, prepare } from './features';
import type { Judge } from './decide';
import type { State } from './rules';

/** A network in memory. */
export interface NetModel {
  /** Must equal `INPUTS`. */
  inputs: number;
  hidden: number;
  /** Input-major first-layer weights: input i's column is `w1[i * hidden .. (i + 1) * hidden)`. */
  w1: Float32Array;
  b1: Float32Array;
  w2: Float32Array;
  b2: number;
  /** Training rounds behind it, counted across runs. */
  generation: number;
  /** Self-play games it has been trained on, across runs. */
  games: number;
  /** Free-form notes from training, such as the last arena check. */
  metrics?: Record<string, unknown>;
}

/**
 * A new network: small random first-layer weights (He initialisation, seeded for reproducible
 * runs) and a zero output layer, so it starts as exactly the Medium evaluator.
 */
export function newNet(hidden: number, seed = 1): NetModel {
  let r = seed >>> 0 || 1;
  const random = () => { r = (Math.imul(r, 1103515245) + 12345) >>> 0; return r / 4294967296; };
  const gauss = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const w1 = new Float32Array(INPUTS * hidden);
  // Inputs are sparse, so the fan-in that matters is the hundred or so that are on.
  for (let k = 0; k < w1.length; k++) w1[k] = gauss() * Math.sqrt(2 / 100);
  const w2 = new Float32Array(hidden);
  return { inputs: INPUTS, hidden, w1, b1: new Float32Array(hidden).fill(0.01), w2, b2: 0, generation: 0, games: 0 };
}

const index = new Uint16Array(MAX_ACTIVE);
const value = new Float32Array(MAX_ACTIVE);
let hiddenBuf = new Float32Array(256);

/** The strength of `viewer` in `s` (before the softmax): Medium's judgement plus the network's correction. */
export function strength(m: NetModel, s: State, viewer: number, roundsLeft: number): number {
  const count = encode(s, viewer, roundsLeft, index, value);
  return baseLogit[viewer] + forward(m, index, value, count, null);
}

/**
 * The network on a sparse input: returns the output, and leaves the hidden activations in
 * `keep` when given (training needs them for the backward pass). `hidden` must be a multiple
 * of 8: the first layer runs eight hidden units at a time in local variables across every input
 * that is on, which V8 keeps in registers (about 1.5 times faster than accumulating into an
 * array).
 */
export function forward(m: NetModel, idx: ArrayLike<number>, val: ArrayLike<number>, count: number, keep: Float32Array | null): number {
  const H = m.hidden;
  if (hiddenBuf.length < H) hiddenBuf = new Float32Array(H);
  const h = keep ?? hiddenBuf;
  const w1 = m.w1, b1 = m.b1, w2 = m.w2;
  let out = m.b2;
  for (let j = 0; j < H; j += 8) {
    let a0 = b1[j], a1 = b1[j + 1], a2 = b1[j + 2], a3 = b1[j + 3], a4 = b1[j + 4], a5 = b1[j + 5], a6 = b1[j + 6], a7 = b1[j + 7];
    for (let k = 0; k < count; k++) {
      const c = idx[k] * H + j, v = val[k];
      a0 += v * w1[c]; a1 += v * w1[c + 1]; a2 += v * w1[c + 2]; a3 += v * w1[c + 3];
      a4 += v * w1[c + 4]; a5 += v * w1[c + 5]; a6 += v * w1[c + 6]; a7 += v * w1[c + 7];
    }
    h[j] = a0 > 0 ? a0 : 0; h[j + 1] = a1 > 0 ? a1 : 0; h[j + 2] = a2 > 0 ? a2 : 0; h[j + 3] = a3 > 0 ? a3 : 0;
    h[j + 4] = a4 > 0 ? a4 : 0; h[j + 5] = a5 > 0 ? a5 : 0; h[j + 6] = a6 > 0 ? a6 : 0; h[j + 7] = a7 > 0 ? a7 : 0;
    for (let t = 0; t < 8; t++) out += h[j + t] * w2[j + t];
  }
  return out;
}

/** Every player's chance of winning from `s`, into `out`: a softmax over the strengths of the players still in. */
export function chances(m: NetModel, s: State, roundsLeft: number, out: Float64Array): Float64Array {
  const n = s.out.length;
  if (s.phase === 'over') { for (let p = 0; p < n; p++) out[p] = p === s.winner ? 1 : 0; return out; }
  let max = -Infinity;
  prepare(s, roundsLeft);
  for (let p = 0; p < n; p++) {
    out[p] = s.out[p] ? -Infinity : baseLogit[p] + forward(m, index, value, encodeView(s, p, roundsLeft, index, value), null);
    if (out[p] > max) max = out[p];
  }
  let sum = 0;
  for (let p = 0; p < n; p++) { out[p] = s.out[p] ? 0 : Math.exp(out[p] - max); sum += out[p]; }
  for (let p = 0; p < n; p++) out[p] /= sum;
  return out;
}

/** A judge for decide.ts from network `m`, reading the rounds a timed game has left from `roundsLeft(s)`. */
export function netJudge(m: NetModel, roundsLeft: (s: State) => number): Judge {
  return (s, out) => chances(m, s, roundsLeft(s), out);
}

// ---- The shipped file format ----

/**
 * A network as shipped: each input's column of first-layer weights as 16-bit integers with one
 * scale per input (little-endian, base64), the rest as numbers rounded to six significant
 * digits. Outputs stay within 1e-4 of the trained network's.
 */
export interface NetFile {
  version: 1;
  inputs: number;
  hidden: number;
  /** Per input: the weight one integer step stands for (0 when the input's column is all zero). */
  scale: number[];
  /** Base64 of the input-major `inputs * hidden` first-layer weights as little-endian 16-bit integers. */
  w1: string;
  b1: number[];
  w2: number[];
  b2: number;
  generation: number;
  games: number;
  metrics?: Record<string, unknown>;
}

const round = (x: number) => Number(x.toPrecision(6));

/** The shipped file format of a network; see {@link NetFile}. */
export function packNet(m: NetModel): NetFile {
  const H = m.hidden;
  const bytes = new Uint8Array(m.inputs * H * 2);
  const scale = Array.from({ length: m.inputs }, (_, i) => {
    let peak = 0;
    for (let j = 0; j < H; j++) peak = Math.max(peak, Math.abs(m.w1[i * H + j]));
    const step = round(peak / 32767);
    for (let j = 0; j < H; j++) {
      const w = step ? Math.max(-32767, Math.min(32767, Math.round(m.w1[i * H + j] / step))) : 0;
      bytes[2 * (i * H + j)] = w & 0xff;
      bytes[2 * (i * H + j) + 1] = (w >> 8) & 0xff;
    }
    return step;
  });
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return {
    version: 1, inputs: m.inputs, hidden: H, scale, w1: btoa(text), b1: Array.from(m.b1, round), w2: Array.from(m.w2, round),
    b2: round(m.b2), generation: m.generation, games: m.games, metrics: m.metrics,
  };
}

/** A network from parsed file contents, or null when it is not a {@link NetFile} for the current inputs. */
export function unpackNet(f: unknown): NetModel | null {
  const n = f as Partial<NetFile>;
  if (n?.version !== 1 || n.inputs !== INPUTS || typeof n.w1 !== 'string' || !n.hidden
    || n.scale?.length !== n.inputs || n.b1?.length !== n.hidden || n.w2?.length !== n.hidden) return null;
  const text = atob(n.w1), H = n.hidden;
  if (text.length !== 2 * n.inputs * H) return null;
  const w1 = new Float32Array(n.inputs * H);
  for (let k = 0; k < w1.length; k++) {
    const word = text.charCodeAt(2 * k) | (text.charCodeAt(2 * k + 1) << 8);
    w1[k] = ((word << 16) >> 16) * n.scale[Math.floor(k / H)];
  }
  return {
    inputs: n.inputs, hidden: H, w1, b1: Float32Array.from(n.b1!), w2: Float32Array.from(n.w2!), b2: n.b2 ?? 0,
    generation: n.generation ?? 0, games: n.games ?? 0, metrics: n.metrics,
  };
}

/** Where the shipped network lives, relative to the repository root; training writes there by default. */
export const NET_FILE = 'src/games/silk-board/data/net.json';
