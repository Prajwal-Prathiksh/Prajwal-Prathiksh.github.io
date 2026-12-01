// Silk Board's win chances: every player's chance of winning from a position, as the value
// network (net.ts) judges it, corrected by one calibration temperature. The page shows them on the
// player chips, in the win-chances strip, in trade offers and in the end-of-game chart.
//
// The chances come from the same network the Hard computer plays with, and assume every player
// plays equally well from here: the network judges the position, not the people.

import { roundsLeft } from './ai';
import { chances, type NetModel } from './net';
import type { State } from './rules';

/**
 * The calibration temperature: each raw chance is raised to the power 1 / TEMPERATURE and the
 * chances are renormalised, which sharpens them. Over 3,600 headless games on setups drawn from
 * everything the setup screen offers, the raw chances are slightly too cautious about favourites
 * (a player given 65% won 73% of the time), and 0.85 brings the mean calibration error from 1.7
 * to 0.7 percentage points. Games that end after so many rounds fit 0.80, close enough to share
 * the value. Refit with `npm run silk-board:calibrate` after retraining the network.
 */
export const TEMPERATURE = 0.85;

/**
 * Every player's chance of winning from `s`, into `out` (0 for players out of the game; 1 for the
 * winner of a finished game). `now` is the clock in ms, which a timed game's rounds left are read
 * from, as the computers read it.
 */
export function winChances(m: NetModel, s: State, now: number, out: Float64Array = new Float64Array(s.out.length)): Float64Array {
  chances(m, s, roundsLeft(s, now), out);
  if (s.phase === 'over') return out;
  return sharpen(out, TEMPERATURE);
}

/** Raises every chance in `p` to the power 1 / `t` and renormalises them, in place; zeros stay zero. */
export function sharpen(p: Float64Array, t: number): Float64Array {
  let sum = 0;
  for (let i = 0; i < p.length; i++) {
    p[i] = p[i] > 0 ? Math.pow(p[i], 1 / t) : 0;
    sum += p[i];
  }
  if (sum > 0) for (let i = 0; i < p.length; i++) p[i] /= sum;
  return p;
}
