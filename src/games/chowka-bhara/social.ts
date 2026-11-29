// Chowka Bhara deals: the agreements players can make and what they remember.
// Owns SocialState, which the page, online rooms and match.ts keep beside the
// board; the functions that change it say so.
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
// Breaking a promise by hitting someone is a betrayal: the betrayer leaves
// every deal with the victim, the victim's trust collapses and a grudge
// remains. Retribution is the grudge at work: a computer weighs hitting the
// people who hurt it.
//
// This file states what is possible. Whether a player wants a deal is decided
// in diplomacy.ts.

import { WAITING, apply, boardOf, classicSteps, finished, legalMoves, throwOdds, type State } from './rules';

/** The kinds of agreement; each has its rules in {@link DEAL_RULES}. */
export type DealKind = 'truce' | 'peace';

/** An agreement in force: its members promise not to hit one another. */
export interface Deal {
  /** Unique within one SocialState, counting up from 1. */
  id: number;
  kind: DealKind;
  /** Player numbers; a truce can grow, and a deal left with fewer than two members ends. */
  members: number[];
  /** Whom the members agreed to slow down, if anyone. */
  target: number | null;
  /** The deal lapses when the social clock (`SocialState.turn`) reaches this turn. */
  until: number;
}

/** `from` asks `to` to make (or join) a deal of this kind. */
export interface Proposal {
  kind: DealKind;
  from: number;
  to: number;
  /** The player the deal is against; null for a peace deal. */
  target: number | null;
}

/**
 * What the players have agreed and remember of one another. Plain JSON (it is saved and sent to
 * guests), indexed by player number; every grid is `[observer][other]`.
 */
export interface SocialState {
  /** The social clock: one tick per player turn, advanced by {@link advanceSocial}. */
  turn: number;
  /** The id the next new deal gets; `nextId - 1` deals have been made so far. */
  nextId: number;
  deals: Deal[];
  /** `trust[observer][other]`, 0 to 1, starting at 0.6: will `other` keep their word? */
  trust: number[][];
  /** `grudge[victim][hitter]`, 0 to 3: recent hits remembered by the victim, fading each turn. */
  grudge: number[][];
  /** `cooldown[observer][other]`: the first turn on which the observer will deal with the other again. */
  cooldown: number[][];
  /**
   * `behaviour[observer][player]`: the observer's belief about the player's style, a probability
   * distribution in {@link BEHAVIOUR_STYLES} order, updated move by move (opponent.ts).
   */
  behaviour: number[][][];
}

/** The styles an observer can believe a player has, in the order of `SocialState.behaviour`. */
export const BEHAVIOUR_STYLES = ['balanced', 'aggressive', 'cautious', 'builder', 'racer'] as const;
export type BehaviourStyle = typeof BEHAVIOUR_STYLES[number];
const STYLE_PRIOR = [0.4, 0.15, 0.15, 0.15, 0.15];

const clamp = (n: number) => Math.max(0, Math.min(1, n));

/** No deals, neutral trust, no grudges or cooldowns, and the default belief about every player's style. */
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

/**
 * What `observer` believes about `player`'s style, in {@link BEHAVIOUR_STYLES} order. The live row
 * (or the shared prior when the state has none), so do not modify it.
 */
export function styleBelief(social: SocialState, observer: number, player: number): number[] {
  return social.behaviour?.[observer]?.[player] ?? STYLE_PRIOR;
}

// ---- Who is bound to whom ----

/** Every deal `player` is a member of. */
export const dealsOf = (social: SocialState, player: number) => social.deals.filter((d) => d.members.includes(player));
/** The truce `player` belongs to; a player is in at most one. */
export const truceOf = (social: SocialState, player: number) =>
  social.deals.find((d) => d.kind === 'truce' && d.members.includes(player));
/** Deals that bind both players; empty when `a === b`. */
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

/**
 * How far ahead a player is, as a hand-set score: pawns home and in the inner rings count most,
 * and outer-ring progress counts less until the player has unlocked the inner rings with a hit.
 * The scale is the same on every board (0 at the start, 117 with every pawn home), so the
 * thresholds used with it (35 to be worth ganging up on, 55 for a relay) mean the same thing.
 */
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

/** Whether `target` is worth ganging up on: a threat of at least 35, and at least 6 more than anyone in `group`. */
export const leadsGroup = (s: State, target: number, group: number[]) =>
  threat(s, target) >= 35 && threat(s, target) >= Math.max(...group.map((i) => threat(s, i))) + 6;

/** The strongest active player outside `group` if it {@link leadsGroup}, otherwise null. */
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

/**
 * How much `victim`'s {@link threat} `attacker` is expected to knock off with one throw, taking
 * its best hit on each value (0 for a value with no hit on the victim). Ignores held values and
 * bonus throws; 0 when either player has finished.
 */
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

/**
 * Value of the bonus throw after hitting a truce ally, in threat points: the {@link danger}
 * `actor` poses to the target on that throw, scaled up the further the target is past 55.
 * `s` is the position after the hit.
 */
export function relayValue(s: State, actor: number, target: number): number {
  if (finished(s, target)) return 0;
  const urgency = 1 + Math.max(0, threat(s, target) - 55) / 35;
  return danger(s, actor, target) * urgency;
}

/**
 * A hit on a truce ally that sets up a real chance at the shared target is a relay, not a
 * betrayal: the target's threat is at least 55 and the relay value at least 12. `s` is the
 * position after the hit.
 */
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
  /** How long the deal lasts, in rounds: one round is one turn per player in the game. */
  rounds: number;
}

function newDeal(social: SocialState, kind: DealKind, members: number[], target: number | null): Deal {
  const deal = { id: social.nextId++, kind, members, target, until: social.turn + social.trust.length * DEAL_RULES[kind].rounds };
  social.deals.push(deal);
  return deal;
}

/** Who may propose each kind of deal, against whom, what accepting does, and how long it lasts. */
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

/** Every kind of deal, in {@link DEAL_RULES} order. */
export const DEAL_KINDS = Object.keys(DEAL_RULES) as DealKind[];

// ---- Proposing, accepting, leaving ----

/**
 * Is this proposal allowed right now? Returns it with its target filled in, or null: both players
 * must be active and neither cooling off from the other, and the kind's own rule must allow it.
 */
export function proposal(social: SocialState, s: State, kind: DealKind, from: number, to: number, active: number[]): Proposal | null {
  if (from === to || !active.includes(from) || !active.includes(to)) return null;
  if (social.cooldown[to][from] > social.turn || social.cooldown[from][to] > social.turn) return null;
  const target = DEAL_RULES[kind].propose(social, s, from, to, active);
  return target === false ? null : { kind, from, to, target };
}

/** Every proposal `from` could make now, to any active player. */
export function proposalsFrom(social: SocialState, s: State, from: number, active: number[]): Proposal[] {
  return DEAL_KINDS.flatMap((kind) => active.map((to) => proposal(social, s, kind, from, to, active)))
    .filter((p): p is Proposal => p !== null);
}

/** Still allowed, against the same target? Offers wait while the board changes. */
export const stillValid = (social: SocialState, s: State, p: Proposal, active: number[]) =>
  proposal(social, s, p.kind, p.from, p.to, active)?.target === p.target;

/** Makes the deal (mutates `social`) and returns it: a new deal, or the truce the proposal joined. */
export const acceptProposal = (social: SocialState, p: Proposal): Deal => DEAL_RULES[p.kind].accept(social, p);

/** Records a refusal (mutates `social`): no proposal passes between the two for a round. */
export function declineProposal(social: SocialState, p: Proposal): void {
  social.cooldown[p.to][p.from] = social.turn + social.trust.length;
}

/**
 * `player` leaves a deal (mutates `social` and `deal`). Walking out `early`
 * costs trust with the others and a round's cooldown before they deal again;
 * leaving because of a betrayal or a finish passes `false`, as those are
 * handled elsewhere. A deal left with one member ends.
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
 * Records a hit (mutates `social`). Between sworn players it is a betrayal:
 * the betrayer leaves every deal with the victim, the victim stops trusting
 * them and holds a grudge, and the rest of a shared truce grows warier. A
 * relay hit on a truce ally (`relay`, from {@link relayAllowed}) is not a
 * betrayal. Any other hit adds to the victim's grudge.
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
 * Moves the social clock on one turn (mutates `social`): grudges fade,
 * finished or inactive players drop out of their deals, and deals that ran
 * out or lost their purpose end (the target finished, or trails a member by
 * more than 5 threat points). Returns the deals that ended, for the page to
 * announce. Call it at the start of every player turn.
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
