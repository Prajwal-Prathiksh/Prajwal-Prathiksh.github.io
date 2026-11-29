// Chowka Bhara diplomacy: the deals players can make and what they remember.
//
// Every agreement is a Deal: a set of members who promise not to hit one
// another until a given turn, sometimes against a common target. What kinds
// exist, who may propose them and what accepting does live in one table,
// DEAL_RULES, so a new kind of agreement is a new entry there and nothing
// else in the rules needs a special case.
//
//   truce  Two or more players against the leader. A member can invite an
//          outsider in and an outsider can ask to join, so with four players
//          it can be three against one. A player is in at most one truce.
//   peace  The target of a truce talks one member out of it: the member
//          leaves, and the two promise not to hit each other for a while.
//
// Memory is kept per relationship: trust (will they keep their word?),
// grudges (who hit me lately?) and cooldowns (who refused or betrayed me?).
// Breaking a promise by hitting someone is a betrayal: the betrayer leaves the
// deal, the victim's trust collapses and a grudge remains. Retribution is the
// grudge at work: a computer weighs hitting the people who hurt it.
//
// This file states what is possible. Whether a player wants a deal is decided
// in chowkaBharaDiplomacy.ts.

import { WAITING, apply, boardOf, classicSteps, finished, legalMoves, throwOdds, type State } from './chowkaBhara';

export type DealKind = 'truce' | 'peace';

export interface Deal {
  id: number;
  kind: DealKind;
  members: number[];
  /** Whom the members agreed to slow down, if anyone. */
  target: number | null;
  /** The deal lapses when the social clock reaches this turn. */
  until: number;
}

/** `from` asks `to` to make (or join) a deal of this kind. */
export interface Proposal {
  kind: DealKind;
  from: number;
  to: number;
  target: number | null;
}

export interface SocialState {
  turn: number;
  nextId: number;
  deals: Deal[];
  trust: number[][]; // trust[observer][other]
  grudge: number[][]; // recent hits remembered by the victim
  cooldown: number[][]; // earliest turn an observer will deal with the other again
  // behaviour[observer][player] is an online probability distribution over
  // balanced, aggressive, cautious, builder, and racer play.
  behaviour: number[][][];
}

export const BEHAVIOUR_STYLES = ['balanced', 'aggressive', 'cautious', 'builder', 'racer'] as const;
export type BehaviourStyle = typeof BEHAVIOUR_STYLES[number];
const STYLE_PRIOR = [0.4, 0.15, 0.15, 0.15, 0.15];

const clamp = (n: number) => Math.max(0, Math.min(1, n));

export function newSocial(players: number): SocialState {
  const grid = (value: number) => Array.from({ length: players }, () => Array(players).fill(value));
  return {
    turn: 0,
    nextId: 1,
    deals: [],
    trust: grid(0.6),
    grudge: grid(0),
    cooldown: grid(0),
    behaviour: Array.from({ length: players }, () => Array.from({ length: players }, () => [...STYLE_PRIOR])),
  };
}

// Saved games and online snapshots from before deals stored pair truces as
// `pacts` ({a, b, target}) and peace as `peace` ({a, b}).
export function normaliseSocial(social: SocialState): SocialState {
  const old = social as SocialState & {
    pacts?: { a?: number; b?: number; members?: number[]; target: number; until: number }[];
    peace?: { a: number; b: number; until: number }[];
  };
  if (!Array.isArray(social.deals)) {
    let id = 1;
    social.deals = [
      ...(old.pacts ?? []).map((p) => ({ id: id++, kind: 'truce' as const, members: p.members ?? [p.a!, p.b!], target: p.target, until: p.until })),
      ...(old.peace ?? []).map((p) => ({ id: id++, kind: 'peace' as const, members: [p.a, p.b], target: null, until: p.until })),
    ];
    social.nextId = id;
    delete old.pacts;
    delete old.peace;
  }
  social.nextId ??= Math.max(0, ...social.deals.map((d) => d.id)) + 1;
  return social;
}

export function styleBelief(social: SocialState, observer: number, player: number): number[] {
  return social.behaviour?.[observer]?.[player] ?? STYLE_PRIOR;
}

// ---- Who is bound to whom ----

export const dealsOf = (social: SocialState, player: number) => social.deals.filter((d) => d.members.includes(player));
export const truceOf = (social: SocialState, player: number) =>
  social.deals.find((d) => d.kind === 'truce' && d.members.includes(player));
/** Deals that bind both players. */
export const dealsBetween = (social: SocialState, a: number, b: number) =>
  a === b ? [] : social.deals.filter((d) => d.members.includes(a) && d.members.includes(b));
/** Have these two promised not to hit each other? */
export const sworn = (social: SocialState, a: number, b: number) => dealsBetween(social, a, b).length > 0;
/** Everyone `player` has promised not to hit. */
export const partnersOf = (social: SocialState, player: number) =>
  [...new Set(dealsOf(social, player).flatMap((d) => d.members))].filter((m) => m !== player);
/** Truce allies only: the players working with `player` against a target. */
export const alliesOf = (social: SocialState, player: number) =>
  truceOf(social, player)?.members.filter((m) => m !== player) ?? [];
/** Truces aimed at `player`. */
export const trucesAgainst = (social: SocialState, player: number) =>
  social.deals.filter((d) => d.kind === 'truce' && d.target === player);

// ---- How far ahead a player is ----

// Count pawns home and near the centre, but discount progress at the outer gate
// until that player has earned access to the inner ring with a hit. Scores
// use the 5x5 scale on every board, so thresholds mean the same thing.
export function threat(s: State, player: number): number {
  const b = boardOf(s);
  const p = s.players[player];
  const share = 4 / b.pawns;
  let score = p.hasHit ? 5 : 0;
  for (const pos of p.pawns) {
    const steps = classicSteps(b, pos);
    if (pos === b.home) score += 28 * share;
    else if (pos === WAITING) score += 0;
    else if (pos > b.lastOuter) score += (10 + (steps - 15) * 2.2) * share;
    else score += (p.hasHit ? 0.45 : 0.25) * steps * share;
  }
  return score;
}

/** The leader is worth ganging up on when clearly ahead of everyone in the group. */
export const leadsGroup = (s: State, target: number, group: number[]) =>
  threat(s, target) >= 35 && threat(s, target) >= Math.max(...group.map((i) => threat(s, i))) + 6;

export function leadingTarget(s: State, group: number[], active: number[]): number | null {
  const others = active.filter((i) => !group.includes(i));
  if (!others.length) return null;
  const target = others.reduce((best, i) => threat(s, i) > threat(s, best) ? i : best);
  return leadsGroup(s, target, group) ? target : null;
}

/** Everyone in the truce if `from` and `to` agree: a pair, or a truce plus its new member. */
export function coalition(social: SocialState, from: number, to: number): number[] {
  const truce = truceOf(social, from) ?? truceOf(social, to);
  return [...new Set([...(truce?.members ?? []), from, to])];
}

// Expected progress `attacker` could take from `victim` with its best hit on
// each throw: how much the victim stands to lose next turn.
export function danger(s: State, attacker: number, victim: number): number {
  if (finished(s, victim) || finished(s, attacker)) return 0;
  const before = threat(s, victim);
  let expected = 0;
  for (const [value, chance] of throwOdds(boardOf(s))) {
    let worst = 0;
    for (const move of legalMoves(s, attacker, value)) {
      const result = apply(s, move);
      if (result.hits.some((h) => h.player === victim)) worst = Math.max(worst, before - threat(result.state, victim));
    }
    expected += chance * worst;
  }
  return expected;
}

// Value of the bonus throw after hitting a truce ally. It counts only legal
// immediate captures of the agreed target, weighted by actual cowrie odds.
export function relayValue(s: State, actor: number, target: number): number {
  if (finished(s, target)) return 0;
  const urgency = 1 + Math.max(0, threat(s, target) - 55) / 35;
  return danger(s, actor, target) * urgency;
}

/** A hit on a truce ally that sets up a real chance at the shared target is a relay, not a betrayal. */
export function relayAllowed(s: State, social: SocialState, actor: number, victim: number): boolean {
  const truce = truceOf(social, actor);
  return !!truce && truce.target !== null && truce.members.includes(victim) && victim !== actor
    && threat(s, truce.target) >= 55 && relayValue(s, actor, truce.target) >= 12;
}

// ---- The kinds of deal ----

interface DealRule {
  /** The target a proposal from `from` to `to` would carry, `null` for none, or `false` if not allowed. */
  propose(social: SocialState, s: State, from: number, to: number, active: number[]): number | null | false;
  /** Make the deal real: create it, or grow an existing one. */
  accept(social: SocialState, proposal: Proposal): Deal;
  /** How long the deal lasts, in rounds of turns. */
  rounds: number;
}

function newDeal(social: SocialState, kind: DealKind, members: number[], target: number | null): Deal {
  const deal = { id: social.nextId++, kind, members, target, until: social.turn + social.trust.length * DEAL_RULES[kind].rounds };
  social.deals.push(deal);
  return deal;
}

export const DEAL_RULES: Record<DealKind, DealRule> = {
  truce: {
    rounds: 3,
    propose(social, s, from, to, active) {
      const mine = truceOf(social, from);
      const theirs = truceOf(social, to);
      if (mine && theirs) return false;
      const existing = mine ?? theirs;
      const group = coalition(social, from, to);
      const target = existing ? existing.target : leadingTarget(s, [from, to], active);
      if (target === null || group.includes(target) || group.length >= active.length) return false;
      // Nobody gangs up on someone they have a peace deal with.
      if (group.some((m) => social.deals.some((d) => d.kind === 'peace' && d.members.includes(m) && d.members.includes(target)))) return false;
      return leadsGroup(s, target, group) ? target : false;
    },
    accept(social, p) {
      const existing = truceOf(social, p.from) ?? truceOf(social, p.to);
      if (!existing) return newDeal(social, 'truce', [p.from, p.to], p.target);
      for (const m of [p.from, p.to]) if (!existing.members.includes(m)) existing.members.push(m);
      existing.until = Math.max(existing.until, social.turn + social.trust.length * DEAL_RULES.truce.rounds);
      return existing;
    },
  },
  peace: {
    rounds: 2,
    propose(social, _s, from, to) {
      // Only the target of a truce can offer it, and only to one of its members.
      return truceOf(social, to)?.target === from && !sworn(social, from, to) ? null : false;
    },
    accept(social, p) {
      const truce = truceOf(social, p.to);
      if (truce) leaveDeal(social, truce, p.to, true);
      return newDeal(social, 'peace', [p.from, p.to], null);
    },
  },
};

export const DEAL_KINDS = Object.keys(DEAL_RULES) as DealKind[];

// ---- Proposing, accepting, leaving ----

/** Is this proposal allowed right now? Returns it with its target filled in, or null. */
export function proposal(social: SocialState, s: State, kind: DealKind, from: number, to: number, active: number[]): Proposal | null {
  if (from === to || !active.includes(from) || !active.includes(to)) return null;
  if (social.cooldown[to][from] > social.turn || social.cooldown[from][to] > social.turn) return null;
  const target = DEAL_RULES[kind].propose(social, s, from, to, active);
  return target === false ? null : { kind, from, to, target };
}

/** Every proposal `from` could make now. */
export function proposalsFrom(social: SocialState, s: State, from: number, active: number[]): Proposal[] {
  return DEAL_KINDS.flatMap((kind) => active.map((to) => proposal(social, s, kind, from, to, active)))
    .filter((p): p is Proposal => p !== null);
}

/** Still allowed, against the same target? Offers wait while the board changes. */
export const stillValid = (social: SocialState, s: State, p: Proposal, active: number[]) =>
  proposal(social, s, p.kind, p.from, p.to, active)?.target === p.target;

export const acceptProposal = (social: SocialState, p: Proposal): Deal => DEAL_RULES[p.kind].accept(social, p);

export function declineProposal(social: SocialState, p: Proposal): void {
  social.cooldown[p.to][p.from] = social.turn + social.trust.length;
}

/**
 * `player` leaves a deal. Walking out early costs trust with the others and
 * a cooldown before they deal again. A deal left with one member ends.
 */
export function leaveDeal(social: SocialState, deal: Deal, player: number, early: boolean): void {
  if (early) {
    for (const other of deal.members) {
      if (other === player) continue;
      social.trust[other][player] = clamp(social.trust[other][player] - 0.2);
      social.cooldown[other][player] = social.turn + social.trust.length;
    }
  }
  deal.members = deal.members.filter((m) => m !== player);
  if (deal.members.length < 2) social.deals = social.deals.filter((d) => d !== deal);
}

/** A deal that ran its course ends, and every member trusts the others a little more. */
function completeDeal(social: SocialState, deal: Deal): void {
  social.deals = social.deals.filter((d) => d !== deal);
  for (const a of deal.members) for (const b of deal.members) {
    if (a !== b) social.trust[a][b] = clamp(social.trust[a][b] + 0.08);
  }
}

/**
 * A hit. Between sworn players it is a betrayal: the betrayer leaves every
 * deal with the victim, the victim stops trusting them and holds a grudge,
 * and the rest of a shared truce grows warier. A relay hit, which sets up a
 * shot at the shared target, is not a betrayal.
 */
export function recordHit(social: SocialState, actor: number, victim: number, relay: boolean): 'betrayal' | 'relay' | 'hit' {
  const broken = dealsBetween(social, actor, victim);
  if (broken.length && relay && broken.some((d) => d.kind === 'truce')) {
    social.trust[victim][actor] = clamp(social.trust[victim][actor] + 0.02);
    return 'relay';
  }
  if (broken.length) {
    for (const deal of broken) {
      for (const other of deal.members) {
        if (other !== actor && other !== victim) social.trust[other][actor] = clamp(social.trust[other][actor] - 0.25);
      }
      leaveDeal(social, deal, actor, false);
    }
    social.trust[victim][actor] = clamp(social.trust[victim][actor] - 0.5);
    social.cooldown[victim][actor] = social.turn + social.trust.length * 3;
    social.grudge[victim][actor] = Math.min(3, social.grudge[victim][actor] + 2);
    return 'betrayal';
  }
  social.grudge[victim][actor] = Math.min(3, social.grudge[victim][actor] + 1);
  return 'hit';
}

/**
 * Moves the social clock on one turn: grudges fade, finished players drop out
 * of their deals, and deals that ran out or lost their purpose end. Returns
 * the deals that ended, for the page to announce.
 */
export function advanceSocial(social: SocialState, s: State, active: number[]): Deal[] {
  social.turn++;
  social.grudge.forEach((row) => row.forEach((n, i) => { row[i] = Math.max(0, n - 0.08); }));
  const ended: Deal[] = [];
  for (const deal of [...social.deals]) {
    for (const m of [...deal.members]) if (!active.includes(m) || finished(s, m)) leaveDeal(social, deal, m, false);
    if (!social.deals.includes(deal)) { ended.push(deal); continue; }
    const targetGone = deal.target !== null && (!active.includes(deal.target) || finished(s, deal.target));
    const targetNoLongerLeads = deal.target !== null
      && threat(s, deal.target) + 5 < Math.max(...deal.members.map((m) => threat(s, m)));
    if (social.turn >= deal.until || targetGone || targetNoLongerLeads) {
      completeDeal(social, deal);
      ended.push(deal);
    }
  }
  return ended;
}
