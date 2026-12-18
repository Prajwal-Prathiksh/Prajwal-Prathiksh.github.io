// Hexapur's hand-written judgement of a position: how strong each player is, from what everyone at
// the table can see (points on the board, production, ports, hands, room to grow, awards). The
// searching computers (decide.ts) use it as their judge until a network is trained, and the
// network (net.ts) learns a correction added to it, so a new network judges exactly as it does.
//
// It never reads hidden information beyond what attentive players track: stepwells stay hidden
// (an unplayed fortune card counts the same whatever it is), and hands are read as players
// following the trades and payouts would know them.

import {
  AWARD_POINTS, COSTS, EDGES, KOTWAL_MIN, N_GOODS, N_VERTICES, PIECES, THAR, TRUNK_MIN, VERTEX_EDGES, VERTEX_TILES,
  WIN_POINTS, across, pips,
} from './board';
import { type State } from './rules';

/** The parts of a player's strength, in `parts` order; also dense inputs of the network (features.ts). */
export const PART_NAMES = [
  'points', 'cards', 'pips', 'balance', 'ports', 'hand', 'ready', 'room', 'reach', 'upgrades', 'trunk', 'kotwal', 'blocked',
] as const;
export const PARTS = PART_NAMES.length;

/**
 * Weights of the parts in a strength; the production parts are scaled down as the game nears its
 * end. Tuned by playing the search with this evaluator against three Mediums and keeping changes
 * that won more often. Exported for tuning tools.
 */
export const WEIGHT = [0.5, 0.72, 0.075, 0.12, 0.012, 0.16, 0.3, 0.64, 0.05, 0.15, 0.6, 0.5, -0.005];
/** Parts whose value is in the future, so worth less once someone is close to winning. */
const LATER = [false, false, true, true, true, false, false, true, true, true, false, false, true];
/**
 * Logit per unit of strength: a player one unit stronger (two points on the board, at the
 * weights above) is judged e (about 2.7) times as likely to win as an equal one. The win
 * chances correct the overall sharpness with `TEMPERATURE` in outlook.ts.
 */
export const LOGIT_PER_POINT = 1;

/** The share of a tile's pips still counted while the dacoit stands on it. */
const DACOIT_SHARE = 0.75;

/** Each player's parts, `PARTS` per player in seat order, from the last `parts` call. */
export const partsOut = new Float64Array(4 * PARTS);
const pipsBy = new Float64Array(4 * N_GOODS);
const portKinds = new Int8Array(4 * 6);
const handCards = (s: State, p: number) => s.hands[p].reduce((a, b) => a + b, 0);

/**
 * Fills `partsOut` with every player's parts in `s`:
 * - points: points on the board and awards, without stepwells;
 * - cards: unplayed fortune cards, stepwells included unseen;
 * - pips: production in pips (one per way two dice make a tile's number), nagars twice, the dacoit's tile at `DACOIT_SHARE`;
 * - balance: the sum over goods of the square root of their pips, which rewards a spread of goods;
 * - ports: pips of goods the player holds a 2:1 port for, plus 6 for a 3:1 port;
 * - hand: cards held, each over 7 counted as 0.4 (a raid on a 7 would take half the hand);
 * - ready: the share of the nearest build's cost already in hand (0–1);
 * - room: places to build a gaon now (at most 2);
 * - reach: pips of the best open corner one track away, or half those of one two tracks away;
 * - upgrades: gaons that could still become nagars;
 * - trunk, kotwal: progress to an award not yet held (0–1);
 * - blocked: pips lost to the dacoit.
 */
export function parts(s: State): Float64Array {
  const n = s.names.length;
  partsOut.fill(0);
  pipsBy.fill(0);
  portKinds.fill(0);
  const out = partsOut;
  const gaons = new Int8Array(4), nagars = new Int8Array(4);
  for (let v = 0; v < N_VERTICES; v++) {
    const o = s.vOwner[v];
    if (o < 0) continue;
    const level = s.vLevel[v];
    if (level === 1) gaons[o]++; else nagars[o]++;
    for (const t of VERTEX_TILES[v]) {
      const kind = s.tiles[t];
      if (kind === THAR) continue;
      const pp = pips(s.numbers[t]) * level;
      // The dacoit moves on sooner or later, so a tile he blocks still counts for part of its pips.
      if (t === s.dacoit) { out[o * PARTS + 12] += pp; pipsBy[o * N_GOODS + kind] += DACOIT_SHARE * pp; }
      else pipsBy[o * N_GOODS + kind] += pp;
    }
    const port = s.vertexPort[v];
    if (port !== -2) portKinds[o * 6 + port + 1] = 1;
  }
  for (let p = 0; p < n; p++) {
    const at = p * PARTS;
    let total = 0, balance = 0;
    for (let g = 0; g < N_GOODS; g++) { const x = pipsBy[p * N_GOODS + g]; total += x; balance += Math.sqrt(x); }
    out[at] = s.vLevel.reduce((a, l, v) => a + (s.vOwner[v] === p ? l : 0), 0) + (s.kotwal === p ? AWARD_POINTS : 0) + (s.trunk === p ? AWARD_POINTS : 0);
    out[at + 1] = s.cards[p].reduce((a, b) => a + b, 0);
    out[at + 2] = total;
    out[at + 3] = balance;
    let ports = portKinds[p * 6] ? 6 : 0;
    for (let g = 0; g < N_GOODS; g++) if (portKinds[p * 6 + g + 1]) ports += pipsBy[p * N_GOODS + g];
    out[at + 4] = ports;
    const held = handCards(s, p);
    out[at + 5] = Math.min(held, 7) + 0.4 * Math.max(0, held - 7);
    const [room, reach] = growth(s, p);
    out[at + 6] = ready(s, p, gaons[p] > 0 && nagars[p] < PIECES.nagar, room > 0 && gaons[p] < PIECES.gaon);
    out[at + 7] = Math.min(room, 2);
    out[at + 8] = reach;
    out[at + 9] = Math.min(gaons[p], PIECES.nagar - nagars[p]);
    out[at + 10] = s.trunk === p ? 0 : Math.max(0, Math.min(1, (s.trail[p] - 2) / (TRUNK_MIN - 2)));
    out[at + 11] = s.kotwal === p ? 0 : Math.min(1, s.sipahis[p] / KOTWAL_MIN);
  }
  return out;
}

/** The share (0–1) of the nearest useful build's cost that player `p` already holds. */
function ready(s: State, p: number, canNagar: boolean, canGaon: boolean): number {
  const hand = s.hands[p];
  const share = (cost: readonly number[]) => {
    let need = 0, have = 0;
    for (let g = 0; g < N_GOODS; g++) { need += cost[g]; have += Math.min(hand[g], cost[g]); }
    return have / need;
  };
  let best = s.deck.length ? share(COSTS.card) * 0.8 : 0;
  if (canGaon) best = Math.max(best, share(COSTS.gaon));
  if (canNagar) best = Math.max(best, share(COSTS.nagar));
  return best;
}

const seen = new Int32Array(N_VERTICES);
let stamp = 0;
/** Open corner: nothing on it or one edge away. */
const open = (s: State, v: number) => s.vOwner[v] < 0 && VERTEX_EDGES[v].every((e) => s.vOwner[across(e, v)] < 0);
const cornerPips = (s: State, v: number) => {
  let x = 0;
  for (const t of VERTEX_TILES[v]) if (s.tiles[t] !== THAR && t !== s.dacoit) x += pips(s.numbers[t]);
  return x;
};

/**
 * Player `p`'s room to grow: open corners their tracks already reach (where a gaon could be built
 * now), and the pips of the best open corner one or two new tracks beyond their network.
 */
function growth(s: State, p: number): [number, number] {
  stamp++;
  let room = 0, reach = 0;
  const frontier: number[] = [];
  for (let e = 0; e < EDGES.length; e++) {
    if (s.eOwner[e] !== p) continue;
    for (const v of EDGES[e]) {
      if (seen[v] === stamp) continue;
      seen[v] = stamp;
      if (open(s, v)) room++;
      if (s.vOwner[v] < 0 || s.vOwner[v] === p) frontier.push(v);
    }
  }
  for (let v = 0; v < N_VERTICES; v++) if (s.vOwner[v] === p && seen[v] !== stamp) { seen[v] = stamp; frontier.push(v); }
  // Two steps out along free edges, discounting the second step.
  let ring = frontier;
  for (let depth = 1; depth <= 2; depth++) {
    const next: number[] = [];
    for (const v of ring) {
      for (const e of VERTEX_EDGES[v]) {
        if (s.eOwner[e] >= 0) continue;
        const u = across(e, v);
        if (seen[u] === stamp) continue;
        seen[u] = stamp;
        if (open(s, u)) reach = Math.max(reach, cornerPips(s, u) * (depth === 1 ? 1 : 0.5));
        if (s.vOwner[u] < 0) next.push(u);
      }
    }
    ring = next;
  }
  return [room, reach];
}

/**
 * Each player's strength in `s` into `out` (seat order): the parts weighted, the
 * production parts scaled down as the leader nears `WIN_POINTS`.
 */
export const strengths = (s: State, out: Float64Array): Float64Array => weigh(s, parts(s), out);

/** The strengths from parts `ps` already computed for `s` (as `parts` lays them out). */
export function weigh(s: State, ps: Float64Array, out: Float64Array): Float64Array {
  const n = s.names.length;
  let lead = 0;
  for (let p = 0; p < n; p++) lead = Math.max(lead, ps[p * PARTS] + 0.35 * ps[p * PARTS + 1]);
  const later = Math.max(0.15, Math.min(1, (WIN_POINTS - lead) / 7));
  for (let p = 0; p < n; p++) {
    let x = 0;
    for (let k = 0; k < PARTS; k++) x += WEIGHT[k] * ps[p * PARTS + k] * (LATER[k] ? later : 1);
    out[p] = x;
  }
  return out;
}

const strengthBuf = new Float64Array(4);
/** Every player's chance of winning from `s` as the evaluator judges it: a softmax over strengths, or 1 for the winner of a finished game. */
export function evaluate(s: State, out: Float64Array): Float64Array {
  const n = s.names.length;
  if (s.phase === 'over') { for (let p = 0; p < n; p++) out[p] = p === s.winner ? 1 : 0; return out; }
  strengths(s, strengthBuf);
  let max = -Infinity;
  for (let p = 0; p < n; p++) max = Math.max(max, strengthBuf[p]);
  let total = 0;
  for (let p = 0; p < n; p++) { out[p] = Math.exp(LOGIT_PER_POINT * (strengthBuf[p] - max)); total += out[p]; }
  for (let p = 0; p < n; p++) out[p] /= total;
  return out;
}
