// Hexapur's win chances: every player's chance of winning from a position, as the trained network
// (net.ts) judges it, or the hand-written evaluator (evaluate.ts) until one is trained, corrected
// by one calibration temperature. The page shows them on the player cards and in the end-of-game
// summary.
//
// The chances are the judgement the Hard computer plays by, and assume every player plays equally
// well from here: they judge the position, not the people. They read only what the whole table
// can see (no one's stepwells), so they are the same on every seat's screen.

import { evaluate } from './evaluate';
import { chances, type NetModel } from './net';
import type { State } from './rules';

/**
 * The calibration temperature: each raw chance is raised to the power 1 / TEMPERATURE and the
 * chances are renormalised; below 1 sharpens them, above 1 softens them. Fitted to the shipped
 * network over 600 headless games between Hard computers: 1.1 keeps its mean calibration error
 * to 1.2 percentage points. It suits the network only: the evaluator's raw chances are much more
 * overconfident (it wants about 1.85), but it judges only for the moment before the network
 * loads. Refit with `npm run hexapur:calibrate` after every training run.
 */
export const TEMPERATURE = 1.1;

/** Every player's chance of winning from `s` (seat order; 1 for the winner of a finished game), with `model` or the evaluator. */
export function winChances(model: NetModel | null, s: State, out: Float64Array = new Float64Array(s.names.length)): Float64Array {
  if (model) chances(model, s, out); else evaluate(s, out);
  return s.phase === 'over' ? out : sharpen(out, TEMPERATURE);
}

/** Raises every chance in `p` to the power 1 / `t` and renormalises them, in place; zeros stay zero. */
export function sharpen(p: Float64Array, t: number): Float64Array {
  if (t === 1) return p;
  let total = 0;
  for (let i = 0; i < p.length; i++) { p[i] = p[i] > 0 ? Math.pow(p[i], 1 / t) : 0; total += p[i]; }
  if (total > 0) for (let i = 0; i < p.length; i++) p[i] /= total;
  return p;
}
