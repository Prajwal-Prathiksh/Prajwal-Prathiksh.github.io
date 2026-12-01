// The whole tree of one turn, as the game's turn planner (plan.ts) searches it, kept instead of
// folded into one number: every way to spend the values in hand, the chance nodes after hits, and
// the end-of-turn positions with their values. The planner itself keeps only the best value of
// each branch (and remembers positions it has seen); this module walks the same tree without that
// memory so the companion can show it. Used by figures.ts for the PDF and by the live planner.

import { apply, boardOf, distinctMoves, recordSpend, recordThrow, stranded, throwOdds, type Move, type State } from '../../../games/chowka-bhara/rules';
import type { Leaf, MoveBonus } from '../../../games/chowka-bhara/plan';

/** A point of the turn: the turn is over, a throw is due, or a move must be chosen. */
export type TurnNode =
  | {
    kind: 'end';
    value: number;
    /** The position the judge scored: the turn's start when the turn rolls back. */
    state: State;
    /** Values were held but none could be used, so the whole turn is undone. */
    rollback: boolean;
  }
  | { kind: 'chance'; value: number; branches: ThrowBranch[] }
  | { kind: 'choice'; value: number; moves: MoveBranch[] };

/** One outcome of a chance node: the throw, its probability and what follows it. */
export interface ThrowBranch { throw: number; chance: number; node: TurnNode }

/** One move from a choice node; `value` is the node below plus the move's own `bonus`. */
export interface MoveBranch { move: Move; hits: number; bonus: number; value: number; node: TurnNode }

/**
 * The tree of the rest of the turn, mirroring `planOptions` in plan.ts: `bank` and `owed` are the
 * turn's state, `start` is where it began. `maxThrows` bonus throws are expanded as chance nodes;
 * a throw owed beyond that ends the plan where it stands, as in the planner. The root's value is
 * the planner's value for the same arguments, and with nothing owed its moves are the planner's
 * options. Exponential in the number of values held; fine for the two or three a turn holds.
 */
export function expandTurn(s: State, player: number, bank: readonly number[], owed: number, start: State,
  leaf: Leaf, bonus: MoveBonus | null = null, maxThrows = 1): TurnNode {
  const board = boardOf(s);
  const end = (state: State, rollback = false): TurnNode => ({ kind: 'end', value: leaf(state), state, rollback });
  const solve = (state: State, held: number[], due: number, throwsLeft: number): TurnNode => {
    if (stranded(state, player, { bank: held, owed: due })) return end(start, true);
    if (due > 0 && throwsLeft > 0) {
      const branches = throwOdds(board).map(([value, chance]): ThrowBranch => {
        const t = { bank: [...held], owed: due };
        recordThrow(board, t, value);
        t.bank.sort((a, b) => a - b);
        return { throw: value, chance, node: solve(state, t.bank, t.owed, throwsLeft - 1) };
      });
      return { kind: 'chance', value: branches.reduce((sum, b) => sum + b.chance * b.node.value, 0), branches };
    }
    if (!held.length || due > 0) return end(state);
    const moves = choices(state, held, throwsLeft);
    if (!moves.length) return end(state);
    return { kind: 'choice', value: Math.max(...moves.map((m) => m.value)), moves };
  };
  const choices = (state: State, held: number[], throwsLeft: number): MoveBranch[] => {
    const out: MoveBranch[] = [];
    for (let i = 0; i < held.length; i++) {
      if (i && held[i] === held[i - 1]) continue;
      for (const move of distinctMoves(state, player, held[i])) {
        const result = apply(state, move);
        const t = { bank: [...held], owed: 0 };
        recordSpend(t, held[i], result.hits.length > 0);
        const node = solve(result.state, t.bank, t.owed, throwsLeft);
        const extra = bonus ? bonus(state, result.state, result.hits) : 0;
        out.push({ move, hits: result.hits.length, bonus: extra, value: node.value + extra, node });
      }
    }
    return out;
  };
  const held = [...bank].sort((a, b) => a - b);
  if (owed > 0) return solve(s, held, owed, maxThrows);
  const moves = choices(s, held, maxThrows);
  return moves.length ? { kind: 'choice', value: Math.max(...moves.map((m) => m.value)), moves } : end(s);
}

/** How many ends of turn the tree reaches, counting each path separately (the planner judges each distinct position once). */
export function countEnds(node: TurnNode): number {
  if (node.kind === 'end') return 1;
  if (node.kind === 'chance') return node.branches.reduce((n, b) => n + countEnds(b.node), 0);
  return node.moves.reduce((n, m) => n + countEnds(m.node), 0);
}

/** The best line below a node: the moves the planner would play, until the turn ends or a throw is due. */
export function bestLine(node: TurnNode): MoveBranch[] {
  if (node.kind !== 'choice') return [];
  const best = node.moves.reduce((a, b) => (b.value > a.value ? b : a));
  return [best, ...bestLine(best.node)];
}
