// Hide & Sink's computer players: where to fire at each level, and a fleet that agrees with a sea's
// answers so far (for a computer taking over an absent player's seat in a room). Pure functions of
// the public `Sea`; the page and the smoke test call them.
//
// The three levels are the classic ladder of search strategies:
// - easy hunts at random and, after a hit, tries the squares next to the latest one, but now and
//   then forgets and fires at random again;
// - medium hunts only on a lattice the smallest ship afloat cannot slip through (every second
//   square while a two-square ship floats), and after hits works along their line;
// - hard fires where the most placements of the ships still afloat would cover, counting only
//   placements that avoid every miss and sunk ship and weighting heavily those that pass through
//   unexplained hits, so it targets and hunts with one rule.

import { LENGTHS, SIZE, SQUARES, placementsOf, shotAt, squaresOf, type Fleet, type Placement, type Sea } from './rules';

/** A computer player's level. */
export type Level = 'easy' | 'medium' | 'hard';

/** How often easy fires at random instead of following up a hit. */
const EASY_FORGETS = 0.3;
/**
 * The weight of a placement through `k` unexplained hits is `HIT_WEIGHT ** k`: large enough that
 * any placement through a hit outweighs every hunting placement over the same square.
 */
const HIT_WEIGHT = 400;

const pick = <T>(items: T[], rng: () => number) => items[Math.floor(rng() * items.length)];

const neighbours = (s: number) => {
  const x = s % SIZE, y = Math.floor(s / SIZE);
  return [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]
    .filter(([a, b]) => a >= 0 && b >= 0 && a < SIZE && b < SIZE)
    .map(([a, b]) => b * SIZE + a);
};

/** The squares of sunk ships, and the hits no sunk ship explains (some afloat ship covers each). */
function analyse(sea: Sea) {
  const sunkSquares = new Set(sea.sunk.flatMap((p) => (p ? squaresOf(p) : [])));
  const open = sea.hits.filter((s) => !sunkSquares.has(s));
  const afloat = LENGTHS.flatMap((n, i) => (sea.sunk[i] ? [] : [n]));
  return { sunkSquares, open, afloat };
}

/** The unshot squares of the sea. */
const unshot = (sea: Sea) => Array.from({ length: SQUARES }, (_, s) => s).filter((s) => !shotAt(sea, s));

/** The square a computer player of `level` fires at next. The sea must have an unshot square. */
export function chooseShot(sea: Sea, level: Level, rng: () => number = Math.random): number {
  if (level === 'hard') return densest(sea, rng);
  const { open, afloat } = analyse(sea);
  const free = (s: number) => !shotAt(sea, s);
  if (open.length && !(level === 'easy' && rng() < EASY_FORGETS)) {
    if (level === 'medium') {
      // Two or more open hits in a row: extend the run at either end.
      const ends = lineEnds(sea, open).filter(free);
      if (ends.length) return pick(ends, rng);
      const around = [...new Set(open.flatMap(neighbours))].filter(free);
      if (around.length) return pick(around, rng);
    } else {
      for (const hit of [...open].reverse()) {
        const around = neighbours(hit).filter(free);
        if (around.length) return pick(around, rng);
      }
    }
  }
  if (level === 'medium') {
    const step = Math.min(...afloat);
    const lattice = unshot(sea).filter((s) => ((s % SIZE) + Math.floor(s / SIZE)) % step === 0);
    if (lattice.length) return pick(lattice, rng);
  }
  return pick(unshot(sea), rng);
}

/** The unshot squares just past each end of a straight run of two or more open hits. */
function lineEnds(sea: Sea, open: number[]): number[] {
  const hits = new Set(open);
  const ends: number[] = [];
  for (const s of open) {
    const x = s % SIZE, y = Math.floor(s / SIZE);
    for (const [dx, dy] of [[1, 0], [0, 1]]) {
      // Only from the start of a run, so each run is walked once per direction.
      const before = [x - dx, y - dy];
      if (before[0] >= 0 && before[1] >= 0 && hits.has(before[1] * SIZE + before[0])) continue;
      let n = 1;
      while (x + dx * n < SIZE && y + dy * n < SIZE && hits.has((y + dy * n) * SIZE + x + dx * n)) n++;
      if (n < 2) continue;
      if (before[0] >= 0 && before[1] >= 0) ends.push(before[1] * SIZE + before[0]);
      if (x + dx * n < SIZE && y + dy * n < SIZE) ends.push((y + dy * n) * SIZE + x + dx * n);
    }
  }
  return ends.filter((s) => !shotAt(sea, s));
}

/**
 * For each square, the weighted number of placements of the ships afloat that cover it (see
 * `HIT_WEIGHT`). Placements over a miss or a sunk ship are impossible; so is one lying wholly on
 * hits, since that ship would already have been announced sunk.
 */
export function density(sea: Sea): Float64Array {
  const { sunkSquares, open, afloat } = analyse(sea);
  const openSet = new Set(open);
  const misses = new Set(sea.misses);
  const score = new Float64Array(SQUARES);
  for (const length of afloat) {
    for (const p of placementsOf(length)) {
      const cells = squaresOf(p);
      if (cells.some((s) => misses.has(s) || sunkSquares.has(s))) continue;
      const through = cells.filter((s) => openSet.has(s)).length;
      if (through === cells.length) continue;
      const weight = HIT_WEIGHT ** through;
      for (const s of cells) if (!openSet.has(s)) score[s] += weight;
    }
  }
  return score;
}

function densest(sea: Sea, rng: () => number): number {
  const score = density(sea);
  let best = -1;
  let ties: number[] = [];
  for (const s of unshot(sea)) {
    if (score[s] > best) { best = score[s]; ties = [s]; }
    else if (score[s] === best) ties.push(s);
  }
  return pick(ties, rng);
}

/**
 * A fleet consistent with every answer in `sea` (`consistent(fleet, sea)` holds), found by a
 * randomised search; null if none turns up within the search budget, which only happens for seas
 * no fleet can explain. Sunk ships keep their announced placements.
 */
export function sampleFleet(sea: Sea, rng: () => number = Math.random): Fleet | null {
  const { open } = analyse(sea);
  const misses = new Set(sea.misses);
  const hits = new Set(sea.hits);
  const fixed: Placement[] = sea.sunk.filter((p): p is Placement => Boolean(p));
  const todo = LENGTHS.map((n, i) => ({ n, i })).filter(({ i }) => !sea.sunk[i]).sort((a, b) => b.n - a.n);
  for (let attempt = 0; attempt < 200; attempt++) {
    const fleet: (Placement | null)[] = [...sea.sunk];
    const taken = new Set(fixed.flatMap(squaresOf));
    let budget = 4000;
    const place = (k: number): boolean => {
      const uncovered = open.filter((s) => !taken.has(s));
      if (k === todo.length) return uncovered.length === 0;
      if (--budget < 0 || uncovered.length > todo.slice(k).reduce((sum, t) => sum + t.n, 0)) return false;
      const options = placementsOf(todo[k].n).filter((p) => {
        const cells = squaresOf(p);
        return cells.every((s) => !taken.has(s) && !misses.has(s)) && !cells.every((s) => hits.has(s));
      });
      // Placements through an uncovered hit first, so the search does not wander far from the evidence.
      const through = options.filter((p) => squaresOf(p).some((s) => uncovered.includes(s)));
      const rest = options.filter((p) => !through.includes(p));
      for (const group of [through, rest]) {
        for (let j = group.length - 1; j > 0; j--) {
          const r = Math.floor(rng() * (j + 1));
          [group[j], group[r]] = [group[r], group[j]];
        }
      }
      for (const p of [...through, ...rest]) {
        const cells = squaresOf(p);
        cells.forEach((s) => taken.add(s));
        fleet[todo[k].i] = p;
        if (place(k + 1)) return true;
        cells.forEach((s) => taken.delete(s));
        if (budget < 0) return false;
      }
      return false;
    };
    if (place(0)) return fleet as Fleet;
  }
  return null;
}
