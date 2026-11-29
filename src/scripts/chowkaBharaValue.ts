// Chowka Bhara value model: how each player is likely to place from here.
//
// One small neural network, trained by self-play (scripts/chowka-value-train.ts),
// judges positions for everything that needs judging:
//   - the Hard computer's moves (expected placing at the end of its turn),
//   - every deal decision (expected placing with the deal, minus without),
//   - the win outlook (chance of taking the next open place).
//
// Each player gets a feature vector: the board and turn features of the win
// model, plus where they stand socially (truces, peace deals, grudges, trust)
// and the game setup. A one-hidden-layer network turns each vector into a
// strength, and the Plackett-Luce model turns strengths into a probability for
// every finishing order: the strongest is likeliest first, then the strongest
// of the rest is likeliest second, and so on. Training maximises the
// likelihood of the finishing orders self-play actually produced.
//
// Each use switches on separately (`play`, `deals`, `outlook`) once the trained
// model beats what it replaces; until then the older evaluator, rules of thumb
// and win model stay in charge.

import valueModel5 from '../data/chowka-bhara-value.json';
import valueModel7 from '../data/chowka-bhara-value-7x7.json';
import { boardOf, finished, newTurn, type BoardSize, type State, type Turn } from './chowkaBhara';
import { WIN_FEATURE_NAMES, winFeatures } from './chowkaBharaWin';
import { dealsOf, partnersOf, trucesAgainst, truceOf, type SocialState } from './chowkaBharaSocial';
import type { Judge } from './chowkaBharaDiplomacy';

export const SOCIAL_FEATURE_NAMES = ['in-truce', 'truce-allies', 'targeted', 'peace-deals', 'sworn-partners', 'grudges-against', 'trust-in-me'] as const;
export const SETUP_FEATURE_NAMES = ['entry-all', 'entry-each', 'four-players'] as const;
export const VALUE_FEATURE_NAMES = [...WIN_FEATURE_NAMES, ...SOCIAL_FEATURE_NAMES, ...SETUP_FEATURE_NAMES];
export const VALUE_INPUTS = VALUE_FEATURE_NAMES.length;

export interface ValueModel {
  version: 1;
  board: BoardSize;
  inputs: number;
  hidden: number;
  /** Input normalisation: (x - mean) / scale. */
  mean: number[];
  scale: number[];
  w1: number[]; // hidden x inputs, row-major
  b1: number[];
  w2: number[];
  b2: number;
  /** A direct linear path from the normalised inputs to the strength. */
  wl: number[];
  /** Scales every strength: 1 while tuning for play, fitted for calibrated odds. */
  temperature: number;
  /** Which jobs this model has earned. */
  play: boolean;
  deals: boolean;
  outlook: boolean;
  generation: number;
  trainedGames: number;
  metrics?: Record<string, unknown>;
}

export const VALUE_FILES: Record<BoardSize, string> = {
  5: 'src/data/chowka-bhara-value.json',
  7: 'src/data/chowka-bhara-value-7x7.json',
};

export function validValueModel(m: unknown): m is ValueModel {
  const model = m as Partial<ValueModel>;
  return model?.version === 1 && model.inputs === VALUE_INPUTS && Number.isInteger(model.hidden)
    && model.w1?.length === model.hidden! * model.inputs && model.b1?.length === model.hidden
    && model.wl?.length === model.inputs && Number.isFinite(model.temperature)
    && model.w2?.length === model.hidden && Number.isFinite(model.b2)
    && model.mean?.length === model.inputs && model.scale?.length === model.inputs
    && [...model.w1!, ...model.b1!, ...model.w2!].every(Number.isFinite);
}

export const CHOWKA_VALUE_MODELS: Record<BoardSize, ValueModel | null> = {
  5: validValueModel(valueModel5) ? valueModel5 : null,
  7: validValueModel(valueModel7) ? valueModel7 : null,
};
export const valueModelFor = (s: State): ValueModel | null => CHOWKA_VALUE_MODELS[boardOf(s).size] ?? null;

// ---- Features ----

/** Where `player` stands socially, scaled to roughly 0..1. */
export function socialFeatures(social: SocialState, player: number): number[] {
  const n = social.trust.length;
  const others = Math.max(1, n - 1);
  const truce = truceOf(social, player);
  let grudges = 0;
  let trust = 0;
  for (let other = 0; other < n; other++) {
    if (other === player) continue;
    grudges += social.grudge[other]?.[player] ?? 0;
    trust += social.trust[other]?.[player] ?? 0.6;
  }
  return [
    truce ? 1 : 0,
    truce ? (truce.members.length - 1) / others : 0,
    trucesAgainst(social, player).reduce((sum, d) => sum + d.members.length, 0) / others,
    dealsOf(social, player).filter((d) => d.kind === 'peace').length / others,
    partnersOf(social, player).length / others,
    grudges / (3 * others),
    trust / others,
  ];
}

export function valueFeatures(s: State, social: SocialState, player: number, current: number, turn: Turn, turnStart: State): number[] {
  return [
    ...winFeatures(s, player, current, turn, turnStart),
    ...socialFeatures(social, player),
    s.entry === 'all' ? 1 : 0,
    s.entry === 'each' ? 1 : 0,
    s.players.length === 4 ? 1 : 0,
  ];
}

// ---- The network ----

/** One player's strength from their feature vector. */
// The network with its input normalisation folded into the weights, built
// once per model: strength is then plain dot products, and hidden units whose
// output weight is zero (all of them in a fresh seed) are skipped.
interface Compiled { linear: Float64Array; bias: number; rows: Float64Array[]; rowBias: number[]; out: number[] }
const compiled = new WeakMap<ValueModel, Compiled>();
function compile(model: ValueModel): Compiled {
  let c = compiled.get(model);
  if (c) return c;
  const { inputs, hidden, mean, scale, w1, b1, w2, wl } = model;
  const linear = new Float64Array(inputs);
  let bias = model.b2;
  for (let i = 0; i < inputs; i++) { linear[i] = wl[i] / scale[i]; bias -= wl[i] * mean[i] / scale[i]; }
  const rows: Float64Array[] = [];
  const rowBias: number[] = [];
  const out: number[] = [];
  for (let h = 0; h < hidden; h++) {
    if (!w2[h]) continue;
    const row = new Float64Array(inputs);
    let rb = b1[h];
    for (let i = 0; i < inputs; i++) { row[i] = w1[h * inputs + i] / scale[i]; rb -= w1[h * inputs + i] * mean[i] / scale[i]; }
    rows.push(row);
    rowBias.push(rb);
    out.push(w2[h]);
  }
  c = { linear, bias, rows, rowBias, out };
  compiled.set(model, c);
  return c;
}

// tanh as a rational function (exact at 0 and at ±3, within about 0.02
// between), several times cheaper than Math.tanh. The network is defined
// with it, so training and play agree exactly.
export const fastTanh = (x: number) => x >= 3 ? 1 : x <= -3 ? -1 : x * (27 + x * x) / (27 + 9 * x * x);

export function strength(model: ValueModel, x: ArrayLike<number>): number {
  const { linear, bias, rows, rowBias, out } = compile(model);
  let total = bias;
  for (let i = 0; i < linear.length; i++) total += linear[i] * x[i];
  for (let h = 0; h < rows.length; h++) {
    const row = rows[h];
    let sum = rowBias[h];
    for (let i = 0; i < row.length; i++) sum += row[i] * x[i];
    total += out[h] * fastTanh(sum);
  }
  return total * model.temperature;
}

// Every order of up to four players, cached by count.
const ORDERS = new Map<number, number[][]>();
function orders(n: number): number[][] {
  let list = ORDERS.get(n);
  if (list) return list;
  const out: number[][] = [];
  const walk = (prefix: number[], rest: number[]) => {
    if (!rest.length) { out.push(prefix); return; }
    rest.forEach((r, i) => walk([...prefix, r], [...rest.slice(0, i), ...rest.slice(i + 1)]));
  };
  walk([], Array.from({ length: n }, (_, i) => i));
  ORDERS.set(n, list = out);
  return list;
}

/**
 * place[i][k]: the chance that contender i finishes k-th among the contenders,
 * from their strengths, under Plackett-Luce.
 */
export function placeProbabilities(strengths: number[]): number[][] {
  const n = strengths.length;
  const peak = Math.max(...strengths);
  const w = strengths.map((s) => Math.exp(s - peak));
  const place = strengths.map(() => Array(n).fill(0));
  for (const order of orders(n)) {
    let p = 1;
    let left = w.reduce((a, b) => a + b, 0);
    for (const i of order) { p *= w[i] / left; left -= w[i]; }
    order.forEach((i, k) => { place[i][k] += p; });
  }
  return place;
}

export interface Outlook {
  /** Chance of taking the next open place, per player (0 for those already placed). */
  next: number[];
  /** Expected placing among the players still racing: 1 first, 0 last. */
  expected: number[];
}

/** The model's view of the race among the players not yet placed. */
export function outlook(model: ValueModel, s: State, social: SocialState, current: number, turn: Turn, turnStart: State,
  placed: number[] = []): Outlook {
  const contenders = s.players.map((_, i) => i).filter((i) => !placed.includes(i) && !finished(s, i));
  const next = s.players.map(() => 0);
  const expected: number[] = s.players.map((_, i) => placed.includes(i) || finished(s, i) ? 1 : 0);
  if (contenders.length === 1) { next[contenders[0]] = 1; expected[contenders[0]] = 1; }
  if (contenders.length < 2) return { next, expected };
  const place = placeProbabilities(contenders.map((i) => strength(model, valueFeatures(s, social, i, current, turn, turnStart))));
  const last = contenders.length - 1;
  contenders.forEach((player, c) => {
    next[player] = place[c][0];
    expected[player] = place[c].reduce((sum, p, k) => sum + p * (last - k) / last, 0);
  });
  return { next, expected };
}

/**
 * A deal judge backed by the model: each player's expected placing, judged as
 * if it were their turn to move (deals are weighed at the start of a turn).
 * Null until the model has earned deal decisions, unless `force`d.
 */
export function judgeFor(model: ValueModel | null, force = false): Judge | null {
  if (!model || (!model.deals && !force)) return null;
  return (state, social, player) => outlook(model, state, social, player, newTurn(), state).expected[player];
}
