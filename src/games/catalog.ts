// Data for the home page (src/pages/index.astro): one entry per game, in display order.

/**
 * One card per game, in display order. `slug` is both the page path (`/<slug>/`) and the
 * key `GameThumb.astro` draws the card's picture from; `meta` is the short line of player counts
 * and modes above the `blurb`. `room` marks a game that can be played in a Play with friends
 * room, with how many of the room's people it seats.
 */
export const games: { slug: string; name: string; blurb: string; meta: string; room?: { min: number; max: number } }[] = [
  {
    slug: 'silk-board',
    name: 'Silk Board',
    blurb: 'Buy, build and trade your way across Bengaluru, from Kengeri to Indiranagar. Mind the traffic.',
    meta: '2–6 players · online, nearby or vs computer',
    room: { min: 2, max: 4 },
  },
  {
    slug: 'hexapur',
    name: 'Hexapur',
    blurb: 'Settle a trading coast from the Thar to Malabar. Trade at the ports, and keep the dacoit away.',
    meta: '3 or 4 players · vs computer or pass and play',
  },
  {
    slug: 'chowka-bhara',
    name: 'Chowka Bhara',
    blurb: 'The cowrie-shell race game, chalked on a red-oxide floor. Classic 5×5 or the bigger 7×7 board.',
    meta: '2 or 4 players · online, nearby or vs computer',
    room: { min: 2, max: 4 },
  },
  {
    slug: 'hide-and-sink',
    name: 'Hide & Sink',
    blurb: 'Hide five ships on a moonlit sea and sink the other fleet first. Hard hunts by the odds.',
    meta: '2 players · online, nearby or vs computer',
    room: { min: 2, max: 2 },
  },
  {
    slug: 'four-in-a-row',
    name: 'Four in a Row',
    blurb: 'Drop brass and silver coins into a wooden rack and line up four. Hard plays perfectly.',
    meta: '2 players · friend or computer',
    room: { min: 2, max: 2 },
  },
  {
    slug: 'peg-solitaire',
    name: 'Peg Solitaire',
    blurb: 'The 17th-century puzzle on an English or a French board. Leave one peg.',
    meta: 'Solo · with hints',
  },
  {
    slug: 'ali-guli-mane',
    name: 'Ali Guli Mane',
    blurb: 'Seed-sowing on a wooden board with cowrie shells, from Karnataka.',
    meta: '2 players · friend or computer',
    room: { min: 2, max: 2 },
  },
  {
    slug: 'wordling',
    name: 'Wordling',
    blurb: 'Guess the five-letter word in six tries, as many rounds as you like.',
    meta: 'Solo · easy or hard',
  },
  {
    slug: 'chopsticks',
    name: 'Chopsticks',
    blurb: 'The finger-counting game. Hard plays from a solved table of every position.',
    meta: 'vs computer or a friend online',
    room: { min: 2, max: 2 },
  },
  {
    slug: 'tic-tac-toe',
    name: 'Tic-tac-toe',
    blurb: 'The classic, against the computer or a friend.',
    meta: '1–2 players',
    room: { min: 2, max: 2 },
  },
  {
    slug: 'filmi-phuljhadi',
    name: 'Filmi Phuljhadi',
    blurb: 'Guess the movie from emojis. Bollywood, Hollywood and a little Diwali drama.',
    meta: 'Solo or teams · 30 movies',
  },
  {
    slug: 'logo-lagaan',
    name: 'Logo Lagaan',
    blurb: 'A Diwali memory game. Three versions, one original. Can you spot the original?',
    meta: 'Solo or a whole party · 20 rounds',
  },
];
