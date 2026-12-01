// The chalk board of the Chowka Bhara companion's live figures, drawn as the PDF's pictures are:
// every square numbered along the path of the player the companion follows (0 its home square,
// 24 the centre), safe squares crossed, pawns in their players' colours numbered 1 to 4 within
// each colour, and a move drawn as a route along the path. Used by the planner and judge figures.

import { boardOf, WAITING, type Move, type State } from '../../../games/chowka-bhara/rules';

const NS = 'http://www.w3.org/2000/svg';
const CELL = 100;
/** The players' colours, by player number, as in the companion's PDF. */
export const COLOURS = ['#c0533a', '#2f6db5', '#2a8c5c', '#e0a21b'];
/** The players' names, by player number, as the companion's text uses them. */
export const NAMES = ['red', 'blue', 'green', 'yellow'];

/** An SVG element with its attributes set. */
export const svgEl = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
};

/** A drawn board: its SVG, and functions to redraw the pawns or show a move. */
export interface ChalkBoard {
  svg: SVGSVGElement;
  /** Draws the pawns of `state`. */
  setState(state: State): void;
  /** Draws `moves` as routes along the mover's path, the first heavy; an empty list clears them. */
  showMoves(moves: Move[]): void;
}

/** A board for `state`, numbered along `player`'s path; the pawns of `player` are outlined more heavily. */
export function chalkBoard(state: State, player: number, label: string): ChalkBoard {
  const board = boardOf(state);
  const n = board.size;
  const seat = state.players[player].seat;
  const path = board.path(seat);
  const svg = svgEl('svg', { viewBox: `0 0 ${n * CELL} ${n * CELL}`, class: 'lw-chalk', role: 'img', 'aria-label': label });
  svg.append(svgEl('rect', { width: n * CELL, height: n * CELL, rx: 14, class: 'lw-chalk-floor' }));
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) svg.append(svgEl('rect', { x: c * CELL, y: r * CELL, width: CELL, height: CELL, class: 'lw-chalk-cell' }));
  for (const [r, c] of board.safe) {
    svg.append(svgEl('path', { d: `M${c * CELL + 25} ${r * CELL + 25}l50 50M${c * CELL + 75} ${r * CELL + 25}l-50 50`, class: 'lw-chalk-safe' }));
  }
  path.forEach(([r, c], k) => {
    const t = svgEl('text', { x: c * CELL + 7, y: r * CELL + 22, class: 'lw-cb-step' });
    t.textContent = String(k);
    svg.append(t);
  });
  const routes = svgEl('g', { class: 'lw-cb-routes' });
  const pawns = svgEl('g', {});
  svg.append(routes, pawns);
  const centre = (index: number) => {
    const [r, c] = path[index];
    return [c * CELL + 50, r * CELL + 50];
  };

  const setState = (s: State) => {
    pawns.replaceChildren();
    // Pawns grouped by square first, so a crowded square (five can share a home square) gets a
    // tighter layout instead of spilling into the next one.
    const bySquare = new Map<string, { p: number; pawn: number; r: number; c: number }[]>();
    s.players.forEach((pl, p) => pl.pawns.forEach((index, pawn) => {
      if (index === WAITING || index === board.home) return;
      const [r, c] = board.square(pl.seat, index);
      const key = `${r},${c}`;
      if (!bySquare.has(key)) bySquare.set(key, []);
      bySquare.get(key)!.push({ p, pawn, r, c });
    }));
    for (const group of bySquare.values()) {
      const cols = group.length > 4 ? 3 : 2;
      const rad = group.length > 4 ? 13 : 16;
      group.forEach(({ p, pawn, r, c }, k) => {
        const x = c * CELL + (cols === 3 ? 22 + 28 * (k % 3) : 30 + 42 * (k % 2));
        const y = r * CELL + (cols === 3 ? 44 + 30 * Math.floor(k / 3) : 42 + 36 * Math.floor(k / 2));
        const g = svgEl('g', { class: p === player ? 'lw-pawn lw-mine' : 'lw-pawn' });
        g.append(svgEl('circle', { cx: x, cy: y, r: rad, fill: COLOURS[p] }));
        const t = svgEl('text', { x, y: y + 6, class: `lw-cb-pawn${p === 3 ? ' lw-cb-dark' : ''}` });
        t.textContent = String(pawn + 1);
        g.append(t);
        pawns.append(g);
      });
    }
  };
  const showMoves = (moves: Move[]) => {
    routes.replaceChildren();
    moves.forEach((m, i) => {
      const from = m.from === WAITING ? 0 : m.from;
      const pts = Array.from({ length: m.to - from + 1 }, (_, k) => centre(from + k).join(','));
      routes.append(svgEl('polyline', { points: pts.join(' '), class: i ? 'lw-cb-route lw-cb-later' : 'lw-cb-route' }));
      const [x, y] = centre(m.to);
      routes.append(svgEl('circle', { cx: x, cy: y, r: 40, class: i ? 'lw-cb-ring lw-cb-later' : 'lw-cb-ring' }));
    });
  };
  setState(state);
  return { svg, setState, showMoves };
}

/** A move in the companion's words: "pawn 1: 8, square 2 → 10", with the mover's pawns numbered from 1. */
export const moveWords = (m: Move) => `pawn ${m.pawns[0] + 1}${m.pawns.length === 2 ? ` and ${m.pawns[1] + 1}` : ''}: ${m.value}, square ${m.from === WAITING ? 'off' : m.from} → ${m.to}`;
