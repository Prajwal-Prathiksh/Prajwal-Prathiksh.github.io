// Where Silk Board's tokens land: the board's Markov chain, computed once at load from the
// dice and the cards. Used by the computers' evaluator (evaluate.ts) and the network's derived
// inputs (features.ts) to judge how much rent a property earns and how much a player risks on
// their next roll.
//
// Simplifications, all small next to the dice: a card is drawn uniformly from its deck (the real
// deck order is shuffled and unknown to players), doubles' extra rolls are counted as a share of
// an extra move per turn (`MOVES_PER_TURN`), and a player at Silk Board is assumed to leave on
// their next roll.

import { DECK, JAIL, K, KIND, METROS, N_SPACES, UTILITIES } from './board';
import { DECKS } from './rules';

/** Probability of each dice total, indexed 0..12. */
export const ROLL = Float64Array.from({ length: 13 }, (_, t) => (t < 2 ? 0 : (6 - Math.abs(t - 7)) / 36));

/** Moves a player makes per turn on average: one, plus the extra moves doubles give (1/6 + 1/36). */
export const MOVES_PER_TURN = 1 + 1 / 6 + 1 / 36;

/** Where a card drawn on space `at` sends the player: the spaces landed on (with rent due) and their odds. */
function cardMoves(at: number): [number, number][] {
  const cards = DECKS[DECK[at]];
  const out: [number, number][] = [];
  for (const c of cards) {
    const w = 1 / cards.length;
    const e = c.effect;
    if (e.kind === 'move-to') out.push([e.to, w]);
    else if (e.kind === 'move-by') out.push([(at + e.steps + N_SPACES) % N_SPACES, w]);
    else if (e.kind === 'nearest-metro' || e.kind === 'nearest-utility') {
      const list = e.kind === 'nearest-metro' ? METROS : UTILITIES;
      let best = list[0];
      for (const j of list) if ((j - at + N_SPACES) % N_SPACES < (best - at + N_SPACES) % N_SPACES) best = j;
      out.push([best, w]);
    } else if (e.kind === 'jail') out.push([-1, w]);
    else out.push([at, w]);
  }
  return out;
}

/**
 * `LAND[i * 40 + j]`: the probability that one move from space `i` lands on `j` (rent is due
 * there). A card space counts as landed on, and so does where its card sends the player.
 */
export const LAND = new Float64Array(N_SPACES * N_SPACES);
/** `NEXT[i * 40 + j]`: the probability that one move from `i` ends the move on `j` (after cards and Silk Board). */
export const NEXT = new Float64Array(N_SPACES * N_SPACES);

for (let i = 0; i < N_SPACES; i++) {
  for (let t = 2; t <= 12; t++) {
    const p = ROLL[t], j = (i + t) % N_SPACES;
    LAND[i * N_SPACES + j] += p;
    if (KIND[j] === K.goToJail) { NEXT[i * N_SPACES + JAIL] += p; continue; }
    if (KIND[j] !== K.card) { NEXT[i * N_SPACES + j] += p; continue; }
    for (const [to, w] of cardMoves(j)) {
      if (to < 0) { NEXT[i * N_SPACES + JAIL] += p * w; continue; }
      if (to !== j) LAND[i * N_SPACES + to] += p * w;
      NEXT[i * N_SPACES + to] += p * w;
    }
  }
}

/**
 * Long-run share of landings on each space, per move: how often an average opponent move pays
 * rent there. The stationary distribution of `NEXT`, pushed through `LAND`. Sums to a little
 * over 1, since a card can send a player on to a second space in the same move.
 */
export const LANDINGS = (() => {
  let pi = new Float64Array(N_SPACES).fill(1 / N_SPACES);
  for (let it = 0; it < 200; it++) {
    const next = new Float64Array(N_SPACES);
    for (let i = 0; i < N_SPACES; i++) for (let j = 0; j < N_SPACES; j++) next[j] += pi[i] * NEXT[i * N_SPACES + j];
    pi = next;
  }
  const land = new Float64Array(N_SPACES);
  for (let i = 0; i < N_SPACES; i++) for (let j = 0; j < N_SPACES; j++) land[j] += pi[i] * LAND[i * N_SPACES + j];
  return land;
})();
