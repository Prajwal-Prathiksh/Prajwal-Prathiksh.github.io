// Chowka Bhara computer players: choosing each throw or move, and the reason
// shown for it. Used by the game page (which also runs bot seats in rooms)
// and by the training and comparison tools.
//
// Every computer plays the same way: throw while throws are owed, then plan
// the rest of the turn exactly (plan.ts: every order of spending the held
// values, bonus throws after a hit as chance), judging each end-of-turn
// position by the trained network (net.ts) from its own view. Two small terms
// are added along the way, in the same unit as the network's output (expected
// placing, 1 first to 0 last):
//
// - the deal side of a hit (socialGain): breaking a promise costs trust,
//   hitting a truce's target or someone who hurt you earns a little, with
//   weights from SOCIAL in diplomacy.ts;
// - a personality tilt: aggressive computers like hits more, builders like
//   pairs, racers like progress, cautious ones like safe squares.
//
// Hard plays the best plan. Easy weighs the same plans with some noise, so it
// sometimes takes a slightly worse move but rarely a silly one.

import {
  WAITING,
  apply,
  boardOf,
  classicSteps,
  isPotentialPair,
  legalMoves,
  pawnWord,
  throwValues,
  type Action,
  type Hit,
  type State,
  type Turn,
} from './rules';
import { netFor, netValue, type NetModel } from './net';
import { planOptions } from './plan';
import { dealsBetween, relayValue, sworn, threat, truceOf, type SocialState } from './social';
import { SOCIAL } from './diplomacy';

/** A computer's personality: a small tilt on how it judges positions, and how readily it takes deals. */
export type Style = 'balanced' | 'aggressive' | 'cautious' | 'builder' | 'racer';
/** `'hard'` plays the best plan; `'easy'` adds noise to each option's value before choosing. */
export type Level = 'easy' | 'hard';

// ---- Personality ----

// Hand-set position preferences, in points on the classic 5x5 scale. Only the
// difference from 'balanced' is used, as a small tilt on the network's judgement.
const WEIGHTS: Record<Style, { progress: number; centre: number; safe: number; pair: number; hit: number }> = {
  balanced: { progress: 2.5, centre: 62, safe: 5, pair: 12, hit: 18 },
  aggressive: { progress: 2.3, centre: 58, safe: 2, pair: 7, hit: 28 },
  cautious: { progress: 2.3, centre: 62, safe: 13, pair: 10, hit: 15 },
  builder: { progress: 2.3, centre: 60, safe: 5, pair: 27, hit: 17 },
  racer: { progress: 3.2, centre: 78, safe: 2, pair: 4, hit: 12 },
};
// Expected placing per preference point: a 400-point difference from
// 'balanced' tilts a position by 0.55 of the network's unit.
const TILT_SCALE = 0.55 / 400;

// Progress counts on the classic 5x5 scale, so the weights carry over to 7x7.
function preference(s: State, player: number, style: Style): number {
  const b = boardOf(s);
  const p = s.players[player];
  const w = WEIGHTS[style];
  let score = p.hasHit ? w.hit : 0;
  for (let pawn = 0; pawn < p.pawns.length; pawn++) {
    const pos = p.pawns[pawn];
    if (pos === WAITING) continue;
    if (pos === b.home) { score += 24 * w.progress + w.centre; continue; }
    score += classicSteps(b, pos) * w.progress;
    if (b.isSafe(b.square(p.seat, pos))) score += w.safe;
    if (p.partner[pawn] > pawn) score += pos === b.pairSquare ? w.pair * 0.35 : w.pair;
  }
  return score;
}

const tilt = (s: State, player: number, style: Style) =>
  style === 'balanced' ? 0 : (preference(s, player, style) - preference(s, player, 'balanced')) * TILT_SCALE;

// ---- Deals ----

/**
 * The deal side of a move's hits for `actor`, in expected placing, and whether it breaks a
 * promise. `s` is the position before the move and `after` the one it produces; `social` is read,
 * not changed. A hit on a truce ally counts as a relay (a small gain) instead of a betrayal when
 * the target is far enough ahead and the bonus throw has a real shot at it.
 */
export function socialGain(s: State, after: State, actor: number, hits: Hit[], social: SocialState) {
  const truce = truceOf(social, actor);
  let gain = 0;
  let broke = false;
  for (const victim of new Set(hits.map((h) => h.player))) {
    if (dealsBetween(social, actor, victim).length) {
      // Hitting a truce ally is a relay, not a betrayal, when it sets up a real
      // shot at a target that is well ahead: the same test as relayAllowed.
      const relay = truce?.members.includes(victim) && truce.target !== null && threat(s, truce.target) >= 55
        ? relayValue(after, actor, truce.target) : 0;
      if (relay >= 12) gain += relay * 0.3 / 400;
      else {
        gain -= SOCIAL.betrayCost * social.trust[victim][actor];
        broke = true;
      }
    } else if (truce && victim === truce.target) gain += SOCIAL.targetHit + threat(s, victim) * 0.15 / 400;
    // Retribution: the people who hurt you are the ones you go after.
    else gain += (social.grudge[actor]?.[victim] ?? 0) * SOCIAL.vengeance;
  }
  return { gain, broke };
}

// ---- Explaining a move ----

function actionReason(s: State, action: Action, social: SocialState, nextPlayer: number): string {
  if (action.kind === 'throw') return 'Throw now to see another option before spending a held value.';
  const m = action.move;
  const { state: after, hits } = apply(s, m);
  const truce = truceOf(social, m.player);
  const betrayed = hits.find((h) => sworn(social, m.player, h.player));
  if (betrayed) {
    if (truce?.members.includes(betrayed.player) && truce.target !== null) {
      return threat(s, truce.target) >= 55 && relayValue(after, m.player, truce.target) >= 12
        ? `Take your ally's offered hit; the bonus throw may reach the leader.`
        : `Hit your ally for a bonus throw. This breaks the truce.`;
    }
    return `Hit for a bonus throw. This breaks your peace deal.`;
  }
  if (hits.length) return `Move ${m.value} to hit a pawn and earn another throw.`;
  if (truce && truce.target !== null && truce.members.includes(nextPlayer) && throwValues(boardOf(s)).some((value) =>
    legalMoves(after, nextPlayer, value).some((reply) => {
      const result = apply(after, reply);
      return result.hits.some((h) => h.player === m.player)
        && relayValue(result.state, nextPlayer, truce.target!) >= 12;
    }))) return `Leave a pawn open for your ally: their hit could earn a throw that reaches the leader.`;
  const b = boardOf(s);
  if (m.to === b.home) return `Use ${m.value} to bring ${m.pawns.length === 2 ? 'the pair' : 'a pawn'} to the centre.`;
  if (m.from === WAITING) return `Use ${m.value} to bring ${m.pawns.length > 1 ? `all ${pawnWord(m.pawns.length)} pawns` : 'a pawn'} onto the board.`;
  if (!isPotentialPair(s, m.player, m.pawns[0]) && isPotentialPair(after, m.player, m.pawns[0])) return `Use ${m.value} to line up a possible pair.`;
  if (m.pawns.length === 2) return `Move the pair ${m.steps} squares with ${m.value}.`;
  if (b.isSafe(b.square(s.players[m.player].seat, m.to))) return `Use ${m.value} to land on a safe square.`;
  return `Use ${m.value} to move pawn ${m.pawns[0] + 1} forward.`;
}

// ---- Choosing ----

// Standard deviation of the Gaussian noise Easy adds to each option's value, in
// expected placing: large enough to swap near-equal moves, too small to make a
// clearly bad one look best.
const EASY_NOISE = 0.008;

const gaussian = (random: () => number) =>
  Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

/**
 * The computer's next action in the turn and a one-line reason for the page. `action` is a throw
 * while one is owed, otherwise the chosen move; null when nothing can move. `turnStart` is where
 * the turn began (a stranded turn rolls back to it) and `nextPlayer` who moves after this turn.
 * Reads `social` without changing it.
 * @param options - `model`: the network to play with (default: the shipped one for the board;
 *   training passes the one being trained). `random`: the noise source for Easy (default
 *   `Math.random`; pass a seeded one for reproducible games).
 */
export function chooseAction(
  s: State, player: number, t: Turn, level: Level, style: Style, turnStart: State, nextPlayer: number, social: SocialState,
  options: { model?: NetModel; random?: () => number } = {},
): { action: Action | null; reason: string } {
  const action = decide(s, player, t, level, style, turnStart, nextPlayer, social, options.model ?? netFor(s), options.random ?? Math.random);
  return { action, reason: action ? actionReason(s, action, social, nextPlayer) : 'No move is available.' };
}

function decide(s: State, player: number, t: Turn, level: Level, style: Style, turnStart: State, nextPlayer: number,
  social: SocialState, model: NetModel, random: () => number): Action | null {
  // Throwing every owed throw first is never worse: there is no bust rule, and
  // any plan that moves first can be replayed after seeing the extra throws.
  if (t.owed > 0) return { kind: 'throw' };
  // One level of bonus throws after a hit is planned: deeper chains are rare,
  // and expanding them scores many times more positions.
  const { options } = planOptions(s, player, t.bank, 0, turnStart,
    (end) => netValue(model, end, social, player, nextPlayer) + tilt(end, player, style),
    (before, after, hits) => hits.length ? socialGain(before, after, player, hits, social).gain : 0, 1);
  let best: Action | null = null;
  let bestScore = -Infinity;
  for (const o of options) {
    const score = o.value + (level === 'easy' ? EASY_NOISE * gaussian(random) : 0);
    if (score > bestScore) { bestScore = score; best = { kind: 'move', move: o.move }; }
  }
  return best;
}
