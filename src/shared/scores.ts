// Per-game scores and win/loss records kept in this browser's localStorage, used by the
// Pocket Arcade game pages and the index's "Clear saved scores" button. Nothing leaves the device.

// Every key shares one prefix so that clearing removes exactly what the site wrote.
const PREFIX = 'pp-games:';

/**
 * The scores saved under `pp-games:<game>`, merged over `fallback` so that fields missing from
 * the stored value take their default; all of `fallback` when nothing is stored, the stored text
 * is not JSON, or storage is unavailable. Always a new object, so callers may change it freely.
 */
export function loadScores<T extends object>(game: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(PREFIX + game);
    return { ...fallback, ...(raw ? JSON.parse(raw) : {}) };
  } catch {
    return { ...fallback };
  }
}

/** Stores `scores` as JSON under `pp-games:<game>`; silently does nothing when storage is full or disabled. */
export function saveScores(game: string, scores: object): void {
  try {
    localStorage.setItem(PREFIX + game, JSON.stringify(scores));
  } catch {
    // Storage can be full or disabled (private mode). The game still works.
  }
}

/** Removes every `pp-games:` key from localStorage, leaving the site's other keys, such as the theme, alone. */
export function clearAllScores(): void {
  try {
    Object.keys(localStorage)
      .filter((key) => key.startsWith(PREFIX))
      .forEach((key) => localStorage.removeItem(key));
  } catch {
    // Nothing stored.
  }
}

/** A game's running record against the computer; `streak` counts consecutive wins and resets on a loss but not on a draw. */
export type GameRecord = { wins: number; losses: number; draws: number; streak: number; bestStreak: number };
const EMPTY_RECORD: GameRecord = { wins: 0, losses: 0, draws: 0, streak: 0, bestStreak: 0 };

/** The saved {@link GameRecord} for `game`, or all zeros when none is stored. */
export const loadRecord = (game: string) => loadScores<GameRecord>(game, EMPTY_RECORD);

/** Adds one finished game to the stored record for `game` and saves it immediately. */
export function recordResult(game: string, result: 'win' | 'loss' | 'draw'): void {
  const r = loadRecord(game);
  if (result === 'win') {
    r.wins++;
    r.streak++;
    r.bestStreak = Math.max(r.bestStreak, r.streak);
  } else if (result === 'loss') {
    r.losses++;
    r.streak = 0;
  } else {
    r.draws++;
  }
  saveScores(game, r);
}

/**
 * Fills a `<dl class="stats">` with the saved wins, losses, draws and best streak for `game`, or
 * empties it when `game` is null (for modes, such as two humans, that keep no record).
 */
export function renderRecord(el: HTMLElement, game: string | null): void {
  if (!game) {
    el.innerHTML = '';
    return;
  }
  const r = loadRecord(game);
  el.innerHTML = [
    ['Wins', r.wins],
    ['Losses', r.losses],
    ['Draws', r.draws],
    ['Best streak', r.bestStreak],
  ]
    .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
    .join('');
}
