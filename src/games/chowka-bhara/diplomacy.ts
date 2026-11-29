// Chowka Bhara diplomacy: who wants which deal.
//
// social.ts says which deals are possible. This file decides whether a
// player wants one, and which offer a computer makes. Every decision asks the
// same question of the trained network (net.ts): is my
// expected placing higher with this deal than without it? The network sees
// the deals and grudges between players among its inputs, so it has learned
// from self-play what a truce or a peace deal is worth in a given position.
//
// A handful of numbers remain: the margin a deal must clear, how little trust
// rules out a deal, and how a computer weighs the deal side of a hit when it
// moves (socialGain in ai.ts). Personalities shift the margin a little, so
// cautious computers take deals more readily and racers bother less.

import type { State } from './rules';
import { acceptProposal, proposalsFrom, styleBelief, BEHAVIOUR_STYLES, type Proposal, type SocialState } from './social';
import { netFor, netValue } from './net';

/** The hand-set numbers of deal-making; every value is in expected placing (0 last .. 1 first) unless noted. */
export const SOCIAL = {
  /** The gain a deal must bring before a balanced player accepts or offers it; personalities shift it. */
  dealMargin: 0.002,
  /** Nobody deals with someone they trust less than this (trust runs from 0 to 1). */
  trustMin: 0.36,
  /** Bonus for hitting a truce's target, plus a little more the further ahead the target is (its `threat`). */
  targetHit: 0.02,
  /** Cost of breaking a promise not to hit, multiplied by the victim's trust in the hitter. */
  betrayCost: 0.14,
  /** Bonus per point of the hitter's grudge against the victim (grudges run from 0 to 3). */
  vengeance: 0.0075,
} as const;

/** Expected placing for `player` from this position, 1 first to 0 last, judged as if it were their turn. */
export type Judge = (s: State, social: SocialState, player: number) => number;
/** The shipped network for the board as a {@link Judge}. */
export const netJudge: Judge = (s, social, player) => netValue(netFor(s), s, social, player, player);

// Personality tilts: cautious players take deals more readily, racers and
// aggressive players less.
const STYLE_TILT: Record<string, number> = { balanced: 0, cautious: -1, builder: 0, aggressive: 1, racer: 1 };
const margin = (style: string) => SOCIAL.dealMargin * (1 + STYLE_TILT[style] * 0.5);

/** How much `player` gains in expected placing if this deal is made; works on a copy, so `social` is not changed. */
export function dealGain(social: SocialState, s: State, p: Proposal, player: number, judge: Judge = netJudge): number {
  const after = structuredClone(social);
  acceptProposal(after, p);
  return judge(s, after, player) - judge(s, social, player);
}

const open = (social: SocialState, p: Proposal) =>
  social.trust[p.to][p.from] >= SOCIAL.trustMin && social.cooldown[p.to][p.from] <= social.turn;

/**
 * Whether `p.to` accepts: it trusts the proposer enough, is not cooling off from them, and gains
 * more than its personality's margin.
 */
export function wantsDeal(social: SocialState, s: State, p: Proposal, style: string, judge: Judge = netJudge): boolean {
  return open(social, p) && dealGain(social, s, p, p.to, judge) > margin(style);
}

/**
 * The proposer's estimate that `p.to` says yes: the weight of its belief about their style on the
 * styles whose margin this deal's gain clears. 0 when trust or a cooldown rules the deal out.
 */
export function acceptChance(social: SocialState, s: State, p: Proposal, judge: Judge = netJudge): number {
  if (!open(social, p)) return 0;
  const gain = dealGain(social, s, p, p.to, judge);
  return styleBelief(social, p.from, p.to).reduce((chance, probability, i) =>
    chance + (gain > margin(BEHAVIOUR_STYLES[i]) ? probability : 0), 0);
}

/**
 * The offer a computer makes this turn, if any: among every deal it may
 * propose, the one it gains most from times the chance the other side agrees.
 * Offers with less than a one-in-four chance of acceptance are not made.
 * @param active - players still racing, who may make or receive offers.
 */
export function chooseProposal(social: SocialState, s: State, from: number, active: number[], style: string,
  judge: Judge = netJudge): Proposal | null {
  let best: Proposal | null = null;
  let bestScore = 0;
  for (const p of proposalsFrom(social, s, from, active)) {
    const gain = dealGain(social, s, p, from, judge) - margin(style);
    if (gain <= 0) continue;
    const chance = acceptChance(social, s, p, judge);
    const score = gain * chance + social.trust[from][p.to] * 1e-3;
    if (chance >= 0.25 && score > bestScore) { best = p; bestScore = score; }
  }
  return best;
}
