// Chowka Bhara turn planner: the exact best way to play out a turn.
//
// A turn is a small one-player game with chance in it: throw while throws are
// owed, then spend the held values on moves in any order; a hit earns another
// throw. Throwing every owed throw first is never worse (there is no bust
// rule, and any plan that moves first can be replayed after seeing the extra
// throws), so the planner throws first and then searches every order of
// spending, remembering positions it has already scored. A hit that earns a
// throw is a chance node. Only end-of-turn positions are scored, by a leaf
// function supplied by the caller (the computers pass the value network plus
// their personality tilt); a turn left with only unusable values rolls back,
// scoring the start. Used by ai.ts to choose moves and by outlook.ts to play
// out held values.

import { apply, distinctMoves, recordSpend, recordThrow, stranded, throwOdds, boardOf, type Move, type State } from './rules';

/** Score of an end-of-turn position for the player whose turn is planned; higher is better. */
export type Leaf = (end: State) => number;
/** Extra value of a move itself (deal effects of its hits), in the leaf's unit, added along the way. */
export type MoveBonus = (before: State, after: State, hits: ReturnType<typeof apply>['hits']) => number;

// A position's identity as one number: two 32-bit FNV-style hashes of every
// pawn, partner and hit flag, joined into 53 bits. Within one turn's plan a
// collision is vanishingly unlikely, and it is far cheaper than a string key.
function boardKey(s: State): number {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (const p of s.players) {
    for (let i = 0; i < p.pawns.length; i++) {
      const x = (p.pawns[i] + 2) * 31 + (p.partner[i] + 2);
      h1 = Math.imul(h1 ^ x, 0x01000193);
      h2 = Math.imul(h2 ^ (x + 0x9e37), 0x85ebca6b);
    }
    h1 = Math.imul(h1 ^ (p.hasHit ? 7 : 3), 0x01000193);
    h2 = Math.imul(h2 ^ (p.hasHit ? 11 : 5), 0x85ebca6b);
  }
  return (h1 >>> 0) * 2097152 + ((h2 >>> 0) & 0x1fffff);
}
const bankKey = (held: readonly number[]) => { let k = 0; for (const v of held) k = k * 16 + v; return k; };

/** {@link planTurn}'s answer; `leaves` counts the distinct end-of-turn positions the leaf function scored. */
export interface PlanResult { value: number; move: Move | null; leaves: number }
/** A first move and the best expected value (in the leaf's unit, move bonuses included) of the turn after it. */
export interface PlanOption { move: Move; value: number }

/**
 * Every first move this turn can make, each with the best expected value of
 * the rest of the turn after it. `bank` and `owed` are the turn's state;
 * `start` is where the turn began. `maxThrows` caps nested bonus throws
 * (deeper chains are rare and scored as if the turn ended there). With a
 * throw owed there is no move to choose yet: the list is empty and `value`
 * is the expected value of throwing. With nothing usable the list is empty
 * and `value` scores the position as it stands. Moves are de-duplicated with
 * `distinctMoves`, and each end position is scored once per call.
 */
export function planOptions(s: State, player: number, bank: readonly number[], owed: number, start: State,
  leaf: Leaf, bonus: MoveBonus | null = null, maxThrows = 3): { options: PlanOption[]; value: number; leaves: number } {
  const board = boardOf(s);
  // Position hash -> held values -> best value.
  const memo = new Map<number, Map<number, number>>();
  const leafCache = new Map<number, number>();
  let leaves = 0;
  const score = (end: State) => {
    const key = boardKey(end);
    let v = leafCache.get(key);
    if (v === undefined) { v = leaf(end); leafCache.set(key, v); leaves++; }
    return v;
  };
  const solve = (state: State, held: number[], due: number, throwsLeft: number): number => {
    const turn = { bank: held, owed: due };
    if (stranded(state, player, turn)) return score(start);
    if (due > 0 && throwsLeft > 0) {
      let expected = 0;
      for (const [value, chance] of throwOdds(board)) {
        const t = { bank: [...held], owed: due };
        recordThrow(board, t, value);
        t.bank.sort((a, b) => a - b);
        expected += chance * solve(state, t.bank, t.owed, throwsLeft - 1);
      }
      return expected;
    }
    if (!held.length || due > 0) return score(state);
    const bk = boardKey(state);
    const hk = bankKey(held);
    let byBank = memo.get(bk);
    if (!byBank) memo.set(bk, byBank = new Map());
    const known = byBank.get(hk);
    if (known !== undefined) return known;
    let best = -Infinity;
    for (let i = 0; i < held.length; i++) {
      if (i && held[i] === held[i - 1]) continue;
      for (const move of distinctMoves(state, player, held[i])) {
        const v = after(state, held, i, move, throwsLeft);
        if (v > best) best = v;
      }
    }
    if (best === -Infinity) best = score(state);
    byBank.set(hk, best);
    return best;
  };
  // The value of spending held[i] on `move`, then playing on.
  function after(state: State, held: number[], i: number, move: Move, throwsLeft: number): number {
    const result = apply(state, move);
    const t = { bank: [...held], owed: 0 };
    recordSpend(t, held[i], result.hits.length > 0);
    return solve(result.state, t.bank, t.owed, throwsLeft) + (bonus ? bonus(state, result.state, result.hits) : 0);
  }
  const held = [...bank].sort((a, b) => a - b);
  if (owed > 0) return { options: [], value: solve(s, held, owed, maxThrows), leaves };
  const options: PlanOption[] = [];
  for (let i = 0; i < held.length; i++) {
    if (i && held[i] === held[i - 1]) continue;
    for (const move of distinctMoves(s, player, held[i])) options.push({ move, value: after(s, held, i, move, maxThrows) });
  }
  return { options, value: options.length ? Math.max(...options.map((o) => o.value)) : score(s), leaves };
}

/** The best move to play now (null when a throw is owed or nothing can move), and the turn's expected value; see {@link planOptions}. */
export function planTurn(s: State, player: number, bank: readonly number[], owed: number, start: State,
  leaf: Leaf, bonus: MoveBonus | null = null, maxThrows = 3): PlanResult {
  const { options, value, leaves } = planOptions(s, player, bank, owed, start, leaf, bonus, maxThrows);
  let move: Move | null = null;
  let best = -Infinity;
  for (const o of options) if (o.value > best) { best = o.value; move = o.move; }
  return { value, move, leaves };
}
