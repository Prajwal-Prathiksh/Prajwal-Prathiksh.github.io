// Chowka Bhara outlook: each player's chance of taking the next open place,
// shown in the bar above the board on the game page.
//
// The network (net.ts) gives each player's expected placing from an
// end-of-turn position. The outlook bar needs the chance of each place. A
// Plackett-Luce race (players drawn for first, then second, and so on, in
// proportion to their strengths) turns strengths into those chances; we pick
// the strengths whose expected placings match the network's, so the bar and
// the network agree.
//
// Mid-turn the position the mover will reach is not settled yet: owed throws
// are averaged over their odds (one throw deep), and held values are played
// out with the turn planner and the network, as a Hard computer would (without
// personality or the deal side of hits).

import { apply, boardOf, finished, recordSpend, recordThrow, stranded, throwOdds, type State, type Turn } from './rules';
import { netFor, netValue } from './net';
import { planTurn } from './plan';
import type { SocialState } from './social';

// Who moves after `player`: the next player still racing.
function followerOf(s: State, player: number): number {
  for (let k = 1; k <= s.players.length; k++) {
    const next = (player + k) % s.players.length;
    if (!finished(s, next)) return next;
  }
  return player;
}

/** The end-of-turn positions this turn can reach, with their chances (summing to 1). */
function settle(s: State, social: SocialState, player: number, turn: Turn, turnStart: State, throwsLeft = 1): [State, number][] {
  if (stranded(s, player, turn)) return [[turnStart, 1]];
  const board = boardOf(s);
  if (turn.owed > 0 && throwsLeft > 0) {
    return throwOdds(board).flatMap(([value, chance]) => {
      const t = { bank: [...turn.bank], owed: turn.owed };
      recordThrow(board, t, value);
      return settle(s, social, player, t, turnStart, throwsLeft - 1).map(([end, p]): [State, number] => [end, p * chance]);
    });
  }
  if (!turn.bank.length || turn.owed > 0) return [[s, 1]];
  const model = netFor(s);
  const next = followerOf(s, player);
  const { move } = planTurn(s, player, turn.bank, 0, turnStart, (end) => netValue(model, end, social, player, next), null, 1);
  if (!move) return [[s, 1]];
  const result = apply(s, move);
  const t = { bank: [...turn.bank], owed: 0 };
  recordSpend(t, move.value, result.hits.length > 0);
  return settle(result.state, social, player, t, turnStart, throwsLeft);
}

// Every order of up to four players, cached by count.
const ORDERS = new Map<number, number[][]>();
function orders(n: number): number[][] {
  let list = ORDERS.get(n);
  if (list) return list;
  const out: number[][] = [];
  const walk = (prefix: number[], rest: number[]) => {
    if (!rest.length) { out.push(prefix); return; }
    rest.forEach((r, i) => walk([...prefix, r], [...rest.slice(0, i), ...rest.slice(i + 1)]));
  };
  walk([], Array.from({ length: n }, (_, i) => i));
  ORDERS.set(n, list = out);
  return list;
}

/** place[i][k]: the chance that contender i finishes k-th, from their strengths, under Plackett-Luce. */
function placeProbabilities(strengths: number[]): number[][] {
  const n = strengths.length;
  const peak = Math.max(...strengths);
  const w = strengths.map((x) => Math.exp(x - peak));
  const place = strengths.map(() => Array(n).fill(0));
  for (const order of orders(n)) {
    let p = 1;
    let left = w.reduce((a, b) => a + b, 0);
    for (const i of order) { p *= w[i] / left; left -= w[i]; }
    order.forEach((i, k) => { place[i][k] += p; });
  }
  return place;
}

/** Strengths whose Plackett-Luce expected placings (1 first, 0 last) match `target`, and their place chances. */
function matchPlacings(target: number[]): number[][] {
  const n = target.length;
  // Expected placings among n players always average one half.
  const shift = 0.5 - target.reduce((a, b) => a + b, 0) / n;
  const goal = target.map((u) => Math.min(0.995, Math.max(0.005, u + shift)));
  const x = goal.map((u) => 4 * (u - 0.5));
  let place = placeProbabilities(x);
  for (let step = 0; step < 80; step++) {
    let worst = 0;
    for (let i = 0; i < n; i++) {
      const u = place[i].reduce((sum, p, k) => sum + p * (n - 1 - k) / (n - 1), 0);
      x[i] += 3 * (goal[i] - u);
      worst = Math.max(worst, Math.abs(goal[i] - u));
    }
    place = placeProbabilities(x);
    if (worst < 1e-4) break;
  }
  return place;
}

/**
 * Each player's chance of taking the next open place, indexed by player and
 * summing to 1; 0 for players already placed or finished. `current` is
 * mid-turn with `turn`, begun at `turnStart`; a turn that will roll back is
 * judged from where it began.
 * @param placed - players who already have a place, in finishing order.
 */
export function outlook(s: State, social: SocialState, current: number, turn: Turn, turnStart: State, placed: number[] = []): number[] {
  // A turn left with only unusable values rolls back: judge where it began.
  if (stranded(s, current, turn)) return outlook(turnStart, social, current, { bank: [], owed: 0 }, turnStart, placed);
  const n = s.players.length;
  const contenders = s.players.map((_, i) => i).filter((i) => !placed.includes(i) && !finished(s, i));
  const next = s.players.map(() => 0);
  if (contenders.length === 1) next[contenders[0]] = 1;
  if (contenders.length < 2) return next;
  const model = netFor(s);
  // Each contender's expected placing among everyone, averaged over where this turn may end.
  const value = contenders.map(() => 0);
  for (const [end, chance] of settle(s, social, current, turn, turnStart)) {
    const mover = followerOf(end, current);
    contenders.forEach((p, c) => { value[c] += chance * netValue(model, end, social, p, mover); });
  }
  // Rescaled to placings among the contenders: the others hold the places above them.
  const c = contenders.length;
  const place = matchPlacings(value.map((v) => v * (n - 1) / (c - 1)));
  contenders.forEach((p, i) => { next[p] = place[i][0]; });
  return next;
}

/**
 * How settled the race looks: 0 when every contender is equally likely, 1 when one is certain
 * (one minus the normalised entropy of the {@link outlook} chances). 1 with fewer than two contenders.
 */
export function outlookStrength(probabilities: number[]): number {
  const contenders = probabilities.filter((probability) => probability > 0).length;
  if (contenders < 2) return 1;
  const entropy = -probabilities.reduce((sum, probability) =>
    sum + (probability > 0 ? probability * Math.log(probability) : 0), 0);
  return Math.max(0, Math.min(1, 1 - entropy / Math.log(contenders)));
}
