// Rules and computer player for Ali Guli Mane, a mancala game from Karnataka, used by the
// Ali Guli Mane page.
//
// Holes 0-6 belong to player 0 (left to right along the bottom), 7-13 to player 1 (right to
// left along the top), so +1 runs anticlockwise round the board. Hole i faces hole 13 - i.

/** 0 sits along the bottom (the person on the page), 1 along the top. */
export type Player = 0 | 1;
/** The way shells are sown: 1 is anticlockwise (increasing hole numbers), -1 clockwise. */
export type Direction = 1 | -1;

/** The rule choices for a match. */
export interface Config {
  /** Shells in each hole at the start of a round, and what it costs to refill one hole in later rounds. */
  perHole: number;
  direction: Direction;
  /** Any hole, on either side, that reaches four shells while sowing goes straight to the sower. */
  fourRule: boolean;
}

/** A position within a round. */
export interface State {
  /** Shells in each of the 14 holes; a closed hole holds 0. */
  pits: number[];
  /** Holes a player could not fill at the start of the round; sowing skips them until the round ends. */
  closed: boolean[];
  /** Each player's store, indexed by Player; it includes shells left over after filling holes at the start of the round. */
  captured: [number, number];
}

/**
 * One step of a move, in the order it happened, for the page to animate. `pick` lifts a hole's
 * shells (the chosen hole, then each relay pickup); `drop` sows one shell; `four` is a hole taken
 * under the four-shell rule; `capture` takes the hole beyond an empty hole and the hole facing
 * it; `miss` ends the move on two empty holes with nothing taken.
 */
export type Event =
  | { type: 'pick'; hole: number; count: number }
  | { type: 'drop'; hole: number }
  | { type: 'four'; hole: number; player: Player }
  | { type: 'capture'; holes: number[]; count: number; player: Player }
  | { type: 'miss'; hole: number };

export const HOLES = 14;
/** Safety cap on shells sown in one move: relay sowing could cycle forever, so past it the move just stops. */
const MAX_DROPS = 10_000;

export const owner = (hole: number): Player => (hole < 7 ? 0 : 1);
/** The hole facing `hole` across the board. */
export const opposite = (hole: number) => 13 - hole;
/** A player's holes in anticlockwise order, which starts at that player's own left. */
export const holesOf = (p: Player) => (p === 0 ? [0, 1, 2, 3, 4, 5, 6] : [7, 8, 9, 10, 11, 12, 13]);

const clone = (s: State): State => ({
  pits: [...s.pits],
  closed: [...s.closed],
  captured: [...s.captured],
});

/**
 * The opening position of a round. Without `totals` every hole gets `perHole` shells. With each
 * player's shells from the last round, a player fills as many holes as they can afford, starting
 * from their left, closes the rest and keeps the remainder in their store.
 */
export function newRound(perHole: number, totals?: [number, number]): State {
  const pits = Array(HOLES).fill(0);
  const closed = Array(HOLES).fill(false);
  const captured: [number, number] = [0, 0];
  for (const p of [0, 1] as const) {
    const total = totals ? totals[p] : perHole * 7;
    const filled = Math.min(7, Math.floor(total / perHole));
    holesOf(p).forEach((h, i) => {
      if (i < filled) pits[h] = perHole;
      else closed[h] = true;
    });
    captured[p] = total - filled * perHole;
  }
  return { pits, closed, captured };
}

/** Whether a player with `total` shells can fill at least one hole; false means they have lost the match. */
export const canPlayRound = (perHole: number, total: number) => total >= perHole;

/** The player's open holes that hold shells. */
export const legalMoves = (s: State, p: Player) => holesOf(p).filter((h) => !s.closed[h] && s.pits[h] > 0);

/** The next open hole after `hole` in direction `dir`, skipping closed holes. */
const step = (s: State, hole: number, dir: Direction) => {
  let h = hole;
  do h = (h + dir + HOLES) % HOLES;
  while (s.closed[h]);
  return h;
};

/**
 * Plays `hole` for `player` and returns the new state; `start` is not changed. Shells are sown one
 * per hole, skipping closed holes and the hole the current handful came from. When the hand is
 * empty, a full next hole is lifted and sown on; an empty one means the player captures the hole
 * beyond it with the hole facing that, unless it is empty too. Each step is appended to `events`
 * when given.
 */
export function play(start: State, player: Player, hole: number, cfg: Config, events?: Event[]): State {
  const s = clone(start);
  let source = hole;
  let hand = s.pits[source];
  s.pits[source] = 0;
  events?.push({ type: 'pick', hole: source, count: hand });
  let at = source;
  let drops = 0;

  for (;;) {
    while (hand > 0) {
      at = step(s, at, cfg.direction);
      if (at === source) continue; // skip the hole the shells came from
      s.pits[at]++;
      hand--;
      events?.push({ type: 'drop', hole: at });
      if (cfg.fourRule && s.pits[at] === 4) {
        s.captured[player] += 4;
        s.pits[at] = 0;
        events?.push({ type: 'four', hole: at, player });
      }
      if (++drops > MAX_DROPS) return s;
    }

    const next = step(s, at, cfg.direction);
    if (s.pits[next] > 0) {
      source = next;
      at = next;
      hand = s.pits[next];
      s.pits[next] = 0;
      events?.push({ type: 'pick', hole: next, count: hand });
      continue;
    }

    const target = step(s, next, cfg.direction);
    if (s.pits[target] === 0) {
      events?.push({ type: 'miss', hole: target });
      return s;
    }
    const holes = [target, opposite(target)];
    const count = holes.reduce((n, h) => n + s.pits[h], 0);
    holes.forEach((h) => (s.pits[h] = 0));
    s.captured[player] += count;
    events?.push({ type: 'capture', holes, count, player });
    return s;
  }
}

/** True once either player has no shells to sow, which ends the round. */
export const roundOver = (s: State) => legalMoves(s, 0).length === 0 || legalMoves(s, 1).length === 0;

/** Each player's total at the end of a round: their store plus the shells left in their own row. */
export function finishRound(s: State): [number, number] {
  const side = (p: Player) => holesOf(p).reduce((n, h) => n + s.pits[h], 0);
  return [s.captured[0] + side(0), s.captured[1] + side(1)];
}

// ---- Computer player ----

/**
 * Margin of stored shells from `p`'s view. A finished round counts final totals, scaled by 100 so a
 * decided round outweighs any lead still in play.
 */
const score = (s: State, p: Player) => {
  if (roundOver(s)) {
    const [a, b] = finishRound(s);
    return (p === 0 ? a - b : b - a) * 100;
  }
  return p === 0 ? s.captured[0] - s.captured[1] : s.captured[1] - s.captured[0];
};

/** Negamax with alpha-beta pruning, from `p`'s view; past the deadline it returns the static score. */
function search(s: State, p: Player, depth: number, alpha: number, beta: number, cfg: Config, deadline: number): number {
  if (depth === 0 || roundOver(s) || performance.now() > deadline) return score(s, p);
  let best = -Infinity;
  for (const h of legalMoves(s, p)) {
    const v = -search(play(s, p, h, cfg), (1 - p) as Player, depth - 1, -beta, -alpha, cfg, deadline);
    if (v > best) best = v;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

/**
 * The hole the computer plays for `p`, which must have a legal move. Easy picks a random hole 40%
 * of the time and otherwise the best immediate gain. Hard deepens a search up to 10 moves ahead
 * within about 350 ms and plays from the deepest search that finished. Ties are broken at random.
 */
export function computerMove(s: State, p: Player, cfg: Config, level: 'easy' | 'hard'): number {
  const moves = legalMoves(s, p);
  const pick = <T>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
  if (level === 'easy') {
    if (Math.random() < 0.4) return pick(moves);
    const gains = moves.map((h) => score(play(s, p, h, cfg), p));
    const top = Math.max(...gains);
    return pick(moves.filter((_, i) => gains[i] === top));
  }

  // Iterative deepening within a time budget, keeping the last full answer.
  const deadline = performance.now() + 350;
  let choice = pick(moves);
  for (let depth = 1; depth <= 10; depth++) {
    let best = -Infinity;
    let bestMoves: number[] = [];
    for (const h of moves) {
      const v = -search(play(s, p, h, cfg), (1 - p) as Player, depth - 1, -Infinity, Infinity, cfg, deadline);
      if (v > best) [best, bestMoves] = [v, [h]];
      else if (v === best) bestMoves.push(h);
    }
    if (performance.now() > deadline) break;
    choice = pick(bestMoves);
  }
  return choice;
}
