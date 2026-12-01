// Drawing helpers for the Silk Board companion's live figures: SVG elements, rows of buttons, a
// small line chart, and the board as a square ring of 40 numbered and named spaces, laid out as
// the PDF's pictures draw it (Majestic in the bottom right corner, play running clockwise).

import { GROUPS, SPACES } from '../../../games/silk-board/board';
import { COLOURS, spaceLines } from './engine';

const NS = 'http://www.w3.org/2000/svg';

/** An SVG element with its attributes set. */
export const svgEl = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
};

/** An HTML element with a class and optional text. */
export const htmlEl = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text) n.textContent = text;
  return n;
};

/**
 * A row of toggle buttons; `pick(k)` runs when button k is pressed. Returns the row and a function
 * that marks button k as pressed. `colours` gives each button a player's colour when pressed.
 */
export function segmented(label: string, items: string[], pick: (k: number) => void, colours?: string[]) {
  const row = htmlEl('div', 'lw-seg lw-sb-seg');
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', label);
  row.append(htmlEl('span', '', label));
  const buttons = items.map((text, k) => {
    const b = htmlEl('button', '', text);
    b.type = 'button';
    if (colours) b.style.setProperty('--c', colours[k]);
    b.addEventListener('click', () => pick(k));
    row.append(b);
    return b;
  });
  return { row, press: (k: number) => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === k))) };
}

/** Row and column of space `i` on the 11 by 11 ring, as main.typ's `cell-of`. */
export function cellOf(i: number): [number, number] {
  if (i <= 10) return [10, 10 - i];
  if (i <= 20) return [20 - i, 0];
  if (i <= 30) return [0, i - 20];
  return [i - 30, 10];
}

/** Cell size of the board in SVG units. */
export const CELL = 100;

/** A drawn board: the SVG, each space's background (for tints), a layer per space for marks, and the middle. */
export interface Ring {
  svg: SVGSVGElement;
  tiles: SVGRectElement[];
  marks: SVGGElement[];
  /** The square inside the ring, from (CELL, CELL), 9 cells wide. */
  centre: SVGGElement;
  /** The part of space i's cell the group band leaves free: x, y, width, height. */
  inner: [number, number, number, number][];
}

/** The board's 40 spaces with their numbers, names and group bands; `onPick(i)` hears a click or Enter on space i. */
export function ring(label: string, onPick?: (i: number) => void): Ring {
  const size = 11 * CELL;
  const svg = svgEl('svg', { viewBox: `0 0 ${size} ${size}`, class: 'lw-sb-board', role: 'img', 'aria-label': label });
  svg.append(svgEl('rect', { width: size, height: size, rx: 10, class: 'lw-sb-paper' }));
  const tiles: SVGRectElement[] = [];
  const marks: SVGGElement[] = [];
  const inner: [number, number, number, number][] = [];
  for (let i = 0; i < 40; i++) {
    const [r, c] = cellOf(i);
    const x = c * CELL, y = r * CELL;
    const s = SPACES[i];
    const g = svgEl('g', onPick ? { class: 'lw-sb-space', tabindex: 0, role: 'button', 'aria-label': `${i}: ${s.name}` } : {});
    const tile = svgEl('rect', { x, y, width: CELL, height: CELL, class: 'lw-sb-tile' });
    g.append(tile);
    tiles.push(tile);
    const band = 16;
    let box: [number, number, number, number] = [x, y, CELL, CELL];
    if (s.group !== undefined) {
      const fill = GROUPS[s.group].colour;
      let b: [number, number, number, number];
      if (r === 10) { b = [x, y, CELL, band]; box = [x, y + band, CELL, CELL - band]; }
      else if (c === 0) { b = [x + CELL - band, y, band, CELL]; box = [x, y, CELL - band, CELL]; }
      else if (r === 0) { b = [x, y + CELL - band, CELL, band]; box = [x, y, CELL, CELL - band]; }
      else { b = [x, y, band, CELL]; box = [x + band, y, CELL - band, CELL]; }
      g.append(svgEl('rect', { x: b[0], y: b[1], width: b[2], height: b[3], fill }));
    }
    inner.push(box);
    const num = svgEl('text', { x: box[0] + 6, y: box[1] + 25, class: 'lw-sb-num' });
    num.textContent = String(i);
    g.append(num);
    const lines = spaceLines(i);
    lines.forEach((line, k) => {
      const t = svgEl('text', { x: box[0] + box[2] / 2, y: box[1] + box[3] / 2 + 4 + (k - (lines.length - 1) / 2) * 15, class: 'lw-sb-name' });
      t.textContent = line;
      g.append(t);
    });
    const mark = svgEl('g');
    g.append(mark);
    marks.push(mark);
    if (onPick) {
      g.addEventListener('click', () => onPick(i));
      g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(i); } });
    }
    svg.append(g);
  }
  const centre = svgEl('g');
  svg.append(centre);
  return { svg, tiles, marks, centre, inner };
}

/** A player's token: a disc in their colour with their initial, centred at (x, y). */
export function token(p: number, x: number, y: number, initial: string): SVGGElement {
  const g = svgEl('g');
  g.append(svgEl('circle', { cx: x, cy: y, r: 13, fill: COLOURS[p], class: 'lw-sb-token' }));
  const t = svgEl('text', { x, y: y + 5, class: 'lw-sb-initial' });
  t.textContent = initial;
  g.append(t);
  return g;
}

/** Points for an SVG polyline from (x, y) pairs through the scales given. */
export const polyline = (pts: [number, number][], X: (x: number) => number, Y: (y: number) => number) =>
  pts.map(([x, y]) => `${X(x).toFixed(1)},${Y(y).toFixed(1)}`).join(' ');

/** Lakhs as the game writes them: ₹60 L, ₹2.32 Cr. */
export function money(l: number): string {
  const n = Math.abs(l), sign = l < 0 ? '−' : '';
  return n >= 100 ? `${sign}₹${Number((n / 100).toFixed(2))} Cr` : `${sign}₹${n} L`;
}

/** A chance as a percentage with one decimal. */
export const pct = (x: number, d = 1) => `${(100 * x).toFixed(d)}%`;
/** A change in percentage points, with its sign. */
export const pts = (x: number, d = 1) => `${x >= 0 ? '+' : '−'}${Math.abs(100 * x).toFixed(d)}`;
