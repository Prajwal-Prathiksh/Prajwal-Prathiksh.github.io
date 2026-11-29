// Chowka Bhara diplomacy: who wants which deal.
//
// chowkaBharaSocial.ts says which deals are possible. This file decides
// whether a player wants one, and which offer a computer makes. Every decision
// asks the same question of the trained network (chowkaBharaNet.ts): is my
// expected placing higher with this deal than without it? The network sees
// the deals and grudges between players among its inputs, so it has learned
// from self-play what a truce or a peace deal is worth in a given position.
//
// A handful of numbers remain: the margin a deal must clear, how little trust
// rules out a deal, and how a computer weighs the deal side of a hit when it
// moves (chowkaBharaAI.ts). Personalities shift the margin a little, so
// cautious computers take deals more readily and racers bother less.

import type { State } from './chowkaBhara';
import { acceptProposal, proposalsFrom, styleBelief, BEHAVIOUR_STYLES, type Proposal, type SocialState } from './chowkaBharaSocial';
import { netFor, netValue } from './chowkaBharaNet';

export const SOCIAL = {
  dealMargin: 0.002, // the gain in expected placing (0 last .. 1 first) a deal must bring
  trustMin: 0.36, // nobody deals with someone they trust less than this
  targetHit: 0.02, // bonus, in expected placing, for hitting a truce's target
  betrayCost: 0.14, // cost, scaled by trust, of breaking a promise not to hit
  vengeance: 0.0075, // bonus per point of grudge for hitting someone who hurt you
} as const;

/** Expected placing for `player` from this position, 1 first to 0 last, judged as if it were their turn. */
export type Judge = (s: State, social: SocialState, player: number) => number;
export const netJudge: Judge = (s, social, player) => netValue(netFor(s), s, social, player, player);

// Personality tilts: cautious players take deals more readily, racers and
// aggressive players less.
const STYLE_TILT: Record<string, number> = { balanced: 0, cautious: -1, builder: 0, aggressive: 1, racer: 1 };
const margin = (style: string) => SOCIAL.dealMargin * (1 + STYLE_TILT[style] * 0.5);

/** How much `player` gains in expected placing if this deal is made. */
export function dealGain(social: SocialState, s: State, p: Proposal, player: number, judge: Judge = netJudge): number {
  const after = structuredClone(social);
  acceptProposal(after, p);
  return judge(s, after, player) - judge(s, social, player);
}

const open = (social: SocialState, p: Proposal) =>
  social.trust[p.to][p.from] >= SOCIAL.trustMin && social.cooldown[p.to][p.from] <= social.turn;

/** Does `p.to` say yes? */
export function wantsDeal(social: SocialState, s: State, p: Proposal, style: string, judge: Judge = netJudge): boolean {
  return open(social, p) && dealGain(social, s, p, p.to, judge) > margin(style);
}

/** The proposer's estimate that `p.to` says yes, from what it has seen of their style. */
export function acceptChance(social: SocialState, s: State, p: Proposal, judge: Judge = netJudge): number {
  if (!open(social, p)) return 0;
  const gain = dealGain(social, s, p, p.to, judge);
  return styleBelief(social, p.from, p.to).reduce((chance, probability, i) =>
    chance + (gain > margin(BEHAVIOUR_STYLES[i]) ? probability : 0), 0);
}

/**
 * The offer a computer makes this turn, if any: among every deal it may
 * propose, the one it gains most from times the chance the other side agrees.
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
