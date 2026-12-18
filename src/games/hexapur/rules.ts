// Hexapur's rules: the game state, every action a player can take, and what each one does.
//
// `act(state, player, action, log)` is the single entry point. It checks the action against the
// rules and, when it is allowed, applies it to `state` in place and returns true; otherwise it
// changes nothing and returns false. The page, the computer players and the smoke test all play
// through it. The state is plain JSON (arrays and numbers only), so a game can be copied with
// `cloneState` and sent as it is. Dice, the island's layout and the fortune deck come from a
// seeded generator kept in the state, so a game replays exactly from its seed and its actions.

import {
  AWARD_POINTS, BANK_STOCK, HOARD_MAX, CARDS, COSTS, CREW, EDGES, GOODS, HAFTA, HOARDER, KOTWAL_MIN, MONSOON, NUMBERS, N_CARDS,
  N_EDGES, N_GOODS, N_TILES, N_VERTICES, PIECES, PORT_KINDS, PORT_SLOTS, RAID_LIMIT, SIPAHI, STEPWELL, THAR, TILE_COUNTS,
  TILE_NAMES, TILE_NEIGHBOURS, TILE_VERTICES, TRUNK_MIN, VERTEX_EDGES, VERTEX_NEIGHBOURS, VERTEX_TILES, WIN_POINTS, across,
  handText, pips,
} from './board';

/**
 * What the game is waiting for:
 * - `place`: setup, each player placing a gaon then a track (`placing`), in snake order;
 * - `roll`: the current player rolls (they may play a Sipahi or pay hafta first);
 * - `discard`: a 7 was rolled and players holding too many cards give half to the hoard (`owed`);
 * - `dacoit`: the current player moves the dacoit (after a 7, a Sipahi or hafta: `dacoitBy`);
 * - `act`: the current player trades, builds and plays cards, then ends the turn;
 * - `over`: `winner` has won.
 */
export type Phase = 'place' | 'roll' | 'discard' | 'dacoit' | 'act' | 'over';

/** A trade offered by the current player to another, waiting for the answer. */
export interface Offer {
  from: number;
  to: number;
  /** Goods `from` hands over, by good index. */
  give: number[];
  /** Goods `from` asks for in return, by good index. */
  get: number[];
}

/** Running counts for the summary at the end of a game. */
export interface Stats {
  /** How often each dice total was rolled, indexed by the total (2–12). */
  rolls: number[];
  /** Per player: goods received from tiles, including the setup's starting goods. */
  produced: number[];
  /** Per player: cards taken from others by the dacoit, plus cards taken from the hoard. */
  looted: number[];
  /** Per player: cards lost to the dacoit's looting. */
  robbed: number[];
  /** Per player: cards lost to raids and paid as hafta. */
  raided: number[];
  /** Per player: cards paid as hafta (also counted in `raided`). */
  hafta: number[];
  /** Per player: trades made, with the bank, a port or another player. */
  trades: number[];
  /** Per player: the most cards taken from the hoard by one Sipahi. */
  bestHaul: number[];
  /** Every player's points (stepwells included) after each turn, oldest first; the last entry is the winning moment. */
  points: number[][];
}

export interface State {
  names: string[];
  /** Per player: colour id (see colours.ts); empty in headless games. */
  colours: string[];
  /** The seeded generator's state; every random draw advances it. */
  rng: number;
  /** Per tile: its kind (0–4 the good it produces, 5 the Thar desert). */
  tiles: number[];
  /** Per tile: its number token, 0 for the Thar. */
  numbers: number[];
  /** Per port (in `PORT_SLOTS` order): -1 trades any good 3 for 1, 0–4 trades that good 2 for 1. */
  ports: number[];
  /** Per corner: the port it opens (as in `ports`), or -2 for none. */
  vertexPort: number[];
  /** The tile the dacoit stands on; it produces nothing while he is there. */
  dacoit: number;
  /** Per corner: the player with a gaon or nagar there, or -1. */
  vOwner: number[];
  /** Per corner: 0 empty, 1 gaon, 2 nagar. */
  vLevel: number[];
  /** Per edge: the player whose track runs there, or -1. */
  eOwner: number[];
  /** Per player: goods held, by good index. */
  hands: number[][];
  /** Goods left in the bank, by good index. */
  bank: number[];
  /** The fortune cards still to buy, as card indices; the next one bought is the last. */
  deck: number[];
  /** Per player: fortune cards held (played ones are gone; stepwells stay), by card index. */
  cards: number[][];
  /** Per player: of `cards`, those bought this turn, which cannot be played until the next. */
  fresh: number[][];
  /** Per player: Sipahis played, for the Kotwal award. */
  sipahis: number[];
  /** Per player: the longest unbroken chain of their tracks, for the Grand Trunk award. */
  trail: number[];
  /** Who holds the Kotwal award, or -1. */
  kotwal: number;
  /** Who holds the Grand Trunk award, or -1. */
  trunk: number;
  /** The dacoit's hoard: cards lost to raids and hafta (at most `HOARD_MAX`), by good index; a Sipahi takes it all. */
  hoard: number[];
  current: number;
  phase: Phase;
  /** Setup placements made so far: player order(i) places during step i, for 2 × players steps. */
  setupStep: number;
  /** In setup, what the current player places next. */
  placing: 'gaon' | 'track';
  /** In setup, the gaon just placed, which the track must touch. */
  lastGaon: number;
  /** This turn's roll, or null before it. */
  dice: [number, number] | null;
  /** A fortune card has been played this turn (one per turn). */
  played: boolean;
  /** Hafta has been paid this turn (once per turn). */
  hafta: boolean;
  /** Tracks still to build for free from a Road crew this turn. */
  freeTracks: number;
  /** In a raid, per player: cards still to give the hoard. */
  owed: number[];
  /** Why the dacoit moves now: a 7, a Sipahi (he loots and takes the hoard), or hafta (he loots no one). */
  dacoitBy: 'seven' | 'sipahi' | 'hafta';
  /** The phase to return to once the dacoit has moved. */
  dacoitThen: 'roll' | 'act';
  offer: Offer | null;
  /** Turns completed since setup ended. */
  turn: number;
  winner: number;
  stats: Stats;
}

export type Action =
  /** Setup: a corner for the gaon or an edge for the track, as `placing` says. */
  | { kind: 'place'; at: number }
  | { kind: 'roll' }
  /** Hand half of an over-full hand to the hoard after a 7. */
  | { kind: 'discard'; cards: number[] }
  /** Move the dacoit to `tile` and loot `victim` (-1 when no one there has cards, and always after hafta). */
  | { kind: 'dacoit'; tile: number; victim: number }
  | { kind: 'build'; what: 'track' | 'gaon' | 'nagar'; at: number }
  /** Buy the top fortune card. */
  | { kind: 'buy' }
  /** Play a fortune card: Good monsoon names two goods in `goods`, Hoarder one. */
  | { kind: 'play'; card: number; goods?: number[] }
  /** Trade with the bank at the best rate the player's ports give: `give` several of one good for one `get`. */
  | { kind: 'bank'; give: number; get: number }
  /** Pay `HAFTA` cards into the hoard, then move the dacoit without looting. */
  | { kind: 'hafta'; cards: number[] }
  | { kind: 'offer'; to: number; give: number[]; get: number[] }
  /** The offer's receiver accepts or declines it. */
  | { kind: 'answer'; accept: boolean }
  | { kind: 'end' };

// ---- Random numbers ----

/** The next number in [0, 1) from the state's generator (mulberry32). */
export function random(s: State): number {
  let t = (s.rng = (s.rng + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function shuffle<T>(s: State, a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(random(s) * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// ---- A new game ----

const zeros = (n: number) => new Array<number>(n).fill(0);

/** The snake order of setup: player for each of the 2 × n placement steps. */
export const setupOrder = (n: number, step: number) => (step < n ? step : 2 * n - 1 - step);

/**
 * A new game with a freshly shuffled island: tile kinds at random, number tokens at random but
 * never two red numbers (6 and 8) side by side, and the ports' kinds shuffled round the coast.
 */
export function newGame(players: { name: string; colour?: string }[], seed: number): State {
  const n = players.length;
  const s: State = {
    names: players.map((p) => p.name), colours: players.map((p) => p.colour ?? ''),
    rng: seed | 0, tiles: [], numbers: [], ports: [], vertexPort: new Array(N_VERTICES).fill(-2), dacoit: 0,
    vOwner: new Array(N_VERTICES).fill(-1), vLevel: zeros(N_VERTICES), eOwner: new Array(N_EDGES).fill(-1),
    hands: players.map(() => zeros(N_GOODS)), bank: new Array(N_GOODS).fill(BANK_STOCK),
    deck: [], cards: players.map(() => zeros(N_CARDS)), fresh: players.map(() => zeros(N_CARDS)),
    sipahis: zeros(n), trail: zeros(n), kotwal: -1, trunk: -1, hoard: zeros(N_GOODS),
    current: 0, phase: 'place', setupStep: 0, placing: 'gaon', lastGaon: -1, dice: null,
    played: false, hafta: false, freeTracks: 0, owed: zeros(n), dacoitBy: 'seven', dacoitThen: 'act',
    offer: null, turn: 0, winner: -1,
    stats: { rolls: zeros(13), produced: zeros(n), looted: zeros(n), robbed: zeros(n), raided: zeros(n), hafta: zeros(n), trades: zeros(n), bestHaul: zeros(n), points: [] },
  };
  s.tiles = shuffle(s, TILE_COUNTS.flatMap((c, kind) => new Array<number>(c).fill(kind)));
  const producing = s.tiles.map((k, t) => (k === THAR ? -1 : t)).filter((t) => t >= 0);
  const red = (x: number) => x === 6 || x === 8;
  for (;;) {
    const nums = shuffle(s, [...NUMBERS]);
    s.numbers = zeros(N_TILES);
    producing.forEach((t, i) => { s.numbers[t] = nums[i]; });
    if (s.numbers.every((x, t) => !red(x) || TILE_NEIGHBOURS[t].every((u) => !red(s.numbers[u])))) break;
  }
  s.dacoit = s.tiles.indexOf(THAR);
  s.ports = shuffle(s, [...PORT_KINDS]);
  PORT_SLOTS.forEach((e, i) => { for (const v of EDGES[e]) s.vertexPort[v] = s.ports[i]; });
  s.deck = shuffle(s, CARDS.flatMap((c, i) => new Array<number>(c.count).fill(i)));
  return s;
}

/**
 * A copy of `s` that shares nothing `act` changes, fast enough for the computers' search. The
 * rows of `stats.points` are shared: `act` only ever appends new rows.
 */
export function cloneState(s: State): State {
  const st = s.stats;
  return {
    ...s,
    names: s.names.slice(), colours: s.colours.slice(), tiles: s.tiles.slice(), numbers: s.numbers.slice(), ports: s.ports.slice(),
    vertexPort: s.vertexPort.slice(), vOwner: s.vOwner.slice(), vLevel: s.vLevel.slice(), eOwner: s.eOwner.slice(),
    hands: s.hands.map((h) => h.slice()), bank: s.bank.slice(), deck: s.deck.slice(), cards: s.cards.map((c) => c.slice()),
    fresh: s.fresh.map((c) => c.slice()), sipahis: s.sipahis.slice(), trail: s.trail.slice(), hoard: s.hoard.slice(),
    dice: s.dice ? [s.dice[0], s.dice[1]] : null, owed: s.owed.slice(),
    offer: s.offer ? { ...s.offer, give: s.offer.give.slice(), get: s.offer.get.slice() } : null,
    stats: {
      rolls: st.rolls.slice(), produced: st.produced.slice(), looted: st.looted.slice(), robbed: st.robbed.slice(), raided: st.raided.slice(),
      hafta: st.hafta.slice(), trades: st.trades.slice(), bestHaul: st.bestHaul.slice(), points: st.points.slice(),
    },
  };
}

// ---- Questions about a position ----

const sum = (a: readonly number[]) => a.reduce((x, y) => x + y, 0);
const covers = (have: readonly number[], need: readonly number[]) => need.every((n, g) => have[g] >= n);
const validHand = (a: unknown): a is number[] => Array.isArray(a) && a.length === N_GOODS && a.every((x) => Number.isInteger(x) && x >= 0);

/** Cards in player `p`'s hand. */
export const handSize = (s: State, p: number) => sum(s.hands[p]);

/** Points player `p` has; `hidden` adds their stepwells, which only they see until the game ends. */
export function points(s: State, p: number, hidden = true): number {
  let n = 0;
  for (let v = 0; v < N_VERTICES; v++) if (s.vOwner[v] === p) n += s.vLevel[v];
  if (s.kotwal === p) n += AWARD_POINTS;
  if (s.trunk === p) n += AWARD_POINTS;
  if (hidden) n += s.cards[p][STEPWELL];
  return n;
}

/** Pieces player `p` still has in their supply. */
export function piecesLeft(s: State, p: number): { track: number; gaon: number; nagar: number } {
  let track = PIECES.track, gaon = PIECES.gaon, nagar = PIECES.nagar;
  for (let e = 0; e < N_EDGES; e++) if (s.eOwner[e] === p) track--;
  for (let v = 0; v < N_VERTICES; v++) if (s.vOwner[v] === p) { if (s.vLevel[v] === 1) gaon--; else nagar--; }
  return { track, gaon, nagar };
}

/** Goods player `p` must give the bank for one good, by the good they give: 2 at its own port, 3 at a general port, else 4. */
export function rates(s: State, p: number): number[] {
  const r = new Array<number>(N_GOODS).fill(4);
  for (let v = 0; v < N_VERTICES; v++) {
    if (s.vOwner[v] !== p || s.vertexPort[v] === -2) continue;
    const k = s.vertexPort[v];
    if (k === -1) { for (let g = 0; g < N_GOODS; g++) r[g] = Math.min(r[g], 3); } else r[k] = 2;
  }
  return r;
}

/** A gaon may stand at `v` only if no gaon or nagar stands on it or one edge away. */
const roomFor = (s: State, v: number) => s.vOwner[v] < 0 && VERTEX_NEIGHBOURS[v].every((u) => s.vOwner[u] < 0);

/** Whether player `p` may build a track on edge `e` now (ignoring cost): free, and joined to their own network. */
export function trackFits(s: State, p: number, e: number): boolean {
  if (s.eOwner[e] >= 0) return false;
  return EDGES[e].some((v) => s.vOwner[v] === p
    || (s.vOwner[v] < 0 && VERTEX_EDGES[v].some((f) => f !== e && s.eOwner[f] === p)));
}
/** Whether player `p` may build a gaon at corner `v` now (ignoring cost): room for it, at the end of one of their tracks. */
export const gaonFits = (s: State, p: number, v: number) => roomFor(s, v) && VERTEX_EDGES[v].some((e) => s.eOwner[e] === p);
/** Whether player `p` may raise their gaon at `v` to a nagar now (ignoring cost). */
export const nagarFits = (s: State, p: number, v: number) => s.vOwner[v] === p && s.vLevel[v] === 1;

/** Where player `p` may build `what` now, ignoring cost: corners for gaons and nagars, edges for tracks. */
export function spots(s: State, p: number, what: 'track' | 'gaon' | 'nagar'): number[] {
  const out: number[] = [];
  if (what === 'track') { for (let e = 0; e < N_EDGES; e++) if (trackFits(s, p, e)) out.push(e); }
  else for (let v = 0; v < N_VERTICES; v++) if (what === 'gaon' ? gaonFits(s, p, v) : nagarFits(s, p, v)) out.push(v);
  return out;
}

/** Setup: corners where the current player may place a gaon, or edges for the track beside the gaon just placed. */
export function setupSpots(s: State): number[] {
  if (s.placing === 'gaon') { const out: number[] = []; for (let v = 0; v < N_VERTICES; v++) if (roomFor(s, v)) out.push(v); return out; }
  return VERTEX_EDGES[s.lastGaon].filter((e) => s.eOwner[e] < 0);
}

/** Whether player `p` can afford `what` and has the piece and a place for it (a free track from a Road crew costs nothing). */
export function canBuild(s: State, p: number, what: 'track' | 'gaon' | 'nagar'): boolean {
  if (s.phase !== 'act' || s.current !== p || s.offer) return false;
  if (piecesLeft(s, p)[what] <= 0) return false;
  if (!(what === 'track' && s.freeTracks > 0) && !covers(s.hands[p], COSTS[what])) return false;
  return spots(s, p, what).length > 0;
}
/** Whether player `p` can buy a fortune card now. */
export const canBuy = (s: State, p: number) => s.phase === 'act' && s.current === p && !s.offer && s.deck.length > 0 && covers(s.hands[p], COSTS.card);

/** Fortune cards player `p` may play now, by card index (a bought-this-turn card waits a turn; before rolling only a Sipahi). */
export function playable(s: State, p: number): number[] {
  if (s.current !== p || s.played || s.offer || (s.phase !== 'act' && s.phase !== 'roll')) return [];
  const out: number[] = [];
  for (let c = 0; c < N_CARDS; c++) {
    if (c === STEPWELL || s.cards[p][c] - s.fresh[p][c] <= 0) continue;
    if (s.phase === 'roll' && c !== SIPAHI) continue;
    out.push(c);
  }
  return out;
}

/** Whether player `p` may pay hafta now: once a turn, before or after rolling, with the cards to pay it. */
export const canHafta = (s: State, p: number) =>
  s.current === p && !s.hafta && !s.offer && (s.phase === 'roll' || s.phase === 'act') && handSize(s, p) >= HAFTA;

/** Players the dacoit could loot at `tile`: others with a gaon or nagar there and at least one card. */
export function victimsAt(s: State, tile: number, mover: number): number[] {
  const out = new Set<number>();
  for (const v of TILE_VERTICES[tile]) { const o = s.vOwner[v]; if (o >= 0 && o !== mover && handSize(s, o) > 0) out.add(o); }
  return [...out];
}

/** Who must act now: a player still owing cards in a raid, the receiver of an open offer, else the current player; -1 once over. */
export function whoActs(s: State): number {
  if (s.phase === 'over') return -1;
  if (s.phase === 'discard') return s.owed.findIndex((n) => n > 0);
  if (s.offer) return s.offer.to;
  return s.current;
}

/**
 * The longest chain of player `p`'s tracks: a walk along their edges that uses no edge twice and
 * does not pass through a corner held by someone else (it may end there).
 */
export function longestTrail(s: State, p: number): number {
  let best = 0;
  const used = new Uint8Array(N_EDGES);
  const walk = (v: number, len: number) => {
    if (len > best) best = len;
    if (len > 0 && s.vOwner[v] >= 0 && s.vOwner[v] !== p) return;
    for (const e of VERTEX_EDGES[v]) {
      if (used[e] || s.eOwner[e] !== p) continue;
      used[e] = 1;
      walk(across(e, v), len + 1);
      used[e] = 0;
    }
  };
  for (let v = 0; v < N_VERTICES; v++) if (VERTEX_EDGES[v].some((e) => s.eOwner[e] === p)) walk(v, 0);
  return best;
}

// ---- Applying actions ----

const name = (s: State, p: number) => s.names[p];
const give = (from: number[], to: number[], cards: readonly number[]) => { for (let g = 0; g < N_GOODS; g++) { from[g] -= cards[g]; to[g] += cards[g]; } };

/** Moves `cards` from `hand` into the hoard, returning any cards beyond `HOARD_MAX` to the bank, largest pile first. */
function toHoard(s: State, hand: number[], cards: readonly number[]) {
  give(hand, s.hoard, cards);
  while (sum(s.hoard) > HOARD_MAX) {
    let g = 0;
    for (let x = 1; x < N_GOODS; x++) if (s.hoard[x] > s.hoard[g]) g = x;
    s.hoard[g]--;
    s.bank[g]++;
  }
}

/** A random card from player `p`'s hand, as a good index; -1 when the hand is empty. */
function randomCard(s: State, p: number): number {
  let k = Math.floor(random(s) * handSize(s, p));
  for (let g = 0; g < N_GOODS; g++) { if (k < s.hands[p][g]) return g; k -= s.hands[p][g]; }
  return -1;
}

/**
 * Pays out a roll of `total`: one good per gaon and two per nagar on each tile with that number,
 * except the dacoit's. When the bank cannot cover everyone owed a good, nobody gets that good,
 * unless only one player is owed it, who then takes what is left.
 */
function produce(s: State, total: number, log?: string[] | null) {
  const owed = s.names.map(() => zeros(N_GOODS));
  for (let t = 0; t < N_TILES; t++) {
    if (s.numbers[t] !== total || t === s.dacoit) continue;
    for (const v of TILE_VERTICES[t]) if (s.vOwner[v] >= 0) owed[s.vOwner[v]][s.tiles[t]] += s.vLevel[v];
  }
  for (let g = 0; g < N_GOODS; g++) {
    const want = owed.reduce((n, h) => n + h[g], 0);
    if (!want) continue;
    const takers = owed.filter((h) => h[g] > 0).length;
    if (want > s.bank[g]) {
      if (takers > 1) { log?.push(`The bank is short of ${GOODS[g]}: nobody gets any.`); for (const h of owed) h[g] = 0; continue; }
      for (const h of owed) if (h[g]) h[g] = s.bank[g];
    }
  }
  owed.forEach((h, p) => {
    if (!sum(h)) return;
    give(s.bank, s.hands[p], h);
    s.stats.produced[p] += sum(h);
    log?.push(`${name(s, p)} gets ${handText(h)}.`);
  });
}

/** Gives Grand Trunk to the longest chain of at least `TRUNK_MIN` tracks; the holder keeps it on a tie, and a tie for the lead without them leaves it with no one. */
function updateTrunk(s: State, log?: string[] | null) {
  s.trail = s.names.map((_, p) => longestTrail(s, p));
  const max = Math.max(...s.trail);
  const before = s.trunk;
  if (s.trunk >= 0 && s.trail[s.trunk] === max && max >= TRUNK_MIN) return;
  const top = s.trail.flatMap((l, p) => (l === max ? [p] : []));
  s.trunk = max >= TRUNK_MIN && top.length === 1 ? top[0] : -1;
  if (s.trunk !== before) log?.push(s.trunk >= 0 ? `${name(s, s.trunk)} takes the Grand Trunk (${max} tracks).` : 'Nobody holds the Grand Trunk now.');
}

/** Ends the game when the current player has reached `WIN_POINTS`, counting their stepwells. */
function checkWin(s: State, log?: string[] | null) {
  if (s.phase === 'over' || s.phase === 'place') return;
  if (points(s, s.current) >= WIN_POINTS) {
    s.phase = 'over';
    s.winner = s.current;
    s.offer = null;
    s.stats.points.push(s.names.map((_, p) => points(s, p)));
    log?.push(`${name(s, s.current)} reaches ${points(s, s.current)} points and wins!`);
  }
}

function startDacoit(s: State, by: State['dacoitBy'], then: State['dacoitThen']) {
  s.phase = 'dacoit';
  s.dacoitBy = by;
  s.dacoitThen = then;
}

/**
 * Applies `action` by `player` when the rules allow it, appending what happened to `log`.
 * @returns false, changing nothing, when the action is not allowed now.
 */
export function act(s: State, player: number, action: Action, log?: string[] | null): boolean {
  if (s.phase === 'over' || player !== whoActs(s)) return false;
  const p = player;
  const hand = s.hands[p];
  switch (action.kind) {
    case 'place': {
      if (s.phase !== 'place' || !setupSpots(s).includes(action.at)) return false;
      if (s.placing === 'gaon') {
        s.vOwner[action.at] = p;
        s.vLevel[action.at] = 1;
        s.lastGaon = action.at;
        s.placing = 'track';
        log?.push(`${name(s, p)} founds a gaon.`);
        if (s.setupStep >= s.names.length) {
          // The second gaon of setup starts its owner off with one of each good its tiles produce.
          const got = zeros(N_GOODS);
          for (const t of VERTEX_TILES[action.at]) if (s.tiles[t] !== THAR && s.bank[s.tiles[t]] > got[s.tiles[t]]) got[s.tiles[t]]++;
          give(s.bank, hand, got);
          s.stats.produced[p] += sum(got);
          if (sum(got)) log?.push(`${name(s, p)} starts with ${handText(got)}.`);
        }
        return true;
      }
      s.eOwner[action.at] = p;
      s.placing = 'gaon';
      s.setupStep++;
      if (s.setupStep >= 2 * s.names.length) {
        s.phase = 'roll';
        s.current = 0;
        updateTrunk(s, null);
        log?.push(`Setup done. ${name(s, 0)} rolls first.`);
      } else s.current = setupOrder(s.names.length, s.setupStep);
      return true;
    }

    case 'roll': {
      if (s.phase !== 'roll') return false;
      const d: [number, number] = [1 + Math.floor(random(s) * 6), 1 + Math.floor(random(s) * 6)];
      const total = d[0] + d[1];
      s.dice = d;
      s.stats.rolls[total]++;
      log?.push(`${name(s, p)} rolls ${total}.`);
      if (total !== 7) { produce(s, total, log); s.phase = 'act'; return true; }
      s.owed = s.hands.map((h) => (sum(h) > RAID_LIMIT ? Math.floor(sum(h) / 2) : 0));
      log?.push('The dacoit raids!');
      if (s.owed.some((n) => n > 0)) s.phase = 'discard';
      else startDacoit(s, 'seven', 'act');
      return true;
    }

    case 'discard': {
      if (s.phase !== 'discard' || !validHand(action.cards) || sum(action.cards) !== s.owed[p] || !covers(hand, action.cards)) return false;
      toHoard(s, hand, action.cards);
      s.stats.raided[p] += s.owed[p];
      log?.push(`${name(s, p)} loses ${handText(action.cards)} to the hoard.`);
      s.owed[p] = 0;
      if (s.owed.every((n) => n === 0)) startDacoit(s, 'seven', 'act');
      return true;
    }

    case 'dacoit': {
      const { tile, victim } = action;
      if (s.phase !== 'dacoit' || !Number.isInteger(tile) || tile < 0 || tile >= N_TILES || tile === s.dacoit) return false;
      const victims = victimsAt(s, tile, p);
      if (s.dacoitBy === 'hafta' ? victim !== -1 : victims.length ? !victims.includes(victim) : victim !== -1) return false;
      s.dacoit = tile;
      log?.push(`The dacoit moves to the ${TILE_NAMES[s.tiles[tile]]}${s.numbers[tile] ? ` (${s.numbers[tile]})` : ''}.`);
      if (victim >= 0) {
        const g = randomCard(s, victim);
        s.hands[victim][g]--;
        hand[g]++;
        s.stats.looted[p]++;
        s.stats.robbed[victim]++;
        log?.push(`${name(s, p)} loots a card from ${name(s, victim)}.`);
      }
      if (s.dacoitBy === 'sipahi' && sum(s.hoard)) {
        log?.push(`${name(s, p)} takes the hoard: ${handText(s.hoard)}.`);
        s.stats.looted[p] += sum(s.hoard);
        s.stats.bestHaul[p] = Math.max(s.stats.bestHaul[p], sum(s.hoard));
        give(s.hoard, hand, [...s.hoard]);
      }
      s.phase = s.dacoitThen;
      checkWin(s, log);
      return true;
    }

    case 'build': {
      const { what, at } = action;
      if (!['track', 'gaon', 'nagar'].includes(what) || !canBuild(s, p, what)) return false;
      if (!(what === 'track' ? trackFits(s, p, at) : what === 'gaon' ? gaonFits(s, p, at) : nagarFits(s, p, at))) return false;
      if (what === 'track' && s.freeTracks > 0) s.freeTracks--;
      else give(hand, s.bank, COSTS[what]);
      if (what === 'track') s.eOwner[at] = p;
      else { s.vOwner[at] = p; s.vLevel[at] = what === 'gaon' ? 1 : 2; }
      log?.push(`${name(s, p)} builds a ${what}.`);
      if (what !== 'nagar') updateTrunk(s, log);
      checkWin(s, log);
      return true;
    }

    case 'buy': {
      if (!canBuy(s, p)) return false;
      give(hand, s.bank, COSTS.card);
      const c = s.deck.pop()!;
      s.cards[p][c]++;
      s.fresh[p][c]++;
      log?.push(`${name(s, p)} buys a fortune card.`);
      checkWin(s, log);
      return true;
    }

    case 'play': {
      const c = action.card;
      if (!playable(s, p).includes(c)) return false;
      if (c === MONSOON) {
        const g = action.goods;
        if (!Array.isArray(g) || g.length !== 2 || !g.every((x) => Number.isInteger(x) && x >= 0 && x < N_GOODS)) return false;
        const want = zeros(N_GOODS);
        for (const x of g) want[x]++;
        if (!covers(s.bank, want)) return false;
        give(s.bank, hand, want);
        log?.push(`${name(s, p)} plays Good monsoon and takes ${handText(want)}.`);
      } else if (c === HOARDER) {
        const g = action.goods?.[0];
        if (!Number.isInteger(g) || g! < 0 || g! >= N_GOODS) return false;
        let got = 0;
        s.hands.forEach((h, q) => { if (q !== p) { got += h[g!]; hand[g!] += h[g!]; h[g!] = 0; } });
        log?.push(`${name(s, p)} plays Hoarder and collects ${got} ${GOODS[g!]}.`);
      } else if (c === CREW) {
        s.freeTracks = Math.min(2, piecesLeft(s, p).track);
        log?.push(`${name(s, p)} plays Road crew.`);
      }
      s.cards[p][c]--;
      s.played = true;
      if (c === SIPAHI) {
        s.sipahis[p]++;
        log?.push(`${name(s, p)} sends a Sipahi after the dacoit.`);
        if (s.sipahis[p] >= KOTWAL_MIN && (s.kotwal < 0 || s.sipahis[p] > s.sipahis[s.kotwal]) && s.kotwal !== p) {
          s.kotwal = p;
          log?.push(`${name(s, p)} is now Kotwal.`);
        }
        startDacoit(s, 'sipahi', s.phase === 'roll' ? 'roll' : 'act');
      }
      checkWin(s, log);
      return true;
    }

    case 'bank': {
      const { give: g, get } = action;
      if (s.phase !== 'act' || s.offer || !Number.isInteger(g) || !Number.isInteger(get) || g === get || g < 0 || get < 0 || g >= N_GOODS || get >= N_GOODS) return false;
      const rate = rates(s, p)[g];
      if (hand[g] < rate || s.bank[get] < 1) return false;
      hand[g] -= rate; s.bank[g] += rate;
      s.bank[get]--; hand[get]++;
      s.stats.trades[p]++;
      log?.push(`${name(s, p)} trades ${rate} ${GOODS[g]} for 1 ${GOODS[get]}.`);
      return true;
    }

    case 'hafta': {
      if (!canHafta(s, p) || !validHand(action.cards) || sum(action.cards) !== HAFTA || !covers(hand, action.cards)) return false;
      toHoard(s, hand, action.cards);
      s.hafta = true;
      s.stats.raided[p] += HAFTA;
      s.stats.hafta[p] += HAFTA;
      log?.push(`${name(s, p)} pays the dacoit ${HAFTA} cards of hafta.`);
      startDacoit(s, 'hafta', s.phase === 'roll' ? 'roll' : 'act');
      return true;
    }

    case 'offer': {
      const { to, give: g, get } = action;
      if (s.phase !== 'act' || s.offer || !Number.isInteger(to) || to < 0 || to >= s.names.length || to === p) return false;
      if (!validHand(g) || !validHand(get) || !sum(g) || !sum(get) || !covers(hand, g)) return false;
      if (g.some((n, i) => n > 0 && get[i] > 0)) return false;
      s.offer = { from: p, to, give: [...g], get: [...get] };
      log?.push(`${name(s, p)} offers ${name(s, to)} ${handText(g)} for ${handText(get)}.`);
      return true;
    }

    case 'answer': {
      const o = s.offer;
      if (!o || o.to !== p) return false;
      if (action.accept) {
        if (!covers(hand, o.get) || !covers(s.hands[o.from], o.give)) return false;
        give(s.hands[o.from], hand, o.give);
        give(hand, s.hands[o.from], o.get);
        s.stats.trades[p]++;
        s.stats.trades[o.from]++;
        log?.push(`${name(s, p)} accepts.`);
      } else log?.push(`${name(s, p)} declines.`);
      s.offer = null;
      return true;
    }

    case 'end': {
      if (s.phase !== 'act' || s.offer) return false;
      s.stats.points.push(s.names.map((_, q) => points(s, q)));
      s.fresh[p].fill(0);
      s.freeTracks = 0;
      s.played = false;
      s.hafta = false;
      s.dice = null;
      s.turn++;
      s.current = (p + 1) % s.names.length;
      s.phase = 'roll';
      checkWin(s, log);
      return true;
    }
  }
}

/** The expected goods per roll a corner earns, by good: its tiles' pips over 36, the dacoit's tile counted as nothing. */
export function vertexYield(s: State, v: number): number[] {
  const y = zeros(N_GOODS);
  for (const t of VERTEX_TILES[v]) if (s.tiles[t] !== THAR && t !== s.dacoit) y[s.tiles[t]] += pips(s.numbers[t]) / 36;
  return y;
}
