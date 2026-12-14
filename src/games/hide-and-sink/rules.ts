// Hide & Sink's rules: a 9 x 9 sea, a fleet of five ships (4, 3, 3, 2 and 2 squares) that may
// touch but not overlap, one shot per turn, and every sunk ship announced with where it lay. The
// page, the computer players (engine.ts) and the smoke test share this module; it has no DOM.
//
// Squares are numbered 0..80 in reading order: square `y * 9 + x`, with x the column (A..I) and
// y the row (1..9), both 0-based.

/** Squares along each side of the sea. */
export const SIZE = 9;
/** Squares in the sea. */
export const SQUARES = SIZE * SIZE;
/** The fleet's ship lengths. Ship `i` of every fleet has length `LENGTHS[i]`. */
export const LENGTHS = [4, 3, 3, 2, 2] as const;
/** Squares the whole fleet covers. */
export const FLEET_SQUARES = LENGTHS.reduce((sum, n) => sum + n, 0);

/** Where one ship lies: its top-left square (0-based), its length, and whether it runs down. */
export interface Placement {
  x: number;
  y: number;
  length: number;
  vertical: boolean;
}

/** Five placements; ship `i` has length `LENGTHS[i]`. */
export type Fleet = Placement[];

/**
 * What everyone may know about one player's sea: the squares shot at and found taken (`hits`) or
 * open (`misses`), in the order they were fired at, and each ship's placement once it sinks
 * (`sunk[i]`, null while ship `i` is afloat).
 */
export interface Sea {
  hits: number[];
  misses: number[];
  sunk: (Placement | null)[];
}

/** The answer to one shot. `sunk` is the index of the ship it sank, or null. */
export interface Answer {
  hit: boolean;
  sunk: number | null;
}

/** A square's name as the board labels it, such as "F4". */
export const coord = (square: number) => 'ABCDEFGHI'[square % SIZE] + (1 + Math.floor(square / SIZE));

/** The squares a ship covers, from its top-left end. */
export function squaresOf({ x, y, length, vertical }: Placement): number[] {
  return Array.from({ length }, (_, i) => y * SIZE + x + i * (vertical ? SIZE : 1));
}

/** Whether `p` lies inside the sea. */
export const inside = (p: Placement) =>
  p.x >= 0 && p.y >= 0 && p.x + (p.vertical ? 1 : p.length) <= SIZE && p.y + (p.vertical ? p.length : 1) <= SIZE;

/** Whether `p` lies inside the sea without overlapping any of `others`. */
export function fits(p: Placement, others: Placement[]): boolean {
  if (!inside(p)) return false;
  const mine = squaresOf(p);
  return !others.some((o) => squaresOf(o).some((s) => mine.includes(s)));
}

/** Every placement of a ship of `length` inside the sea. */
export function placementsOf(length: number): Placement[] {
  const all: Placement[] = [];
  for (const vertical of [false, true])
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        const p = { x, y, length, vertical };
        if (inside(p)) all.push(p);
      }
  return all;
}

/** A fleet laid at random, every legal placement of each ship in turn equally likely. */
export function randomFleet(rng: () => number = Math.random): Fleet {
  for (;;) {
    const fleet: Fleet = [];
    for (const length of LENGTHS) {
      const choices = placementsOf(length).filter((p) => fits(p, fleet));
      if (!choices.length) break;
      fleet.push(choices[Math.floor(rng() * choices.length)]);
    }
    if (fleet.length === LENGTHS.length) return fleet;
  }
}

/** Whether `fleet` is a legal fleet: the right ships, inside the sea, none overlapping. */
export function validFleet(fleet: unknown): fleet is Fleet {
  if (!Array.isArray(fleet) || fleet.length !== LENGTHS.length) return false;
  const placed: Placement[] = [];
  return fleet.every((p, i) => {
    const ok = p && Number.isInteger(p.x) && Number.isInteger(p.y) && typeof p.vertical === 'boolean'
      && p.length === LENGTHS[i] && fits(p, placed);
    if (ok) placed.push({ x: p.x, y: p.y, length: p.length, vertical: p.vertical });
    return ok;
  });
}

export const emptySea = (): Sea => ({ hits: [], misses: [], sunk: LENGTHS.map(() => null) });

/** Whether `square` of this sea has been fired at. */
export const shotAt = (sea: Sea, square: number) => sea.hits.includes(square) || sea.misses.includes(square);

/** Whether every ship of this sea has sunk. */
export const allSunk = (sea: Sea) => sea.sunk.every(Boolean);

/** How a fleet answers a shot at `square`, given the earlier shots in `sea`. */
export function answer(fleet: Fleet, sea: Sea, square: number): Answer {
  const ship = fleet.findIndex((p) => squaresOf(p).includes(square));
  if (ship < 0) return { hit: false, sunk: null };
  const down = squaresOf(fleet[ship]).every((s) => s === square || sea.hits.includes(s));
  return { hit: true, sunk: down ? ship : null };
}

/**
 * Records a shot at `square` and its answer in `sea` (mutating it). `placement` is where the sunk
 * ship lay, required when `result.sunk` is set.
 */
export function record(sea: Sea, square: number, result: Answer, placement?: Placement) {
  (result.hit ? sea.hits : sea.misses).push(square);
  if (result.sunk !== null) sea.sunk[result.sunk] = placement!;
}

/**
 * Whether an answer a player gave about their own sea is possible under the rules, judged only
 * from what is public: it can still be a lie, which `consistent` catches once the fleet is shown.
 */
export function plausible(sea: Sea, square: number, result: Answer, placement?: Placement): boolean {
  if (shotAt(sea, square)) return false;
  if (result.sunk === null) return true;
  if (!result.hit || sea.sunk[result.sunk] || !placement || placement.length !== LENGTHS[result.sunk] || !inside(placement)) return false;
  const cells = squaresOf(placement);
  const taken = sea.sunk.flatMap((p) => (p ? squaresOf(p) : []));
  return cells.includes(square) && cells.every((s) => s === square || (sea.hits.includes(s) && !taken.includes(s)));
}

/** Whether `fleet` agrees with every answer recorded in `sea`: the check a revealed fleet must pass. */
export function consistent(fleet: Fleet, sea: Sea): boolean {
  if (!validFleet(fleet)) return false;
  const covered = new Set(fleet.flatMap(squaresOf));
  if (sea.misses.some((s) => covered.has(s)) || sea.hits.some((s) => !covered.has(s))) return false;
  return fleet.every((p, i) => {
    const down = squaresOf(p).every((s) => sea.hits.includes(s));
    const shown = sea.sunk[i];
    return shown ? down && squaresOf(shown).join() === squaresOf(p).join() : !down;
  });
}

// ---- Fleet fingerprints ----
// Each player of a room game publishes a fingerprint of their fleet before play, and the fleet
// itself afterwards, so an answer that contradicts the fleet shows up. A secret random salt keeps
// the fingerprint from being matched against guessed fleets. The SHA-256 below is written out
// because crypto.subtle exists only in secure contexts, and phones on a home network reach the
// development server over plain http.

const K = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
  0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 of a string's UTF-8 bytes, as 64 hex digits. */
export function sha256(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, bytes.length * 8);
  view.setUint32(padded.length - 8, Math.floor(bytes.length / 0x20000000));
  const h = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rot = (v: number, n: number) => (v >>> n) | (v << (32 - n));
  for (let block = 0; block < padded.length; block += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(block + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, k] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = k + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i];
      const t2 = (rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
      k = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, k].forEach((v, i) => { h[i] = (h[i] + v) >>> 0; });
  }
  return [...h].map((v) => v.toString(16).padStart(8, '0')).join('');
}

/** The fingerprint a player publishes for `fleet` with their secret `salt`. */
export const fingerprint = (fleet: Fleet, salt: string) =>
  sha256(JSON.stringify(fleet.map(({ x, y, vertical }) => [x, y, vertical ? 1 : 0])) + ':' + salt);

/** A fresh secret salt: 128 random bits as hex. */
export function newSalt(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
