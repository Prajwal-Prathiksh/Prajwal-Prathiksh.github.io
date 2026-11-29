// Shared turn transitions and a headless match runner. The page uses the turn
// transitions; the training and comparison tools, the smoke test and the debug
// endgame jump play whole games with playMatch, under the same rules and deal
// decisions as the page.

import {
  apply,
  boardOf,
  distinctMoves,
  finished,
  frozen,
  newGame,
  newTurn,
  recordSpend,
  recordThrow,
  stranded,
  turnOver,
  type Action,
  type Board,
  type BoardSize,
  type EntryMode,
  type Hit,
  type Seat,
  type State,
  type Turn,
} from './rules';
import {
  acceptProposal,
  advanceSocial,
  declineProposal,
  newSocial,
  recordHit,
  relayAllowed,
  threat,
  type SocialState,
} from './social';
import { chooseProposal, netJudge, wantsDeal, type Judge } from './diplomacy';
import { observeAction } from './opponent';

/** An independent copy of a turn, safe to pass to the mutating `recordThrow` and `recordSpend`. */
export const copyTurn = (turn: Turn): Turn => ({ bank: [...turn.bank], owed: turn.owed });

/**
 * Where a turn stands after its latest action. A stranded bank (values held, none usable) voids
 * the entire turn, including moves already made, even with throws still owed: `state` is then
 * `turnStart` and `over` is true. Resolve this before checking whether the player has finished
 * or the turn is over.
 */
export function resolveTurn(state: State, player: number, turn: Turn, turnStart: State) {
  const rolledBack = stranded(state, player, turn);
  const board = rolledBack ? turnStart : state;
  return { state: board, rolledBack, over: rolledBack || turnOver(board, player, turn) };
}

/** Every distinct move for each held value, plus a throw when one is owed. */
export function possibleActions(state: State, player: number, turn: Turn): Action[] {
  const moves: Action[] = [...new Set(turn.bank)].flatMap((value) =>
    distinctMoves(state, player, value).map((move) => ({ kind: 'move' as const, move })),
  );
  if (turn.owed > 0) moves.push({ kind: 'throw' });
  return moves;
}

/** Plays a move and spends its value: returns the new state, a new turn (the input `turn` is not changed) and the hits. */
export function applyKnownAction(
  state: State,
  turn: Turn,
  action: Exclude<Action, { kind: 'throw' }>,
): { state: State; turn: Turn; hits: Hit[] } {
  const nextTurn = copyTurn(turn);
  const result = apply(state, action.move);
  recordSpend(nextTurn, action.move.value, result.hits.length > 0);
  return { state: result.state, turn: nextTurn, hits: result.hits };
}

/** A reproducible random source in [0, 1) (Mulberry32): small, fast, and good enough for seeded games and tournaments. */
export function seededRandom(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) | 0;
    let n = Math.imul(value ^ (value >>> 15), 1 | value);
    n ^= n + Math.imul(n ^ (n >>> 7), 61 | n);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

/** A throw drawn with the cowries' odds from one random number; the same number always gives the same throw. */
export function randomThrow(board: Board, random: () => number): number {
  let roll = Math.floor(random() * 2 ** board.cowries);
  for (const { value, ways } of board.throws) {
    if (roll < ways) return value;
    roll -= ways;
  }
  return board.throws[board.throws.length - 1].value;
}

/** What a policy sees when asked for its next action. The objects are live: read them, do not change them. */
export interface MatchContext {
  state: State;
  player: number;
  turn: Turn;
  turnStart: State;
  /** The next active player in turn order, who moves after this turn. */
  nextPlayer: number;
  social: SocialState;
  /** The match's seeded random source; use it to keep games reproducible. */
  random: () => number;
}

/** Chooses one action (a throw or a move); null gives up the rest of the turn. */
export type MatchPolicy = (context: MatchContext) => Action | null;

export interface MatchResult {
  /** Every player, best first: the finishers in order, then the rest by `threat`. */
  places: number[];
  /** The final position. */
  state: State;
  /** Player turns played. */
  turns: number;
  /** Policy decisions taken. */
  actions: number;
  /** True when the game stopped before all but one player finished (frozen board or a turn or action cap). */
  draw: boolean;
}

export interface MatchOptions {
  /** One per player, in turn order: two to four. */
  policies: MatchPolicy[];
  /** Per player: the personality behind its deal decisions (default `'balanced'`). Moves come from the policy. */
  styles?: string[];
  /** Per player (default: seats 0 and 2 for two players, otherwise 0, 1, 2 and 3 in order). */
  seats?: Seat[];
  /** Default `'home'`. */
  entry?: EntryMode;
  /** Default 5. */
  size?: BoardSize;
  /** Seeds the throws and `MatchContext.random` (default 1). */
  seed?: number;
  /** Player turns before the game is called a draw (default 1200); actions are capped at 40 times this. */
  maxTurns?: number;
  /** Called at the start of each turn, after the social clock moves and before any offer. */
  onTurn?: (state: State, player: number, social: SocialState) => void;
  /** Called before each policy decision. */
  onDecision?: (context: MatchContext) => void;
  /** Update the players' beliefs about one another's styles after every move (default true). */
  observeBehaviour?: boolean;
  /** Per seat: the judge behind that player's deals (default: the shipped network). */
  judges?: Judge[];
}

const defaultSeats: Record<number, Seat[]> = { 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 3] };

/**
 * Plays a whole game headlessly with the same turn rules and deal decisions as the page: at the
 * start of each turn (with three or more players) the mover may make one offer, judged by the
 * players' judges and styles. Throws come from the seeded random source, so a game repeats
 * exactly when its policies are deterministic or use `MatchContext.random`.
 * @throws when there are not two to four policies.
 */
export function playMatch(options: MatchOptions): MatchResult {
  const players = options.policies.length;
  if (players < 2 || players > 4) throw new Error('A match needs two to four policies.');
  const styles = options.styles ?? Array(players).fill('balanced');
  const random = seededRandom(options.seed ?? 1);
  let state = newGame(options.seats ?? defaultSeats[players], options.entry ?? 'home', options.size ?? 5);
  const social = newSocial(players);
  const places: number[] = [];
  let current = 0;
  let turns = 0;
  let actions = 0;
  const maxTurns = options.maxTurns ?? 1200;

  while (turns < maxTurns && places.length < players - 1 && !frozen(state)) {
    const active = Array.from({ length: players }, (_, i) => i).filter((i) => !places.includes(i));
    advanceSocial(social, state, active);
    const turnStart = state;
    let turn = newTurn();
    turns++;
    options.onTurn?.(state, current, social);

    // Each turn a player may make one offer: start or join a truce, invite
    // someone into theirs, or, as a truce's target, offer one member peace.
    if (players >= 3) {
      const judge = (i: number) => options.judges?.[i] ?? netJudge;
      const offer = chooseProposal(social, state, current, active, styles[current], judge(current));
      if (offer) {
        if (wantsDeal(social, state, offer, styles[offer.to], judge(offer.to))) {
          acceptProposal(social, offer);
        } else declineProposal(social, offer);
      }
    }
    const turnStartSocial = structuredClone(social);

    while (true) {
      const resolution = resolveTurn(state, current, turn, turnStart);
      state = resolution.state;
      if (resolution.rolledBack) Object.assign(social, turnStartSocial);
      if (resolution.over) break;
      const nextPlayer = active[(active.indexOf(current) + 1) % active.length];
      const context: MatchContext = { state, player: current, turn, turnStart, nextPlayer, social, random };
      options.onDecision?.(context);
      const action = options.policies[current](context);
      if (!action) break;
      if (options.observeBehaviour !== false) observeAction(social, state, current, turn, action);
      actions++;
      if (action.kind === 'throw') {
        recordThrow(boardOf(state), turn, action.value ?? randomThrow(boardOf(state), random));
      } else {
        const result = applyKnownAction(state, turn, action);
        state = result.state;
        turn = result.turn;
        for (const victim of new Set(result.hits.map((hit) => hit.player))) {
          recordHit(social, current, victim, relayAllowed(state, social, current, victim));
        }
      }
      if (actions > maxTurns * 40) break;
    }

    if (finished(state, current)) places.push(current);
    if (places.length >= players - 1) break;
    do current = (current + 1) % players;
    while (places.includes(current));
  }

  const rest = Array.from({ length: players }, (_, i) => i)
    .filter((i) => !places.includes(i))
    .sort((a, b) => threat(state, b) - threat(state, a));
  return { places: [...places, ...rest], state, turns, actions, draw: places.length < players - 1 };
}
