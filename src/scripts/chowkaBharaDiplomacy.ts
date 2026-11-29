// Chowka Bhara diplomacy: who wants which deal.
//
// chowkaBharaSocial.ts says which deals are possible. This file decides
// whether a player wants one, and which offer a computer makes. Every decision
// asks the same question: am I better off with this deal than without it?
//
// When a trained value model is available (chowkaBharaValue.ts), the answer is
// measured: the model's expected placing for the player with the deal in
// place, minus without it. Until then, rules of thumb stand in: a truce is worth
// it when the target is far enough ahead, a peace deal when the leader can
// really hurt you. Either way the numbers that tilt the answer live in a
// SocialPolicy, which self-play can tune, and personalities shift them a
// little, so cautious computers defect sooner and racers bother less.

import { boardOf, type BoardSize, type State } from './chowkaBhara';
import {
  acceptProposal,
  coalition,
  danger,
  proposalsFrom,
  styleBelief,
  threat,
  BEHAVIOUR_STYLES,
  type Proposal,
  type SocialState,
} from './chowkaBharaSocial';
import socialPolicy5 from '../data/chowka-bhara-social.json';
import socialPolicy7 from '../data/chowka-bhara-social-7x7.json';

export interface SocialPolicy {
  version: 1;
  offerThreat: number; // a computer looks for a truce once the leader's threat reaches this
  leadBase: number; // rule of thumb: how far ahead a leader must be before a balanced player joins a truce
  peaceDanger: number; // rule of thumb: expected setback from the leader that makes a balanced member defect
  runaway: number; // a leader this far ahead is never trusted with a peace deal
  dealMargin: number; // value model: the gain in expected placing a deal must bring
  trustMin: number; // nobody deals with someone they trust less than this
  allyWeight: number; // share of each ally's position a computer counts as its own
  targetWeight: number; // share of the truce target's position a computer counts against itself
  targetHit: number; // bonus for hitting a truce's target
  betrayCost: number; // cost, scaled by trust, of breaking a promise not to hit
  vengeance: number; // bonus per point of grudge for hitting someone who hurt you
}

export const DEFAULT_SOCIAL: SocialPolicy = {
  version: 1, offerThreat: 55, leadBase: 10, peaceDanger: 6, runaway: 40, dealMargin: 0.01, trustMin: 0.36,
  allyWeight: 0.08, targetWeight: 0.12, targetHit: 8, betrayCost: 55, vengeance: 3,
};
// Self-play tunes these; the rest stay as set.
export const TUNED_SOCIAL_KEYS = ['offerThreat', 'leadBase', 'peaceDanger', 'runaway', 'dealMargin', 'allyWeight', 'targetWeight', 'targetHit', 'betrayCost', 'vengeance'] as const;
export const SOCIAL_FILES: Record<BoardSize, string> = { 5: 'src/data/chowka-bhara-social.json', 7: 'src/data/chowka-bhara-social-7x7.json' };

export const validSocialPolicy = (p: unknown): p is SocialPolicy => {
  const policy = p as Partial<SocialPolicy>;
  return policy?.version === 1 && (Object.keys(DEFAULT_SOCIAL) as (keyof SocialPolicy)[]).every((k) => Number.isFinite(policy[k]));
};
const loaded = (p: unknown): SocialPolicy => validSocialPolicy(p) ? p : DEFAULT_SOCIAL;
export const SOCIAL_POLICIES: Record<BoardSize, SocialPolicy> = { 5: loaded(socialPolicy5), 7: loaded(socialPolicy7) };
export const socialPolicyFor = (s: State): SocialPolicy => SOCIAL_POLICIES[boardOf(s).size] ?? DEFAULT_SOCIAL;

/**
 * Expected placing for `player` from this position, from 1 (certain first)
 * down to 0 (certain last). Supplied by a trained value model.
 */
export type Judge = (s: State, social: SocialState, player: number) => number;

// Personality tilts: cautious players take deals more readily, racers and
// aggressive players less.
const STYLE_TILT: Record<string, number> = { balanced: 0, cautious: -1, builder: 0, aggressive: 1, racer: 1 };

function rulesOfThumb(social: SocialState, s: State, p: Proposal, style: string, policy: SocialPolicy): boolean {
  if (p.kind === 'truce') {
    const group = coalition(social, p.from, p.to);
    const lead = threat(s, p.target!) - Math.max(...group.map((i) => threat(s, i)));
    // A bigger group asks less of each member.
    return lead >= policy.leadBase + STYLE_TILT[style] * 4 - (group.length - 2) * 2;
  }
  const runaway = threat(s, p.from) - threat(s, p.to) > policy.runaway;
  return !runaway && danger(s, p.from, p.to) >= policy.peaceDanger + STYLE_TILT[style] * 3;
}

/** How much `player` gains in expected placing if this deal is made. */
export function dealGain(social: SocialState, s: State, p: Proposal, player: number, judge: Judge): number {
  const after = structuredClone(social);
  acceptProposal(after, p);
  return judge(s, after, player) - judge(s, social, player);
}

/** Does `p.to` say yes? */
export function wantsDeal(social: SocialState, s: State, p: Proposal, style: string,
  policy: SocialPolicy = socialPolicyFor(s), judge: Judge | null = null): boolean {
  if (social.trust[p.to][p.from] < policy.trustMin || social.cooldown[p.to][p.from] > social.turn) return false;
  if (!judge) return rulesOfThumb(social, s, p, style, policy);
  return dealGain(social, s, p, p.to, judge) > policy.dealMargin * (1 + STYLE_TILT[style] * 0.5);
}

/** The proposer's estimate that `p.to` says yes, from what it has seen of their style. */
export function acceptChance(social: SocialState, s: State, p: Proposal,
  policy: SocialPolicy = socialPolicyFor(s), judge: Judge | null = null): number {
  return styleBelief(social, p.from, p.to).reduce((chance, probability, i) =>
    chance + (wantsDeal(social, s, p, BEHAVIOUR_STYLES[i], policy, judge) ? probability : 0), 0);
}

/**
 * The offer a computer makes this turn, if any: among every deal it may
 * propose, the one it gains most from times the chance the other side agrees.
 */
export function chooseProposal(social: SocialState, s: State, from: number, active: number[], style: string,
  policy: SocialPolicy = socialPolicyFor(s), judge: Judge | null = null): Proposal | null {
  let best: Proposal | null = null;
  let bestScore = 0;
  for (const p of proposalsFrom(social, s, from, active)) {
    let gain: number;
    if (judge) {
      gain = dealGain(social, s, p, from, judge) - policy.dealMargin * (1 + STYLE_TILT[style] * 0.5);
    } else {
      // Rules of thumb: a truce once the target is dangerous, peace whenever it splits a truce against you.
      gain = p.kind === 'truce' ? (threat(s, p.target!) >= policy.offerThreat ? 1 : 0) : 1;
    }
    if (gain <= 0) continue;
    const chance = acceptChance(social, s, p, policy, judge);
    const score = gain * chance + social.trust[from][p.to] * 1e-3;
    if (chance >= 0.25 && score > bestScore) { best = p; bestScore = score; }
  }
  return best;
}
