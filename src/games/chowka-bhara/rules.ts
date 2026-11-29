// Rules for Chowka Bhara on a 5x5 or 7x7 board: boards and paths, throws,
// legal moves, hits and the throws of a turn. Pure functions over immutable
// states; the page, the computers, the networks and the training tools all
// build on this module.
//
// Seats: 0 bottom, 1 right, 2 top, 3 left. Each pawn follows its own path
// from the centre of its edge, ring by ring towards the centre: anticlockwise
// round the outer ring, then clockwise round each ring inside it, and finally
// into the centre. A 5x5 board has two rings (16 and 8 squares) and four
// pawns each; a 7x7 board has three (24, 16 and 8) and six pawns each. A
// pawn enters each ring at its nearest corner: on a 7x7 board it steps
// diagonally from the outer ring onto the middle ring's crossed corner;
// otherwise it steps straight in. Until its player has hit an opponent, a
// pawn can go no further than the last outer square. A pawn's position is its
// index along that path: -1 means waiting off the board (only before a pawn
// is first brought in), 0 is the home square, where a hit pawn returns, and
// `board.home` means it has reached the centre.
//
// Off safe squares, a pawn may share a square with its own side only inside
// the outer ring: two singles at most, any number of singles with one of
// their committed pairs, or a pair joining friendly singles. Two pawns
// meeting on their first square past the outer ring may move off together as
// a pair; until then they are still vulnerable singles and may split. Once
// they leave together they stay a pair for good. Two meeting on any other
// inner square just sit together, and an opponent's single landing there
// sends every one of them home. A pair moves half the throw (so 2, 4 and 8
// move it 1, 2 and 4), can only hit another pair (it shares a square with
// lone pawns), and an opponent's single cannot pass it unless it stands on a
// safe square; another pair can. An opponent's single may land exactly on
// the pair's square (hitting nothing). A friendly single can land on or pass
// through its own pair freely.

/** A side of the board: 0 bottom, 1 right, 2 top, 3 left. Players are numbered separately, in turn order. */
export type Seat = 0 | 1 | 2 | 3;
/** `[row, col]`, row 0 at the top of the screen. */
export type Square = readonly [number, number];
/** Board width in squares. */
export type BoardSize = 5 | 7;
/** Every supported board width, smallest first. */
export const BOARD_SIZES: readonly BoardSize[] = [5, 7];

/** Path index of a pawn that has not yet been brought onto the board. */
export const WAITING = -1;
/**
 * How pawns come into play: `'home'` starts every pawn on its home square; `'each'` spends a
 * chowka or bhara to bring in one waiting pawn; `'all'` spends one to bring in all of them.
 */
export type EntryMode = 'home' | 'all' | 'each';
const SOLO = -1;

/** One player's pawns; `pawns` and `partner` are indexed by pawn number. */
export interface PlayerState {
  seat: Seat;
  /** Path index of each pawn: {@link WAITING}, 0 (home square) up to `board.home` (the centre). */
  pawns: number[];
  /** The pawn's partner: a potential pair on the pair square or a committed pair beyond it; -1 otherwise. */
  partner: number[];
  /** Set by this player's first hit; unlocks the inner rings for all of its pawns. */
  hasHit: boolean;
}

/**
 * A position: where every pawn stands. Whose turn it is and the throws in hand are kept apart, in
 * a {@link Turn}. Treat a state as immutable once moves have been asked of it: its occupancy is
 * cached per object, and {@link apply} always returns a new state.
 */
export interface State {
  /** In turn order; a player's index here is its player number. */
  players: PlayerState[];
  entry: EntryMode;
  size: BoardSize;
}

/** A legal move as {@link legalMoves} builds it; positions are path indices of the mover's own path. */
export interface Move {
  player: number;
  /** One pawn, a pair, or every pawn when they enter together under the `'all'` entry rule. */
  pawns: number[];
  /** The throw spent. */
  value: number;
  /** Squares moved: the throw, half of it for a pair, 0 for an entry. */
  steps: number;
  from: number;
  to: number;
}

/** A pawn sent back to its home square. */
export interface Hit {
  player: number;
  pawn: number;
}

/**
 * Everything that depends on the board size. Rules, computers, networks and the page all read
 * these values instead of assuming a particular board. Shared and read-only: get one from
 * {@link boardFor} or {@link boardOf}.
 */
export interface Board {
  size: BoardSize;
  /** Pawns per player: one fewer than the board's width. */
  pawns: number;
  /** Path index of the centre; a pawn there has finished. */
  home: number;
  /** Path index of the last outer square, where pawns wait for their player's first hit. */
  lastOuter: number;
  /** Path index of the first square past the outer ring, the only place pairs form. */
  pairSquare: number;
  /** Path index where each ring begins, outermost first. */
  ringStarts: number[];
  centre: Square;
  /** Shells thrown: four on 5x5, six on 7x7. */
  cowries: number;
  /** Every throw value with its number of ways out of `2 ** cowries`, lowest value first. */
  throws: readonly { value: number; ways: number }[];
  /** Chowka and bhara, the throws that earn another throw. */
  bonus: readonly number[];
  /** A board-independent bucket for a throw: 0-2 for plain throws, low to high; 3 chowka; 4 bhara. */
  throwSlot(value: number): number;
  /** Home squares and the centre, plus on 7x7 the corners of the outer and middle rings. */
  safe: Square[];
  /** A seat's path from its home square (index 0) to the centre. */
  path(seat: Seat): readonly Square[];
  /** The square at a seat's path index; undefined for {@link WAITING}. */
  square(seat: Seat, index: number): Square;
  /** A square's number, `row * size + col`. */
  key(sq: Square): number;
  isSafe(sq: Square): boolean;
  /** 0 for the outer ring; the centre counts as one past the last ring. */
  ringOf(index: number): number;
  /** Lookup table for the engine's hot loops: the square key of every path index, per seat. */
  pathKeys: readonly Int16Array[];
  /** Lookup table indexed by square key: 1 where the square is safe. */
  safeKeys: Uint8Array;
}

// The squares of one ring, anticlockwise on screen from its bottom-left corner.
function ringSquares(size: number, ring: number): Square[] {
  const lo = ring;
  const hi = size - 1 - ring;
  const out: Square[] = [];
  for (let c = lo; c <= hi; c++) out.push([hi, c]);
  for (let r = hi - 1; r >= lo; r--) out.push([r, hi]);
  for (let c = hi - 1; c >= lo; c--) out.push([lo, c]);
  for (let r = lo + 1; r < hi; r++) out.push([r, lo]);
  return out;
}

function makeBoard(size: BoardSize): Board {
  const mid = (size - 1) / 2;
  const rings = mid;
  // Bottom seat's path; the other seats are the same path turned.
  const base: Square[] = [];
  const ringStarts: number[] = [];
  const isCorner = (ring: number, [r, c]: Square) =>
    (r === ring || r === size - 1 - ring) && (c === ring || c === size - 1 - ring);
  let start: Square = [size - 1, mid];
  for (let ring = 0; ring < rings; ring++) {
    // The outer ring runs anticlockwise; every ring inside it runs clockwise.
    const loop = ringSquares(size, ring);
    const ordered = ring === 0 ? loop : [loop[0], ...loop.slice(1).reverse()];
    const from = ordered.findIndex(([r, c]) => r === start[0] && c === start[1]);
    ringStarts.push(base.length);
    base.push(...ordered.slice(from), ...ordered.slice(0, from));
    // A pawn enters the next ring at its nearest corner: diagonally in when
    // that corner is up and back (the 7x7 outer ring), otherwise straight in.
    const [r, c] = base[base.length - 1];
    const diagonal: Square = [r - 1, c - 1];
    start = isCorner(ring + 1, diagonal) ? diagonal : [r - 1, c];
  }
  const centre: Square = [mid, mid];
  base.push(centre);
  // A quarter turn anticlockwise on screen takes the bottom seat to the right seat.
  const turn = ([r, c]: Square): Square => [size - 1 - c, r];
  const paths = ([0, 1, 2, 3] as Seat[]).map((seat) => base.map((sq) => {
    let s = sq;
    for (let i = 0; i < seat; i++) s = turn(s);
    return s;
  }));
  const key = ([r, c]: Square) => r * size + c;
  // Home squares and the centre. A 7x7 board also shelters the corners of its
  // outer and middle rings, where a pawn turns and a chase behind it closes
  // up, but not the innermost ring: there is nowhere to sit out the last lap.
  const safe: Square[] = [...paths.map((p) => p[0]), centre];
  if (size >= 7) {
    for (const ring of [0, 1]) {
      const far = size - 1 - ring;
      safe.push([ring, ring], [ring, far], [far, ring], [far, far]);
    }
  }
  const safeKeys = new Set(safe.map(key));
  const home = base.length - 1;
  // One shell per pawn: k mouths up throws k (ways: n choose k), none up throws 2n.
  const cowries = size - 1;
  const choose = (n: number, k: number): number => (k === 0 ? 1 : (choose(n, k - 1) * (n - k + 1)) / k);
  const throws = [
    ...Array.from({ length: cowries }, (_, i) => ({ value: i + 1, ways: choose(cowries, i + 1) })),
    { value: 2 * cowries, ways: 1 },
  ];
  return {
    size,
    cowries,
    throws,
    bonus: [cowries, 2 * cowries],
    // Plain throws spread over three slots, low to high, so model features
    // mean the same on both boards.
    throwSlot: (value) => value === 2 * cowries ? 4 : value === cowries ? 3
      : Math.min(2, Math.floor(((value - 1) * 3) / (cowries - 1))),
    pawns: size - 1,
    home,
    lastOuter: ringStarts[1] - 1,
    pairSquare: ringStarts[1],
    ringStarts,
    centre,
    safe,
    path: (seat) => paths[seat],
    square: (seat, index) => paths[seat][index],
    key,
    isSafe: (sq) => safeKeys.has(key(sq)),
    pathKeys: paths.map((p) => Int16Array.from(p, key)),
    safeKeys: Uint8Array.from({ length: size * size }, (_, k) => safeKeys.has(k) ? 1 : 0),
    ringOf: (index) => index >= home ? rings : ringStarts.findLastIndex((s) => index >= s),
  };
}

const BOARDS: Record<BoardSize, Board> = { 5: makeBoard(5), 7: makeBoard(7) };
/** The shared board of a size; the same object on every call, so it can key caches. */
export const boardFor = (size: BoardSize): Board => BOARDS[size];
/** The shared board a state is played on. */
export const boardOf = (s: State): Board => BOARDS[s.size];
/** A pawn count in words for messages ("no", "one" ... "six"); digits beyond six. */
export const pawnWord = (n: number) => ['no', 'one', 'two', 'three', 'four', 'five', 'six'][n] ?? String(n);

/**
 * A path index on the classic 5x5 scale (15 outer steps, then 9 to the centre), so heuristics
 * tuned on the 5x5 board read the same on any board. Not an integer in general; waiting (-1)
 * and home (0) pass through unchanged.
 */
export function classicSteps(board: Board, pos: number): number {
  if (pos <= 0) return pos;
  if (pos <= board.lastOuter) return pos * 15 / board.lastOuter;
  return 15 + (pos - board.lastOuter) * 9 / (board.home - board.lastOuter);
}

/**
 * The starting position: players in turn order on the given seats, pawns waiting (or on their
 * home squares under the `'home'` entry rule).
 */
export function newGame(seats: Seat[], entry: EntryMode = 'each', size: BoardSize = 5): State {
  const start = entry === 'home' ? 0 : WAITING;
  const { pawns } = boardFor(size);
  return {
    entry,
    size,
    players: seats.map((seat) => ({
      seat,
      pawns: Array(pawns).fill(start),
      partner: Array(pawns).fill(SOLO),
      hasHit: false,
    })),
  };
}

const clone = (s: State): State => {
  const players = new Array(s.players.length);
  for (let i = 0; i < players.length; i++) {
    const p = s.players[i];
    players[i] = { seat: p.seat, pawns: p.pawns.slice(), partner: p.partner.slice(), hasHit: p.hasHit };
  }
  return { entry: s.entry, size: s.size, players };
};

/** Whether the pawn sits on the pair square with a partner it may still leave with or split from. */
export const isPotentialPair = (s: State, player: number, pawn: number) =>
  s.players[player].partner[pawn] !== SOLO && s.players[player].pawns[pawn] === boardOf(s).pairSquare;
/** Whether the pawn is in a committed pair: moved off the pair square together and not yet home. */
export const isPaired = (s: State, player: number, pawn: number) => {
  const pos = s.players[player].pawns[pawn];
  const b = boardOf(s);
  return s.players[player].partner[pawn] !== SOLO && pos > b.pairSquare && pos < b.home;
};

// Who stands where, as bitmasks: bit player * 6 + pawn. cells[k] holds the
// pawns on square k, paired the pawns in a committed pair. Hits, blocking and
// sharing are then a few bit operations; the search and the features ask
// these questions for every move they consider.
interface Occupancy { cells: Uint32Array; paired: number }
const PAWN_BITS = 6;
const playerMask = (player: number) => ((1 << PAWN_BITS) - 1) << (player * PAWN_BITS);
const pawnBit = (player: number, pawn: number) => 1 << (player * PAWN_BITS + pawn);

// Worked out once per state. A state is never changed after moves have been
// asked of it: apply() always builds a new one.
const occupancyCache = new WeakMap<State, Occupancy>();
function occupancy(s: State): Occupancy {
  const cached = occupancyCache.get(s);
  if (cached) return cached;
  const b = boardOf(s);
  const cells = new Uint32Array(b.size * b.size);
  let paired = 0;
  for (let player = 0; player < s.players.length; player++) {
    const p = s.players[player];
    const keys = b.pathKeys[p.seat];
    for (let pawn = 0; pawn < p.pawns.length; pawn++) {
      const pos = p.pawns[pawn];
      if (pos < 0 || pos === b.home) continue;
      const bit = pawnBit(player, pawn);
      cells[keys[pos]] |= bit;
      if (p.partner[pawn] !== SOLO && pos > b.pairSquare) paired |= bit;
    }
  }
  const occ = { cells, paired };
  occupancyCache.set(s, occ);
  return occ;
}

/** Bits of the pawns a move by `player` to path index `to` would send home. */
function hitBits(b: Board, occ: Occupancy, seat: Seat, player: number, to: number, pair: boolean): number {
  if (to <= 0 || to >= b.home) return 0;
  const key = b.pathKeys[seat][to];
  if (b.safeKeys[key]) return 0;
  const others = occ.cells[key] & ~playerMask(player);
  // A pair takes out a pair. A single takes out every lone pawn on the square.
  return pair ? others & occ.paired : others & ~occ.paired;
}

function bitsToHits(bits: number): Hit[] {
  const hits: Hit[] = [];
  for (let bit = 0; bits; bit++, bits >>>= 1) {
    if (bits & 1) hits.push({ player: Math.floor(bit / PAWN_BITS), pawn: bit % PAWN_BITS });
  }
  return hits;
}

// Is moving pawn `a` (or the pair a+b, b >= 0) with `value` legal? Returns the
// destination path index, or -1 if not. Allocates nothing: the search and the
// features ask this for every pawn, player and throw at every position.
function checkMove(s: State, occ: Occupancy, player: number, a: number, b: number, value: number): number {
  const board = boardOf(s);
  const p = s.players[player];
  const from = p.pawns[a];
  if (from === board.home) return -1;
  if (from === WAITING) return b < 0 && isBonus(board, value) ? 0 : -1;
  const pair = b >= 0;
  if (pair && value % 2) return -1; // a pair needs an even throw
  // A pair splits only on the square where it formed.
  if (!pair && p.partner[a] !== SOLO && from !== board.pairSquare) return -1;
  const to = from + (pair ? value / 2 : value);
  if (to > board.home) return -1; // the centre needs an exact throw
  if (!p.hasHit && to > board.lastOuter) return -1; // the inner rings open after a first hit
  const keys = board.pathKeys[p.seat];

  // Own pawns may share safe squares or an inner square two at a time.
  // Singles may join a friendly pair; a pair may join friendly singles.
  if (to !== board.home && !board.safeKeys[keys[to]]) {
    const moving = pawnBit(player, a) | (pair ? pawnBit(player, b) : 0);
    const mine = occ.cells[keys[to]] & playerMask(player) & ~moving;
    if (mine) {
      const minePaired = (mine & occ.paired) !== 0;
      const one = (mine & (mine - 1)) === 0;
      if (!(to >= board.pairSquare && (pair ? !minePaired : one || minePaired))) return -1;
    }
  }

  if (!pair) {
    // An opposing single must land on a committed pair before passing it.
    // A friendly single can land on or pass its own pair freely.
    const enemyPairs = occ.paired & ~playerMask(player);
    if (enemyPairs) {
      for (let i = from + 1; i < to; i++) {
        const key = keys[i];
        if (!board.safeKeys[key] && occ.cells[key] & enemyPairs) return -1;
      }
    }
  }
  // A pair may land anywhere inside the outer ring: it hits only a pair there and
  // simply shares the square with any lone pawns.
  return to;
}

/**
 * Every legal move for `player` with throw `value`: one per pawn (so any pawn can be tapped, even
 * when several share a square), one per pair, and a single entry for the waiting pawns. Empty
 * when the throw cannot be used. Search should prefer {@link distinctMoves}.
 */
export function legalMoves(s: State, player: number, value: number): Move[] {
  const occ = occupancy(s);
  const p = s.players[player];
  const moves: Move[] = [];
  let waitingTried = false;
  for (let pawn = 0; pawn < p.pawns.length; pawn++) {
    const from = p.pawns[pawn];
    if (from === WAITING) {
      if (waitingTried) continue; // waiting pawns are interchangeable
      waitingTried = true;
    }
    const to = checkMove(s, occ, player, pawn, -1, value);
    if (to < 0) continue;
    moves.push(from === WAITING
      ? { player, pawns: s.entry === 'all' ? p.pawns.map((_, i) => i) : [pawn], value, steps: 0, from, to: 0 }
      : { player, pawns: [pawn], value, steps: value, from, to });
  }
  for (let a = 0; a < p.partner.length; a++) {
    const b = p.partner[a];
    if (b <= a) continue;
    const to = checkMove(s, occ, player, a, b, value);
    if (to >= 0) moves.push({ player, pawns: [a, b], value, steps: value / 2, from: p.pawns[a], to });
  }
  return moves;
}

/**
 * Visits every legal move of `player` with `value`, in {@link legalMoves} order, without building
 * it: destination path index, steps, how many pawns move, and the pawns it would hit as bits
 * (bit `player * HIT_BITS_PER_PLAYER + pawn`). An entry reports destination 0 and no hits.
 */
export function scanMoves(s: State, player: number, value: number,
  visit: (to: number, steps: number, pawns: number, hits: number) => void): void {
  const occ = occupancy(s);
  const board = boardOf(s);
  const p = s.players[player];
  let waitingTried = false;
  for (let pawn = 0; pawn < p.pawns.length; pawn++) {
    const from = p.pawns[pawn];
    if (from === WAITING) {
      if (waitingTried) continue;
      waitingTried = true;
    }
    const to = checkMove(s, occ, player, pawn, -1, value);
    if (to < 0) continue;
    if (from === WAITING) visit(0, 0, s.entry === 'all' ? p.pawns.length : 1, 0);
    else visit(to, value, 1, hitBits(board, occ, p.seat, player, to, false));
  }
  for (let a = 0; a < p.partner.length; a++) {
    const b = p.partner[a];
    if (b <= a) continue;
    const to = checkMove(s, occ, player, a, b, value);
    if (to >= 0) visit(to, value / 2, 2, hitBits(board, occ, p.seat, player, to, true));
  }
}

/** Bits per player in {@link scanMoves}' hit mask: pawn `k` of player `q` is bit `q * HIT_BITS_PER_PLAYER + k`. */
export const HIT_BITS_PER_PLAYER = PAWN_BITS;

/** `legalMoves(s, player, value).length`, without building the moves. */
export function moveCount(s: State, player: number, value: number): number {
  const occ = occupancy(s);
  const p = s.players[player];
  let count = 0;
  let waitingTried = false;
  for (let pawn = 0; pawn < p.pawns.length; pawn++) {
    if (p.pawns[pawn] === WAITING) {
      if (waitingTried) continue;
      waitingTried = true;
    }
    if (checkMove(s, occ, player, pawn, -1, value) >= 0) count++;
  }
  for (let a = 0; a < p.partner.length; a++) {
    const b = p.partner[a];
    if (b > a && checkMove(s, occ, player, a, b, value) >= 0) count++;
  }
  return count;
}

/** The players some legal move of `player` with `value` would hit, as a bitmask of player numbers (bit `q` for player `q`). */
export function victimMask(s: State, player: number, value: number): number {
  const occ = occupancy(s);
  const board = boardOf(s);
  const p = s.players[player];
  let bits = 0;
  for (let pawn = 0; pawn < p.pawns.length; pawn++) {
    if (p.pawns[pawn] === WAITING) continue; // entering never hits
    const to = checkMove(s, occ, player, pawn, -1, value);
    if (to > 0) bits |= hitBits(board, occ, p.seat, player, to, false);
  }
  for (let a = 0; a < p.partner.length; a++) {
    const b = p.partner[a];
    if (b <= a) continue;
    const to = checkMove(s, occ, player, a, b, value);
    if (to > 0) bits |= hitBits(board, occ, p.seat, player, to, true);
  }
  let victims = 0;
  for (let q = 0; bits; q++, bits >>>= PAWN_BITS) if (bits & ((1 << PAWN_BITS) - 1)) victims |= 1 << q;
  return victims;
}

/**
 * {@link legalMoves} with interchangeable moves removed: pawns stacked on one square leave the
 * same board whichever of them moves, so only the first is kept (a single that belongs to a
 * pair counts apart from a free one). On the `'home'` start a 7x7 player has six pawns on one
 * square, so this shrinks the search sixfold per throw.
 */
export function distinctMoves(s: State, player: number, value: number): Move[] {
  const p = s.players[player];
  const seen = new Set<number>();
  return legalMoves(s, player, value).filter((m) => {
    const key = (m.from + 2) * 4 + (m.pawns.length === 2 ? 2 : 0) + (m.pawns.length === 1 && p.partner[m.pawns[0]] !== SOLO ? 1 : 0);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The pawns a move would send home, without making the move: a few bit operations on the
 * state's cached occupancy instead of a copy of the board. {@link apply} uses the same rule.
 * The move is assumed legal.
 */
export function moveHits(start: State, move: Move): Hit[] {
  const b = boardOf(start);
  return bitsToHits(hitBits(b, occupancy(start), start.players[move.player].seat, move.player, move.to, move.pawns.length === 2));
}

/** How many pawns a move would send home, without building the list. */
export function moveHitCount(start: State, move: Move): number {
  let bits = hitBits(boardOf(start), occupancy(start), start.players[move.player].seat, move.player, move.to, move.pawns.length === 2);
  let n = 0;
  for (; bits; bits &= bits - 1) n++;
  return n;
}

/** The players a move would hit, as a bitmask of player numbers. */
export function moveVictims(start: State, move: Move): number {
  let bits = hitBits(boardOf(start), occupancy(start), start.players[move.player].seat, move.player, move.to, move.pawns.length === 2);
  let victims = 0;
  for (let player = 0; bits; player++, bits >>>= PAWN_BITS) if (bits & ((1 << PAWN_BITS) - 1)) victims |= 1 << player;
  return victims;
}

/**
 * Plays a move and returns the new state with the pawns it sent home; `start` is not changed.
 * The move is assumed legal (from {@link legalMoves} on this state); nothing is checked. Handles
 * pairing on the pair square, splitting a potential pair, hits and unlocking the inner rings.
 */
export function apply(start: State, move: Move): { state: State; hits: Hit[] } {
  const b = boardOf(start);
  const s = clone(start);
  const p = s.players[move.player];

  // Moving one pawn of a pair on its own splits the pair for good.
  if (move.pawns.length === 1) {
    const mate = p.partner[move.pawns[0]];
    if (mate !== SOLO) p.partner[mate] = p.partner[move.pawns[0]] = SOLO;
  }
  move.pawns.forEach((i) => (p.pawns[i] = move.to));
  if (move.to === b.home) move.pawns.forEach((i) => (p.partner[i] = SOLO));

  // Two lone pawns meeting on the first inner square can pair on a later move.
  if (move.to === b.pairSquare && move.pawns.length === 1) {
    const mate = p.pawns.findIndex((pos, i) => i !== move.pawns[0] && pos === b.pairSquare && p.partner[i] === SOLO);
    if (mate >= 0) {
      p.partner[mate] = move.pawns[0];
      p.partner[move.pawns[0]] = mate;
    }
  }

  const hits = moveHits(start, move);
  hits.forEach((h) => {
    const q = s.players[h.player];
    const mate = q.partner[h.pawn];
    if (mate !== SOLO) q.partner[mate] = SOLO;
    q.pawns[h.pawn] = 0; // back to its home square, already in play
    q.partner[h.pawn] = SOLO;
  });
  if (hits.length) p.hasHit = true;
  return { state: s, hits };
}

/** Whether every pawn of `player` has reached the centre. */
export const finished = (s: State, player: number) => s.players[player].pawns.every((x) => x === boardOf(s).home);

/**
 * Whether no player still racing has a legal move for any throw (say, pawns lined up at the
 * inner-ring gate with no hit yet, out of everyone's reach). No throw can change that, so the
 * game ends as a draw. Rare, and costly to test: it lists moves for every player and throw.
 */
export const frozen = (s: State) =>
  s.players.every((_, i) => finished(s, i) || throwValues(boardOf(s)).every((v) => legalMoves(s, i, v).length === 0));

// Cowries: the count landing mouth-up is the throw. All up is chowka, worth
// the number of shells; none up is bhara, worth twice that. Both earn another
// throw. A 5x5 board uses four cowries (1, 2, 3, 4 and 8), a 7x7 board six
// (1 to 5, 6 and 12).

/** Whether a throw is chowka or bhara, which earns another throw. */
export const isBonus = (board: Board, value: number) => board.bonus.includes(value);
/** Every throw value on the board, lowest first. */
export const throwValues = (board: Board) => board.throws.map((t) => t.value);
const oddsCache = new WeakMap<Board, [number, number][]>();
/**
 * Each throw value with its probability, lowest value first. Worked out once per board and
 * shared, because the search and the features ask at every position: do not modify it.
 */
export function throwOdds(board: Board): [number, number][] {
  let odds = oddsCache.get(board);
  if (!odds) oddsCache.set(board, odds = board.throws.map((t) => [t.value, t.ways / 2 ** board.cowries]));
  return odds;
}

/** A random throw: which shells landed mouth-up, and the value they show. Uses `Math.random`. */
export function throwShells(board: Board): { up: boolean[]; value: number } {
  const up = Array.from({ length: board.cowries }, () => Math.random() < 0.5);
  const n = up.filter(Boolean).length;
  return { up, value: n === 0 ? 2 * board.cowries : n };
}

/** Shells that show a given throw, shuffled, for when the value is chosen rather than thrown. */
export function shellsFor(board: Board, value: number): boolean[] {
  const ups = value === 2 * board.cowries ? 0 : value;
  const up = Array.from({ length: board.cowries }, (_, i) => i < ups);
  for (let i = up.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [up[i], up[j]] = [up[j], up[i]];
  }
  return up;
}

// ---- Throws within a turn ----
//
// A turn starts owing one throw. Every chowka or bhara and every hit owes
// another, and the player takes owed throws whenever they like, before or
// after moving.

/** The throws of the turn in progress. Mutable: {@link recordThrow} and {@link recordSpend} update it in place. */
export interface Turn {
  /** Values thrown and not yet spent, in the order thrown. */
  bank: number[];
  /** Throws the player is still owed. */
  owed: number;
}

/** A fresh turn, owing its first throw. */
export const newTurn = (): Turn => ({ bank: [], owed: 1 });
/** A turn with nothing left to throw or spend. */
export const endedTurn = (): Turn => ({ bank: [], owed: 0 });

/** Banks a throw in `t` (mutated): uses up one owed throw, and a chowka or bhara owes another. */
export function recordThrow(board: Board, t: Turn, value: number): 'bonus' | 'plain' {
  t.owed--;
  t.bank.push(value);
  if (!isBonus(board, value)) return 'plain';
  t.owed++;
  return 'bonus';
}

/** Removes a spent value from `t.bank` (mutated; the value must be there); a move that hit owes another throw. */
export function recordSpend(t: Turn, value: number, hit: boolean): void {
  t.bank.splice(t.bank.indexOf(value), 1);
  if (hit) t.owed++;
}

/** The banked values that have a legal move, duplicates kept. */
export const usable = (s: State, player: number, t: Turn) => t.bank.filter((v) => legalMoves(s, player, v).length);
/**
 * Whether values are banked but none can be used. That voids the whole turn, even with throws
 * still owed: the board goes back to where the turn began (see `resolveTurn` in match.ts).
 */
export const stranded = (s: State, player: number, t: Turn) => t.bank.length > 0 && usable(s, player, t).length === 0;
/** Whether nothing is owed and no banked value can be used, so the turn ends. */
export const turnOver = (s: State, player: number, t: Turn) => t.owed === 0 && usable(s, player, t).length === 0;

/** One step of a turn: throw (with a chosen value for tests and demos; otherwise the shells decide) or move. */
export type Action = { kind: 'throw'; value?: number } | { kind: 'move'; move: Move };
