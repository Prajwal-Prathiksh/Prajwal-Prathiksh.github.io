// Live figure "bitboard": a board the reader plays on, with the two 49-bit numbers that hold it
// (p, the coins of the player to move, and m, every coin) written out bit by bit beneath it, and
// the operations the last coin went through: the addition that dropped it, the exclusive or that
// passed the turn, and the shifts that looked for four in a row in each direction. Each column is
// seven bits, bottom first, the seventh a spare that marks the column's top. The numbers come from
// the game's own Position; the operations are recomputed here on 49-bit integers to show each step.

import { HEIGHT, Position, WIDTH, lastMoverWon } from '../../../games/four-in-a-row/rules';
import { controls, makeBoard } from './board';

const H1 = HEIGHT + 1;
const COLS = 'abcdefg';
/** The four line directions as bit strides, each with the shape of its line on the board. */
const DIRECTIONS: [number, string][] = [[1, '|'], [7, '\u2014'], [6, '\\'], [8, '/']];
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A bitboard as one 49-bit integer, from the split halves rules.ts keeps (columns 0-3 low). */
const big = (hi: number, lo: number) => (BigInt(hi) << 28n) | BigInt(lo);
const bitAt = (x: bigint, i: number) => Number((x >> BigInt(i)) & 1n);

/**
 * One number written as seven column groups, each bit a cell; lit bits take the row's colour
 * (`kind`), and `focus` outlines one column's group. Changed bits pulse.
 */
function row(label: string, kind: string) {
  const el = document.createElement('div');
  el.className = `lw-bits lw-bits-${kind}`;
  el.innerHTML = `<span class="lw-bits-label"></span><span class="lw-bits-cells"></span><span class="lw-bits-value"></span>`;
  el.querySelector('.lw-bits-label')!.textContent = label;
  const cells = el.querySelector<HTMLElement>('.lw-bits-cells')!;
  const groups = Array.from({ length: WIDTH }, (_, c) => {
    const g = document.createElement('span');
    g.className = 'lw-bits-col';
    g.title = `Column ${COLS[c]}`;
    cells.append(g);
    return g;
  });
  const bits = groups.flatMap((g) => Array.from({ length: H1 }, (_, r) => {
    const b = document.createElement('i');
    if (r === HEIGHT) b.className = 'lw-spare';
    g.append(b);
    return b;
  }));
  let shown: bigint | null = null;
  return {
    el,
    set(x: bigint, focus: number | null = null, note = '') {
      bits.forEach((b, i) => {
        const on = bitAt(x, i) === 1;
        b.classList.toggle('on', on);
        if (shown !== null && bitAt(shown, i) !== Number(on) && !reduce) {
          b.animate([{ transform: 'scale(1.8)' }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.2, 1.5, .4, 1)' });
        }
      });
      groups.forEach((g, c) => g.classList.toggle('lw-focus', c === focus));
      shown = x;
      // The number itself, exactly: it stays below 2^49.
      el.querySelector('.lw-bits-value')!.textContent = note || x.toLocaleString('en-IN');
    },
  };
}

/**
 * A small picture of one number: `kind` colours its ones. `shape` 'board' draws the 42 playable
 * bits as the board they stand for (row 1 at the bottom); 'column' draws one column's seven bits
 * as a stack, spare on top. `caption` goes underneath.
 */
function mini(kind: string, shape: 'board' | 'column', caption: string) {
  // A span, not a figure: the document's figure styles would pad and enlarge it.
  const fig = document.createElement('span');
  fig.className = `lw-mini lw-mini-${shape} lw-bits-${kind}`;
  const grid = document.createElement('span');
  grid.className = 'lw-mini-grid';
  const rows = shape === 'board' ? HEIGHT : H1;
  const cols = shape === 'board' ? WIDTH : 1;
  // Top row first, so the picture reads like the board.
  const cells: { el: HTMLElement; c: number; r: number }[] = [];
  for (let r = rows - 1; r >= 0; r--) {
    for (let c = 0; c < cols; c++) {
      const el = document.createElement('i');
      if (r === HEIGHT) el.className = 'lw-spare';
      grid.append(el);
      cells.push({ el, c, r });
    }
  }
  grid.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
  const cap = document.createElement('span');
  cap.className = 'lw-mini-cap';
  cap.textContent = caption;
  fig.append(grid, cap);
  return {
    el: fig,
    /** Shows `x`; for a column, `col` names which of the number's columns to draw. */
    set(x: bigint, col = 0, note?: string) {
      for (const { el, c, r } of cells) el.classList.toggle('on', bitAt(x, (shape === 'board' ? c : col) * H1 + r) === 1);
      if (note !== undefined) cap.textContent = note;
    },
  };
}

/** An operator sign between two pictures. */
const sign = (text: string) => Object.assign(document.createElement('span'), { className: 'lw-mini-op', textContent: text });

/** One group of operations: a heading over a row of pictures. */
function group(heading: string, ...items: HTMLElement[]) {
  const el = document.createElement('div');
  el.className = 'lw-ops-group';
  const h = Object.assign(document.createElement('p'), { className: 'lw-ops-title', textContent: heading });
  const row = document.createElement('div');
  row.className = 'lw-ops-row';
  row.append(...items);
  el.append(h, row);
  return { el, h };
}

export function mount(host: HTMLElement, props: { moves?: number[] }) {
  const start = props.moves ?? [];
  let moves = [...start];
  const board = makeBoard();
  // A smaller board than the solver figure's, so the board and its operations fit one screen.
  board.svg.classList.add('lw-c4-small');
  const status = document.createElement('p');
  status.className = 'lw-status';
  const p = row('p, the player to move', 'p');
  const m = row('m, every coin', 'm');
  const legend = document.createElement('p');
  legend.className = 'lw-note';
  legend.textContent = 'Each group is one column, a to g, bottom cell first; the faint seventh cell is the spare bit that tops it.';

  // The last move's operations, as small pictures: the dropped column's bits, the turn passing,
  // and each direction's search for four.
  const before = mini('m', 'column', 'm');
  const bottom = mini('b', 'column', 'b');
  const sum = mini('g', 'column', 'm + b');
  const after = mini('m', 'column', 'm \u2228 (m + b)');
  const drop = group('', before.el, sign('+'), bottom.el, sign('='), sum.el, sign('\u2192'), after.el);
  const pOld = mini('p', 'board', 'p');
  const mOld = mini('m', 'board', 'm');
  const passed = mini('p', 'board', 'p \u2295 m');
  const pass = group('Passing the turn', pOld.el, sign('\u2295'), mOld.el, sign('='), passed.el);
  const mover = mini('p', 'board', 's');
  const checks = DIRECTIONS.map(([d, words]) => ({ d, words, view: mini('g', 'board', '') }));
  const four = group('Four in a row? s: the mover\u2019s coins; x = s \u2227 (s \u226b d), then x \u2227 (x \u226b 2d)', mover.el, sign('\u2192'), ...checks.map((c) => c.view.el));
  const ops = document.createElement('div');
  ops.className = 'lw-ops';
  ops.append(drop.el, pass.el, four.el);

  const draw = () => {
    const pos = Position.from(moves);
    board.set(moves);
    board.disable(new Set(Array.from({ length: WIDTH }, (_, c) => c).filter((c) => !pos.canPlay(c))));
    p.set(big(pos.ch, pos.cl));
    m.set(big(pos.mh, pos.ml));
    const won = moves.length > 0 && lastMoverWon(pos);
    const next = moves.length % 2 === 0 ? 'first' : 'second';
    status.innerHTML = won
      ? `<b>Four in a row.</b> The last coin made it: one direction’s shifts and ands left a bit set.`
      : `<span class="lw-dot lw-${next}"></span> ${next === 'first' ? 'First' : 'Second'} player to move. Tap a column to drop a coin.`;
    host.classList.toggle('lw-won', won);

    ops.hidden = moves.length === 0;
    if (!moves.length) return;
    const col = moves[moves.length - 1];
    const prev = Position.from(moves.slice(0, -1));
    const m0 = big(prev.mh, prev.ml);
    const p0 = big(prev.ch, prev.cl);
    const b = 1n << BigInt(col * H1);
    drop.h.textContent = `Dropping the last coin: column ${COLS[col]}, bottom bit first`;
    before.set(m0, col);
    bottom.set(b, col);
    sum.set(m0 + b, col);
    after.set(m0 | (m0 + b), col);
    pOld.set(p0);
    mOld.set(m0);
    passed.set(p0 ^ m0);
    // The player who just moved owns their old coins and the new one.
    const s = p0 | ((m0 | (m0 + b)) ^ m0);
    mover.set(s);
    for (const { d, words, view } of checks) {
      const x = s & (s >> BigInt(d));
      const y = x & (x >> BigInt(2 * d));
      view.set(y, 0, `d = ${d} ${words}${y ? ' four!' : ''}`);
      view.el.classList.toggle('lw-hit', y !== 0n);
    }
  };
  board.onColumn((col) => {
    if (lastMoverWon(Position.from(moves)) || !Position.from(moves).canPlay(col)) return;
    moves.push(col);
    draw();
  });

  const panel = document.createElement('div');
  panel.className = 'lw-bitpanel';
  panel.append(p.el, m.el, legend);
  host.append(status, board.svg, panel, ops, controls([
    ['Undo', () => { if (moves.length) { moves.pop(); draw(); } }],
    ['Example', () => { moves = [...start]; draw(); }],
    ['Empty board', () => { moves = []; draw(); }],
  ]));
  draw();
}
