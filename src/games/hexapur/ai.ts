// Hexapur's computer players, by level. `makeComputer` builds one; the page, the smoke test and
// the training tools ask it for one action at a time until the turn ends.
//
// - Easy and Medium follow hand-written rules of thumb: they value corners by the pips of the
//   tiles around them, chase the cheapest next point (a nagar, a gaon, the track to reach one, or
//   a fortune card), trade with the bank and their ports to get there, send the dacoit after the
//   leader, and accept offers that help them more than the offerer. Easy blunders often and never
//   trades with the bank; Medium plays the rules straight.
// - Hard searches (decide.ts): it tries every sensible action and judges where each leads with
//   the trained network (net.ts), or with the hand-written evaluator (evaluate.ts) when no
//   network is given.

import {
  COSTS, CREW, EDGES, HAFTA, HOARDER, MONSOON, N_GOODS, N_TILES, N_VERTICES, SIPAHI, THAR, TILE_VERTICES, VERTEX_EDGES,
  VERTEX_TILES, WIN_POINTS, across, pips,
} from './board';
import {
  canBuild, canBuy, canHafta, handSize, piecesLeft, playable, points, rates, setupSpots, spots, victimsAt, vertexYield,
  type Action, type State,
} from './rules';
import { searcher } from './decide';
import { evaluate } from './evaluate';
import { chances, type NetModel } from './net';

/** How well a computer plays; see the module comment. */
export type Level = 'easy' | 'medium' | 'hard';

/** A computer player: the action seat `p` takes now in `s`, legal whenever `p` is the player who must act. */
export type Policy = (s: State, p: number) => Action;

/** What a computer is built with. */
export interface ComputerOptions {
  /** Supplies slips, ties and training noise; Math.random by default. */
  random?: () => number;
  /** Hard's judge; null or absent judges with the hand-written evaluator. */
  model?: NetModel | null;
  /** Hard only: noise on its judgements, for varied play in training. */
  noise?: number;
}

/** A computer player at `level`. Hard keeps a little memory of its own turn, so build one per game. */
export function makeComputer(level: Level, opts: ComputerOptions = {}): Policy {
  const random = opts.random ?? Math.random;
  if (level !== 'hard') return (s, p) => rulesOfThumb(s, p, level, random);
  const model = opts.model;
  return searcher(model ? (s, out) => chances(model, s, out) : evaluate, { noise: opts.noise, random });
}

/** The chance, by level, that a choice is made at random instead of by judgement. */
const SLIP = { easy: 0.35, medium: 0 };

type Rng = () => number;
const sum = (a: readonly number[]) => a.reduce((x, y) => x + y, 0);
const pick = <T>(a: readonly T[], rnd: Rng) => a[Math.floor(rnd() * a.length)];
function best<T>(items: readonly T[], score: (t: T) => number): T {
  let top = items[0], topScore = -Infinity;
  for (const t of items) { const v = score(t); if (v > topScore) { top = t; topScore = v; } }
  return top;
}

/** Player `p`'s expected goods per roll, by good, from every gaon and nagar they hold. */
function income(s: State, p: number): number[] {
  const have = new Array<number>(N_GOODS).fill(0);
  for (let v = 0; v < N_VERTICES; v++) if (s.vOwner[v] === p) { const y = vertexYield(s, v); for (let g = 0; g < N_GOODS; g++) have[g] += y[g] * s.vLevel[v]; }
  return have;
}

/** How much player `p` wants a corner: its tiles' pips, more for goods they lack and for a good mix, plus a little for a port. */
function cornerValue(s: State, p: number, v: number, have = income(s, p)): number {
  let value = 0;
  const kinds = new Set<number>();
  for (const t of VERTEX_TILES[v]) {
    if (s.tiles[t] === THAR) continue;
    const g = s.tiles[t];
    kinds.add(g);
    value += pips(s.numbers[t]) * (have[g] > 0.2 ? 0.8 : 1.2) * (t === s.dacoit ? 0.5 : 1);
  }
  value += kinds.size * 0.8;
  const port = s.vertexPort[v];
  if (port !== -2) value += port === -1 ? 1 : have[port] > 0.15 ? 2 : 0.5;
  return value;
}

/** A corner with room for a gaon: nothing on it or one edge away. */
const open = (s: State, v: number) => s.vOwner[v] < 0 && VERTEX_EDGES[v].every((e) => s.vOwner[across(e, v)] < 0);

/**
 * The value of building a track on edge `e` for player `p`: the best open corner within two more
 * edges of its new end, discounted by distance. Zero when it leads nowhere worth settling.
 */
function trackValue(s: State, p: number, e: number, have: number[]): number {
  let top = 0;
  const seen = new Set<number>();
  const visit = (v: number, depth: number) => {
    if (seen.has(v) || depth > 2) return;
    seen.add(v);
    if (open(s, v)) top = Math.max(top, cornerValue(s, p, v, have) / (1 + depth));
    if (s.vOwner[v] >= 0 && s.vOwner[v] !== p) return;
    for (const f of VERTEX_EDGES[v]) if (s.eOwner[f] < 0 && f !== e) visit(across(f, v), depth + 1);
  };
  // Walk on from whichever end is new ground: the end not already joined to the player's network.
  for (const v of EDGES[e]) {
    const joined = s.vOwner[v] === p || VERTEX_EDGES[v].some((f) => f !== e && s.eOwner[f] === p);
    if (!joined) visit(v, 0);
  }
  return top;
}

/** The goods player `p` still lacks for `cost`, by good. */
const missing = (s: State, p: number, cost: readonly number[]) => cost.map((n, g) => Math.max(0, n - s.hands[p][g]));

/** What player `p` is saving for: the cheapest next point they can work towards. */
function goal(s: State, p: number): 'nagar' | 'gaon' | 'track' | 'card' {
  const left = piecesLeft(s, p);
  const gaonSpots = left.gaon > 0 ? spots(s, p, 'gaon') : [];
  const canNagar = left.nagar > 0 && spots(s, p, 'nagar').length > 0;
  const short = (cost: readonly number[]) => sum(missing(s, p, cost));
  const options: { what: 'nagar' | 'gaon' | 'track' | 'card'; need: number }[] = [];
  if (gaonSpots.length) options.push({ what: 'gaon', need: short(COSTS.gaon) - 0.5 });
  if (canNagar) options.push({ what: 'nagar', need: short(COSTS.nagar) - 0.3 });
  if (!gaonSpots.length && left.gaon > 0 && left.track > 0) options.push({ what: 'track', need: short(COSTS.track) });
  // A fortune card is most often a Sipahi, so a full hoard makes one worth chasing.
  if (s.deck.length) options.push({ what: 'card', need: short(COSTS.card) + 1 - sum(s.hoard) / 4 });
  return options.length ? best(options, (o) => -o.need).what : 'card';
}
const costOf = (what: ReturnType<typeof goal>) => COSTS[what];

/** How much player `p` values each good now: more for what their goal still needs, less for what they have plenty of. */
function worth(s: State, p: number): number[] {
  const need = missing(s, p, costOf(goal(s, p)));
  return s.hands[p].map((n, g) => (need[g] > 0 ? 1.6 : n > 2 ? 0.6 : 1));
}

/** The tile to send the dacoit to: the most production of players other than `p`, aimed at the leader, never at `p`'s own. */
function dacoitTile(s: State, p: number): number {
  const candidates = Array.from({ length: N_TILES }, (_, t) => t).filter((t) => t !== s.dacoit);
  return best(candidates, (t) => {
    if (s.tiles[t] === THAR) return -1;
    let v = 0;
    for (const c of TILE_VERTICES[t]) {
      const o = s.vOwner[c];
      if (o < 0) continue;
      if (o === p) v -= 20;
      else v += pips(s.numbers[t]) * s.vLevel[c] * (1 + points(s, o, false) / 4);
    }
    return v;
  });
}

/** The cards player `p` gives up when they must hand over `n`: from their largest piles, keeping what their goal needs. */
function shed(s: State, p: number, n: number): number[] {
  const left = [...s.hands[p]];
  const keep = costOf(goal(s, p));
  const out = new Array<number>(N_GOODS).fill(0);
  for (let i = 0; i < n; i++) {
    const g = best([0, 1, 2, 3, 4].filter((x) => left[x] > 0), (x) => left[x] - keep[x] * 1.5);
    left[g]--;
    out[g]++;
  }
  return out;
}

/** A bank or port trade that brings player `p` closer to their goal, or null. */
function bankTrade(s: State, p: number): Action | null {
  const cost = costOf(goal(s, p));
  const need = missing(s, p, cost);
  if (!sum(need)) return null;
  const r = rates(s, p);
  const get = need.findIndex((n, g) => n > 0 && s.bank[g] > 0);
  if (get < 0) return null;
  const spare = [0, 1, 2, 3, 4].filter((g) => g !== get && s.hands[p][g] - cost[g] >= r[g]);
  if (!spare.length) return null;
  const give = best(spare, (g) => s.hands[p][g] - cost[g] - r[g]);
  return { kind: 'bank', give, get };
}

// A goal can change after a trade, so a computer could otherwise trade a good away and back
// again; a few bank trades a turn is all any plan needs.
const MAX_TRADES = 3;
let tradeGame: State | null = null, tradeTurn = -1, tradesMade = 0;
function tradesLeft(s: State): boolean {
  if (tradeGame !== s || tradeTurn !== s.turn) { tradeGame = s; tradeTurn = s.turn; tradesMade = 0; }
  return tradesMade < MAX_TRADES;
}

/** Whether player `p` takes the open offer: it must leave them better off than it leaves the offerer, who must not be close to winning. */
function accepts(s: State, p: number): boolean {
  const o = s.offer!;
  if (o.get.some((n, g) => s.hands[p][g] < n)) return false;
  if (points(s, o.from, false) >= WIN_POINTS - 2) return false;
  const w = worth(s, p);
  const gain = o.give.reduce((v, n, g) => v + n * w[g], 0);
  const loss = o.get.reduce((v, n, g) => v + n * w[g], 0);
  return gain > loss + 0.3;
}

/** The rules of thumb's action for player `p` at `level`; `rnd` supplies the level's slips and choices among ties. */
function rulesOfThumb(s: State, p: number, level: 'easy' | 'medium', rnd: Rng): Action {
  const slip = () => rnd() < SLIP[level];
  const have = income(s, p);

  switch (s.phase) {
    case 'place': {
      const at = setupSpots(s);
      if (slip()) return { kind: 'place', at: pick(at, rnd) };
      if (s.placing === 'gaon') return { kind: 'place', at: best(at, (v) => cornerValue(s, p, v, have) + rnd() * 0.5) };
      return { kind: 'place', at: best(at, (e) => trackValue(s, p, e, have) + rnd() * 0.5) };
    }

    case 'discard': return { kind: 'discard', cards: shed(s, p, s.owed[p]) };

    case 'dacoit': {
      const tile = slip() ? pick(Array.from({ length: N_TILES }, (_, t) => t).filter((t) => t !== s.dacoit), rnd) : dacoitTile(s, p);
      if (s.dacoitBy === 'hafta') return { kind: 'dacoit', tile, victim: -1 };
      const victims = victimsAt(s, tile, p);
      const victim = victims.length ? best(victims, (q) => points(s, q, false) * 3 + handSize(s, q)) : -1;
      return { kind: 'dacoit', tile, victim };
    }

    case 'roll': {
      const blocked = TILE_VERTICES[s.dacoit].some((v) => s.vOwner[v] === p);
      if (blocked && playable(s, p).includes(SIPAHI)) return { kind: 'play', card: SIPAHI };
      const lost = TILE_VERTICES[s.dacoit].reduce((v, c) => v + (s.vOwner[c] === p ? s.vLevel[c] : 0), 0) * pips(s.numbers[s.dacoit]);
      if (level !== 'easy' && lost >= 8 && canHafta(s, p) && handSize(s, p) >= 4) return { kind: 'hafta', cards: shed(s, p, HAFTA) };
      return { kind: 'roll' };
    }

    case 'act': {
      if (s.offer) return { kind: 'answer', accept: s.offer.to === p && accepts(s, p) };
      const cards = playable(s, p);
      if (cards.includes(SIPAHI) && (TILE_VERTICES[s.dacoit].some((v) => s.vOwner[v] === p) || sum(s.hoard) >= 3)) return { kind: 'play', card: SIPAHI };
      if (cards.includes(MONSOON)) {
        const need = missing(s, p, costOf(goal(s, p)));
        const goods: number[] = [];
        need.forEach((n, g) => { for (let i = 0; i < n && goods.length < 2; i++) if (s.bank[g] > goods.filter((x) => x === g).length) goods.push(g); });
        while (goods.length < 2) goods.push(best([0, 1, 2, 3, 4], (g) => s.bank[g] - goods.filter((x) => x === g).length * 5));
        const wanted = new Array<number>(N_GOODS).fill(0);
        for (const g of goods) wanted[g]++;
        if (wanted.every((n, g) => s.bank[g] >= n)) return { kind: 'play', card: MONSOON, goods };
      }
      if (cards.includes(HOARDER)) {
        const held = [0, 1, 2, 3, 4].map((g) => s.hands.reduce((n, h, q) => n + (q === p ? 0 : h[g]), 0));
        const g = best([0, 1, 2, 3, 4], (x) => held[x]);
        if (held[g] >= 4) return { kind: 'play', card: HOARDER, goods: [g] };
      }
      if (cards.includes(CREW) && piecesLeft(s, p).track >= 2 && spots(s, p, 'track').length) return { kind: 'play', card: CREW };

      if (canBuild(s, p, 'nagar')) return { kind: 'build', what: 'nagar', at: best(spots(s, p, 'nagar'), (v) => sum(vertexYield(s, v))) };
      if (canBuild(s, p, 'gaon')) {
        const at = spots(s, p, 'gaon');
        return { kind: 'build', what: 'gaon', at: slip() ? pick(at, rnd) : best(at, (v) => cornerValue(s, p, v, have)) };
      }
      const target = goal(s, p);
      if (s.freeTracks > 0 && canBuild(s, p, 'track')) return { kind: 'build', what: 'track', at: best(spots(s, p, 'track'), (e) => trackValue(s, p, e, have)) };
      if (target === 'track' && canBuild(s, p, 'track')) {
        const at = spots(s, p, 'track');
        const top = best(at, (e) => trackValue(s, p, e, have));
        if (trackValue(s, p, top, have) > 0) return { kind: 'build', what: 'track', at: top };
      }
      if (level !== 'easy' && tradesLeft(s)) { const trade = bankTrade(s, p); if (trade) { tradesMade++; return trade; } }
      if (canBuy(s, p) && (target === 'card' || handSize(s, p) > 7)) return { kind: 'buy' };
      return { kind: 'end' };
    }
  }
  return { kind: 'end' };
}
