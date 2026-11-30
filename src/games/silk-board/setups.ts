// Game setups for Silk Board's arena and training: a fixed suite that every engine is measured
// on, and a sampler that draws a random setup from everything the page's setup screen offers.
// Two suite entries (`heldOut`) are never drawn by the sampler's fixed points, so the arena shows
// how an engine trained on the mix handles setups it has not seen as such.

import { BANK_FLATS, BANK_TOWERS, MAX_FLATS, MAX_TOWERS } from './board';
import { CLASSIC_BANK, type Rules } from './rules';

/** A setup: the rules and the number of players. */
export interface Setup { name: string; players: number; rules: Rules; heldOut?: boolean }

const classic: Rules = { end: { kind: 'last' }, park: 'none', bank: CLASSIC_BANK, shortage: 'auction', bankruptToPlayer: 'classic', bankruptToBank: 'auction' };
const v = (name: string, players: number, change: Partial<Rules> = {}, heldOut = false): Setup => ({ name, players, rules: { ...classic, ...change }, heldOut });

/** The arena's suite, most-played first. */
export const SUITE: Setup[] = [
  v('classic-4', 4),
  v('classic-2', 2),
  v('classic-3', 3),
  v('classic-6', 6),
  v('unlimited-4', 4, { bank: { flats: null, towers: null } }),
  v('scarce-4', 4, { bank: { flats: 10, towers: 3 } }),
  v('pot-4', 4, { park: 'pot' }),
  v('simple-4', 4, { bankruptToPlayer: 'simple', bankruptToBank: 'return', shortage: 'first' }),
  v('timed-20', 4, { end: { kind: 'time', minutes: 20 } }),
  v('timed-60', 4, { end: { kind: 'time', minutes: 60 } }),
  v('odd-bank-5', 5, { bank: { flats: 19, towers: 7 }, park: 'bonus' }, true),
  v('timed-37-3', 3, { end: { kind: 'time', minutes: 37 }, park: 'pot', bankruptToBank: 'return' }, true),
];

/** Default relative weights of two to six players in `sampleSetup`. */
export const PLAYER_WEIGHTS: readonly number[] = [2, 3, 4, 2, 1.5];

/**
 * A random setup from everything setup offers, weighted towards common games: three or four
 * players (or `playerWeights`, for two to six players) and classic rules are the most likely,
 * timed games last 10 to 90 minutes, and custom banks hold any stock the board allows.
 */
export function sampleSetup(random: () => number, playerWeights: readonly number[] = PLAYER_WEIGHTS): Setup {
  const pick = <T,>(items: T[], weights: number[]) => {
    let r = random() * weights.reduce((a, b) => a + b, 0);
    for (let k = 0; k < items.length; k++) if ((r -= weights[k]) < 0) return items[k];
    return items[items.length - 1];
  };
  const players = pick([2, 3, 4, 5, 6], [...playerWeights]);
  const bankKind = pick(['classic', 'unlimited', 'custom'], [6, 2, 2]);
  const bank: Rules['bank'] = bankKind === 'classic' ? { flats: BANK_FLATS, towers: BANK_TOWERS }
    : bankKind === 'unlimited' ? { flats: null, towers: null }
    : { flats: Math.floor(random() * (MAX_FLATS + 1)), towers: Math.floor(random() * (MAX_TOWERS + 1)) };
  const timed = random() < 0.3;
  const rules: Rules = {
    end: timed ? { kind: 'time', minutes: 10 + Math.floor(random() * 81) } : { kind: 'last' },
    park: pick(['none', 'pot', 'bonus'] as const, [6, 2, 2]),
    bank,
    shortage: random() < 0.75 ? 'auction' : 'first',
    bankruptToPlayer: random() < 0.75 ? 'classic' : 'simple',
    bankruptToBank: random() < 0.75 ? 'auction' : 'return',
  };
  return { name: 'sampled', players, rules };
}
