// Hide & Sink smoke test and level check: the fingerprint hash against known SHA-256 values, the
// rules' answers and consistency checks, fleets sampled to agree with half-played seas, and how many
// shots each computer level needs to sink a random fleet, plus head-to-head games between levels.
// npm run hide-and-sink:smoke

import { chooseShot, sampleFleet, type Level } from '../engine';
import {
  FLEET_SQUARES, SQUARES, allSunk, answer, consistent, emptySea, fingerprint, plausible, randomFleet, record, sha256,
  squaresOf, validFleet, type Fleet, type Sea,
} from '../rules';

const fail = (message: string): never => { throw new Error(message); };

/** A small seeded generator (mulberry32), so a failing game can be replayed from its seed. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- The hash ----
if (sha256('') !== 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855') fail('sha256 of the empty string');
if (sha256('abc') !== 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad') fail('sha256 of "abc"');
if (sha256('a'.repeat(1000)) !== '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3') fail('sha256 over many blocks');

/** Fires at `fleet` with `level` until it sinks; checks every answer on the way. Returns the shots fired. */
function sink(fleet: Fleet, level: Level, rng: () => number, game: number): { shots: number; halfway: Sea } {
  const sea = emptySea();
  let halfway: Sea | null = null;
  for (let shots = 1; shots <= SQUARES; shots++) {
    const square = chooseShot(sea, level, rng);
    if (sea.hits.includes(square) || sea.misses.includes(square)) fail(`game ${game}: ${level} fired twice at ${square}`);
    const result = answer(fleet, sea, square);
    const placement = result.sunk === null ? undefined : fleet[result.sunk];
    if (!plausible(sea, square, result, placement)) fail(`game ${game}: a true answer was judged implausible`);
    record(sea, square, result, placement);
    if (!consistent(fleet, sea)) fail(`game ${game}: the fleet disagrees with its own answers`);
    if (!halfway && sea.hits.length >= FLEET_SQUARES / 2) halfway = structuredClone(sea);
    if (allSunk(sea)) {
      if (sea.hits.length !== FLEET_SQUARES) fail(`game ${game}: sunk with ${sea.hits.length} hits`);
      return { shots, halfway: halfway! };
    }
  }
  return fail(`game ${game}: ${level} ran out of squares`);
}

// ---- Rules and sampling ----
const levels: Level[] = ['easy', 'medium', 'hard'];
const GAMES = 600;
const shotsBy: Record<Level, number[]> = { easy: [], medium: [], hard: [] };
let sampled = 0;
const started = performance.now();
for (let g = 0; g < GAMES; g++) {
  const rng = seeded(g + 1);
  const fleet = randomFleet(rng);
  if (!validFleet(fleet)) fail(`game ${g}: randomFleet made an illegal fleet`);
  const salt = 'salt' + g;
  if (fingerprint(fleet, salt) === fingerprint(randomFleet(rng), salt) && g < 3) fail('two fleets share a fingerprint');
  for (const level of levels) {
    const { shots, halfway } = sink(fleet, level, rng, g);
    shotsBy[level].push(shots);
    if (level === 'hard' && g % 6 === 0) {
      const other = sampleFleet(halfway, rng);
      if (!other || !consistent(other, halfway)) fail(`game ${g}: no consistent fleet sampled for a half-played sea`);
      sampled++;
    }
  }
}

// A lie shows: moving one ship off a recorded hit must break consistency.
{
  const fleet = randomFleet(seeded(99));
  const sea = emptySea();
  const target = squaresOf(fleet[0])[0];
  record(sea, target, answer(fleet, sea, target));
  const liar = fleet.map((p, i) => (i === 0 ? { ...p, x: (p.x + 4) % 5 } : p));
  if (validFleet(liar) && consistent(liar, sea) && !squaresOf(liar[0]).includes(target)) fail('a moved ship passed the consistency check');
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
console.log(`Shots to sink a random fleet (${GAMES} fleets, ${SQUARES} squares, ${FLEET_SQUARES} taken):`);
for (const level of levels) {
  const xs = shotsBy[level];
  console.log(`  ${level.padEnd(6)} median ${median(xs)}, mean ${mean(xs).toFixed(1)}, best ${Math.min(...xs)}, worst ${Math.max(...xs)}`);
}

// ---- Head to head: who sinks the other's fleet first, the first shooter alternating ----
const MATCHES = 400;
console.log(`Head to head (${MATCHES} games each, first shot alternating):`);
for (const [a, b] of [['medium', 'easy'], ['hard', 'medium'], ['hard', 'easy']] as [Level, Level][]) {
  let wins = 0;
  for (let g = 0; g < MATCHES; g++) {
    const rng = seeded(10_000 + g);
    const sa = sink(randomFleet(rng), a, rng, g).shots;
    const sb = sink(randomFleet(rng), b, rng, g).shots;
    // The first shooter wins a tie in shots.
    if (sa < sb || (sa === sb && g % 2 === 0)) wins++;
  }
  console.log(`  ${a} beats ${b} in ${((100 * wins) / MATCHES).toFixed(0)}%`);
}
console.log(`Sampled ${sampled} consistent fleets. All checks passed in ${((performance.now() - started) / 1000).toFixed(1)} s.`);
