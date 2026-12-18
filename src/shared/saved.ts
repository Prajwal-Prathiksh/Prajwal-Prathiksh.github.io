// What this browser remembers between visits, apart from scores: each game's last setup, and the
// person's own name, which every game's setup and the Play with friends room read and write so
// that a name typed in one place shows up in all of them. Nothing leaves the device.
import { loadScores, saveScores } from './scores';

/**
 * Outside the `pp-games:` prefix, so "Clear saved scores" keeps the name; the setups, under that
 * prefix, are cleared with the scores.
 */
const NAME_KEY = 'pp-name';
/** The longest name kept; each input may cap it shorter to fit its layout. */
export const NAME_MAX = 24;

/** The name this person last gave themselves in any game or room, spaces tidied; '' when none. */
export function myName(): string {
  try {
    return tidy(localStorage.getItem(NAME_KEY) ?? '');
  } catch {
    return '';
  }
}

/** Remembers `name` as this person's own for every game and room; an empty name forgets it. */
export function setMyName(name: string): void {
  const clean = tidy(name);
  try {
    if (clean) localStorage.setItem(NAME_KEY, clean);
    else localStorage.removeItem(NAME_KEY);
  } catch {
    // Storage full or disabled: the name lasts for this page only.
  }
}

const tidy = (name: string) => name.trim().replace(/\s+/g, ' ').slice(0, NAME_MAX);

/**
 * The setup `game` last saved, under `pp-games:<game>-setup`; an empty object when none is saved.
 * Stored values are not checked here: each game validates the fields it reads.
 */
export const loadSetup = <T extends object>(game: string): Partial<T> => loadScores<Partial<T>>(`${game}-setup`, {});

/** Merges `fields` into `game`'s saved setup, keeping the fields it does not name. */
export function saveSetup(game: string, fields: object): void {
  saveScores(`${game}-setup`, { ...loadSetup(game), ...fields });
}
