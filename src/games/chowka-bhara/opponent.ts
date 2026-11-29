// Reading opponents: each player keeps a belief over every other player's
// style (SocialState.behaviour), updated from the moves they choose. Computers
// use it to estimate whether an offer will be accepted (diplomacy.ts). Called
// for every move by the page and by match.ts.

import {
  apply,
  boardOf,
  isPotentialPair,
  legalMoves,
  throwValues,
  type Action,
  type Move,
  type State,
  type Turn,
} from './rules';
import {
  BEHAVIOUR_STYLES,
  styleBelief,
  threat,
  type BehaviourStyle,
  type SocialState,
} from './social';

// How much each style likes each move feature, in moveFeatures order:
// progress, players hit, safe landing, pair lined up, pawns finished, and
// throws on which an opponent could hit back (negative: disliked). They
// describe visible choice tendencies from move-local facts only, so profiles
// can be updated after every move in a browser without noticeable work.
const TENDENCY: Record<BehaviourStyle, readonly number[]> = {
  balanced:   [1.0, 1.2, 0.7, 0.7, 1.0, -0.7],
  aggressive: [0.8, 2.7, 0.1, 0.2, 0.8, -0.2],
  cautious:   [0.7, 0.8, 2.1, 0.6, 0.9, -2.1],
  builder:    [0.7, 1.0, 0.5, 2.8, 0.8, -0.7],
  racer:      [1.9, 0.6, 0.1, 0.1, 2.2, -0.4],
};

function exposed(state: State, player: number): number {
  let count = 0;
  for (let opponent = 0; opponent < state.players.length; opponent++) {
    if (opponent === player) continue;
    for (const value of throwValues(boardOf(state))) {
      if (legalMoves(state, opponent, value).some((move) =>
        apply(state, move).hits.some((hit) => hit.player === player))) count++;
    }
  }
  return count;
}

function moveFeatures(state: State, move: Move): number[] {
  const b = boardOf(state);
  const before = state.players[move.player];
  const result = apply(state, move);
  const after = result.state.players[move.player];
  const pawn = move.pawns[0];
  const progress = move.to === b.home ? 4 : Math.min(4, move.steps) / 2;
  const captures = new Set(result.hits.map((hit) => hit.player)).size;
  const safe = move.to !== b.home && b.isSafe(b.square(before.seat, move.to)) ? 1 : 0;
  const madePair = !isPotentialPair(state, move.player, pawn)
    && isPotentialPair(result.state, move.player, pawn) ? 1 : 0;
  const finish = after.pawns.filter((pos) => pos === b.home).length
    - before.pawns.filter((pos) => pos === b.home).length;
  return [progress, captures, safe, madePair, finish, exposed(result.state, move.player)];
}

function utility(style: BehaviourStyle, features: number[]): number {
  return features.reduce((sum, value, index) => sum + value * TENDENCY[style][index], 0);
}

/**
 * Updates every other player's belief about `actor`'s style (mutates `social.behaviour`) from a
 * move it chose. `state` and `turn` are as they were before the action. Throws, and moves made
 * with fewer than two alternatives, say nothing about style and are ignored.
 */
export function observeAction(
  social: SocialState,
  state: State,
  actor: number,
  turn: Turn,
  action: Action,
): void {
  if (action.kind !== 'move') return;
  const alternatives = [...new Set(turn.bank)].flatMap((value) => legalMoves(state, actor, value));
  if (alternatives.length < 2) return;
  const alternativeFeatures = alternatives.map((move) => moveFeatures(state, move));
  const chosenFeatures = moveFeatures(state, action.move);

  const likelihoods = BEHAVIOUR_STYLES.map((style) => {
    const scores = alternativeFeatures.map((features) => utility(style, features));
    const peak = Math.max(...scores);
    const temperature = 2.5;
    const total = scores.reduce((sum, score) => sum + Math.exp((score - peak) / temperature), 0);
    const chosen = utility(style, chosenFeatures);
    return Math.max(0.015, Math.exp((chosen - peak) / temperature) / total);
  });

  for (let observer = 0; observer < state.players.length; observer++) {
    if (observer === actor) continue;
    const prior = styleBelief(social, observer, actor);
    // A tempered Bayesian update prevents one unusual move from defining a
    // player, while repeated choices still produce a clear profile.
    const posterior = prior.map((probability, i) => probability * Math.pow(likelihoods[i], 0.55));
    const total = posterior.reduce((sum, probability) => sum + probability, 0);
    social.behaviour[observer][actor] = posterior.map((probability) => probability / total);
  }
}
