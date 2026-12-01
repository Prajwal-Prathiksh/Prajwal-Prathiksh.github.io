// The Silk Board network's inputs: a position as one player (the viewer) sees it, for any number
// of players and any setup. Used by net.ts (forward pass) and tools/train.ts (training samples).
//
// Players sit in six slots in turn order from the viewer (slot 0 is the viewer), so one network
// serves two to six players; unused slots stay off. Most inputs are on/off and only a hundred or
// so are on at once, so the encoding is sparse: `encode` writes the indices of the inputs that
// are on and their values (1 for on/off inputs, a scaled number for the few numeric ones).
//
// Layout, in order:
// - per ownable space (28): owner slot (6); buildings as a thermometer (at least 1, 2, 3, 4
//   flats, a tower) and mortgaged, each split by whether the viewer owns it (12);
// - per player slot (6): in the game; cash as a thermometer over CASH_STEPS plus a scaled
//   number; position (40); at Silk Board, and its two failed-roll steps; holds a pass; whole
//   groups (at least 1, 2, 3); the Medium evaluator's parts for that player (worth, rent
//   earned, what partly owned groups and building would add and cost, rent due and shortfall
//   on the next roll, buying chances; see `parts` in evaluate.ts) and its judgement of them
//   (the player's softmax logit, centred over the players still in), as scaled numbers;
// - the game: the slot to act, the current player's slot, the phase; flats and towers left in
//   the bank (thermometers, or unlimited); money in the park; players left; rounds left in a
//   timed game (thermometer and scaled);
// - the setup: end rule, park rule, shortage rule and both bankruptcy rules.

import { GROUPS, N_SPACES, PRICE, TOWER } from './board';
import { MEDIUM, PARTS, parts, strengths } from './evaluate';
import { bankLeft, groupOwner, whoActs, type State } from './rules';

const SLOTS = 6;
/** The spaces that can be owned, in board order; `OWNABLE[k]` is a space index. */
const OWNABLE = Uint8Array.from([...Array(N_SPACES).keys()].filter((i) => PRICE[i] > 0));

const PER_SPACE = SLOTS + 12;
const CASH_STEPS = [50, 100, 200, 300, 500, 800, 1200, 2000, 3000];
/** Dense inputs per player: the evaluator's eight parts and its logit. */
const DENSE = PARTS + 1;
const PER_PLAYER = 1 + CASH_STEPS.length + 1 + N_SPACES + 3 + 1 + 3 + DENSE;
/** Scale of each evaluator part as an input (lakhs, or lakhs per opponent move), in `parts` order. */
const PART_SCALE = [2000, 20, 20, 20, 1000, 50, 500, 300];
const PHASES = ['roll', 'buy', 'auction', 'act', 'debt', 'over'] as const;
const BANK_STEPS = [1, 2, 4, 8, 16];
const ROUND_STEPS = [2, 5, 10, 20];

const SPACE_BASE = 0;
const PLAYER_BASE = SPACE_BASE + OWNABLE.length * PER_SPACE;
const GAME_BASE = PLAYER_BASE + SLOTS * PER_PLAYER;
const ACT_SLOT = GAME_BASE;
const CURRENT_SLOT = ACT_SLOT + SLOTS;
const PHASE = CURRENT_SLOT + SLOTS;
const BANK_FLATS = PHASE + PHASES.length;
const BANK_TOWERS = BANK_FLATS + BANK_STEPS.length + 1;
const POT = BANK_TOWERS + BANK_STEPS.length + 1;
const ALIVE = POT + 1;
const ROUNDS = ALIVE + 5;
const RULES = ROUNDS + 1 + ROUND_STEPS.length + 1;

/** The number of inputs. */
export const INPUTS = RULES + 11;
/** The most inputs `encode` can turn on for one position (a safe bound for buffer sizes). */
export const MAX_ACTIVE = 512;

const part = new Float64Array(8 * PARTS);
const strength = new Float64Array(8);
const whole = new Uint8Array(8);
/**
 * Per player, after `prepare`: the Medium evaluator's softmax logit (strength over its
 * temperature), centred over the players still in. A residual network (net.ts) adds its output
 * to this, so it starts from exactly Medium's judgement.
 */
export const baseLogit = new Float64Array(8);
let prepared: State | null = null;
let preparedRounds = NaN;

/**
 * Computes the parts of the inputs that do not depend on the viewer (the evaluator's parts and
 * judgement, whole groups), so `encodeView` can then encode every player's view of the same
 * position cheaply. Call again after the position changes.
 */
export function prepare(s: State, roundsLeft: number): void {
  prepared = s;
  preparedRounds = roundsLeft;
  const n = s.out.length;
  parts(s, part);
  const scale = strengths(s, { roundsLeft }, MEDIUM, strength);
  let mean = 0, alive = 0;
  for (let p = 0; p < n; p++) { whole[p] = 0; if (!s.out[p]) { mean += strength[p] / scale; alive++; } }
  mean /= Math.max(1, alive);
  for (let p = 0; p < n; p++) baseLogit[p] = s.out[p] ? 0 : strength[p] / scale - mean;
  for (let g = 0; g < GROUPS.length; g++) { const o = groupOwner(s, g); if (o >= 0) whole[o]++; }
}

/**
 * Writes the inputs that are on for position `s` seen by `viewer` into `index` and `value`, and
 * returns how many. `roundsLeft` is the rounds a timed game has left (Infinity otherwise).
 * Buffers need room for `MAX_ACTIVE` entries.
 */
export function encode(s: State, viewer: number, roundsLeft: number, index: Uint16Array, value: Float32Array): number {
  prepare(s, roundsLeft);
  return encodeView(s, viewer, roundsLeft, index, value);
}

/** `encode` for a position `prepare` has just seen (unchanged since); throws otherwise. */
export function encodeView(s: State, viewer: number, roundsLeft: number, index: Uint16Array, value: Float32Array): number {
  if (prepared !== s || !Object.is(preparedRounds, roundsLeft)) throw new Error('encodeView needs prepare(s, roundsLeft) first');
  const n = s.out.length;
  let k = 0;
  const on = (i: number, v = 1) => { index[k] = i; value[k] = v; k++; };
  const slotOf = (p: number) => (p - viewer + n) % n;

  for (let o = 0; o < OWNABLE.length; o++) {
    const i = OWNABLE[o], owner = s.owner[i];
    if (owner < 0) continue;
    const base = SPACE_BASE + o * PER_SPACE;
    on(base + slotOf(owner));
    const side = base + SLOTS + (owner === viewer ? 0 : 6);
    const f = s.flats[i];
    if (f === TOWER) { for (let t = 0; t < 4; t++) on(side + t); on(side + 4); } else for (let t = 0; t < f; t++) on(side + t);
    if (s.mortgaged[i]) on(side + 5);
  }

  let alive = 0;
  for (let p = 0; p < n; p++) {
    if (s.out[p]) continue;
    alive++;
    const base = PLAYER_BASE + slotOf(p) * PER_PLAYER;
    let c = base;
    on(c++);
    const cash = s.cash[p];
    for (const step of CASH_STEPS) { if (cash >= step) on(c); c++; }
    on(c++, cash / 1000);
    on(c + s.pos[p]); c += N_SPACES;
    if (s.jail[p] >= 0) { on(c); for (let t = 0; t < s.jail[p] && t < 2; t++) on(c + 1 + t); }
    c += 3;
    if (s.passes[p]) on(c);
    c++;
    for (let t = 0; t < 3; t++) { if (whole[p] > t) on(c); c++; }
    for (let k = 0; k < PARTS; k++) { const x = part[p * PARTS + k]; if (x) on(c, x / PART_SCALE[k]); c++; }
    on(c++, Math.max(-3, Math.min(3, baseLogit[p] / 3)));
  }

  on(ACT_SLOT + slotOf(Math.max(0, whoActs(s))));
  on(CURRENT_SLOT + slotOf(s.current));
  on(PHASE + PHASES.indexOf(s.phase));
  const left = bankLeft(s);
  const stock = (base: number, n: number | null) => {
    if (n === null) { on(base + BANK_STEPS.length); return; }
    for (let t = 0; t < BANK_STEPS.length; t++) if (n >= BANK_STEPS[t]) on(base + t);
  };
  stock(BANK_FLATS, left.flats);
  stock(BANK_TOWERS, left.towers);
  if (s.pot) on(POT, s.pot / 500);
  on(ALIVE + Math.min(4, Math.max(0, alive - 2)));
  if (Number.isFinite(roundsLeft)) {
    on(ROUNDS);
    for (let t = 0; t < ROUND_STEPS.length; t++) if (roundsLeft <= ROUND_STEPS[t]) on(ROUNDS + 1 + t);
    on(ROUNDS + 1 + ROUND_STEPS.length, Math.min(1, roundsLeft / 40));
  }
  const r = s.rules;
  // A game that ends on time or after so many rounds is won by net worth when it stops; both read
  // the same rounds-left input, so they share one flag.
  on(RULES + (r.end.kind === 'last' ? 0 : 1));
  on(RULES + 2 + (r.park === 'none' ? 0 : r.park === 'pot' ? 1 : 2));
  on(RULES + 5 + (r.shortage === 'auction' ? 0 : 1));
  on(RULES + 7 + (r.bankruptToPlayer === 'classic' ? 0 : 1));
  on(RULES + 9 + (r.bankruptToBank === 'auction' ? 0 : 1));
  return k;
}


/**
 * The input layout's blocks in order: where each starts, how many inputs it has and, for the
 * repeated blocks, the inputs per entry (per ownable space, per player slot). For figures and
 * documentation; `encodeView` is the definition.
 */
export const INPUT_BLOCKS = [
  { name: 'spaces', start: SPACE_BASE, size: PLAYER_BASE - SPACE_BASE, per: PER_SPACE, count: OWNABLE.length },
  { name: 'players', start: PLAYER_BASE, size: GAME_BASE - PLAYER_BASE, per: PER_PLAYER, count: SLOTS },
  { name: 'game', start: GAME_BASE, size: RULES - GAME_BASE, per: RULES - GAME_BASE, count: 1 },
  { name: 'setup', start: RULES, size: INPUTS - RULES, per: INPUTS - RULES, count: 1 },
] as const;
