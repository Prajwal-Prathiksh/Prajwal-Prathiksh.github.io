// Silk Board's player colours and computer names. A player's colour paints their token's enamel
// base (on the 3D table and in the token pictures), their owner marks and their chips; each token
// starts in the colour of its own vehicle. Used by the page and by tools/pieces.ts, which renders
// one token picture per token and colour.

/** A colour a player can play in. */
export interface PlayerColour {
  id: string;
  name: string;
  /** The colour as the page shows it: chips, owner marks, chart lines and the 3D token's ring. */
  hex: string;
  /** The deeper shade of the glossy enamel base in the token pictures. */
  enamel: string;
}

/** Every colour on offer, in the order the setup screen lists them. */
export const PLAYER_COLOURS: readonly PlayerColour[] = [
  { id: 'green', name: 'Green', hex: '#2ea05a', enamel: '#0f6b35' },
  { id: 'red', name: 'Red', hex: '#e2513b', enamel: '#8e1616' },
  { id: 'blue', name: 'Blue', hex: '#2f7fd8', enamel: '#173f8c' },
  { id: 'amber', name: 'Amber', hex: '#e0a21b', enamel: '#a86d07' },
  { id: 'purple', name: 'Purple', hex: '#8e4fc9', enamel: '#4c1f7c' },
  { id: 'teal', name: 'Teal', hex: '#17a3a3', enamel: '#0b6262' },
  { id: 'silver', name: 'Silver', hex: '#9aa4ae', enamel: '#6b737c' },
  { id: 'charcoal', name: 'Charcoal', hex: '#4b5059', enamel: '#16171a' },
];

/** The six token designs, in the order the setup screen lists them. */
export const TOKENS = ['auto', 'bike', 'convertible', 'mpv', 'sedan', 'bus'] as const;

/**
 * Each token's colours, best first: its vehicle's own colour, then ones that sit well with it.
 * A player who has not chosen a colour takes the first one nobody else has.
 */
export const TOKEN_COLOURS: Record<string, readonly string[]> = {
  auto: ['green', 'amber', 'teal'],
  bike: ['red', 'amber', 'purple'],
  convertible: ['blue', 'purple', 'teal'],
  mpv: ['silver', 'teal', 'amber'],
  sedan: ['charcoal', 'purple', 'silver'],
  bus: ['blue', 'teal', 'amber'],
};

/** A computer player's name, from the token it drives: one Bengaluru character per vehicle. */
export const COMPUTER_NAMES: Record<string, string> = {
  auto: 'Meter Mama',
  bike: 'Footpath Raju',
  convertible: 'Brigade Bunty',
  mpv: 'Airport Uncle',
  sedan: 'Founder Sir',
  bus: 'Conductor Kumar',
};

/** The colour with this id; an unknown id gives the first colour. */
export const colourById = (id: string): PlayerColour => PLAYER_COLOURS.find((c) => c.id === id) ?? PLAYER_COLOURS[0];

/**
 * Colours for a table of players in seat order. A chosen colour (non-empty) is kept when no
 * earlier player chose it too; everyone else takes the first free colour of their token's
 * preferences, then the first free colour of all.
 * @param seats - each player's token and chosen colour id ('' for none).
 */
export function assignColours(seats: readonly { token: string; colour: string }[]): string[] {
  const taken = new Set<string>();
  const out = seats.map((s) => {
    if (!s.colour || taken.has(s.colour)) return '';
    taken.add(s.colour);
    return s.colour;
  });
  return out.map((c, k) => {
    if (c) return c;
    const free = [...(TOKEN_COLOURS[seats[k].token] ?? []), ...PLAYER_COLOURS.map((p) => p.id)].find((id) => !taken.has(id))!;
    taken.add(free);
    return free;
  });
}
