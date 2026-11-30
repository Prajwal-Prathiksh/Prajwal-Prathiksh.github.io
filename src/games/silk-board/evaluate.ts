// The hand-made judge of a Silk Board position: every player's chance of winning, from what they
// own, what it earns, what they could build and what they risk on their next roll. The Medium
// computer plays with it, the trained network (net.ts) starts from games it played, and the
// decision layer (decide.ts) calls it the same way it calls the network.
//
// Each player gets a strength in lakhs, roughly "what this player is worth over the rest of the
// game": liquidation worth, plus expected rent income over a horizon, plus the value of groups
// they could complete or build up, minus their exposure on the next roll. A softmax over the
// strengths, with a temperature that grows with the money in play, turns them into chances.

import { BUILD, GROUPS, GROUP_SPACES, N_SPACES, PRICE, RENT } from './board';
import { LAND, LANDINGS, MOVES_PER_TURN } from './odds';
import { bankLeft, netWorth, rentFor, type State } from './rules';

/** The evaluator's weights; the Medium computer's character. Tuned against itself across setups. */
export interface EvalParams {
  /** Rounds of rent income counted in a last-player-standing game (a timed game counts the rounds left, up to this). */
  horizon: number;
  /** Share of a group's three-flat rent gain counted for each step towards owning it whole. */
  potential: number;
  /** Share of the rent gain from building a whole group up to three flats, counted before it is built. */
  buildUp: number;
  /** Cost per lakh of next-roll rent a player could not pay from cash. */
  shortfall: number;
  /** Value per lakh of unowned price within reach of the next roll (buying chances). */
  opportunity: number;
  /** Softmax temperature as a share of the average strength. */
  temperature: number;
}

/** The Medium computer's weights. */
export const MEDIUM: EvalParams = { horizon: 18, potential: 0.12, buildUp: 0.35, shortfall: 0.6, opportunity: 0.08, temperature: 0.35 };

/** What the evaluator needs besides the state: how many rounds a timed game has left (Infinity otherwise). */
export interface Outlook { roundsLeft: number }

const rent = new Float64Array(N_SPACES);

/**
 * The parts each player's strength is built from, `PARTS` numbers per player in seat order
 * (`out[p * PARTS + k]`), independent of the weights and the horizon. Rates are per opponent
 * move; the network (features.ts) reads them as inputs too.
 * 0 liquidation worth; 1 rent earned per opponent move; 2 what partly owned groups would earn
 * per opponent move once whole and built to three flats (weighted by the share owned, halved
 * when a rival holds part); 3 what whole groups would still gain per opponent move by building
 * to three flats; 4 what that building costs; 5 rent due on the next roll; 6 the shortfall
 * against cash on the next roll's worst rent, weighted by how likely rent is at all; 7 the
 * price of unowned property within reach of the next roll. 5–7 are scaled down for a player
 * at Silk Board, who only moves on a double.
 */
export const PARTS = 8;

export function parts(s: State, out: Float64Array): Float64Array {
  const n = s.out.length;
  for (let i = 0; i < N_SPACES; i++) rent[i] = PRICE[i] ? rentFor(s, i, -2, 7) : 0;
  const left = bankLeft(s);
  const canGrow = left.flats === null || left.flats > 0;
  for (let p = 0; p < n; p++) {
    const o0 = p * PARTS;
    for (let k = 0; k < PARTS; k++) out[o0 + k] = 0;
    if (s.out[p]) continue;
    out[o0] = netWorth(s, p);
    let income = 0;
    for (let i = 0; i < N_SPACES; i++) if (s.owner[i] === p) income += LANDINGS[i] * rent[i];
    out[o0 + 1] = income;
    for (let g = 0; g < GROUPS.length; g++) {
      const spaces = GROUP_SPACES[g];
      let mine = 0, theirs = 0, mortgaged = 0;
      for (const i of spaces) {
        const o = s.owner[i];
        if (o === p) { mine++; mortgaged += s.mortgaged[i]; } else if (o >= 0) theirs++;
      }
      if (!mine) continue;
      if (mine === spaces.length) {
        // Counted per space from its current rent, so a real flat (all of its gain) is always
        // worth more than leaving it as potential (a share of the gain).
        if (canGrow && !mortgaged) {
          for (const i of spaces) {
            if (s.flats[i] >= 3) continue;
            out[o0 + 3] += LANDINGS[i] * (RENT[i * 6 + 3] - rent[i]);
            out[o0 + 4] += (3 - s.flats[i]) * BUILD[i];
          }
        }
      } else {
        let gain = 0;
        for (const i of spaces) gain += LANDINGS[i] * (RENT[i * 6 + 3] - RENT[i * 6]);
        const share = mine / spaces.length;
        out[o0 + 2] += gain * share * share * (theirs ? 0.5 : 1);
      }
    }
    const at = s.pos[p], moving = s.jail[p] >= 0 ? 1 / 6 : 1;
    let due = 0, worst = 0, chances = 0;
    for (let j = 0; j < N_SPACES; j++) {
      const q = LAND[at * N_SPACES + j];
      if (!q) continue;
      const o = s.owner[j];
      if (o >= 0 && o !== p) { due += q * rent[j]; if (rent[j] > worst) worst = rent[j]; } else if (o < 0 && PRICE[j]) chances += q * PRICE[j];
    }
    out[o0 + 5] = moving * due;
    out[o0 + 6] = worst > s.cash[p] ? moving * (worst - s.cash[p]) * Math.min(1, due / Math.max(1, worst) * 6) : 0;
    out[o0 + 7] = moving * chances;
  }
  return out;
}

const part = new Float64Array(8 * PARTS);

/**
 * Each player's strength in lakhs into `out` (0 for players who are out), from `parts` and the
 * weights; returns the softmax temperature that turns strengths into chances.
 */
export function strengths(s: State, look: Outlook, w: EvalParams, out: Float64Array): number {
  const n = s.out.length;
  let alive = 0;
  for (let p = 0; p < n; p++) if (!s.out[p]) alive++;
  // A timed game is won on worth at the end, so income only counts for the rounds left.
  const k = (alive - 1) * MOVES_PER_TURN * Math.min(w.horizon, look.roundsLeft);
  parts(s, part);
  let total = 0;
  for (let p = 0; p < n; p++) {
    if (s.out[p]) { out[p] = 0; continue; }
    const x = p * PARTS;
    const value = part[x] + part[x + 1] * k + w.potential * part[x + 2] * k + w.buildUp * Math.max(0, part[x + 3] * k - part[x + 4])
      - part[x + 5] - w.shortfall * part[x + 6] + w.opportunity * part[x + 7];
    out[p] = Math.max(1, value);
    total += out[p];
  }
  // Scaled to the money in play, so the shape of the chances is the same early and late.
  return Math.max(50, w.temperature * total / Math.max(1, alive));
}

const strength = new Float64Array(8);

/**
 * Every player's chance of winning, written into `out` (length at least the number of players);
 * 0 for players who are out, and 1 for the winner of a finished game.
 */
export function evaluate(s: State, look: Outlook, w: EvalParams, out: Float64Array): Float64Array {
  const n = s.out.length;
  if (s.phase === 'over') { for (let p = 0; p < n; p++) out[p] = p === s.winner ? 1 : 0; return out; }
  const scale = strengths(s, look, w, strength);
  let max = -Infinity;
  for (let p = 0; p < n; p++) if (!s.out[p]) max = Math.max(max, strength[p] / scale);
  let sum = 0;
  for (let p = 0; p < n; p++) { out[p] = s.out[p] ? 0 : Math.exp(strength[p] / scale - max); sum += out[p]; }
  for (let p = 0; p < n; p++) out[p] /= sum;
  return out;
}
