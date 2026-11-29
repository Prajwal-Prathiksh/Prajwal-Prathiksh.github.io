// Four in a Row coach: the board reading a strong human does, in plain terms,
// on a simple grid rather than bitboards. Used by the page's coach panel:
// threat rings, warning crosses, open-line counts, the rule-of-thumb pick and
// the notes on each move. Proofs come from coach.worker.ts instead.
//
// Players are numbered by move order, 0 the first player and 1 the second.
// Rows are counted 1-6 from the bottom in everything shown to the player
// (r + 1 here, where r = 0 is the bottom row). Late in a game the first player
// ends up with the odd rows and the second player with the even rows, so a
// threat is "on a good row" when its row suits its owner. A "trapdoor" is a
// threat on its owner's good row that cannot be filled yet: the floor under it
// is still open.

/** Columns on the board. */
export const W = 7;
/** Rows on the board. */
export const H = 6;

/** grid[c][r]: -1 empty, 0 the first player, 1 the second. r = 0 is the bottom. */
export type Grid = number[][];

/**
 * The grid and each column's coin count after the moves in `seq` (columns 0-6, first move
 * first). Assumes the moves are legal; a full column is not detected.
 */
export function gridOf(seq: readonly number[]): { grid: Grid; heights: number[] } {
  const grid = Array.from({ length: W }, () => Array<number>(H).fill(-1));
  const heights = Array<number>(W).fill(0);
  seq.forEach((c, i) => { grid[c][heights[c]++] = i % 2; });
  return { grid, heights };
}

const DIRS = [[1, 0], [0, 1], [1, 1], [1, -1]] as const;

/** Would a coin of `player` at (c, r) complete four? (c, r) is assumed empty. */
export function completesFour(grid: Grid, c: number, r: number, player: number): boolean {
  for (const [dc, dr] of DIRS) {
    let run = 1;
    for (const sign of [1, -1]) {
      let x = c + dc * sign;
      let y = r + dr * sign;
      while (x >= 0 && x < W && y >= 0 && y < H && grid[x][y] === player) {
        run++;
        x += dc * sign;
        y += dr * sign;
      }
    }
    if (run >= 4) return true;
  }
  return false;
}

/** Odd rows (1, 3, 5) suit the first player, even rows (2, 4, 6) the second. */
export const goodRow = (player: number, r: number) => (r % 2 === 0) === (player === 0);

/** An empty square that would complete four for one player. */
export interface Threat {
  c: number;
  /** Row, 0 at the bottom (shown to the player as r + 1). */
  r: number;
  /** Whose four it would be: 0 the first player, 1 the second. */
  player: number;
  /** The square can be filled right now: it is the lowest empty square of its column. */
  playable: boolean;
  /** On the owner's row: odd for the first player, even for the second. */
  good: boolean;
}

/** Every empty square that would complete four, for either player; a square both need appears twice. */
export function threats(grid: Grid, heights: readonly number[]): Threat[] {
  const out: Threat[] = [];
  for (let c = 0; c < W; c++) {
    for (let r = heights[c]; r < H; r++) {
      for (const player of [0, 1]) {
        if (completesFour(grid, c, r, player)) {
          out.push({ c, r, player, playable: r === heights[c], good: goodRow(player, r) });
        }
      }
    }
  }
  return out;
}

/** A playable square that hurts the player who fills it. */
export interface Warning {
  c: number;
  /** Row of the square itself, 0 at the bottom; the threat it exposes is at r + 1. */
  r: number;
  /** 'gives': the opponent wins on top of it. 'wastes': it lets the opponent block your own threat above. */
  kind: 'gives' | 'wastes';
}

/**
 * Playable squares the player to move (`mover`, 0 or 1) should think twice about, at most one per
 * column; 'gives' wins over 'wastes' when both apply.
 */
export function warnings(grid: Grid, heights: readonly number[], mover: number): Warning[] {
  const out: Warning[] = [];
  for (let c = 0; c < W; c++) {
    const r = heights[c];
    if (r >= H - 1) continue;
    if (completesFour(grid, c, r + 1, 1 - mover)) out.push({ c, r, kind: 'gives' });
    else if (completesFour(grid, c, r + 1, mover)) out.push({ c, r, kind: 'wastes' });
  }
  return out;
}

const COL = 'abcdefg';
/** Column letter as shown to the player: 0 is 'a'. */
export const colName = (c: number) => COL[c];
/** Square name as shown to the player, such as 'd1' for (3, 0): column letter, then row counted from 1. */
export const square = (c: number, r: number) => `${COL[c]}${r + 1}`;

/**
 * Plain-language notes on the move `col` played after `before`: a win, a missed win or block, a
 * coin under a threat, new threats and stacked threats. Empty when the move did none of these.
 * `names` are the two players' names as shown on the page, first player first; the name 'You'
 * switches the wording to the second person.
 */
export function review(before: readonly number[], col: number, names: readonly [string, string]): string[] {
  const mover = before.length % 2;
  const other = 1 - mover;
  const who = names[mover];
  const own = who === 'You' ? 'your' : 'their';
  const { grid, heights } = gridOf(before);
  const r = heights[col];
  const notes: string[] = [];

  // Winning and blocking come first: nothing else matters if they were missed.
  if (completesFour(grid, col, r, mover)) return [`${who} completed four at ${square(col, r)}.`];
  const wins = [...Array(W).keys()].filter((c) => heights[c] < H && completesFour(grid, c, heights[c], mover));
  if (wins.length) notes.push(`${who} could have won at once in column ${colName(wins[0])}.`);
  const blocks = [...Array(W).keys()].filter((c) => heights[c] < H && completesFour(grid, c, heights[c], other));
  if (blocks.length && !blocks.includes(col)) {
    notes.push(`${who} left ${names[other]}'s four open in column ${colName(blocks[0])}.`);
  } else if (blocks.includes(col)) {
    notes.push(`${who} blocked ${names[other]}'s four at ${square(col, r)}.`);
  }

  // Filling the square under a threat.
  if (r + 1 < H) {
    if (completesFour(grid, col, r + 1, other)) {
      notes.push(`${who} filled ${square(col, r)}, right under ${names[other]}'s threat at ${square(col, r + 1)}. ${names[other]} can drop on top and win.`);
    } else if (completesFour(grid, col, r + 1, mover)) {
      notes.push(`${who} filled the square under ${own} own threat at ${square(col, r + 1)}, so ${names[other]} can now block it.`);
    }
  }

  // New threats this coin made.
  const after = gridOf([...before, col]);
  const was = new Set(threats(grid, heights).filter((t) => t.player === mover).map((t) => `${t.c},${t.r}`));
  const made = threats(after.grid, after.heights).filter((t) => t.player === mover && !was.has(`${t.c},${t.r}`) && !t.playable);
  for (const t of made.slice(0, 2)) {
    const rowWord = (t.r + 1) % 2 ? 'odd' : 'even';
    notes.push(t.good
      ? `New threat at ${square(t.c, t.r)}, on an ${rowWord} row: the kind ${mover === 0 ? 'the first' : 'the second'} player can cash in late in the game.`
      : `New threat at ${square(t.c, t.r)}, but on an ${rowWord} row, which usually falls to ${names[other]} as the columns fill. Handy for forcing moves, rarely a winner alone.`);
  }
  // Two of your threats stacked one on top of the other cannot both be stopped.
  for (const t of threats(after.grid, after.heights)) {
    if (t.player === mover && t.r + 1 < H && completesFour(after.grid, t.c, t.r + 1, mover)) {
      notes.push(`Two ${who} threats are stacked in column ${colName(t.c)}: block the lower one and the upper one opens.`);
      break;
    }
  }
  return notes;
}

// ---- The line-count rule of thumb ----
//
// Every square sits on a number of possible fours (3 in a corner, 13 in the
// middle). A line stays open while only one side has coins in it: once both
// do, nobody can finish it. Counting only open lines keeps the classic
// picture honest as the board fills.

/**
 * Lines of four through (c, r) that are still open, i.e. do not already hold coins of both
 * players; `mine` and `theirs` count the open lines free of the other side's coins, from
 * `mover`'s view (0 or 1). A line with no coins at all counts in both.
 */
export function openLines(grid: Grid, c: number, r: number, mover: number): { open: number; mine: number; theirs: number } {
  let open = 0;
  let mine = 0;
  let theirs = 0;
  for (const [dc, dr] of DIRS) {
    // Each window of four along this direction that covers (c, r).
    for (let k = 0; k < 4; k++) {
      const sc = c - dc * k;
      const sr = r - dr * k;
      const ec = sc + dc * 3;
      const er = sr + dr * 3;
      if (sc < 0 || sc >= W || ec < 0 || ec >= W || sr < 0 || sr >= H || er < 0 || er >= H) continue;
      let me = 0;
      let them = 0;
      for (let i = 0; i < 4; i++) {
        const who = grid[sc + dc * i][sr + dr * i];
        if (who === mover) me++;
        else if (who === 1 - mover) them++;
      }
      if (me && them) continue;
      open++;
      if (!them) mine++;
      if (!me) theirs++;
    }
  }
  return { open, mine, theirs };
}

/** The rule of thumb's choice, with what the page needs to explain it. */
export interface ThumbPick {
  col: number;
  /** Row the coin lands on, 0 at the bottom. */
  r: number;
  /** Which rule decided: an immediate win, a forced block, or the open-line count. */
  why: 'win' | 'block' | 'count';
  /** Open lines of four through the chosen square (see openLines). */
  open: number;
  /** Trapdoors on the mover's own good rows that this coin adds. */
  trapdoors: number;
  /**
   * Columns skipped because the next coin there would let the other side win on top; empty when
   * every column is like that and the count chose among them anyway.
   */
  avoided: number[];
}

// One trapdoor on your own good rows is worth this many open lines (a hole
// lies on 3 to 13). Tested going first against the Medium computer over 20
// games: the rule wins 13 with this bonus and 5 without it.
const FLOOR_BONUS = 6;

/**
 * The rule of thumb in order: win if you can, block if you must, never fill the hole under the
 * other side's threat (unless every column does), then take the hole on the most open lines,
 * counting each trapdoor of yours as six more lines, each of theirs left standing as six fewer,
 * and filling the hole under your own threat as six fewer. Ties go to the more central column.
 * Null when the board is full. `grid` is written to during the call and restored before it
 * returns.
 */
export function ruleOfThumb(grid: Grid, heights: readonly number[], mover: number): ThumbPick | null {
  const cols = [3, 2, 4, 1, 5, 0, 6].filter((c) => heights[c] < H);
  if (!cols.length) return null;
  const goodTrapdoors = (c: number, player: number) => {
    grid[c][heights[c]] = mover;
    const after = [...heights];
    after[c]++;
    const n = threats(grid, after).filter((t) => t.player === player && t.good && !t.playable).length;
    grid[c][heights[c]] = -1;
    return n;
  };
  const already = threats(grid, heights).filter((t) => t.player === mover && t.good && !t.playable).length;
  const at = (col: number, why: ThumbPick['why'], avoided: number[] = []): ThumbPick => ({
    col, r: heights[col], why, open: openLines(grid, col, heights[col], mover).open,
    trapdoors: Math.max(0, goodTrapdoors(col, mover) - already),
    avoided,
  });
  const win = cols.find((c) => completesFour(grid, c, heights[c], mover));
  if (win !== undefined) return at(win, 'win');
  const block = cols.find((c) => completesFour(grid, c, heights[c], 1 - mover));
  if (block !== undefined) return at(block, 'block');
  const under = (c: number, player: number) => heights[c] + 1 < H && completesFour(grid, c, heights[c] + 1, player);
  const poisoned = cols.filter((c) => under(c, 1 - mover));
  const safe = cols.filter((c) => !poisoned.includes(c));
  const pool = safe.length ? safe : cols;
  let best = pool[0];
  let bestScore = -Infinity;
  for (const c of pool) {
    const score = openLines(grid, c, heights[c], mover).open
      + FLOOR_BONUS * (goodTrapdoors(c, mover) - goodTrapdoors(c, 1 - mover))
      - (under(c, mover) ? FLOOR_BONUS : 0);
    if (score > bestScore) { best = c; bestScore = score; }
  }
  return at(best, 'count', safe.length ? poisoned : []);
}
