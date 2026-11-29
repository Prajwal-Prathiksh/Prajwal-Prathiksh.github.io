// Shared turn transitions and a deterministic headless match runner. The UI,
// AI search, tests, and self-play tooling all use these same rule operations.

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
} from './chowkaBhara';
import {
  acceptProposal,
  advanceSocial,
  declineProposal,
  newSocial,
  recordHit,
  relayAllowed,
  threat,
  type SocialState,
} from './chowkaBharaSocial';
import { chooseProposal, wantsDeal, type Judge, type SocialPolicy } from './chowkaBharaDiplomacy';
import { observeAction } from './chowkaBharaOpponent';

export const copyTurn = (turn: Turn): Turn => ({ bank: [...turn.bank], owed: turn.owed });

// A stranded bank voids the entire turn, including moves already made. Resolve
// this before checking whether the player has finished or the turn is over.
export function resolveTurn(state: State, player: number, turn: Turn, turnStart: State) {
  const rolledBack = stranded(state, player, turn);
  const board = rolledBack ? turnStart : state;
  return { state: board, rolledBack, over: rolledBack || turnOver(board, player, turn) };
}

export function possibleActions(state: State, player: number, turn: Turn): Action[] {
  const moves: Action[] = [...new Set(turn.bank)].flatMap((value) =>
    distinctMoves(state, player, value).map((move) => ({ kind: 'move' as const, move })),
  );
  if (turn.owed > 0) moves.push({ kind: 'throw' });
  return moves;
}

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

// Mulberry32 is small, reproducible, and sufficient for paired AI tournaments.
export function seededRandom(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) | 0;
    let n = Math.imul(value ^ (value >>> 15), 1 | value);
    n ^= n + Math.imul(n ^ (n >>> 7), 61 | n);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

// Walks the board's throws in order, so a given random number always gives
// the same throw.
export function randomThrow(board: Board, random: () => number): number {
  let roll = Math.floor(random() * 2 ** board.cowries);
  for (const { value, ways } of board.throws) {
    if (roll < ways) return value;
    roll -= ways;
  }
  return board.throws[board.throws.length - 1].value;
}

export interface MatchContext {
  state: State;
  player: number;
  turn: Turn;
  turnStart: State;
  nextPlayer: number;
  social: SocialState;
  random: () => number;
}

export type MatchPolicy = (context: MatchContext) => Action | null;

export interface MatchResult {
  places: number[];
  state: State;
  turns: number;
  actions: number;
  draw: boolean;
}

export interface MatchOptions {
  policies: MatchPolicy[];
  styles?: string[];
  seats?: Seat[];
  entry?: EntryMode;
  size?: BoardSize;
  seed?: number;
  maxTurns?: number;
  onTurn?: (state: State, player: number, social: SocialState) => void;
  onDecision?: (context: MatchContext) => void;
  observeBehaviour?: boolean;
  /** Per seat: the social policy and value judge behind that player's deals. */
  socialPolicies?: (SocialPolicy | undefined)[];
  judges?: (Judge | null)[];
}

const defaultSeats: Record<number, Seat[]> = { 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 3] };

// Plays the same core turn rules as the browser without animation. Social
// offers use the browser AI's current deterministic thresholds.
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
      const offer = chooseProposal(social, state, current, active, styles[current],
        options.socialPolicies?.[current], options.judges?.[current] ?? null);
      if (offer) {
        if (wantsDeal(social, state, offer, styles[offer.to], options.socialPolicies?.[offer.to], options.judges?.[offer.to] ?? null)) {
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
