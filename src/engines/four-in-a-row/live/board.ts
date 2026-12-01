// A Four in a Row board for the companion's live figures: an SVG that draws the coins after a
// list of moves, drops each new coin into place, and reports which column a click or a key chose.

import { HEIGHT, WIDTH } from '../../../games/four-in-a-row/rules';

const NS = 'http://www.w3.org/2000/svg';
/** Cell size in the SVG's units; the board scales to its container. */
const CELL = 100;

const el = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) => {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
};

/** A board and its controls; `set` redraws it, `onColumn` hears the column the reader chose (0-6). */
export interface BoardView {
  svg: SVGSVGElement;
  set(moves: readonly number[]): void;
  onColumn(listener: (col: number) => void): void;
  /** Marks columns (0-6) to show as not playable now. */
  disable(cols: Set<number>): void;
}

/** A new board; first-player coins are red, second-player coins yellow, as in the PDF. */
export function makeBoard(): BoardView {
  const svg = el('svg', { viewBox: `0 0 ${WIDTH * CELL} ${HEIGHT * CELL}`, class: 'lw-c4', role: 'img' });
  svg.append(el('rect', { width: WIDTH * CELL, height: HEIGHT * CELL, rx: 34, class: 'lw-c4-frame' }));
  const coins = el('g', {});
  const holes = el('g', {});
  for (let c = 0; c < WIDTH; c++) for (let r = 0; r < HEIGHT; r++) {
    holes.append(el('circle', { cx: c * CELL + CELL / 2, cy: (HEIGHT - 1 - r) * CELL + CELL / 2, r: CELL * 0.38, class: 'lw-c4-hole' }));
  }
  // Holes first, coins over them, then the click strips on top of everything.
  svg.append(holes, coins);
  // One transparent strip per column takes the clicks.
  const strips = Array.from({ length: WIDTH }, (_, c) => {
    const strip = el('rect', { x: c * CELL, y: 0, width: CELL, height: HEIGHT * CELL, class: 'lw-c4-strip', tabindex: 0, role: 'button', 'aria-label': `Drop a coin in column ${c + 1}` });
    svg.append(strip);
    return strip;
  });
  let shown: number[] = [];
  const listeners: ((col: number) => void)[] = [];
  strips.forEach((strip, c) => {
    strip.addEventListener('click', () => listeners.forEach((l) => l(c)));
    strip.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); listeners.forEach((l) => l(c)); } });
  });
  return {
    svg,
    set(moves) {
      const heights = Array(WIDTH).fill(0);
      coins.replaceChildren();
      moves.forEach((col, i) => {
        const r = heights[col]++;
        const coin = el('circle', { cx: col * CELL + CELL / 2, cy: (HEIGHT - 1 - r) * CELL + CELL / 2, r: CELL * 0.4, class: i % 2 ? 'lw-c4-second' : 'lw-c4-first' });
        coins.append(coin);
        // A coin that was not on the board before falls into place.
        const isNew = i >= shown.length || shown[i] !== col;
        if (isNew && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
          coin.animate([{ transform: `translateY(${-(HEIGHT - r) * CELL}px)` }, { transform: 'none' }],
            { duration: 420 + 40 * (HEIGHT - r), easing: 'cubic-bezier(.4, 0, .9, .6)' });
        }
      });
      shown = [...moves];
    },
    onColumn(listener) { listeners.push(listener); },
    disable(cols) { strips.forEach((s, c) => s.classList.toggle('lw-off', cols.has(c))); },
  };
}

/** A row of small buttons, each [label, action]; returns the row to place under a figure. */
export function controls(buttons: [string, () => void][]): HTMLElement {
  const row = document.createElement('div');
  row.className = 'lw-controls';
  for (const [label, action] of buttons) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'lw-button';
    b.textContent = label;
    b.addEventListener('click', action);
    row.append(b);
  }
  return row;
}
