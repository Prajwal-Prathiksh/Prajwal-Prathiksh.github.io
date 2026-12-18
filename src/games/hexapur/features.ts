// The Hexapur network's inputs: a position as one player (the viewer) sees it. Used by net.ts
// (forward pass) and tools/train.ts (training samples).
//
// Players sit in four slots in turn order from the viewer (slot 0 is the viewer), so one network
// serves three and four players; an unused slot stays off. Most inputs are on/off and a few
// hundred are on at once, so the encoding is sparse: `encodeView` writes the indices of the
// inputs that are on and their values (1 for on/off inputs, a scaled number for the rest).
//
// Only the viewer's own hand is read card by card; for the others the inputs give hand sizes,
// fortune cards held and points on the board. No one's stepwells are read, not even the
// viewer's: the win chances shown on every screen are built from these views, and must not
// give away a hidden card.
//
// Layout, in order:
// - per corner (54): the slot holding it, split by gaon or nagar (8);
// - per edge (72): the slot whose track runs there (4);
// - per tile (19): its kind (6), its pips as a thermometer (at least 1 to 5), the dacoit (1);
// - per port (9): its kind (6);
// - per player slot (4): in the game; points on the board as a thermometer (1–11); hand size as
//   a thermometer; fortune cards held (thermometer); Sipahis played (thermometer); trail length
//   (thermometer); holds Kotwal, Grand Trunk; ports held by kind (6); the evaluator's parts and
//   judgement as scaled numbers (`PARTS` + 1);
// - the viewer's own hand, per good as a thermometer (1–4);
// - the game: phase, the current player's slot, the slot to act, goods left in the bank (low
//   thermometer per good), hoard size, fortune cards left, turns played, three or four players.

import { N_EDGES, N_GOODS, N_TILES, N_VERTICES, PORT_SLOTS, pips } from './board';
import { LOGIT_PER_POINT, PARTS, parts, weigh } from './evaluate';
import { points, whoActs, type State } from './rules';

const SLOTS = 4;
const PHASES = ['place', 'roll', 'discard', 'dacoit', 'act', 'over'] as const;
const HAND_STEPS = [1, 3, 5, 7, 8, 10, 13];
const CARD_STEPS = [1, 2, 3, 5];
const SIPAHI_STEPS = [1, 2, 3, 4];
const TRAIL_STEPS = [2, 3, 4, 5, 6, 7, 8];
const BANK_STEPS = [0, 1, 3, 6];
const HOARD_STEPS = [1, 3, 5, 8];
const DECK_STEPS = [1, 5, 10, 15, 20];
const TURN_STEPS = [8, 16, 24, 32, 44, 60, 80];
/** Scale of each evaluator part as an input, in `PART_NAMES` order. */
const PART_SCALE = [10, 4, 40, 10, 30, 7, 1, 2, 12, 4, 1, 1, 15];

const PER_CORNER = SLOTS * 2;
const PER_EDGE = SLOTS;
const PER_TILE = 6 + 5 + 1;
const PER_PORT = 6;
const PER_PLAYER = 1 + 11 + HAND_STEPS.length + CARD_STEPS.length + SIPAHI_STEPS.length + TRAIL_STEPS.length + 2 + 6 + PARTS + 1;

const CORNER_BASE = 0;
const EDGE_BASE = CORNER_BASE + N_VERTICES * PER_CORNER;
const TILE_BASE = EDGE_BASE + N_EDGES * PER_EDGE;
const PORT_BASE = TILE_BASE + N_TILES * PER_TILE;
const PLAYER_BASE = PORT_BASE + PORT_SLOTS.length * PER_PORT;
const OWN_BASE = PLAYER_BASE + SLOTS * PER_PLAYER;
const GAME_BASE = OWN_BASE + N_GOODS * 4;
const PHASE = GAME_BASE;
const CURRENT = PHASE + PHASES.length;
const ACTOR = CURRENT + SLOTS;
const BANK = ACTOR + SLOTS;
const HOARD = BANK + N_GOODS * BANK_STEPS.length;
const DECK = HOARD + HOARD_STEPS.length;
const TURN = DECK + DECK_STEPS.length;
const PLAYERS = TURN + TURN_STEPS.length;

/** The number of inputs. */
export const INPUTS = PLAYERS + 2;
/** The most inputs `encodeView` can turn on for one position (a safe bound for buffer sizes). */
export const MAX_ACTIVE = 640;
/** About how many inputs are on in a typical position, for initialising a network (sparse-net.ts `newNet`). */
export const TYPICAL_ACTIVE = 220;

/**
 * Per player, after `prepare`: the evaluator's logit for them (strength times
 * `LOGIT_PER_POINT`), centred over the players. The network adds its output to this, so it
 * starts from exactly the evaluator's judgement.
 */
export const baseLogit = new Float64Array(SLOTS);
const partsCopy = new Float64Array(SLOTS * PARTS);
const strengthBuf = new Float64Array(SLOTS);
const pts = new Int8Array(SLOTS);
const portsHeld = new Uint8Array(SLOTS * 6);

/**
 * Computes what does not depend on the viewer (the evaluator's parts and judgement, points, ports
 * held), so `encodeView` can then encode every player's view of the same position cheaply. Call
 * again after the position changes.
 */
export function prepare(s: State): void {
  const n = s.names.length;
  partsCopy.set(parts(s).subarray(0, n * PARTS));
  weigh(s, partsCopy, strengthBuf);
  let mean = 0;
  for (let p = 0; p < n; p++) mean += strengthBuf[p] / n;
  for (let p = 0; p < n; p++) baseLogit[p] = LOGIT_PER_POINT * (strengthBuf[p] - mean);
  portsHeld.fill(0);
  for (let v = 0; v < N_VERTICES; v++) if (s.vOwner[v] >= 0 && s.vertexPort[v] !== -2) portsHeld[s.vOwner[v] * 6 + s.vertexPort[v] + 1] = 1;
  for (let p = 0; p < n; p++) pts[p] = points(s, p, false);
}

/**
 * Writes the inputs that are on for `viewer`'s view of `s` into `idx` and `val`, indices in
 * increasing order, and returns how many there are. `prepare(s)` must have been called for this
 * position.
 */
export function encodeView(s: State, viewer: number, idx: Uint16Array | number[], val: Float32Array | number[]): number {
  const n = s.names.length;
  let k = 0;
  const on = (i: number, v = 1) => { idx[k] = i; val[k] = v; k++; };
  const therm = (base: number, steps: readonly number[], x: number) => { for (let j = 0; j < steps.length; j++) if (x >= steps[j]) on(base + j); };
  const slot = (p: number) => (p - viewer + n) % n;

  for (let v = 0; v < N_VERTICES; v++) {
    const o = s.vOwner[v];
    if (o >= 0) on(CORNER_BASE + v * PER_CORNER + slot(o) * 2 + (s.vLevel[v] - 1));
  }
  for (let e = 0; e < N_EDGES; e++) if (s.eOwner[e] >= 0) on(EDGE_BASE + e * PER_EDGE + slot(s.eOwner[e]));
  for (let t = 0; t < N_TILES; t++) {
    const at = TILE_BASE + t * PER_TILE;
    on(at + s.tiles[t]);
    const pp = pips(s.numbers[t]);
    for (let j = 1; j <= 5; j++) if (pp >= j) on(at + 5 + j);
    if (s.dacoit === t) on(at + 11);
  }
  for (let i = 0; i < PORT_SLOTS.length; i++) on(PORT_BASE + i * PER_PORT + s.ports[i] + 1);

  // Slot by slot, so indices come out in increasing order (as IncrementalForward needs).
  for (let q = 0; q < n; q++) {
    const p = (viewer + q) % n;
    let at = PLAYER_BASE + q * PER_PLAYER;
    on(at++);
    for (let j = 1; j <= 11; j++) if (pts[p] >= j) on(at + j - 1);
    at += 11;
    therm(at, HAND_STEPS, s.hands[p].reduce((a, b) => a + b, 0)); at += HAND_STEPS.length;
    therm(at, CARD_STEPS, s.cards[p].reduce((a, b) => a + b, 0)); at += CARD_STEPS.length;
    therm(at, SIPAHI_STEPS, s.sipahis[p]); at += SIPAHI_STEPS.length;
    therm(at, TRAIL_STEPS, s.trail[p]); at += TRAIL_STEPS.length;
    if (s.kotwal === p) on(at);
    if (s.trunk === p) on(at + 1);
    at += 2;
    for (let j = 0; j < 6; j++) if (portsHeld[p * 6 + j]) on(at + j);
    at += 6;
    for (let j = 0; j < PARTS; j++) { const x = partsCopy[p * PARTS + j]; if (x) on(at + j, x / PART_SCALE[j]); }
    on(at + PARTS, baseLogit[p]);
  }

  const hand = s.hands[viewer];
  for (let g = 0; g < N_GOODS; g++) for (let j = 1; j <= 4; j++) if (hand[g] >= j) on(OWN_BASE + g * 4 + j - 1);

  on(PHASE + PHASES.indexOf(s.phase));
  on(CURRENT + slot(s.current));
  const actor = whoActs(s);
  if (actor >= 0) on(ACTOR + slot(actor));
  for (let g = 0; g < N_GOODS; g++) for (let j = 0; j < BANK_STEPS.length; j++) if (s.bank[g] <= BANK_STEPS[j]) on(BANK + g * BANK_STEPS.length + j);
  therm(HOARD, HOARD_STEPS, s.hoard.reduce((a, b) => a + b, 0));
  therm(DECK, DECK_STEPS, s.deck.length);
  therm(TURN, TURN_STEPS, s.turn);
  on(PLAYERS + (n === 4 ? 1 : 0));
  return k;
}
