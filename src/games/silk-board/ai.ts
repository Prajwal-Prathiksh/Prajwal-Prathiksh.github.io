// Silk Board's computer players, as the page, the arena and training create them.
//
// - Easy, Medium and Hard share one decision layer (decide.ts): every choice tries the candidate
//   actions with the real rules and keeps the one a judge rates best. Medium judges with the
//   hand-made evaluator (evaluate.ts); Easy adds noise to it and offers no trades; Hard judges
//   with the trained network (net.ts) when one ships, and like Medium until then.
// - `randomAction` picks a plausible legal action at random: the smoke test's player, which
//   reaches odd corners of the rules that good players avoid. Allocation-light, because the
//   smoke test calls it for every action of thousands of games.

import { BUILD, N_SPACES, PRICE } from './board';
import { decide, newMemory, type Judge } from './decide';
import { MEDIUM, evaluate, type EvalParams } from './evaluate';
import { MS_PER_TURN, type Policy } from './match';
import { netJudge, type NetModel } from './net';
import { act, canBuild, canMortgage, canSell, cloneState, type Action, type State } from './rules';

/** The computer levels offered at setup. */
export type Level = 'easy' | 'medium' | 'hard';

/**
 * Rounds a game has left: for a game of so many rounds, the rounds not yet played less the share
 * of this round already played; for a timed game, the time left at clock `now` at the headless
 * pace; Infinity for a last-player-standing game.
 */
export function roundsLeft(s: State, now: number): number {
  if (s.rules.end.kind === 'rounds') {
    let alive = 0;
    let played = 0;
    for (let p = 0; p < s.out.length; p++) if (!s.out[p]) { alive++; if (p < s.current) played++; }
    return Math.max(0, s.rules.end.rounds - s.round - played / Math.max(1, alive));
  }
  if (!s.endsAt) return Infinity;
  let alive = 0;
  for (let p = 0; p < s.out.length; p++) if (!s.out[p]) alive++;
  return Math.max(0, s.endsAt - now) / (MS_PER_TURN * Math.max(1, alive));
}

/** A judge from the hand-made evaluator with weights `w`, reading the clock from `clock()`. */
export function evaluatorJudge(w: EvalParams, clock: () => number): Judge {
  const look = { roundsLeft: Infinity };
  return (s, out) => { look.roundsLeft = roundsLeft(s, clock()); return evaluate(s, look, w, out); };
}

/** Options for `makeComputers`. */
export interface ComputerOptions {
  random?: () => number;
  /** The network Hard judges with; without one, Hard plays like Medium. */
  model?: NetModel | null;
  /** The evaluator weights Easy and Medium (and Hard without a network) judge with. */
  params?: EvalParams;
  /** Value noise on every judgement (Easy's, or exploration in training); defaults by level. */
  noise?: number;
  /** Hard only: false rates every option with the network instead of shortlisting with Medium's evaluator (for comparisons). */
  screen?: boolean;
  /** Hard only: options the shortlist keeps for the network (default 5). */
  shortlist?: number;
  /**
   * Hard only: true searches offers with the shortlisting evaluator and confirms them with the
   * network. Off by default: most of the network's edge over Medium is in which trades it offers,
   * and an offer search run by Medium's evaluator finds Medium's trades.
   */
  screenOffers?: boolean;
}

/**
 * The computer players for one game of `players` seats at `level`. The returned policy keeps the
 * game's memory (offers made), so make one per game and use it for every computer seat.
 */
export function makeComputers(level: Level, players: number, opts: ComputerOptions = {}): Policy {
  let now = 0;
  const judge: Judge = level === 'hard' && opts.model
    ? netJudge(opts.model, (s) => roundsLeft(s, now))
    : evaluatorJudge(opts.params ?? MEDIUM, () => now);
  const hard = level === 'hard' && !!opts.model;
  const o = {
    judge, now: 0, memory: newMemory(players), margin: 0.002, tradeMargin: 0.01,
    offers: level !== 'easy', noise: opts.noise ?? (level === 'easy' ? 0.04 : 0), random: opts.random ?? Math.random,
    screen: hard && opts.screen !== false ? evaluatorJudge(opts.params ?? MEDIUM, () => now) : null,
    shortlist: opts.shortlist ?? 5, screenOffers: opts.screenOffers ?? false,
  };
  return (s, p, clock) => { now = clock; o.now = clock; return decide(s, p, o); };
}

// Shared action objects for the common cases: `act` only reads them.
const ROLL: Action = { type: 'roll' };
const END: Action = { type: 'end-turn' };
const BUY: Action = { type: 'buy' };
const DECLINE: Action = { type: 'decline' };
const PASS_BID: Action = { type: 'pass-bid' };
const ACCEPT: Action = { type: 'accept' };
const REJECT: Action = { type: 'reject' };
const USE_PASS: Action = { type: 'use-pass' };
const PAY_FINE: Action = { type: 'pay-fine' };
const PAY_DEBT: Action = { type: 'pay-debt' };
const BANKRUPT: Action = { type: 'bankrupt' };

/** A random plausible action for `player`, who must act now (see `whoActs`); always one `act` accepts. */
export function randomAction(s: State, player: number, random: () => number = Math.random): Action {
  const cash = s.cash[player];
  if (s.trade && s.trade.to === player) {
    const t = s.trade, r = random();
    if (r < 0.3) return ACCEPT;
    // Now and then a counter: the same terms turned round, with some cash asked for on top.
    if (r < 0.45) {
      const counter: Action = { type: 'counter', give: t.take, take: { ...t.give, cash: t.give.cash + 10 * Math.floor(random() * 5) } };
      if (act(cloneState(s), player, counter, 0)) return counter;
    }
    return REJECT;
  }
  switch (s.phase) {
    case 'auction': {
      const next = Math.max(s.auctionMin, s.auctionBid + 10 * (1 + Math.floor(random() * 5)));
      // A property is worth up to a little over its price; one of the bank's last buildings up to twice its price.
      const worth = s.auctionLot ? BUILD[s.auctionSpace] * 2 : PRICE[s.auctionSpace] * 1.2;
      return next <= Math.min(cash - 50, worth) && random() < 0.6 ? { type: 'bid', amount: next } : PASS_BID;
    }
    case 'debt': {
      if (cash >= s.debt) return PAY_DEBT;
      for (let i = 0; i < N_SPACES; i++) if (canSell(s, player, i)) return { type: 'sell', space: i };
      for (let i = 0; i < N_SPACES; i++) if (canMortgage(s, player, i)) return { type: 'mortgage', space: i };
      return BANKRUPT;
    }
    case 'buy': return cash - PRICE[s.pos[player]] > 100 && random() < 0.85 ? BUY : DECLINE;
    case 'roll':
      if (s.jail[player] >= 0 && s.passes[player]) return USE_PASS;
      if (s.jail[player] >= 0 && cash > 400 && random() < 0.5) return PAY_FINE;
      return ROLL;
    default:
      // 'act': now and then build where allowed, then end the turn.
      if (cash > 300 && random() < 0.5) for (let i = 0; i < N_SPACES; i++) if (canBuild(s, player, i)) return { type: 'build', space: i };
      return END;
  }
}
