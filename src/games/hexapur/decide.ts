// Hexapur's searching computer: at every decision it tries each sensible action on a copy of the
// game, judges the position each one leads to, and plays the one that leaves it the best chance
// of winning. The judge is the hand-written evaluator (evaluate.ts) or the trained network
// (net.ts); the search is the same for both. ai.ts builds its players from this.
//
// The search is one action deep, with a little lookahead where one action only pays off through
// the next: a trade, a Good monsoon or a Hoarder is judged by the best build it makes affordable,
// a Sipahi by the best place to send the dacoit, a Road crew by the tracks it builds. Builds that
// need several bank trades first are tried as plans: the trades and the build together, judged
// at the end, with the first trade played now (the next decision finds the rest of the plan). Chance is
// averaged, never peeked at: a fortune card bought is judged over what the deck still holds, and
// a card looted over the victim's hand, though the game's seeded generator would tell which.

import { COSTS, HAFTA, HOARDER, MONSOON, N_GOODS, N_TILES, SIPAHI, CREW } from './board';
import { canBuild, canBuy, canHafta, cloneState, act, playable, rates, setupSpots, spots, victimsAt, type Action, type State } from './rules';

/** Every player's chance of winning from a position, into `out` (seat order). */
export type Judge = (s: State, out: Float64Array) => Float64Array;

/** How a searching computer plays. */
export interface SearchOptions {
  /** Standard deviation of noise added to every judged chance, to vary play in training; 0 in real games. */
  noise?: number;
  /** Supplies the noise. */
  random?: () => number;
}

/** An action and the chance it leaves the player with. */
interface Scored { action: Action; value: number }

const BUILDS = ['nagar', 'gaon', 'track'] as const;
/** Offers a computer makes in one turn at most: people should not have to wade through more. */
const OFFERS_PER_TURN = 2;
/** Actions in one turn at most; a guard against noise sending the search round in circles. */
const ACTIONS_PER_TURN = 30;
/** The least gain a trade must bring to both sides to be offered. */
const OFFER_MARGIN = 0.004;
const sum = (a: readonly number[]) => a.reduce((x, y) => x + y, 0);
const covers = (have: readonly number[], need: readonly number[]) => need.every((n, g) => have[g] >= n);

/**
 * A searching player for any seat: returns the action seat `p` should take in `s` (always legal
 * when `p` is the player who must act). It remembers, per turn, the offers it has made, so it
 * does not repeat itself; use one per game.
 */
export function searcher(judge: Judge, opts: SearchOptions = {}): (s: State, p: number) => Action {
  const noise = opts.noise ?? 0;
  const random = opts.random ?? Math.random;
  const buf = new Float64Array(4);
  let memoTurn = -1, offered: string[] = [], actions = 0;
  const gauss = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

  /** Player `p`'s chance in `c`, with the training noise. */
  const value = (c: State, p: number) => judge(c, buf)[p] + (noise ? noise * gauss() : 0);
  /** `s` after `a`, or null when the rules refuse it. */
  const after = (s: State, p: number, a: Action) => { const c = cloneState(s); return act(c, p, a, null) ? c : null; };

  /** The best of `options` (the first on a tie); null when there are none. */
  const top = (options: Scored[]) => options.reduce<Scored | null>((b, o) => (!b || o.value > b.value ? o : b), null);

  /** Where to send the dacoit in `s` and whom to loot, judged over the card the loot could be. */
  /**
   * The value of `c`, reached by an action that sends the dacoit (a Sipahi or hafta): with the
   * best move of the dacoit, or as it stands when that action already ended the game (a Sipahi
   * can win it by bringing the Kotwal award).
   */
  const thenDacoit = (c: State, p: number) => (c.phase === 'dacoit' ? dacoit(c, p).value : value(c, p));

  function dacoit(s: State, p: number): Scored {
    const options: Scored[] = [];
    for (let tile = 0; tile < N_TILES; tile++) {
      if (tile === s.dacoit) continue;
      const victims = s.dacoitBy === 'hafta' ? [] : victimsAt(s, tile, p);
      if (!victims.length) {
        const c = after(s, p, { kind: 'dacoit', tile, victim: -1 });
        if (c) options.push({ action: { kind: 'dacoit', tile, victim: -1 }, value: value(c, p) });
        continue;
      }
      for (const victim of victims) {
        const hand = s.hands[victim], size = sum(hand);
        let v = 0;
        for (let g = 0; g < N_GOODS; g++) {
          if (!hand[g]) continue;
          // Leave the victim only this good while the dacoit loots, so the draw is this good,
          // then give back the rest of their hand.
          const c = cloneState(s);
          c.hands[victim] = hand.map((_, x) => (x === g ? 1 : 0));
          act(c, p, { kind: 'dacoit', tile, victim }, null);
          c.hands[victim] = hand.map((n, x) => (x === g ? n - 1 : n));
          v += (hand[g] / size) * value(c, p);
        }
        options.push({ action: { kind: 'dacoit', tile, victim }, value: v });
      }
    }
    return top(options)!;
  }

  /** The `n` cards player `p` gives up from their hand, one at a time, each the one whose loss hurts least. */
  function shed(s: State, p: number, n: number): number[] {
    const c = cloneState(s);
    const out = new Array<number>(N_GOODS).fill(0);
    for (let i = 0; i < n; i++) {
      let best = -1, bestValue = -Infinity;
      for (let g = 0; g < N_GOODS; g++) {
        if (!c.hands[p][g]) continue;
        c.hands[p][g]--;
        const v = value(c, p);
        c.hands[p][g]++;
        if (v > bestValue) { best = g; bestValue = v; }
      }
      c.hands[p][best]--;
      out[best]++;
    }
    return out;
  }

  /** The value of buying a fortune card in `s`: averaged over the kinds of card left in the deck. */
  function buyValue(s: State, p: number): number {
    const counts = new Map<number, number>();
    for (const c of s.deck) counts.set(c, (counts.get(c) ?? 0) + 1);
    let v = 0;
    for (const [card, count] of counts) {
      const c = cloneState(s);
      c.deck[c.deck.length - 1] = card;
      act(c, p, { kind: 'buy' }, null);
      v += (count / s.deck.length) * value(c, p);
    }
    return v;
  }

  /**
   * The value of `c`, a position the player's goods just changed in: the better of stopping there
   * and the best build (or fortune card) it makes affordable that `s` did not.
   */
  function withBuild(s: State, c: State, p: number): number {
    let v = value(c, p);
    if (c.phase !== 'act') return v;
    for (const what of BUILDS) {
      if (covers(s.hands[p], COSTS[what]) || !canBuild(c, p, what)) continue;
      for (const at of spots(c, p, what)) { const d = after(c, p, { kind: 'build', what, at }); if (d) v = Math.max(v, value(d, p)); }
    }
    if (!covers(s.hands[p], COSTS.card) && canBuy(c, p)) v = Math.max(v, buyValue(c, p));
    return v;
  }

  /**
   * Bank and port trades that would let player `p` pay `cost`, each deficit card bought with the
   * good they have most to spare; null when their hand cannot cover it however they trade.
   */
  function tradePlan(s: State, p: number, cost: readonly number[]): Action[] | null {
    const hand = s.hands[p].slice(), bank = s.bank.slice(), r = rates(s, p);
    const plan: Action[] = [];
    for (let get = 0; get < N_GOODS; get++) {
      while (hand[get] < cost[get]) {
        if (bank[get] < 1) return null;
        let give = -1;
        for (let g = 0; g < N_GOODS; g++) if (g !== get && hand[g] - cost[g] >= r[g] && (give < 0 || hand[g] - cost[g] - r[g] > hand[give] - cost[give] - r[give])) give = g;
        if (give < 0) return null;
        hand[give] -= r[give]; bank[give] += r[give];
        hand[get]++; bank[get]--;
        plan.push({ kind: 'bank', give, get });
      }
    }
    return plan;
  }

  /** For each build out of reach of the hand alone but not of the bank: its trade plan's first trade, valued by the plan's best outcome. */
  function planOptions(s: State, p: number): Scored[] {
    const options: Scored[] = [];
    const goals = [...BUILDS, 'card'] as const;
    for (const what of goals) {
      const cost = COSTS[what];
      if (covers(s.hands[p], cost)) continue;
      if (what === 'card' ? !s.deck.length : !spots(s, p, what).length) continue;
      const plan = tradePlan(s, p, cost);
      if (!plan || !plan.length || plan.length > 3) continue;
      let c: State | null = s;
      for (const a of plan) c = c && after(c, p, a);
      if (!c) continue;
      let v = -Infinity;
      if (what === 'card') { if (canBuy(c, p)) v = buyValue(c, p); }
      else if (canBuild(c, p, what)) for (const at of spots(c, p, what)) { const d = after(c, p, { kind: 'build', what, at }); if (d) v = Math.max(v, value(d, p)); }
      if (v > -Infinity) options.push({ action: plan[0], value: v });
    }
    return options;
  }

  /** The candidates of the act phase, each with its value. */
  function actOptions(s: State, p: number): Scored[] {
    const options: Scored[] = [{ action: { kind: 'end' }, value: value(s, p) }];
    if (actions >= ACTIONS_PER_TURN) return options;
    const add = (action: Action, score: (c: State) => number) => { const c = after(s, p, action); if (c) options.push({ action, value: score(c) }); };

    for (const what of BUILDS) {
      if (!canBuild(s, p, what)) continue;
      for (const at of spots(s, p, what)) add({ kind: 'build', what, at }, (c) => value(c, p));
    }
    if (canBuy(s, p)) options.push({ action: { kind: 'buy' }, value: buyValue(s, p) });

    const cards = playable(s, p);
    if (cards.includes(SIPAHI)) add({ kind: 'play', card: SIPAHI }, (c) => thenDacoit(c, p));
    if (cards.includes(MONSOON)) {
      for (let a = 0; a < N_GOODS; a++) for (let b = a; b < N_GOODS; b++) add({ kind: 'play', card: MONSOON, goods: [a, b] }, (c) => withBuild(s, c, p));
    }
    if (cards.includes(HOARDER)) for (let g = 0; g < N_GOODS; g++) add({ kind: 'play', card: HOARDER, goods: [g] }, (c) => withBuild(s, c, p));
    if (cards.includes(CREW)) add({ kind: 'play', card: CREW }, (c) => crewValue(c, p));
    if (canHafta(s, p)) add({ kind: 'hafta', cards: shed(s, p, HAFTA) }, (c) => thenDacoit(c, p));

    options.push(...planOptions(s, p));
    const r = rates(s, p);
    for (let give = 0; give < N_GOODS; give++) {
      if (s.hands[p][give] < r[give]) continue;
      for (let get = 0; get < N_GOODS; get++) if (get !== give && s.bank[get] > 0) add({ kind: 'bank', give, get }, (c) => withBuild(s, c, p));
    }

    if (offered.length < OFFERS_PER_TURN) {
      const now = Float64Array.from(judge(s, buf));
      for (let q = 0; q < s.names.length; q++) {
        if (q === p) continue;
        for (let get = 0; get < N_GOODS; get++) {
          if (!s.hands[q][get]) continue;
          for (let give = 0; give < N_GOODS; give++) {
            if (give === get || !s.hands[p][give]) continue;
            const key = `${q}:${give}:${get}`;
            if (offered.includes(key)) continue;
            const c = cloneState(s);
            c.hands[p][give]--; c.hands[q][give]++;
            c.hands[q][get]--; c.hands[p][get]++;
            const theirs = judge(c, buf)[q];
            // Offer only what the other side should take: a trade must help both.
            if (theirs < now[q] + OFFER_MARGIN) continue;
            const mine = withBuild(s, c, p);
            if (mine < now[p] + OFFER_MARGIN) continue;
            const g = new Array<number>(N_GOODS).fill(0), w = new Array<number>(N_GOODS).fill(0);
            g[give] = 1; w[get] = 1;
            // An offer may be declined, so it is worth only part of the trade.
            options.push({ action: { kind: 'offer', to: q, give: g, get: w }, value: now[p] + 0.5 * (mine - now[p]) });
          }
        }
      }
    }
    return options;
  }

  /** The value after a Road crew: its free tracks built one at a time where each helps most. */
  function crewValue(c: State, p: number): number {
    let cur = c;
    while (cur.freeTracks > 0) {
      let best: State | null = null, bestValue = -Infinity;
      for (const at of spots(cur, p, 'track')) { const d = after(cur, p, { kind: 'build', what: 'track', at }); if (d) { const v = value(d, p); if (v > bestValue) { best = d; bestValue = v; } } }
      if (!best) break;
      cur = best;
    }
    return value(cur, p);
  }

  return (s, p) => {
    if (s.turn !== memoTurn) { memoTurn = s.turn; offered = []; actions = 0; }
    switch (s.phase) {
      case 'place': {
        const options = setupSpots(s).map((at): Scored => {
          const c = after(s, p, { kind: 'place', at })!;
          return { action: { kind: 'place', at }, value: value(c, p) };
        });
        return top(options)!.action;
      }
      case 'discard': return { kind: 'discard', cards: shed(s, p, s.owed[p]) };
      case 'dacoit': return dacoit(s, p).action;
      case 'roll': {
        const options: Scored[] = [{ action: { kind: 'roll' }, value: value(s, p) }];
        if (playable(s, p).includes(SIPAHI)) { const c = after(s, p, { kind: 'play', card: SIPAHI }); if (c) options.push({ action: { kind: 'play', card: SIPAHI }, value: thenDacoit(c, p) }); }
        if (canHafta(s, p)) {
          const cards = shed(s, p, HAFTA);
          const c = after(s, p, { kind: 'hafta', cards });
          if (c) options.push({ action: { kind: 'hafta', cards }, value: thenDacoit(c, p) });
        }
        return top(options)!.action;
      }
      case 'act': {
        if (s.offer) {
          const yes = after(s, p, { kind: 'answer', accept: true });
          return { kind: 'answer', accept: !!yes && value(yes, p) > value(s, p) };
        }
        const choice = top(actOptions(s, p))!.action;
        actions++;
        if (choice.kind === 'offer') offered.push(`${choice.to}:${choice.give.indexOf(1)}:${choice.get.indexOf(1)}`);
        return choice;
      }
    }
    return { kind: 'end' };
  };
}
