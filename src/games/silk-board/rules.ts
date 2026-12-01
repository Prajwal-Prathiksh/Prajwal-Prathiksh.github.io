// Silk Board's rules: the game state, every action a player can take, and what each one does.
//
// `act(state, player, action, now, log)` is the single entry point. It checks the action against
// the rules and, when it is allowed, applies it to `state` in place and returns true; otherwise it
// changes nothing and returns false. The same function runs a game on one device, on a room's
// host phone (guests' actions arrive as commands and are checked here) and in headless games.
//
// Built for speed, because headless games (tests, and later training computer players) run
// millions of actions: per-player and per-space values live in typed arrays, nothing is
// deep-copied per action (`cloneState` copies on request, in a few array slices), and words are
// built only when the caller passes a `log` array. Dice and card shuffles come from a seeded
// generator kept in the state, so a game replays exactly from its seed and its actions.

import {
  BANK_FLATS, BANK_TOWERS, BUILD, DECK, GROUP, GROUP_SPACES, JAIL, JAIL_FINE, JAIL_TURNS, K, KIND, KISMAT_CARDS, LOTTERY_CARDS,
  METROS, METRO_RENT, MORTGAGE_INTEREST, N_SPACES, PARK_BONUS, PRICE, RENT, SALARY, SPACES, START, STARTING_CASH, TAX,
  TAX_RATE, TOWER, UTILITIES, UTILITY_FACTOR, money, type Card,
} from './board';

/** How a game ends, Cubbon Park, the bank and the finer points of the rules, chosen at setup. */
export interface Rules {
  /**
   * `last`: play until one player is left. `time`: after `minutes`, the richest player wins at the
   * end of a turn. `rounds`: the richest player wins once `rounds` rounds are over (see
   * `State.round`).
   */
  end: { kind: 'last' } | { kind: 'time'; minutes: number } | { kind: 'rounds'; rounds: number };
  /** `none`: a free rest; `pot`: taxes and fines collect there for whoever lands on it; `bonus`: a fixed payout. */
  park: 'none' | 'pot' | 'bonus';
  /**
   * How many flats and towers the bank holds; null means it never runs out. A tower takes the
   * bank's four flats back, and breaking one up needs four flats in the bank.
   */
  bank: { flats: number | null; towers: number | null };
  /**
   * When a limited bank cannot satisfy everyone who could build: `auction` sells each of the last
   * flats or towers to the highest bidder among them (the classic rule); `first` lets whoever
   * builds first have it.
   */
  shortage: 'auction' | 'first';
  /**
   * Going bankrupt to a player. `classic`: buildings are sold to the bank for half their cost and
   * the money goes to the creditor, who pays the bank 10% of the loan on each mortgaged property
   * they take over (returning any they cannot afford to the bank). `simple`: buildings are lost
   * and mortgaged property passes over free.
   */
  bankruptToPlayer: 'classic' | 'simple';
  /** Going bankrupt to the bank. `auction`: every property is auctioned at once, mortgages cleared (classic); `return`: they go back to the bank unsold. */
  bankruptToBank: 'auction' | 'return';
}

/** The classic bank: 32 flats and 12 towers. */
export const CLASSIC_BANK: Rules['bank'] = { flats: BANK_FLATS, towers: BANK_TOWERS };

/** The classic finer rules, as setup offers them by default. */
export const CLASSIC_RULES: Pick<Rules, 'bank' | 'shortage' | 'bankruptToPlayer' | 'bankruptToBank'> = {
  bank: CLASSIC_BANK, shortage: 'auction', bankruptToPlayer: 'classic', bankruptToBank: 'auction',
};

/**
 * Whose move it is and what they may do:
 * - `roll`: the current player rolls (or, at Silk Board, pays or uses a pass first);
 * - `buy`: they landed on an unowned space and buy it or send it to auction;
 * - `auction`: players bid in turn (`auctionTurn`) until one bidder is left, for a property or
 *   for one of the bank's last flats or towers (`auctionLot`);
 * - `act`: their move is done; they may build, mortgage or trade, then end the turn;
 * - `debt`: they owe `debt` and must raise it or go bankrupt;
 * - `over`: `winner` holds the winner.
 * Building, mortgaging and trading are allowed in `roll` and `act`.
 */
export type Phase = 'roll' | 'buy' | 'auction' | 'act' | 'debt' | 'over';

/** One side of a trade: what that player hands over. */
export interface TradeSide { cash: number; spaces: number[]; passes: number }
/**
 * A trade proposed by `from` to `to`, waiting for `to`'s answer: accept, decline, or a counter
 * (new terms going back the other way).
 */
export interface Trade {
  from: number; to: number; give: TradeSide; take: TradeSide;
  /** Counter-offers so far in this exchange: 0 for an opening offer. */
  round: number;
}

/** Counter-offers one exchange allows; after that the offer can only be accepted or declined. */
export const MAX_COUNTERS = 3;

/** The two decks, as indices: 0 Kismat, 1 Lottery. */
export const DECKS: Card[][] = [KISMAT_CARDS, LOTTERY_CARDS];
const PASS_CARD = DECKS.map((cards) => cards.findIndex((c) => c.effect.kind === 'pass'));

export interface State {
  rules: Rules;
  /** Seats, fixed for the game. */
  names: string[];
  tokens: string[];
  /** Per player: colour id (see colours.ts); empty when the game was made without colours, as headless games are. */
  colours: string[];
  /** Per player (lakhs). */
  cash: Int32Array;
  /** Per player: board index. */
  pos: Uint8Array;
  /** Per player: -1 when free, else failed attempts so far to roll out of Silk Board. */
  jail: Int8Array;
  /** Per player: green corridor passes held. */
  passes: Uint8Array;
  /** Per player: 1 once bankrupt. */
  out: Uint8Array;
  /** Per space: owner, or -1 for the bank. */
  owner: Int8Array;
  /** Per space: flats 0–4, or 5 for a tower. */
  flats: Uint8Array;
  /** Per space: 1 when mortgaged. */
  mortgaged: Uint8Array;
  current: number;
  phase: Phase;
  dice: [number, number] | null;
  /** Doubles rolled in a row this turn; the third sends the player to Silk Board. */
  doubles: number;
  /** The last roll was a double, so the player rolls again after this move. */
  again: boolean;
  /** Cubbon Park's pot (lakhs), when that rule is on. */
  pot: number;
  /** Per deck: card order (indices into the deck); `deckAt` is the next card. */
  deckOrder: Uint8Array[];
  deckAt: Uint8Array;
  /** Per deck: 1 while its green corridor pass is held by a player (then it is skipped). */
  passOut: Uint8Array;
  /**
   * The space being auctioned, or -1 with no auction. For a building lot it is the space the
   * builder asked for, where they place it if they win.
   */
  auctionSpace: number;
  /** What is up for auction: 0 the property, 1 a flat, 2 a tower from the bank's last stock. */
  auctionLot: number;
  /** The lowest bid allowed (lakhs): 1 for a property, the building's price for a building lot. */
  auctionMin: number;
  /** Properties still to auction after this one (a bankruptcy to the bank auctions them all). */
  auctionQueue: number[];
  /** After the last auction: 0 the current player carries on (`act`); 1 their turn ends (they went bankrupt); 2 they still have to roll (they built before rolling). */
  auctionThen: number;
  /** Highest bid so far (lakhs); 0 before the first. */
  auctionBid: number;
  /** Who made the highest bid, or -1. */
  auctionLeader: number;
  /** Bidders still in: bit p for player p. */
  auctionIn: number;
  /** Whose bid it is, or -1. */
  auctionTurn: number;
  trade: Trade | null;
  /** What the current player owes (lakhs), 0 with no debt, and to whom (-1: the bank). */
  debt: number;
  debtTo: number;
  /** The last card drawn, for the page: deck and card index, or -1. */
  cardDeck: number;
  cardIndex: number;
  /** The generator's state; every roll and shuffle advances it. */
  seed: number;
  /** When a timed game ends (ms since the epoch); 0 for the other endings. */
  endsAt: number;
  /**
   * Rounds completed. A round is over when play passes from the last seat still in back to the
   * first, so every player still in has had a turn (doubles' extra rolls are part of the turn).
   */
  round: number;
  /** The winner, or -1. */
  winner: number;
  /** What happened over the game, for the end-of-game summary; null when not recorded (see `newGame`). */
  stats: Stats | null;
}

/**
 * A game's statistics, kept by `act` when a game asks for them (the page does; headless games
 * and the computers' search copies do not). Plain arrays, so a snapshot carries them as JSON.
 * Per-player arrays are indexed by seat; money is in lakhs.
 */
export interface Stats {
  /** Player turns played so far. */
  turns: number;
  /** Per player, net worth at the start and after each turn: `worth[p][k]` after `k` turns (0 once out). */
  worth: number[][];
  rentPaid: number[];
  rentCollected: number[];
  taxPaid: number[];
  /** Times each player passed Majestic and collected the salary. */
  laps: number[];
  /** Times each player was sent to Silk Board. */
  jailed: number[];
  doubles: number[];
  /** Properties bought on landing, and won at auction, and what the auctions cost. */
  bought: number[];
  auctionsWon: number[];
  auctionSpend: number[];
  /** Flats and towers built (bought or won at auction). */
  built: number[];
  /** Trades each player took part in. */
  trades: number[];
  /** The turn each player went bankrupt on, or -1. */
  outTurn: number[];
  /** Per space: landings, and rent charged there. */
  landings: number[];
  spaceRent: number[];
}

function newStats(s: State): Stats {
  const n = s.out.length, zeros = () => new Array<number>(n).fill(0);
  return {
    turns: 0, worth: Array.from({ length: n }, (_, p) => [netWorth(s, p)]), rentPaid: zeros(), rentCollected: zeros(), taxPaid: zeros(),
    laps: zeros(), jailed: zeros(), doubles: zeros(), bought: zeros(), auctionsWon: zeros(), auctionSpend: zeros(), built: zeros(),
    trades: zeros(), outTurn: new Array<number>(n).fill(-1), landings: new Array<number>(N_SPACES).fill(0), spaceRent: new Array<number>(N_SPACES).fill(0),
  };
}

/** Appends every player's net worth to the statistics' series. */
function sampleWorth(s: State) {
  const st = s.stats;
  if (st) for (let p = 0; p < s.out.length; p++) st.worth[p].push(s.out[p] ? 0 : netWorth(s, p));
}

/** Everything a player can do; `act` decides whether it is allowed now. */
export type Action =
  | { type: 'roll' }
  | { type: 'pay-fine' }
  | { type: 'use-pass' }
  | { type: 'buy' }
  | { type: 'decline' }
  | { type: 'bid'; amount: number }
  | { type: 'pass-bid' }
  | { type: 'build'; space: number }
  | { type: 'sell'; space: number }
  | { type: 'mortgage'; space: number }
  | { type: 'unmortgage'; space: number }
  | { type: 'propose'; to: number; give: TradeSide; take: TradeSide }
  /** Answer the trade offered to this player with new terms: `give` is what they hand over, `take` what they ask for. */
  | { type: 'counter'; give: TradeSide; take: TradeSide }
  | { type: 'accept' }
  | { type: 'reject' }
  | { type: 'pay-debt' }
  | { type: 'bankrupt' }
  | { type: 'end-turn' };

// ---- Random numbers ----

/** Mulberry32, advancing `s.seed`: a number in [0, 1). */
function random(s: State): number {
  s.seed = (s.seed + 0x6d2b79f5) | 0;
  let t = s.seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function shuffle(s: State, order: Uint8Array) {
  for (let i = 0; i < order.length; i++) order[i] = i;
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random(s) * (i + 1));
    const t = order[i]; order[i] = order[j]; order[j] = t;
  }
}

// ---- Setting up, copying and sending ----

/**
 * A new game for `players` (name, token and optionally colour each), seated in the given order.
 * `stats` keeps statistics for the end-of-game summary (see `Stats`); headless games leave it off.
 */
export function newGame(players: { name: string; token: string; colour?: string }[], rules: Rules, seed: number, now: number, stats = false): State {
  const n = players.length;
  const s: State = {
    rules, names: players.map((p) => p.name), tokens: players.map((p) => p.token), colours: players.map((p) => p.colour ?? ''),
    cash: new Int32Array(n).fill(STARTING_CASH), pos: new Uint8Array(n).fill(START), jail: new Int8Array(n).fill(-1),
    passes: new Uint8Array(n), out: new Uint8Array(n),
    owner: new Int8Array(N_SPACES).fill(-1), flats: new Uint8Array(N_SPACES), mortgaged: new Uint8Array(N_SPACES),
    current: 0, phase: 'roll', dice: null, doubles: 0, again: false, pot: 0,
    deckOrder: DECKS.map((cards) => new Uint8Array(cards.length)), deckAt: new Uint8Array(2), passOut: new Uint8Array(2),
    auctionSpace: -1, auctionLot: 0, auctionMin: 1, auctionQueue: [], auctionThen: 0, auctionBid: 0, auctionLeader: -1, auctionIn: 0, auctionTurn: -1, trade: null,
    debt: 0, debtTo: -1, cardDeck: -1, cardIndex: -1,
    seed: seed | 0, endsAt: rules.end.kind === 'time' ? now + rules.end.minutes * 60_000 : 0, round: 0, winner: -1, stats: null,
  };
  for (const order of s.deckOrder) shuffle(s, order);
  if (stats) s.stats = newStats(s);
  return s;
}

const ARRAYS = ['cash', 'pos', 'jail', 'passes', 'out', 'owner', 'flats', 'mortgaged', 'deckAt', 'passOut'] as const;

/** An independent copy of `s` (typed arrays sliced, the rest copied), for keeping a snapshot. */
export function cloneState(s: State): State {
  const c = {
    ...s, names: [...s.names], tokens: [...s.tokens], colours: [...s.colours], deckOrder: s.deckOrder.map((d) => d.slice()),
    dice: s.dice && ([...s.dice] as [number, number]), trade: s.trade && structuredClone(s.trade), auctionQueue: [...s.auctionQueue],
    stats: s.stats && structuredClone(s.stats),
  } as State;
  for (const key of ARRAYS) (c as unknown as Record<string, unknown>)[key] = s[key].slice();
  return c;
}

/**
 * Makes `into` equal to `from` without allocating (beyond a pending auction queue), for search
 * loops that try many actions from one position. `into` must come from `cloneState` of the same
 * game (same number of players). The copy keeps no statistics. The dice, trade, rules, names, tokens and colours are shared, not copied: `act`
 * replaces them rather than changing them in place. Keep this in step with `State`; the smoke
 * test compares it with `cloneState`.
 */
export function copyState(into: State, from: State): State {
  into.rules = from.rules; into.names = from.names; into.tokens = from.tokens; into.colours = from.colours;
  into.cash.set(from.cash); into.pos.set(from.pos); into.jail.set(from.jail); into.passes.set(from.passes); into.out.set(from.out);
  into.owner.set(from.owner); into.flats.set(from.flats); into.mortgaged.set(from.mortgaged);
  into.deckOrder[0].set(from.deckOrder[0]); into.deckOrder[1].set(from.deckOrder[1]);
  into.deckAt.set(from.deckAt); into.passOut.set(from.passOut);
  into.current = from.current; into.phase = from.phase; into.dice = from.dice; into.doubles = from.doubles; into.again = from.again;
  into.pot = from.pot;
  into.auctionSpace = from.auctionSpace; into.auctionLot = from.auctionLot; into.auctionMin = from.auctionMin;
  // `act` shifts the queue in place, so `into` needs its own.
  if (from.auctionQueue.length) into.auctionQueue = from.auctionQueue.slice();
  else if (into.auctionQueue.length) into.auctionQueue = [];
  into.auctionThen = from.auctionThen; into.auctionBid = from.auctionBid; into.auctionLeader = from.auctionLeader;
  into.auctionIn = from.auctionIn; into.auctionTurn = from.auctionTurn;
  into.trade = from.trade; into.debt = from.debt; into.debtTo = from.debtTo;
  into.cardDeck = from.cardDeck; into.cardIndex = from.cardIndex;
  into.seed = from.seed; into.endsAt = from.endsAt; into.round = from.round; into.winner = from.winner;
  // Search copies try actions that never happen; they keep no statistics.
  into.stats = null;
  return into;
}

/** `s` as plain JSON-safe data (typed arrays as number arrays), for room snapshots and saves. */
export function toPlain(s: State): Record<string, unknown> {
  const plain: Record<string, unknown> = { ...s, deckOrder: s.deckOrder.map((d) => Array.from(d)) };
  for (const key of ARRAYS) plain[key] = Array.from(s[key]);
  return plain;
}

/** A State from `toPlain`'s output. It trusts the shape: the host makes it, and guests only show it. */
export function fromPlain(plain: Record<string, unknown>): State {
  const p = plain as unknown as Record<string, number[]> & State;
  return {
    ...p,
    cash: Int32Array.from(p.cash), pos: Uint8Array.from(p.pos), jail: Int8Array.from(p.jail), passes: Uint8Array.from(p.passes),
    out: Uint8Array.from(p.out), owner: Int8Array.from(p.owner), flats: Uint8Array.from(p.flats),
    mortgaged: Uint8Array.from(p.mortgaged), deckAt: Uint8Array.from(p.deckAt), passOut: Uint8Array.from(p.passOut),
    deckOrder: (p.deckOrder as unknown as number[][]).map((d) => Uint8Array.from(d)),
  };
}

// ---- Reading the state ----

/** The owner of every locality in `group`, when one player holds them all; otherwise -1. */
export function groupOwner(s: State, group: number): number {
  const spaces = GROUP_SPACES[group];
  const o = s.owner[spaces[0]];
  for (let k = 1; k < spaces.length; k++) if (s.owner[spaces[k]] !== o) return -1;
  return o;
}
function countOwned(s: State, p: number, of: Uint8Array) {
  let n = 0;
  for (let k = 0; k < of.length; k++) if (s.owner[of[k]] === p) n++;
  return n;
}
/** Flats (towers excluded) and towers standing on the board. */
/**
 * A player's total worth as the classic income tax counts it: cash, the printed price of every
 * property they own (mortgaged or not) and what every building on them cost.
 */
export function taxWorth(s: State, p: number): number {
  let worth = s.cash[p];
  for (let i = 0; i < N_SPACES; i++) {
    if (s.owner[i] !== p) continue;
    worth += PRICE[i] + (s.flats[i] === TOWER ? 5 : s.flats[i]) * BUILD[i];
  }
  return worth;
}

/** What tax space `i` charges player `p` now: its fixed amount, or its share of their worth when that is less (whole lakhs). */
export function taxDue(s: State, p: number, i: number): number {
  return TAX_RATE[i] ? Math.min(TAX[i], Math.round(TAX_RATE[i] * taxWorth(s, p))) : TAX[i];
}

/** Flats and towers left in the bank; null for a bank that never runs out. */
export function bankLeft(s: State): { flats: number | null; towers: number | null } {
  const [flats, towers] = buildingsUsed(s);
  const b = s.rules.bank;
  return { flats: b.flats === null ? null : b.flats - flats, towers: b.towers === null ? null : b.towers - towers };
}

function buildingsUsed(s: State): [number, number] {
  let flats = 0;
  let towers = 0;
  for (let i = 0; i < N_SPACES; i++) { const f = s.flats[i]; if (f === TOWER) towers++; else flats += f; }
  return [flats, towers];
}
function alive(s: State) {
  let n = 0;
  for (let p = 0; p < s.out.length; p++) if (!s.out[p]) n++;
  return n;
}

/** Rent (lakhs) for `lander` landing on `i`, given the dice total; 0 when unowned, mortgaged or their own. */
export function rentFor(s: State, i: number, lander: number, diceTotal: number): number {
  const o = s.owner[i];
  if (o < 0 || o === lander || s.mortgaged[i]) return 0;
  const kind = KIND[i];
  if (kind === K.metro) return METRO_RENT[countOwned(s, o, METROS)];
  if (kind === K.utility) return diceTotal * UTILITY_FACTOR[countOwned(s, o, UTILITIES)];
  const f = s.flats[i];
  if (f) return RENT[i * 6 + f];
  // A whole group, none of it mortgaged, doubles the rent with no flats.
  const g = GROUP[i];
  let full = groupOwner(s, g) === o;
  if (full) for (const j of GROUP_SPACES[g]) if (s.mortgaged[j]) { full = false; break; }
  return RENT[i * 6] * (full ? 2 : 1);
}

/** What `p` would have after selling everything: cash, properties (half when mortgaged) and buildings at half cost. */
export function netWorth(s: State, p: number): number {
  let worth = s.cash[p];
  for (let i = 0; i < N_SPACES; i++) {
    if (s.owner[i] !== p) continue;
    worth += s.mortgaged[i] ? PRICE[i] / 2 : PRICE[i];
    worth += s.flats[i] * BUILD[i] / 2;
  }
  return worth;
}

// ---- What is allowed now (shared by `act` and the page, which greys out the rest) ----

/** The current player between rolls, free to build, mortgage and trade. */
const managing = (s: State, p: number) => p === s.current && (s.phase === 'roll' || s.phase === 'act') && !s.trade;
const inDebt = (s: State, p: number) => p === s.current && s.phase === 'debt';

/** True when the board lets `p` add a flat (or, on four flats, a tower) at `i`: whole group, none mortgaged, built evenly. Turn, cash and bank stock aside. */
function buildable(s: State, p: number, i: number): boolean {
  if (KIND[i] !== K.locality || s.owner[i] !== p || s.flats[i] >= TOWER) return false;
  const g = GROUP[i];
  if (groupOwner(s, g) !== p) return false;
  let least = TOWER;
  for (const j of GROUP_SPACES[g]) { if (s.mortgaged[j]) return false; least = Math.min(least, s.flats[j]); }
  // Even building: never more than one flat ahead of the rest of the group.
  return s.flats[i] <= least;
}

/** True when `p` may add a flat (or, on four flats, a tower) at `i` now. */
export function canBuild(s: State, p: number, i: number): boolean {
  if (!managing(s, p) || s.cash[p] < BUILD[i] || !buildable(s, p, i)) return false;
  const left = bankLeft(s);
  return s.flats[i] === 4 ? left.towers === null || left.towers > 0 : left.flats === null || left.flats > 0;
}

/** Where `p` could put a flat (tower: one on four flats) and afford it, cheapest first; -1 if nowhere. */
function buildSpot(s: State, p: number, tower: boolean): number {
  let best = -1;
  for (let i = 0; i < N_SPACES; i++) {
    if (!buildable(s, p, i) || (s.flats[i] === 4) !== tower || s.cash[p] < BUILD[i]) continue;
    if (best < 0 || BUILD[i] < BUILD[best]) best = i;
  }
  return best;
}

/** What taking over mortgaged spaces costs: 10% of each loan, paid to the bank at once. */
export const mortgageFee = (spaces: readonly number[], mortgaged: ArrayLike<number>) =>
  spaces.reduce((t, i) => t + (mortgaged[i] ? Math.ceil(PRICE[i] / 2 * MORTGAGE_INTEREST) : 0), 0);

/** True when `p` may sell one building at `i` back to the bank now. */
export function canSell(s: State, p: number, i: number): boolean {
  if (s.owner[i] !== p || s.flats[i] === 0 || !(managing(s, p) || inDebt(s, p))) return false;
  let most = 0;
  for (const j of GROUP_SPACES[GROUP[i]]) most = Math.max(most, s.flats[j]);
  // Even selling: only from the most built-up localities; breaking a tower needs four flats in the bank.
  if (s.flats[i] < most) return false;
  const flats = bankLeft(s).flats;
  return s.flats[i] !== TOWER || flats === null || flats >= 4;
}

/** True when `p` may mortgage `i` now: theirs, not mortgaged, and no buildings anywhere in its group. */
export function canMortgage(s: State, p: number, i: number): boolean {
  if (s.owner[i] !== p || s.mortgaged[i] || !(managing(s, p) || inDebt(s, p))) return false;
  const g = GROUP[i];
  if (g >= 0) for (const j of GROUP_SPACES[g]) if (s.flats[j]) return false;
  return true;
}

/** What paying off the mortgage on `i` costs: the loan plus interest. */
export const unmortgageCost = (i: number) => Math.ceil(PRICE[i] / 2 * (1 + MORTGAGE_INTEREST));
export const canUnmortgage = (s: State, p: number, i: number) =>
  s.owner[i] === p && s.mortgaged[i] === 1 && managing(s, p) && s.cash[p] >= unmortgageCost(i);

/** The player who must act next: the auction's bidder, a trade's recipient, or the current player. */
export function whoActs(s: State): number {
  if (s.phase === 'auction') return s.auctionTurn;
  if (s.trade) return s.trade.to;
  return s.current;
}

// ---- Moving money ----

type Log = string[] | null | undefined;

/**
 * `p` pays `amount` to `to` (a player, or -1 for the bank; `tax` sends bank payments to Cubbon
 * Park's pot when that rule is on). Without the cash, the game waits in `debt` for them to raise
 * it or go bankrupt.
 */
function pay(s: State, p: number, amount: number, to: number, tax: boolean, log: Log) {
  if (amount <= 0) return;
  if (s.cash[p] >= amount) {
    s.cash[p] -= amount;
    if (to >= 0) s.cash[to] += amount;
    else if (tax && s.rules.park === 'pot') s.pot += amount;
    return;
  }
  s.debt = amount;
  s.debtTo = to;
  s.phase = 'debt';
  log?.push(`${s.names[p]} owes ${money(amount)} and has ${money(s.cash[p])}: raise the money or go bankrupt.`);
}

/** Hands everything `p` owns to `to` (or back to the bank, -1) and takes them out of the game. */
/**
 * `p` goes bankrupt to `to` (a player, or -1 for the bank), as the rules choose (see
 * `Rules.bankruptToPlayer` and `bankruptToBank`). Returns true when the bank's auctions of their
 * property have started, which then end the turn themselves.
 */
function goBankrupt(s: State, p: number, to: number, log: Log): boolean {
  const classic = to >= 0 ? s.rules.bankruptToPlayer === 'classic' : s.rules.bankruptToBank === 'auction';
  let buildings = 0;
  const spaces: number[] = [];
  for (let i = 0; i < N_SPACES; i++) {
    if (s.owner[i] !== p) continue;
    buildings += (s.flats[i] === TOWER ? 5 : s.flats[i]) * BUILD[i] / 2;
    s.flats[i] = 0;
    spaces.push(i);
    if (to < 0) { s.owner[i] = -1; s.mortgaged[i] = 0; } else s.owner[i] = to;
  }
  if (to >= 0) {
    s.cash[to] += s.cash[p] + (classic ? buildings : 0);
    s.passes[to] += s.passes[p];
  } else if (s.passes[p]) s.passOut.fill(0);
  s.cash[p] = 0;
  s.passes[p] = 0;
  s.out[p] = 1;
  s.debt = 0;
  if (s.stats) s.stats.outTurn[p] = s.stats.turns;
  log?.push(`${s.names[p]} is bankrupt${to < 0 ? '' : `; ${s.names[to]} takes everything${classic && buildings ? `, with ${money(buildings)} for the buildings` : ''}`}.`);
  if (to >= 0 && classic) {
    // The creditor pays 10% on each mortgage they take over; a property they cannot pay for goes back to the bank.
    for (const i of spaces) {
      if (!s.mortgaged[i]) continue;
      const fee = mortgageFee([i], s.mortgaged);
      if (s.cash[to] >= fee) { s.cash[to] -= fee; log?.push(`${s.names[to]} pays ${money(fee)} interest on ${SPACES[i].name}'s mortgage.`); }
      else { s.owner[i] = -1; s.mortgaged[i] = 0; log?.push(`${SPACES[i].name} goes back to the bank.`); }
    }
  }
  if (alive(s) === 1) { finish(s, s.out.indexOf(0), log); return false; }
  if (to < 0 && classic && spaces.length) {
    startAuction(s, spaces[0], log);
    s.auctionQueue = spaces.slice(1);
    s.auctionThen = 1;
    return true;
  }
  return false;
}

function finish(s: State, winner: number, log: Log) {
  s.phase = 'over';
  s.winner = winner;
  sampleWorth(s);
  log?.push(`${s.names[winner]} wins!`);
}

// ---- Moving around the board ----

function moveTo(s: State, p: number, to: number, log: Log) {
  if (to < s.pos[p]) {
    s.cash[p] += SALARY;
    if (s.stats) s.stats.laps[p]++;
    log?.push(`${s.names[p]} passes Majestic and collects ${money(SALARY)}.`);
  }
  s.pos[p] = to;
}

function sendToJail(s: State, p: number, log: Log) {
  if (s.stats) s.stats.jailed[p]++;
  s.pos[p] = JAIL;
  s.jail[p] = 0;
  s.again = false;
  s.doubles = 0;
  s.phase = 'act';
  log?.push(`${s.names[p]} is stuck at Silk Board.`);
}

/** Resolves landing on the current player's space. `factor` doubles metro fares, or sets the utility multiplier, after a card move. */
/**
 * Settles the current player's landing. `factor` multiplies a metro's fare or, for a utility,
 * the dice (sent by a card); `roll` is the dice total to use instead of the turn's roll.
 */
function land(s: State, log: Log, factor = 0, roll = 0) {
  const p = s.current;
  const i = s.pos[p];
  const kind = KIND[i];
  const total = roll || (s.dice ? s.dice[0] + s.dice[1] : 7);
  s.phase = 'act';
  const st = s.stats;
  if (st) st.landings[i]++;
  if (PRICE[i]) {
    const o = s.owner[i];
    if (o < 0) { s.phase = 'buy'; return; }
    let rent = rentFor(s, i, p, total);
    if (factor && rent) rent = kind === K.metro ? rent * factor : kind === K.utility ? total * factor : rent;
    if (rent) {
      if (st) { st.rentPaid[p] += rent; st.rentCollected[o] += rent; st.spaceRent[i] += rent; }
      log?.push(`${s.names[p]} pays ${money(rent)} rent to ${s.names[o]} for ${SPACES[i].name}.`);
      pay(s, p, rent, o, false, log);
    }
    return;
  }
  if (kind === K.tax) {
    const due = taxDue(s, p, i);
    const how = due < TAX[i] ? ` (${Math.round(TAX_RATE[i] * 100)}% of ${money(taxWorth(s, p))})` : '';
    if (st) st.taxPaid[p] += due;
    log?.push(`${s.names[p]} pays ${SPACES[i].name}: ${money(due)}${how}.`);
    pay(s, p, due, -1, true, log);
    return;
  }
  if (kind === K.goToJail) { sendToJail(s, p, log); return; }
  if (kind === K.park) {
    const prize = s.rules.park === 'pot' ? s.pot : s.rules.park === 'bonus' ? PARK_BONUS : 0;
    if (prize) {
      s.cash[p] += prize;
      if (s.rules.park === 'pot') s.pot = 0;
      log?.push(`${s.names[p]} relaxes in Cubbon Park and collects ${money(prize)}.`);
    }
    return;
  }
  if (kind === K.card) draw(s, DECK[i], log);
}

function draw(s: State, d: number, log: Log) {
  const order = s.deckOrder[d];
  let index = order[s.deckAt[d]];
  s.deckAt[d] = (s.deckAt[d] + 1) % order.length;
  // A pass held by a player is out of the deck: draw the next card instead.
  if (index === PASS_CARD[d] && s.passOut[d]) { index = order[s.deckAt[d]]; s.deckAt[d] = (s.deckAt[d] + 1) % order.length; }
  const card = DECKS[d][index];
  const p = s.current;
  s.cardDeck = d;
  s.cardIndex = index;
  log?.push(`${s.names[p]} draws: ${card.text}`);
  const e = card.effect;
  switch (e.kind) {
    case 'pass': s.passes[p]++; s.passOut[d] = 1; break;
    case 'collect': s.cash[p] += e.amount; break;
    case 'pay': pay(s, p, e.amount, -1, true, log); break;
    case 'collect-each':
      // Each pays what they can: a gift is not a debt that could bankrupt them.
      for (let q = 0; q < s.out.length; q++) {
        if (q === p || s.out[q]) continue;
        const given = Math.min(e.amount, s.cash[q]);
        s.cash[q] -= given;
        s.cash[p] += given;
      }
      break;
    case 'pay-each': {
      const others = alive(s) - 1;
      if (s.cash[p] >= e.amount * others) {
        for (let q = 0; q < s.out.length; q++) if (q !== p && !s.out[q]) { s.cash[p] -= e.amount; s.cash[q] += e.amount; }
      } else pay(s, p, e.amount * others, -1, false, log);
      break;
    }
    case 'repairs': {
      let cost = 0;
      for (let i = 0; i < N_SPACES; i++) if (s.owner[i] === p) cost += s.flats[i] === TOWER ? e.perTower : s.flats[i] * e.perFlat;
      pay(s, p, cost, -1, true, log);
      break;
    }
    case 'jail': sendToJail(s, p, log); break;
    case 'move-to': moveTo(s, p, e.to, log); land(s, log); break;
    case 'move-by': s.pos[p] = (s.pos[p] + e.steps + N_SPACES) % N_SPACES; land(s, log); break;
    case 'nearest-metro': case 'nearest-utility': {
      const kind = e.kind === 'nearest-metro' ? K.metro : K.utility;
      let to = s.pos[p];
      do to = (to + 1) % N_SPACES; while (KIND[to] !== kind);
      moveTo(s, p, to, log);
      if (kind === K.utility && s.owner[to] >= 0 && s.owner[to] !== p && !s.mortgaged[to]) {
        // As on the classic card: throw the dice again and pay ten times what they show.
        const d1 = 1 + Math.floor(random(s) * 6), d2 = 1 + Math.floor(random(s) * 6);
        log?.push(`${s.names[p]} throws ${d1} and ${d2} for the bill.`);
        land(s, log, 10, d1 + d2);
      } else land(s, log, kind === K.metro ? 2 : 10);
      break;
    }
  }
}

// ---- Turns ----

/** The player still in with the highest net worth (the lowest seat on a tie): who wins when a game is stopped. */
function richestStanding(s: State): number {
  let best = -1;
  for (let q = 0; q < s.out.length; q++) if (!s.out[q] && (best < 0 || netWorth(s, q) > netWorth(s, best))) best = q;
  return best;
}

/**
 * Passes the turn on (or gives a double's extra roll), ends a timed game whose time is up, and
 * ends a game of so many rounds when its last round is over.
 */
function endTurn(s: State, now: number, log: Log) {
  const p = s.current;
  if (s.again && !s.out[p] && s.jail[p] < 0) {
    s.phase = 'roll';
    s.again = false;
    log?.push(`${s.names[p]} rolled a double and goes again.`);
    return;
  }
  if (s.endsAt && now >= s.endsAt) {
    log?.push('Time is up: the richest player wins.');
    finish(s, richestStanding(s), log);
    return;
  }
  if (s.stats) { s.stats.turns++; sampleWorth(s); }
  const before = s.current;
  do s.current = (s.current + 1) % s.out.length; while (s.out[s.current]);
  // Moving to a lower seat means play went round past the last seat: a round is over.
  if (s.current <= before) {
    s.round++;
    if (s.rules.end.kind === 'rounds' && s.round >= s.rules.end.rounds) {
      s.current = before;
      log?.push(`Round ${s.round} was the last: the richest player wins.`);
      finish(s, richestStanding(s), log);
      return;
    }
  }
  s.phase = 'roll';
  s.dice = null;
  s.doubles = 0;
  s.again = false;
  s.cardIndex = -1;
}

/** The next bidder after `from` still in the auction, or -1 when none. */
function nextBidder(s: State, from: number): number {
  const n = s.out.length;
  for (let k = 1; k <= n; k++) { const q = (from + k) % n; if (s.auctionIn & (1 << q)) return q; }
  return -1;
}

function startAuction(s: State, space: number, log: Log) {
  s.auctionSpace = space;
  s.auctionLot = 0;
  s.auctionMin = 1;
  s.auctionBid = 0;
  s.auctionLeader = -1;
  s.auctionIn = 0;
  for (let q = 0; q < s.out.length; q++) if (!s.out[q]) s.auctionIn |= 1 << q;
  s.phase = 'auction';
  // Bidding starts with the player after the one who declined, and they may bid too.
  s.auctionTurn = nextBidder(s, s.current);
  log?.push(`${SPACES[space].name} goes to auction.`);
}

/**
 * Building shortage: when `p` builds at `i` and the bank cannot supply everyone who could build
 * the same kind of building, that building goes to auction among them, opening at its price.
 * Returns true when an auction started.
 */
function shortageAuction(s: State, p: number, i: number, log: Log): boolean {
  if (s.rules.shortage !== 'auction') return false;
  const tower = s.flats[i] === 4;
  const left = tower ? bankLeft(s).towers : bankLeft(s).flats;
  if (left === null) return false;
  let bidders = 1 << p, n = 1;
  for (let q = 0; q < s.out.length; q++) if (q !== p && !s.out[q] && buildSpot(s, q, tower) >= 0) { bidders |= 1 << q; n++; }
  if (n <= left) return false;
  s.auctionSpace = i;
  s.auctionLot = tower ? 2 : 1;
  s.auctionMin = BUILD[i];
  s.auctionBid = 0;
  s.auctionLeader = -1;
  s.auctionIn = bidders;
  s.auctionTurn = p;
  s.auctionThen = s.phase === 'roll' ? 2 : 0;
  s.phase = 'auction';
  log?.push(`The bank is down to its last ${tower ? 'towers' : 'flats'}: ${tower ? 'a tower' : 'a flat'} goes to auction.`);
  return true;
}

/**
 * Ends the auction when only the leader is left (or everyone passed without a bid), then starts
 * the next queued one or hands play back; otherwise moves to the next bidder.
 */
function advanceAuction(s: State, from: number, now: number, log: Log) {
  const onlyLeader = s.auctionLeader >= 0 && s.auctionIn === 1 << s.auctionLeader;
  if (s.auctionIn !== 0 && !onlyLeader) { s.auctionTurn = nextBidder(s, from); return; }
  const i = s.auctionSpace, w = s.auctionLeader;
  if (s.auctionLot) {
    const tower = s.auctionLot === 2;
    // The winner builds where they asked (the builder) or on their own cheapest place for it.
    const at = w === s.current ? i : w >= 0 ? buildSpot(s, w, tower) : -1;
    if (w >= 0 && at >= 0) {
      s.cash[w] -= s.auctionBid;
      s.flats[at] = tower ? TOWER : s.flats[at] + 1;
      if (s.stats) { s.stats.built[w]++; s.stats.auctionsWon[w]++; s.stats.auctionSpend[w] += s.auctionBid; }
      log?.push(`${s.names[w]} wins ${tower ? 'the tower' : 'the flat'} for ${money(s.auctionBid)} and builds in ${SPACES[at].name}.`);
    } else log?.push(`Nobody bid; the ${tower ? 'tower stays' : 'flat stays'} with the bank.`);
  } else if (w >= 0) {
    s.cash[w] -= s.auctionBid;
    s.owner[i] = w;
    if (s.stats) { s.stats.auctionsWon[w]++; s.stats.auctionSpend[w] += s.auctionBid; }
    log?.push(`${s.names[w]} wins ${SPACES[i].name} for ${money(s.auctionBid)}.`);
  } else log?.push(`Nobody bid; ${SPACES[i].name} stays with the bank.`);
  s.auctionSpace = -1;
  s.auctionTurn = -1;
  s.auctionLot = 0;
  const next = s.auctionQueue.shift();
  if (next !== undefined) { startAuction(s, next, log); return; }
  const then = s.auctionThen;
  s.auctionThen = 0;
  s.phase = then === 2 ? 'roll' : 'act';
  if (then === 1) { s.again = false; endTurn(s, now, log); }
}

function validSide(s: State, p: number, side: TradeSide) {
  if (!Number.isInteger(side.cash) || side.cash < 0 || side.cash > s.cash[p]) return false;
  if (!Number.isInteger(side.passes) || side.passes < 0 || side.passes > s.passes[p]) return false;
  if (!Array.isArray(side.spaces) || new Set(side.spaces).size !== side.spaces.length) return false;
  for (const i of side.spaces) {
    if (!Number.isInteger(i) || i < 0 || i >= N_SPACES || s.owner[i] !== p) return false;
    // Buildings must be sold off a group before any of it changes hands.
    if (GROUP[i] >= 0) for (const j of GROUP_SPACES[GROUP[i]]) if (s.flats[j]) return false;
  }
  return true;
}
const emptySide = (t: TradeSide) => !t.cash && !t.passes && !t.spaces.length;

/** Whether both players can pay the 10% on mortgaged places they would receive, after the cash changes hands. */
function feesAffordable(s: State, from: number, to: number, give: TradeSide, take: TradeSide): boolean {
  return s.cash[from] - give.cash + take.cash >= mortgageFee(take.spaces, s.mortgaged)
    && s.cash[to] - take.cash + give.cash >= mortgageFee(give.spaces, s.mortgaged);
}

/** `p` pays the bank 10% of the loan on each mortgaged place they just received (the classic rule); they stay mortgaged. */
function payMortgageFee(s: State, p: number, spaces: number[], log: Log) {
  const fee = mortgageFee(spaces, s.mortgaged);
  if (!fee) return;
  s.cash[p] -= fee;
  log?.push(`${s.names[p]} pays the bank ${money(fee)} interest on the mortgages they took over.`);
}

function handOver(s: State, from: number, to: number, side: TradeSide) {
  s.cash[from] -= side.cash;
  s.cash[to] += side.cash;
  s.passes[from] -= side.passes;
  s.passes[to] += side.passes;
  for (const i of side.spaces) s.owner[i] = to;
}

/**
 * Applies `action` by `player` to `s` in place and returns true, or returns false and changes
 * nothing when it is not allowed now. `now` (ms since the epoch) decides whether a timed game is
 * over at the end of a turn; `log`, when given, receives what happened in words.
 */
export function act(s: State, player: number, action: Action, now: number, log?: string[] | null): boolean {
  if (s.phase === 'over' || !Number.isInteger(player) || player < 0 || player >= s.out.length || s.out[player]) return false;
  const mine = player === s.current;
  const name = s.names[player];

  switch (action.type) {
    case 'roll': {
      if (!mine || s.phase !== 'roll' || s.trade) return false;
      const d1 = 1 + Math.floor(random(s) * 6);
      const d2 = 1 + Math.floor(random(s) * 6);
      s.dice = [d1, d2];
      s.cardIndex = -1;
      const double = d1 === d2;
      log?.push(`${name} rolls ${d1} and ${d2}.`);
      if (s.jail[player] >= 0) {
        if (double) {
          s.jail[player] = -1;
          log?.push(`${name} rolls a double and gets out of Silk Board.`);
        } else if (++s.jail[player] >= JAIL_TURNS) {
          // After the last failed attempt the fine is due; unpaid, it becomes a debt first.
          s.jail[player] = -1;
          log?.push(`${name} has waited long enough and pays ${money(JAIL_FINE)} to leave.`);
          if (s.cash[player] < JAIL_FINE) { pay(s, player, JAIL_FINE, -1, true, log); return true; }
          pay(s, player, JAIL_FINE, -1, true, log);
        } else { s.phase = 'act'; return true; }
        moveTo(s, player, (s.pos[player] + d1 + d2) % N_SPACES, log);
        land(s, log);
        return true;
      }
      if (double && s.stats) s.stats.doubles[player]++;
      if (double && ++s.doubles === 3) { sendToJail(s, player, log); return true; }
      s.again = double;
      moveTo(s, player, (s.pos[player] + d1 + d2) % N_SPACES, log);
      land(s, log);
      return true;
    }
    case 'pay-fine': case 'use-pass': {
      if (!mine || s.phase !== 'roll' || s.jail[player] < 0) return false;
      if (action.type === 'use-pass') {
        if (!s.passes[player]) return false;
        s.passes[player]--;
        // The pass goes back into whichever deck is missing one.
        s.passOut[s.passOut[0] ? 0 : 1] = 0;
      } else {
        if (s.cash[player] < JAIL_FINE) return false;
        pay(s, player, JAIL_FINE, -1, true, log);
      }
      s.jail[player] = -1;
      log?.push(`${name} leaves Silk Board.`);
      return true;
    }
    case 'buy': {
      const i = s.pos[player];
      if (!mine || s.phase !== 'buy' || s.cash[player] < PRICE[i]) return false;
      s.cash[player] -= PRICE[i];
      s.owner[i] = player;
      if (s.stats) s.stats.bought[player]++;
      log?.push(`${name} buys ${SPACES[i].name} for ${money(PRICE[i])}.`);
      s.phase = 'act';
      return true;
    }
    case 'decline': {
      if (!mine || s.phase !== 'buy') return false;
      startAuction(s, s.pos[player], log);
      return true;
    }
    case 'bid': {
      const amount = action.amount;
      if (s.phase !== 'auction' || s.auctionTurn !== player || !Number.isInteger(amount)
        || amount <= s.auctionBid || amount < s.auctionMin || amount > s.cash[player]) return false;
      s.auctionBid = amount;
      s.auctionLeader = player;
      log?.push(`${name} bids ${money(amount)}.`);
      advanceAuction(s, player, now, log);
      return true;
    }
    case 'pass-bid': {
      if (s.phase !== 'auction' || s.auctionTurn !== player) return false;
      s.auctionIn &= ~(1 << player);
      log?.push(`${name} passes.`);
      advanceAuction(s, player, now, log);
      return true;
    }
    case 'build': {
      const i = action.space;
      if (!Number.isInteger(i) || i < 0 || i >= N_SPACES || !canBuild(s, player, i)) return false;
      if (shortageAuction(s, player, i, log)) return true;
      s.cash[player] -= BUILD[i];
      s.flats[i] = s.flats[i] === 4 ? TOWER : s.flats[i] + 1;
      if (s.stats) s.stats.built[player]++;
      log?.push(`${name} builds ${s.flats[i] === TOWER ? 'an apartment tower' : 'a flat'} in ${SPACES[i].name}.`);
      return true;
    }
    case 'sell': {
      const i = action.space;
      if (!Number.isInteger(i) || i < 0 || i >= N_SPACES || !canSell(s, player, i)) return false;
      s.cash[player] += BUILD[i] / 2;
      s.flats[i] = s.flats[i] === TOWER ? 4 : s.flats[i] - 1;
      log?.push(`${name} sells a building in ${SPACES[i].name}.`);
      return true;
    }
    case 'mortgage': {
      const i = action.space;
      if (!Number.isInteger(i) || i < 0 || i >= N_SPACES || !canMortgage(s, player, i)) return false;
      s.mortgaged[i] = 1;
      s.cash[player] += PRICE[i] / 2;
      log?.push(`${name} mortgages ${SPACES[i].name}.`);
      return true;
    }
    case 'unmortgage': {
      const i = action.space;
      if (!Number.isInteger(i) || i < 0 || i >= N_SPACES || !canUnmortgage(s, player, i)) return false;
      s.mortgaged[i] = 0;
      s.cash[player] -= unmortgageCost(i);
      log?.push(`${name} pays off the mortgage on ${SPACES[i].name}.`);
      return true;
    }
    case 'propose': {
      const to = action.to;
      if (!managing(s, player) || !Number.isInteger(to) || to === player || to < 0 || to >= s.out.length || s.out[to]
        || !action.give || !action.take || !validSide(s, player, action.give) || !validSide(s, to, action.take)
        || (emptySide(action.give) && emptySide(action.take))
        || !feesAffordable(s, player, to, action.give, action.take)) return false;
      s.trade = { from: player, to, give: structuredClone(action.give), take: structuredClone(action.take), round: 0 };
      log?.push(`${name} offers ${s.names[to]} a trade.`);
      return true;
    }
    case 'counter': {
      const t = s.trade;
      if (!t || t.to !== player || t.round >= MAX_COUNTERS || !action.give || !action.take
        || !validSide(s, player, action.give) || !validSide(s, t.from, action.take)
        || (emptySide(action.give) && emptySide(action.take))
        || !feesAffordable(s, player, t.from, action.give, action.take)) return false;
      s.trade = { from: player, to: t.from, give: structuredClone(action.give), take: structuredClone(action.take), round: t.round + 1 };
      log?.push(`${name} makes ${s.names[t.from]} a counter-offer.`);
      return true;
    }
    case 'accept': case 'reject': {
      const t = s.trade;
      if (!t || (action.type === 'accept' ? t.to !== player : t.to !== player && t.from !== player)) return false;
      s.trade = null;
      if (action.type === 'reject') {
        log?.push(`${name} ${t.from === player ? 'withdraws the offer' : 'turns down the trade'}.`);
        return true;
      }
      // The offer may have gone stale since it was made (cash spent); then it lapses.
      if (!validSide(s, t.from, t.give) || !validSide(s, t.to, t.take) || !feesAffordable(s, t.from, t.to, t.give, t.take)) {
        log?.push('The offer no longer works and lapses.');
        return true;
      }
      if (s.stats) { s.stats.trades[t.from]++; s.stats.trades[t.to]++; }
      handOver(s, t.from, t.to, t.give);
      handOver(s, t.to, t.from, t.take);
      log?.push(`${name} accepts the trade with ${s.names[t.from]}.`);
      payMortgageFee(s, t.to, t.give.spaces, log);
      payMortgageFee(s, t.from, t.take.spaces, log);
      return true;
    }
    case 'pay-debt': {
      if (!inDebt(s, player) || s.cash[player] < s.debt) return false;
      const amount = s.debt;
      s.debt = 0;
      s.phase = 'act';
      pay(s, player, amount, s.debtTo, s.debtTo < 0, log);
      log?.push(`${name} pays what they owed.`);
      return true;
    }
    case 'bankrupt': {
      if (!inDebt(s, player)) return false;
      const auctions = goBankrupt(s, player, s.debtTo, log);
      // Going bankrupt may have ended the game, or started the bank's auctions (which end the
      // turn when done); TypeScript cannot see the phase change through the call.
      if ((s.phase as Phase) !== 'over' && !auctions) { s.again = false; endTurn(s, now, log); }
      return true;
    }
    case 'end-turn': {
      if (!mine || s.phase !== 'act' || s.trade) return false;
      endTurn(s, now, log);
      return true;
    }
  }
  return false;
}
