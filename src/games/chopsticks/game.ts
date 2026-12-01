// Rules, exact solution and computer player for Chopsticks, used by the Chopsticks page and its
// companion (src/engines/chopsticks).
// A hand shows 0-4 fingers, 0 being out; sums wrap mod 5, so a hand reaching exactly 5 is out.
// A position is [mover's hands, opponent's hands]. Hand order does not matter to the rules, so
// the solution table is keyed on sorted hands; moves still name hands by their index.
// The whole game is solved by retrograde analysis when this module loads.

/** One player's two hands as finger counts 0-4; the page shows index 0 on the left of the screen. */
export type Hands = [number, number];
/**
 * `attack` adds the mover's hand `from` to the opponent's hand `to`, mod 5. `split` redistributes
 * the mover's fingers into `into`; the total may also drop by 5, and a dead hand can be revived.
 */
export type Move =
  | { kind: 'attack'; from: 0 | 1; to: 0 | 1 }
  | { kind: 'split'; into: Hands };
/**
 * The game-theoretic value of a position for the player to move. `plies` counts moves by both
 * players: for W the fewest until the forced win, for L the most the loser can hold out, 0 for D.
 */
export type Outcome = { result: 'W' | 'L' | 'D'; plies: number };

const sorted = ([a, b]: Hands): Hands => (a <= b ? [a, b] : [b, a]);
export const isDead = (h: Hands) => h[0] === 0 && h[1] === 0;
/** Order-insensitive position key, from the mover's side, used for the solution table and for repetition counting. */
export const key = (me: Hands, op: Hands) => `${sorted(me)}|${sorted(op)}`;

/**
 * Every legal move for the mover: each live hand on each live opposing hand, and every split of the
 * mover's total (or the total minus 5) into two hands of at most 4 that differs from the current
 * hands, ignoring order. Each split appears once, smaller hand first.
 */
export function legalMoves(me: Hands, op: Hands): Move[] {
  const moves: Move[] = [];
  for (const from of [0, 1] as const) {
    if (me[from] === 0) continue;
    for (const to of [0, 1] as const) {
      if (op[to] !== 0) moves.push({ kind: 'attack', from, to });
    }
  }
  const total = me[0] + me[1];
  const current = sorted(me).join();
  for (const t of new Set([total, total - 5])) {
    for (let a = Math.max(0, t - 4); a <= t / 2; a++) {
      const into: Hands = [a, t - a];
      if (t > 0 && into.join() !== current) moves.push({ kind: 'split', into });
    }
  }
  return moves;
}

/** [mover's hands, opponent's hands] after `move`, still in that order; the inputs are not changed. */
export function apply(me: Hands, op: Hands, move: Move): [Hands, Hands] {
  if (move.kind === 'split') return [[...move.into], [...op]];
  const next: Hands = [...op];
  next[move.to] = (next[move.to] + me[move.from]) % 5;
  return [[...me], next];
}

/**
 * Retrograde analysis over all 196 positions where both players have a live hand (14 sorted
 * hand pairs each). Each sweep labels the positions decided by the previous sweep's table, so W
 * gets the fewest plies to a forced win and L the most plies before the loss. Positions never
 * decided are draws: with best play the game cycles. Pure: every call recomputes the same table
 * (the module solves once, on load; the companion calls it again to time it).
 */
export function solve(): Map<string, Outcome> {
  const live: Hands[] = [];
  for (let a = 0; a <= 4; a++) for (let b = a; b <= 4; b++) if (a || b) live.push([a, b]);
  const positions = live.flatMap((me) => live.map((op) => [me, op] as [Hands, Hands]));
  const table = new Map<string, Outcome>();

  for (let changed = true; changed; ) {
    changed = false;
    const snapshot = new Map(table);
    for (const [me, op] of positions) {
      const k = key(me, op);
      if (table.has(k)) continue;
      const children = legalMoves(me, op).map((m) => {
        const [mine, theirs] = apply(me, op, m);
        return isDead(theirs) ? ({ result: 'L', plies: 0 } as Outcome) : snapshot.get(key(theirs, mine));
      });
      const losses = children.filter((c) => c?.result === 'L');
      if (losses.length) {
        table.set(k, { result: 'W', plies: 1 + Math.min(...losses.map((c) => c!.plies)) });
        changed = true;
      } else if (children.every((c) => c?.result === 'W')) {
        table.set(k, { result: 'L', plies: 1 + Math.max(...children.map((c) => c!.plies)) });
        changed = true;
      }
    }
  }
  for (const [me, op] of positions) {
    if (!table.has(key(me, op))) table.set(key(me, op), { result: 'D', plies: 0 });
  }
  return table;
}

const table = solve();

/** The value of a position where both players have a live hand, for the player to move. */
export const outcome = (me: Hands, op: Hands): Outcome => table.get(key(me, op))!;

/**
 * What `move` leads to for the player who makes it: a win in 1 when it knocks out the opponent's
 * last hand, otherwise the opponent's value afterwards turned round, one move longer.
 */
export function moveValue(me: Hands, op: Hands, move: Move): Outcome {
  const [mine, theirs] = apply(me, op, move);
  if (isDead(theirs)) return { result: 'W', plies: 1 };
  const reply = outcome(theirs, mine);
  return reply.result === 'D' ? reply : { result: reply.result === 'L' ? 'W' : 'L', plies: reply.plies + 1 };
}

/** A move's value as one number, larger is better: faster wins first, then draws, then slower losses. */
export const rank = (o: Outcome) => (o.result === 'W' ? 1000 - o.plies : o.result === 'D' ? 0 : -1000 + o.plies);

const pick = <T>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];

/**
 * A perfect move for the mover: the fastest win, else a draw, else the slowest loss, ties broken
 * at random. With probability `randomness` (0-1) it plays a uniformly random legal move instead.
 */
export function bestMove(me: Hands, op: Hands, randomness = 0): Move {
  const moves = legalMoves(me, op);
  if (Math.random() < randomness) return pick(moves);
  const scored = moves.map((move) => ({ move, score: rank(moveValue(me, op, move)) }));
  const top = Math.max(...scored.map((s) => s.score));
  return pick(scored.filter((s) => s.score === top)).move;
}
