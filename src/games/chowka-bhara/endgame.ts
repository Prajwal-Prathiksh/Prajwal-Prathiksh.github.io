// Testing aid behind the page's debug endgame jump: play a whole game
// headlessly with Easy computers, then hand the browser the decision just
// before a chosen finish. The board history and outlook up to that point are
// real, so the end-of-game chart can be checked without playing a full match
// by hand.

import { boardOf, finished, recordThrow, type Action, type BoardSize, type EntryMode, type Hit, type State, type Turn } from './rules';
import { chooseAction } from './ai';
import { applyKnownAction, copyTurn, playMatch, randomThrow, seededRandom } from './match';
import type { SocialState } from './social';

/** One recorded decision of the rehearsed game, with copies of everything the page needs to resume from it. */
export interface EndgameStep {
  /** The board before the action. */
  state: State;
  player: number;
  /** The turn before the action. */
  turn: Turn;
  turnStart: State;
  /** The deals and memory before the action. */
  social: SocialState;
  /** Players already placed before this action, in finishing order. */
  placings: number[];
  /** The action taken; a throw carries its value. */
  action: Action;
  after: State;
  afterTurn: Turn;
  hits: Hit[];
}

/** A rehearsed game: every decision, where the browser takes over, and the final placings. */
export interface Endgame {
  steps: EndgameStep[];
  /** Index into `steps` of the decision the browser resumes from. */
  cut: number;
  /** Every player, best first. */
  places: number[];
}

function playOnce(players: number, entry: EntryMode, size: BoardSize, seed: number) {
  const random = seededRandom(seed);
  const steps: EndgameStep[] = [];
  const placed: number[] = [];
  const policy = (context: Parameters<Parameters<typeof playMatch>[0]['policies'][number]>[0]): Action | null => {
    for (let p = 0; p < players; p++) {
      if (p !== context.player && !placed.includes(p) && finished(context.state, p)) placed.push(p);
    }
    const choice = chooseAction(context.state, context.player, context.turn, 'easy', 'balanced',
      context.turnStart, context.nextPlayer, context.social).action;
    if (!choice) return null;
    const action: Action = choice.kind === 'throw' ? { kind: 'throw', value: randomThrow(boardOf(context.state), random) } : choice;
    let after = context.state;
    let afterTurn = copyTurn(context.turn);
    let hits: Hit[] = [];
    if (action.kind === 'throw') recordThrow(boardOf(context.state), afterTurn, action.value!);
    else {
      const result = applyKnownAction(context.state, context.turn, action);
      after = result.state;
      afterTurn = result.turn;
      hits = result.hits;
    }
    steps.push({
      state: context.state, player: context.player, turn: copyTurn(context.turn), turnStart: context.turnStart,
      social: structuredClone(context.social), placings: [...placed], action, after, afterTurn, hits,
    });
    return action;
  };
  const result = playMatch({ policies: Array(players).fill(policy), entry, size, seed });
  return { steps, result };
}

const finishingStep = (steps: EndgameStep[], player: number) => steps.findLastIndex((step) =>
  step.player === player && step.action.kind === 'move' && finished(step.after, player));

/**
 * Plays seeded games until player 0 finishes in `place` (1-based; the player
 * count or more means last). The cut is player 0's finishing move, or for
 * last place the move that fills the second-to-last place. Returns null when
 * none of `tries` games ends that way.
 */
export function rehearseEndgame(
  players: number, entry: EntryMode, size: BoardSize, place: number, seed = Date.now(), tries = 120,
): Endgame | null {
  const wanted = Math.min(Math.max(1, place), players);
  for (let i = 0; i < tries; i++) {
    const { steps, result } = playOnce(players, entry, size, seed + i * 7919);
    if (result.draw || result.places.indexOf(0) + 1 !== wanted) continue;
    const decider = wanted < players ? 0 : result.places[players - 2];
    const cut = finishingStep(steps, decider);
    if (cut > 0) return { steps, cut, places: result.places };
  }
  return null;
}
