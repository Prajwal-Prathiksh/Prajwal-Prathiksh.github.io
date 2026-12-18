// Hexapur's fixed board: the 19 land tiles of a radius-2 hexagon, their 54 corners and 72 edges,
// how they connect, the sea ring's coastal edges, and the goods, tiles, costs and cards of the
// game. Everything here is computed once at load and shared by the rules (rules.ts), the computer
// players (ai.ts) and the page (ui/main.ts), which draws from the same coordinates.

/** The five goods, by index: 0 Teak, 1 Granite, 2 Cotton, 3 Rice, 4 Spice. */
export const GOODS = ['Teak', 'Granite', 'Cotton', 'Rice', 'Spice'] as const;
/** How many goods there are; a hand is a `number[]` of this length, counted by good. */
export const N_GOODS = 5;
/** Each good's colour on chips, tiles and ports. */
export const GOOD_COLOURS = ['#3f7d3a', '#8d9097', '#efe9da', '#c4b23c', '#a5482f'] as const;

/** Tile kinds: 0–4 produce that good; 5 is the Thar desert, which produces nothing. */
export const THAR = 5;
/** Each tile kind's name on the board, by kind. */
export const TILE_NAMES = ['Teak forest', 'Granite quarry', 'Cotton fields', 'Paddy fields', 'Pepper hills', 'Thar desert'] as const;
/** How many tiles of each kind the island has, by kind (19 in all). */
export const TILE_COUNTS = [4, 3, 4, 4, 3, 1] as const;
/** The 18 number tokens, one per producing tile; never a 7, which brings the dacoit. */
export const NUMBERS = [2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12] as const;
/** Ways two dice make `n` (out of 36): how often a tile with that number pays. */
export const pips = (n: number) => (n >= 2 && n <= 12 && n !== 7 ? 6 - Math.abs(7 - n) : 0);

/** How many of each good the bank starts with. */
export const BANK_STOCK = 19;

/** Things a player can build or buy, with their costs in goods (by good index). */
export const COSTS = {
  track: [1, 1, 0, 0, 0],
  gaon: [1, 1, 1, 1, 0],
  nagar: [0, 0, 0, 2, 3],
  card: [0, 0, 1, 1, 1],
} as const satisfies Record<string, readonly number[]>;
export type Build = keyof typeof COSTS;

/** Pieces each player has: tracks, gaons and nagars (a nagar returns its gaon to the supply). */
export const PIECES = { track: 15, gaon: 5, nagar: 4 } as const;

/** Fortune cards, by index. Stepwells are never played: each is a hidden point. */
export const CARDS = [
  { id: 'sipahi', name: 'Sipahi', count: 14, text: 'Move the dacoit, loot a card, and take the hoard.' },
  { id: 'monsoon', name: 'Good monsoon', count: 2, text: 'Take any 2 goods from the bank.' },
  { id: 'hoarder', name: 'Hoarder', count: 2, text: 'Name a good; every player hands you all of theirs.' },
  { id: 'crew', name: 'Road crew', count: 2, text: 'Build 2 tracks for free.' },
  { id: 'stepwell', name: 'Stepwell', count: 5, text: '1 point, kept hidden until it wins you the game.' },
] as const;
export const SIPAHI = 0, MONSOON = 1, HOARDER = 2, CREW = 3, STEPWELL = 4;
export const N_CARDS = CARDS.length;

/** Points that win, counted on the winner's own turn. */
export const WIN_POINTS = 10;
/** Holding more cards than this when a 7 is rolled costs half of them to the dacoit's hoard. */
export const RAID_LIMIT = 7;
/** Cards paid into the hoard to send the dacoit away. */
export const HAFTA = 2;
/**
 * The most cards the dacoit's hoard holds; cards beyond it go back to the bank, largest pile
 * first. Without a limit, raids and hafta drain the bank faster than Sipahis empty the hoard,
 * and a game can run out of goods altogether.
 */
export const HOARD_MAX = 8;
/** Sipahis needed to become Kotwal, and tracks in one chain for the Grand Trunk; each is worth 2 points. */
export const KOTWAL_MIN = 3, TRUNK_MIN = 5, AWARD_POINTS = 2;

// ---- Geometry ----
// Pointy-top hexes of unit radius in axial coordinates: tile (q, r) is centred at
// (√3·(q + r/2), 1.5·r), with y growing downwards as on screen.

const SQ3 = Math.sqrt(3);
const centre = (q: number, r: number): [number, number] => [SQ3 * (q + r / 2), 1.5 * r];
const corner = (x: number, y: number, k: number): [number, number] => {
  const a = (Math.PI / 180) * (60 * k - 30);
  return [x + Math.cos(a), y + Math.sin(a)];
};
const key = (x: number, y: number) => `${Math.round(x * 1000)},${Math.round(y * 1000)}`;

/** A land tile: its axial coordinates and its centre on the unit-radius layout. */
export interface Tile { q: number; r: number; x: number; y: number }
/** The 19 land tiles, in reading order (top row left to right, then down). */
export const TILES: Tile[] = [];
for (let r = -2; r <= 2; r++) for (let q = -2; q <= 2; q++) if (Math.abs(q + r) <= 2) { const [x, y] = centre(q, r); TILES.push({ q, r, x, y }); }
export const N_TILES = TILES.length;

/** The 54 corners where gaons and nagars stand, with their positions. */
export const VERTICES: { x: number; y: number }[] = [];
/** The 72 edges where tracks run: the two corners each joins. */
export const EDGES: [number, number][] = [];
/** Per tile: its six corners, clockwise from the upper right. */
export const TILE_VERTICES: number[][] = [];
/** Per tile: its six edges, clockwise, edge k joining corners k and k + 1. */
export const TILE_EDGES: number[][] = [];
/** Per corner: the land tiles it touches (one to three). */
export const VERTEX_TILES: number[][] = [];
/** Per corner: the edges that meet there (two or three). */
export const VERTEX_EDGES: number[][] = [];
/** Per corner: the corners one edge away. */
export const VERTEX_NEIGHBOURS: number[][] = [];
/** Per edge: the land tiles on either side (one for a coastal edge). */
export const EDGE_TILES: number[][] = [];

{
  const vIndex = new Map<string, number>();
  const eIndex = new Map<string, number>();
  TILES.forEach((t, ti) => {
    const vs: number[] = [];
    for (let k = 0; k < 6; k++) {
      const [x, y] = corner(t.x, t.y, k);
      const id = key(x, y);
      let v = vIndex.get(id);
      if (v === undefined) {
        v = VERTICES.length;
        vIndex.set(id, v);
        VERTICES.push({ x, y });
        VERTEX_TILES.push([]);
        VERTEX_EDGES.push([]);
        VERTEX_NEIGHBOURS.push([]);
      }
      VERTEX_TILES[v].push(ti);
      vs.push(v);
    }
    TILE_VERTICES.push(vs);
    const es: number[] = [];
    for (let k = 0; k < 6; k++) {
      const a = vs[k], b = vs[(k + 1) % 6];
      const id = a < b ? `${a}-${b}` : `${b}-${a}`;
      let e = eIndex.get(id);
      if (e === undefined) {
        e = EDGES.length;
        eIndex.set(id, e);
        EDGES.push([a, b]);
        EDGE_TILES.push([]);
        VERTEX_EDGES[a].push(e);
        VERTEX_EDGES[b].push(e);
        VERTEX_NEIGHBOURS[a].push(b);
        VERTEX_NEIGHBOURS[b].push(a);
      }
      EDGE_TILES[e].push(ti);
      es.push(e);
    }
    TILE_EDGES.push(es);
  });
}
export const N_VERTICES = VERTICES.length;
export const N_EDGES = EDGES.length;

/** Per tile: the tiles that share an edge with it. */
export const TILE_NEIGHBOURS: number[][] = TILES.map((_, t) => [...new Set(TILE_EDGES[t].flatMap((e) => EDGE_TILES[e]).filter((u) => u !== t))]);

/** The corner at the other end of edge `e` from corner `v`. */
export const across = (e: number, v: number) => (EDGES[e][0] === v ? EDGES[e][1] : EDGES[e][0]);

/** The 30 coastal edges (one land tile), in order round the island, clockwise from the top. */
export const COAST: number[] = EDGES.map((_, e) => e).filter((e) => EDGE_TILES[e].length === 1)
  .map((e) => { const [a, b] = EDGES[e]; const mx = (VERTICES[a].x + VERTICES[b].x) / 2, my = (VERTICES[a].y + VERTICES[b].y) / 2; return { e, angle: Math.atan2(mx, -my) }; })
  .sort((p, q) => ((p.angle + 2 * Math.PI) % (2 * Math.PI)) - ((q.angle + 2 * Math.PI) % (2 * Math.PI)))
  .map((c) => c.e);

/** Where the nine ports sit, as positions in `COAST`: spaced 3, 4, 3, 3, 4, 3, 3, 4, 3 edges apart. */
export const PORT_SLOTS = [0, 3, 7, 10, 13, 17, 20, 23, 27].map((i) => COAST[i]);
/** The nine ports' kinds before shuffling: -1 trades any good 3 for 1; 0–4 trade that good 2 for 1. */
export const PORT_KINDS = [-1, -1, -1, -1, 0, 1, 2, 3, 4] as const;

/** The 18 sea hexes round the island, as centres on the same layout, for drawing. */
export const SEA: { x: number; y: number }[] = [];
for (let r = -3; r <= 3; r++) for (let q = -3; q <= 3; q++) {
  const s = -q - r;
  if (Math.max(Math.abs(q), Math.abs(r), Math.abs(s)) === 3) { const [x, y] = centre(q, r); SEA.push({ x, y }); }
}

/** A hand of goods written out, e.g. "2 Teak, 1 Rice"; "nothing" for an empty hand. */
export function handText(hand: readonly number[]): string {
  const parts = hand.flatMap((n, g) => (n ? [`${n} ${GOODS[g]}`] : []));
  return parts.length ? parts.join(', ') : 'nothing';
}
