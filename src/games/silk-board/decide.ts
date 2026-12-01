// How Silk Board's computers decide: every choice is made by trying the candidate actions on a
// copy of the game with the real rules (`act`) and asking a judge how each resulting position
// leaves the player's chance of winning. The judge is the hand-made evaluator (evaluate.ts,
// the Medium computer) or the trained network (net.ts, Hard); everything else is shared, so the
// rules of any setup (bank stock, shortage auctions, taxes, bankruptcy) are applied exactly and
// never have to be learned.
//
// Used by the page (through ai.ts), by headless games (match.ts) and by training. Decisions are
// deterministic for a given state, judge and memory, except where `noise` is set.

import { BUILD, GROUP, GROUP_SPACES, N_SPACES, PRICE } from './board';
import { MAX_COUNTERS, act, canBuild, canMortgage, canSell, canUnmortgage, cloneState, copyState, type Action, type State, type TradeSide } from './rules';

/** Writes every player's chance of winning from position `s` into `out` and returns it. */
export type Judge = (s: State, out: Float64Array) => Float64Array;

/** What a computer remembers during one game: the trades it has offered, and whether it has offered one this turn. */
export interface Memory {
  /** Offers made, by proposer, partner and the spaces asked for, with how often. */
  offered: Map<string, number>;
  /** Per player: 1 once they have made an offer this turn. */
  offeredThisTurn: Uint8Array;
  /** Per player: spaces where they started a shortage auction this turn (not tried again until next turn). */
  auctionedThisTurn: Set<number>[];
}

/** A fresh memory for a game of `players` players. */
export const newMemory = (players: number): Memory => ({
  offered: new Map(), offeredThisTurn: new Uint8Array(players), auctionedThisTurn: Array.from({ length: players }, () => new Set<number>()),
});

/** How a computer decides, besides the judge. */
export interface DecideOptions {
  judge: Judge;
  /** The clock passed to `act` (ms; synthetic in headless games), which ends timed games. */
  now: number;
  memory: Memory;
  /** Gain in win chance an owner action (build, sell, mortgage, redeem) must bring over doing nothing. */
  margin: number;
  /** Gain in win chance a trade must bring, both to accept one and to offer one (for both sides). */
  tradeMargin: number;
  /** Whether this computer offers trades (it always answers them). */
  offers: boolean;
  /** Spread of random noise added to each option's value (Easy); 0 for none. */
  noise: number;
  random: () => number;
  /**
   * A cheap judge that shortlists options before `judge` rates them, or null to rate every
   * option with `judge`. Hard screens with Medium's evaluator (about 1 µs a position against
   * about 14 µs for the network): its network is a correction to that evaluator, so the
   * evaluator's best few owner actions usually include the network's best. With a shortlist of
   * five they did in about 80% of decisions in Hard's own games, and rating every option instead
   * changed the move in about 3%.
   */
  screen: Judge | null;
  /** Options the screen keeps for `judge` to rate. */
  shortlist: number;
  /** Whether offers are searched with the screen (and confirmed with `judge`) or with `judge` alone. */
  screenOffers: boolean;
}

/** The same options judged by the screen, without noise: for shortlisting. */
const screened = (o: DecideOptions): DecideOptions => ({ ...o, judge: o.screen!, noise: 0, screen: null });

const ROLL: Action = { type: 'roll' };
const END: Action = { type: 'end-turn' };
const BUY: Action = { type: 'buy' };
const DECLINE: Action = { type: 'decline' };
const PASS_BID: Action = { type: 'pass-bid' };
const ACCEPT: Action = { type: 'accept' };
const REJECT: Action = { type: 'reject' };
const PAY_DEBT: Action = { type: 'pay-debt' };
const BANKRUPT: Action = { type: 'bankrupt' };
const PAY_FINE: Action = { type: 'pay-fine' };
const USE_PASS: Action = { type: 'use-pass' };
/** Times one offer (same partner and spaces asked for) may be repeated in a game. */
const OFFER_REPEATS = 2;

// Scratch states for trying actions, one set per player count (copyState needs the same shape).
const scratchFor = new Map<number, State[]>();
const chances = new Float64Array(8);

function scratch(s: State, k: number): State {
  let list = scratchFor.get(s.out.length);
  if (!list) scratchFor.set(s.out.length, (list = []));
  while (list.length <= k) list.push(cloneState(s));
  return copyState(list[k], s);
}

/** `p`'s chance of winning from `s`, with the option's noise. */
export function value(s: State, p: number, o: DecideOptions): number {
  const v = o.judge(s, chances)[p];
  return o.noise ? v + o.noise * (o.random() + o.random() - 1) : v;
}

/** `p`'s value after trying `action` on a copy (scratch slot `k`), or -Infinity when the rules refuse it. */
export function tryAction(s: State, p: number, action: Action, o: DecideOptions, k = 0): number {
  const c = scratch(s, k);
  return act(c, p, action, o.now) ? value(c, p, o) : -Infinity;
}

/** One action for `p`, who must act now (`whoActs(s) === p`); always one `act` accepts. */
export function decide(s: State, p: number, o: DecideOptions): Action {
  if (s.trade && s.trade.to === p) return answer(s, p, o);
  switch (s.phase) {
    case 'auction': return bid(s, p, o);
    case 'debt': return raise(s, p, o);
    case 'buy': return buyOrAuction(s, p, o);
    case 'roll':
      o.memory.offeredThisTurn[p] = 0;
      o.memory.auctionedThisTurn[p].clear();
      return s.jail[p] >= 0 ? leaveSilkBoard(s, p, o) : ROLL;
    case 'act': {
      const manage = improve(s, p, o);
      if (manage) return manage;
      if (o.offers && !o.memory.offeredThisTurn[p]) {
        o.memory.offeredThisTurn[p] = 1;
        const offer = o.screen && o.screenOffers ? confirmOffer(s, p, bestOffer(s, p, screened(o)), o) : bestOffer(s, p, o);
        if (offer) return offer;
      }
      return END;
    }
    default: return END;
  }
}

/** The owner action that raises `p`'s chance the most, by at least the margin; null to stop. */
function improve(s: State, p: number, o: DecideOptions): Action | null {
  let candidates: Action[] = [];
  for (let i = 0; i < N_SPACES; i++) {
    if (s.owner[i] !== p) continue;
    if (canBuild(s, p, i)) candidates.push({ type: 'build', space: i });
    if (canSell(s, p, i)) candidates.push({ type: 'sell', space: i });
    if (canMortgage(s, p, i)) candidates.push({ type: 'mortgage', space: i });
    if (canUnmortgage(s, p, i)) candidates.push({ type: 'unmortgage', space: i });
  }
  const rate = (a: Action, by: DecideOptions) => (a.type === 'build' ? buildValue(s, p, a.space, by) : tryAction(s, p, a, by));
  if (o.screen && candidates.length > o.shortlist) {
    const so = screened(o);
    const scored = candidates.map((a) => [rate(a, so), a] as const).sort((x, y) => y[0] - x[0]);
    candidates = scored.slice(0, o.shortlist).map(([, a]) => a);
  }
  let bestValue = value(s, p, o) + o.margin, best: Action | null = null;
  for (const action of candidates) {
    const v = rate(action, o);
    if (v > bestValue) { bestValue = v; best = action; }
  }
  // A build that starts a shortage auction is tried once a turn: if the player then lets the
  // building go, trying again would start the same auction forever.
  if (best?.type === 'build') {
    const c = scratch(s, 0);
    if (act(c, p, best, o.now) && c.phase === 'auction') o.memory.auctionedThisTurn[p].add(best.space);
  }
  return best;
}

/**
 * `p`'s value after building at `i`. When the bank is short and building starts an auction for
 * the building, it is judged as winning that auction at the opening price with everyone else
 * passing (the best case, which the bidding then tests); -Infinity once tried this turn.
 */
export function buildValue(s: State, p: number, i: number, o: DecideOptions): number {
  const c = scratch(s, 0);
  if (!act(c, p, { type: 'build', space: i }, o.now)) return -Infinity;
  if (c.phase !== 'auction') return value(c, p, o);
  if (o.memory.auctionedThisTurn[p].has(i)) return -Infinity;
  if (!act(c, p, { type: 'bid', amount: c.auctionMin }, o.now)) return -Infinity;
  settleAuction(c, o);
  return value(c, p, o);
}

/** In debt: pay if possible, else sell or mortgage whatever costs the least chance, else go bankrupt. */
function raise(s: State, p: number, o: DecideOptions): Action {
  if (s.cash[p] >= s.debt) return PAY_DEBT;
  let bestValue = -Infinity, best: Action = BANKRUPT;
  for (let i = 0; i < N_SPACES; i++) {
    if (s.owner[i] !== p) continue;
    if (canSell(s, p, i)) { const a: Action = { type: 'sell', space: i }; const v = tryAction(s, p, a, o); if (v > bestValue) { bestValue = v; best = a; } }
    if (canMortgage(s, p, i)) { const a: Action = { type: 'mortgage', space: i }; const v = tryAction(s, p, a, o); if (v > bestValue) { bestValue = v; best = a; } }
  }
  return best;
}

/** At Silk Board: pay or use a pass when being free is worth more than staying (rent ahead, nothing to buy), else roll for doubles. */
function leaveSilkBoard(s: State, p: number, o: DecideOptions): Action {
  const leave = s.passes[p] ? USE_PASS : s.cash[p] >= 50 ? PAY_FINE : null;
  if (!leave) return ROLL;
  return tryAction(s, p, leave, o) > value(s, p, o) + o.margin ? leave : ROLL;
}

/** Buy when owning it beats a rival owning it at a discount (what an auction would likely give). */
function buyOrAuction(s: State, p: number, o: DecideOptions): Action {
  const i = s.pos[p];
  if (s.cash[p] < PRICE[i]) return DECLINE;
  const bought = tryAction(s, p, BUY, o);
  // The richest other player who could afford it at an auction discount.
  let rival = -1;
  for (let q = 0; q < s.out.length; q++) if (q !== p && !s.out[q] && (rival < 0 || s.cash[q] > s.cash[rival])) rival = q;
  const c = scratch(s, 1);
  const discount = Math.round(PRICE[i] * 0.7);
  if (rival >= 0 && c.cash[rival] >= discount) { c.owner[i] = rival; c.cash[rival] -= discount; }
  c.phase = 'act';
  return bought >= value(c, p, o) ? BUY : DECLINE;
}

/** Finishes the auction under way on `c` with everyone whose turn it is passing. */
function settleAuction(c: State, o: DecideOptions) {
  const space = c.auctionSpace, lot = c.auctionLot;
  for (let guard = 0; guard < 16 && c.phase === 'auction' && c.auctionSpace === space && c.auctionLot === lot; guard++) act(c, c.auctionTurn, PASS_BID, o.now);
}

/** `p`'s value if they bid `amount` and nobody bids again. */
export function winAt(s: State, p: number, amount: number, o: DecideOptions): number {
  const c = scratch(s, 2);
  if (!act(c, p, { type: 'bid', amount }, o.now)) return -Infinity;
  settleAuction(c, o);
  return value(c, p, o);
}

/**
 * `p`'s value if they drop out: the leader takes it at the current bid, or, with no bid yet, the
 * next bidder takes it at a discount.
 */
export function loseValue(s: State, p: number, o: DecideOptions): number {
  const c = scratch(s, 3);
  act(c, p, PASS_BID, o.now);
  if (c.phase === 'auction' && c.auctionSpace === s.auctionSpace && c.auctionLot === s.auctionLot && c.auctionLeader < 0) {
    const w = c.auctionTurn;
    const amount = c.auctionLot ? c.auctionMin : Math.max(c.auctionMin, Math.min(c.cash[w], Math.round(PRICE[c.auctionSpace] * 0.6)));
    if (!act(c, w, { type: 'bid', amount }, o.now)) act(c, w, PASS_BID, o.now);
  }
  settleAuction(c, o);
  return value(c, p, o);
}

/**
 * Bids up to a reservation price: the most at which winning still beats losing, found by
 * bisection. Raises by a step (a twentieth of the price, at least 10) rather than by 1, so
 * auctions between computers take a few rounds, not hundreds.
 */
function bid(s: State, p: number, o: DecideOptions): Action {
  const lowest = Math.max(s.auctionMin, s.auctionBid + 1);
  if (s.cash[p] < lowest) return PASS_BID;
  const lose = loseValue(s, p, o);
  if (winAt(s, p, lowest, o) < lose) return PASS_BID;
  let lo = lowest, hi = s.cash[p];
  if (winAt(s, p, hi, o) < lose) {
    while (hi - lo > 2) { const mid = (lo + hi) >> 1; if (winAt(s, p, mid, o) >= lose) lo = mid; else hi = mid; }
  } else lo = hi;
  const worth = s.auctionLot ? BUILD[s.auctionSpace] : PRICE[s.auctionSpace];
  const step = Math.max(10, Math.round(worth / 20));
  return { type: 'bid', amount: Math.min(lo, Math.max(lowest, s.auctionBid + step)) };
}

/** Accept a trade offered to `p` when it raises their chance by the trade margin. */
function answer(s: State, p: number, o: DecideOptions): Action {
  // Accepting is compared with declining, not with the position while the offer waits: in both
  // play goes back to the same player, so the judge sees the same turn and only the trade differs.
  if (tryAction(s, p, ACCEPT, o) > tryAction(s, p, REJECT, o, 1) + o.tradeMargin) return ACCEPT;
  return (o.offers && s.trade!.round < MAX_COUNTERS && counterOffer(s, p, o)) || REJECT;
}

/**
 * A counter to the offer `p` was just made: the same properties both ways, with the cash moved
 * to where the trade gains `p` the margin and still gains the other side the margin too (by `p`'s
 * judge of their view), found by bisection. Null when no amount works for both. Passes in the
 * original offer are left out.
 */
function counterOffer(s: State, p: number, o: DecideOptions): Action | null {
  const t = s.trade!, q = t.from;
  const give = t.take.spaces, take = t.give.spaces;
  if (!give.length && !take.length) return null;
  // Gains are measured from the position after declining, where play is back with the same player.
  const declined = scratch(s, 7);
  act(declined, p, REJECT, o.now);
  const base = Float64Array.from(o.judge(declined, chances).subarray(0, s.out.length));
  // Cash from p to q (negative: q pays p): q's gain rises with it, p's falls.
  const theyGain = (cash: number) => { const v = tradeValues(s, p, q, give, take, cash, o); return v ? v[1] - base[q] : -Infinity; };
  let lo = -s.cash[q], hi = s.cash[p];
  if (theyGain(hi) < o.tradeMargin) return null;
  if (theyGain(lo) >= o.tradeMargin) hi = lo;
  else while (hi - lo > 5) { const mid = Math.round((lo + hi) / 2); if (theyGain(mid) >= o.tradeMargin) hi = mid; else lo = mid; }
  const mine = tradeValues(s, p, q, give, take, hi, o);
  if (!mine || mine[0] - base[p] < o.tradeMargin) return null;
  return { type: 'counter', give: side(Math.max(0, hi), give), take: side(Math.max(0, -hi), take) };
}

const side = (cash: number, spaces: number[]): TradeSide => ({ cash, spaces, passes: 0 });

/** Whether `p` could trade space `i` now (no buildings anywhere in its group). */
function tradable(s: State, p: number, i: number): boolean {
  if (s.owner[i] !== p || !PRICE[i]) return false;
  const g = groupOf(i);
  if (g) for (const j of g) if (s.flats[j]) return false;
  return true;
}

const groupOf = (i: number) => (GROUP[i] >= 0 ? GROUP_SPACES[GROUP[i]] : null);

/**
 * Both players' values after the trade (`p` gives `give` and pays `cash`, negative to receive),
 * applied exactly by the rules (mortgage fees included); null when the rules refuse it.
 */
export function tradeValues(s: State, p: number, q: number, give: number[], take: number[], cash: number, o: DecideOptions): [number, number] | null {
  const c = scratch(s, 4);
  c.trade = { from: p, to: q, give: side(Math.max(0, cash), give), take: side(Math.max(0, -cash), take), round: 0 };
  if (!act(c, q, ACCEPT, o.now) || c.trade) return null;
  const v = o.judge(c, chances);
  return [v[p], v[q]];
}

/**
 * An offer found with the screen, kept only if `o.judge` agrees: it must gain the proposer the
 * trade margin and leave the partner at least half of it.
 */
function confirmOffer(s: State, p: number, offer: Action | null, o: DecideOptions): Action | null {
  if (!offer || offer.type !== 'propose') return null;
  const before = Float64Array.from(o.judge(s, chances).subarray(0, s.out.length));
  const after = tradeValues(s, p, offer.to, offer.give.spaces, offer.take.spaces, offer.give.cash - offer.take.cash, o);
  if (!after) return null;
  return after[0] - before[p] >= o.tradeMargin && after[1] - before[offer.to] >= o.tradeMargin / 2 ? offer : null;
}

/**
 * The best trade for `p` to offer: for each partner, asks for the spaces that would complete or
 * advance one of `p`'s groups, giving nothing, or the partner's missing pieces of their own
 * groups, or a lone property, with the cash found by bisection that leaves the partner just over
 * the trade margin (by `p`'s judge of their view). Null when no offer gains `p` the margin.
 */
function bestOffer(s: State, p: number, o: DecideOptions): Action | null {
  const base = o.judge(s, chances);
  const baseP = base[p];
  const baseOf = Float64Array.from(base);
  let best: Action | null = null, bestGain = o.tradeMargin;
  const mine: number[] = [];
  for (let i = 0; i < N_SPACES; i++) if (tradable(s, p, i)) mine.push(i);
  for (let q = 0; q < s.out.length; q++) {
    if (q === p || s.out[q]) continue;
    // What p might ask for: q's pieces of groups p already has a part of.
    const asks: number[][] = [];
    for (let g = 0; g < GROUP_SPACES.length; g++) {
      const spaces = GROUP_SPACES[g];
      let have = 0;
      const theirs: number[] = [];
      for (const i of spaces) { if (s.owner[i] === p) have++; else if (tradable(s, q, i)) theirs.push(i); }
      if (have && theirs.length) asks.push(theirs);
    }
    if (!asks.length) continue;
    // What p might give: nothing, q's missing pieces of q's groups, or a lone property of p's.
    const gives: number[][] = [[]];
    for (let g = 0; g < GROUP_SPACES.length; g++) {
      const spaces = GROUP_SPACES[g];
      let theirs = 0;
      const ours: number[] = [];
      for (const i of spaces) { if (s.owner[i] === q) theirs++; else if (mine.includes(i)) ours.push(i); }
      if (theirs && ours.length) gives.push(ours);
    }
    for (const i of mine) if (GROUP[i] < 0 || !GROUP_SPACES[GROUP[i]].some((j) => j !== i && s.owner[j] === p)) gives.push([i]);
    for (const take of asks) {
      const key = `${p}>${q}:${take.join(',')}`;
      if ((o.memory.offered.get(key) ?? 0) >= OFFER_REPEATS) continue;
      for (const give of gives.slice(0, 6)) {
        if (give.some((i) => take.includes(i))) continue;
        // Cash from p to q (negative: q pays p); q's gain rises with it.
        let lo = -s.cash[q], hi = s.cash[p];
        const top = tradeValues(s, p, q, give, take, hi, o);
        if (!top || top[1] - baseOf[q] < o.tradeMargin) continue;
        const bottom = tradeValues(s, p, q, give, take, lo, o);
        let at = hi, values = top;
        if (bottom && bottom[1] - baseOf[q] >= o.tradeMargin) { at = lo; values = bottom; } else {
          while (hi - lo > 5) {
            const mid = Math.round((lo + hi) / 2);
            const v = tradeValues(s, p, q, give, take, mid, o);
            if (v && v[1] - baseOf[q] >= o.tradeMargin) { hi = mid; values = v; } else lo = mid;
          }
          at = hi;
        }
        const gain = values[0] - baseP;
        if (gain > bestGain) {
          bestGain = gain;
          best = { type: 'propose', to: q, give: side(Math.max(0, at), give), take: side(Math.max(0, -at), take) };
        }
      }
    }
  }
  if (best && best.type === 'propose') {
    const key = `${p}>${best.to}:${best.take.spaces.join(',')}`;
    o.memory.offered.set(key, (o.memory.offered.get(key) ?? 0) + 1);
  }
  return best;
}

