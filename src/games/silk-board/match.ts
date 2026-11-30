// Headless Silk Board games, for the arena, training and tests: the same rules and the same
// computers as the page, with a synthetic clock so timed games end exactly as they would on
// the page, and a cap on very long games.
//
// The clock advances by `msPerTurn` at every change of turn, so a 30-minute game lasts
// 30 * 60_000 / msPerTurn player turns. A game that reaches `maxTurns` player turns without a
// winner is scored by net worth, as a timed game is.

import { act, netWorth, newGame, whoActs, type Action, type Rules, type State } from './rules';

/** One seat's player: chooses an action for `p`, who must act now, at clock `now` (ms). */
export type Policy = (s: State, p: number, now: number) => Action;

/** Turn pace of headless games (ms per player turn): about the time a person takes. */
export const MS_PER_TURN = 15_000;

/**
 * Actions one turn may take before the game is stopped as stuck. Real turns take a few dozen
 * (rolls, buys, an auction's bids, building, a trade); thousands mean a policy is repeating
 * itself, and stopping the game keeps a training run or an arena match from hanging on it.
 */
export const MAX_TURN_ACTIONS = 2000;

export interface MatchOptions {
  /** Player turns before a game is stopped and scored by net worth. */
  maxTurns: number;
  /** Called with every position where a player has just finished a turn, and the turn count. */
  onTurn?: (s: State, turn: number) => void;
}

export interface MatchResult {
  state: State;
  /** The winner's seat. */
  winner: number;
  /** Player turns played. */
  turns: number;
  /** True when the game hit `maxTurns` (or a turn hit `MAX_TURN_ACTIONS`) and was scored by net worth. */
  capped: boolean;
  /** True when a single turn ran past `MAX_TURN_ACTIONS` actions: a loop in a policy, worth reporting. */
  stuck: boolean;
  /** Actions taken, all seats. */
  actions: number;
}

/** The player still in with the highest net worth (lowest seat on a tie). */
export function richest(s: State): number {
  let best = -1, worth = -Infinity;
  for (let p = 0; p < s.out.length; p++) {
    if (s.out[p]) continue;
    const w = netWorth(s, p);
    if (w > worth) { worth = w; best = p; }
  }
  return best;
}

/**
 * Plays one game with `seats[p]` choosing for player p.
 * @throws when a policy returns an action the rules refuse: a bug in the policy.
 */
export function playMatch(seats: Policy[], rules: Rules, seed: number, opts: MatchOptions): MatchResult {
  const s = newGame(seats.map((_, i) => ({ name: `P${i + 1}`, token: 'auto' })), rules, seed, 0);
  let turns = 0, actions = 0, current = s.current, inTurn = 0;
  while (s.phase !== 'over') {
    if (turns >= opts.maxTurns || inTurn > MAX_TURN_ACTIONS) {
      return { state: s, winner: richest(s), turns, capped: true, actions, stuck: inTurn > MAX_TURN_ACTIONS };
    }
    const now = turns * MS_PER_TURN;
    const p = whoActs(s);
    const action = seats[p](s, p, now);
    if (!act(s, p, action, now)) throw new Error(`seat ${p} chose an action the rules refuse (${action.type} in ${s.phase})`);
    actions++;
    inTurn++;
    if (s.current !== current || s.winner >= 0) {
      inTurn = 0;
      turns++;
      current = s.current;
      opts.onTurn?.(s, turns);
    }
  }
  return { state: s, winner: s.winner, turns, capped: false, actions, stuck: false };
}
