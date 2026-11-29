import trainedModel5 from '../data/chowka-bhara-win-model.json';
import trainedModel7 from '../data/chowka-bhara-win-model-7x7.json';
import { HIT_BITS_PER_PLAYER, boardOf, finished, scanMoves, recordSpend, throwOdds, type BoardSize, type State, type Turn } from './chowkaBhara';
import { FEATURE_NAMES, decisionScore, relativeFeatures, turnFeatures } from './chowkaBharaModel';
import { copyTurn, resolveTurn } from './chowkaBharaMatch';

export const WIN_FEATURE_NAMES = [
  ...FEATURE_NAMES, 'best-option', 'to-move', 'held-hit-impact', 'next-roll-hit-impact',
] as const;

export interface WinModel {
  version: number;
  board?: number; // 5 when absent
  borrowedFrom?: number; // weights copied from another board, not yet trained on this one
  weights: number[];
  temperature: number;
  trainedGames: number;
  validationGames: number;
  testGames: number;
  seed: number;
  validation: {
    logLoss: number;
    brier: number;
    accuracy: number;
    calibrationError: number;
  };
  test: { logLoss: number; brier: number; accuracy: number; calibrationError: number };
  testByPlace?: Array<{ place: number; samples: number; logLoss: number; accuracy: number }>;
}

// `npm run winmodel:train -- --board=5|7` replaces these checked-in artifacts.
export const CHOWKA_WIN_MODELS: Record<BoardSize, WinModel> = { 5: trainedModel5, 7: trainedModel7 };
export const WIN_MODEL_FILES: Record<BoardSize, string> = {
  5: 'src/data/chowka-bhara-win-model.json',
  7: 'src/data/chowka-bhara-win-model-7x7.json',
};
export const winModelFor = (state: State): WinModel => CHOWKA_WIN_MODELS[boardOf(state).size];

// The most a held throw can do right now: steps forward, pawns sent home, a
// pawn reaching the centre. Read from the moves themselves, without scoring
// the positions they lead to, because evaluation asks this at every searched
// position.
// The most a held throw can do right now: steps forward, pawns sent home, a
// pawn reaching the centre. Read from the moves themselves, without scoring
// the positions they lead to, because evaluation asks this at every searched
// position.
function bestOption(state: State, player: number, turn: Turn, _turnStart: State): number {
  const b = boardOf(state);
  let best = 0;
  const seen: number[] = [];
  for (const value of turn.bank) {
    if (seen.includes(value)) continue;
    seen.push(value);
    scanMoves(state, player, value, (to, steps, pawns, hits) => {
      let n = 0;
      for (let bits = hits; bits; bits &= bits - 1) n++;
      const gain = (steps * pawns) / b.home + n * 0.5 + (to === b.home ? 0.3 : 0);
      if (gain > best) best = gain;
    });
  }
  return Math.min(1, best);
}

const impactCache = new WeakMap<State, Map<number, number[]>>();

// What `current` could do to each player with this throw: 1 for `current`
// if it can hit anyone, and for each victim minus the largest share of the
// path it could lose (at least 0.25). Cached per state, current and throw:
// winFeatures reads the same board for every seat, and states never change.
function captureImpacts(state: State, current: number, value: number): number[] {
  let byKey = impactCache.get(state);
  if (!byKey) { byKey = new Map(); impactCache.set(state, byKey); }
  const key = current * 64 + value;
  const cached = byKey.get(key);
  if (cached) return cached;
  const impact = state.players.map(() => 0);
  const home = boardOf(state).home;
  scanMoves(state, current, value, (_to, _steps, _pawns, hits) => {
    if (!hits) return;
    impact[current] = 1;
    // A hit pawn goes back to the start of its path: it loses its position.
    for (let player = 0; hits; player++, hits >>>= HIT_BITS_PER_PLAYER) {
      const mine = hits & ((1 << HIT_BITS_PER_PLAYER) - 1);
      if (!mine) continue;
      let lost = 0;
      for (let pawn = 0; pawn < HIT_BITS_PER_PLAYER; pawn++) {
        if (mine & (1 << pawn)) lost += Math.max(0, state.players[player].pawns[pawn]);
      }
      impact[player] = Math.min(impact[player], -Math.max(0.25, Math.min(1, lost / home)));
    }
  });
  byKey.set(key, impact);
  return impact;
}

// Give the actor credit for an available capture and charge its actual victim.
// This lets a roll change B's odds relative to C before the move is made.
function hitImpact(state: State, player: number, current: number, values: readonly number[]): number {
  let result = 0;
  for (let i = 0; i < values.length; i++) {
    if (values.indexOf(values[i]) !== i) continue;
    const impact = captureImpacts(state, current, values[i])[player];
    result = player === current ? Math.max(result, impact) : Math.min(result, impact);
  }
  return result;
}

export function winFeatures(
  state: State,
  player: number,
  current: number,
  turn: Turn,
  turnStart: State,
): number[] {
  const board = relativeFeatures(state, player);
  const liveTurn = player === current
    ? [...turnFeatures(state, player, turn, turnStart), bestOption(state, player, turn, turnStart)]
    : Array(FEATURE_NAMES.length - board.length + 1).fill(0);
  const heldImpact = hitImpact(state, player, current, turn.bank);
  const nextRollImpact = turn.owed > 0
    ? throwOdds(boardOf(state)).reduce((sum, [value, chance]) =>
      sum + chance * hitImpact(state, player, current, [value]), 0)
    : 0;
  return [...board, ...liveTurn, player === current ? 1 : 0, heldImpact, nextRollImpact];
}

export function probabilitiesFromFeatures(
  features: number[][],
  model: WinModel,
  active: boolean[] = features.map(() => true),
): number[] {
  const scale = Math.max(0.05, model.temperature);
  const logits = features.map((values, player) => active[player]
    ? values.reduce((score, value, index) => score + value * (model.weights[index] ?? 0), 0) / scale
    : -Infinity);
  const peak = Math.max(...logits);
  if (peak === -Infinity) return features.map(() => 0);
  const exp = logits.map((logit) => Math.exp(logit - peak));
  const total = exp.reduce((sum, value) => sum + value, 0);
  return exp.map((value) => value / total);
}

export function winProbabilities(
  state: State,
  current: number,
  turn: Turn,
  turnStart: State,
  placings: number[] = [],
  model: WinModel = winModelFor(state),
): number[] {
  const resolution = resolveTurn(state, current, turn, turnStart);
  const placed = [...placings];
  if (resolution.over && !resolution.rolledBack && finished(resolution.state, current)
    && !placed.includes(current)) placed.push(current);
  const active = state.players.map((_, player) => !placed.includes(player));
  if (active.filter(Boolean).length === 1) return active.map(Number);
  return probabilitiesFromFeatures(
    state.players.map((_, player) => winFeatures(resolution.state, player, current, turn, turnStart)),
    model,
    active,
  );
}

export function outlookStrength(probabilities: number[]): number {
  const contenders = probabilities.filter((probability) => probability > 0).length;
  if (contenders < 2) return 1;
  const entropy = -probabilities.reduce((sum, probability) =>
    sum + (probability > 0 ? probability * Math.log(probability) : 0), 0);
  return Math.max(0, Math.min(1, 1 - entropy / Math.log(contenders)));
}

export const validateWinModel = (model: WinModel) =>
  model.version === 3
  && model.testByPlace?.length === 3
  && model.weights.length === WIN_FEATURE_NAMES.length
  && model.weights.every(Number.isFinite)
  && Number.isFinite(model.temperature)
  && model.temperature > 0;
