// Live figure "backup": the game's minimax search run one step at a time on the companion's small
// game tree. The tree fills in the order the search visits it, depth first; each position shows
// its value once the search has finished with it, and the one board the search fills and clears
// is drawn large beside the narration. The lines of @alg:minimax each step runs light up. The
// steps come from the engine's own search (minimaxTrace in trace.ts).

import { lightLines } from '../../live';
import { controls } from '../../four-in-a-row/live/board';
import { minimaxTrace, type TraceNode, type TraceStep } from './trace';

const NS = 'http://www.w3.org/2000/svg';
/** One square of a small board in the tree, in the SVG's units. */
const CELL = 15;
const BOARD = CELL * 3;
/** Horizontal room per leaf and vertical room per depth, in the SVG's units. */
const DX = 72;
const DY = 92;

const el = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, text?: string) => {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (text !== undefined) node.textContent = text;
  return node;
};

/** A value on minimax's scale (from O's side), signed as the PDF prints it. */
const signed = (v: number) => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : '0');
const tone = (v: number) => (v > 0 ? 'lw-win' : v < 0 ? 'lw-loss' : 'lw-draw');
/** The value in words, for O: 10 - d is an O win after d plies, d - 10 an X win. */
const words = (v: number) => (v > 0 ? `O wins, ${10 - v} moves from the top` : v < 0 ? `X wins, ${v + 10} moves from the top` : 'a draw');

/** Leaves left to right, each parent centred over its children: x in leaf columns, y in depths. */
function layout(nodes: TraceNode[]) {
  const pos: { x: number; y: number }[] = [];
  let next = 0;
  const place = (i: number): number => {
    const n = nodes[i];
    const xs = n.children.map(place);
    const x = xs.length ? (xs[0] + xs[xs.length - 1]) / 2 : next++;
    pos[i] = { x, y: n.depth };
    return x;
  };
  place(0);
  return { pos, leaves: next };
}

export function mount(host: HTMLElement, props: { board?: string; player?: 'X' | 'O' }) {
  const { nodes, steps } = minimaxTrace(props.board ?? 'XOXOOX...', props.player ?? 'X');
  const { pos, leaves } = layout(nodes);
  const depth = Math.max(...nodes.map((n) => n.depth));
  const width = leaves * DX;
  const height = depth * DY + BOARD + 30;
  const at = (i: number) => ({ x: pos[i].x * DX + (DX - BOARD) / 2, y: pos[i].y * DY + 4 });

  const svg = el('svg', { viewBox: `0 0 ${width} ${height}`, class: 'lw-ttt-tree', role: 'img', 'aria-label': 'The game tree the search walks' });
  const edges = nodes.map((n, i) => {
    if (n.parent < 0) return null;
    const a = at(n.parent);
    const b = at(i);
    const line = el('line', { x1: a.x + BOARD / 2, y1: a.y + BOARD + 18, x2: b.x + BOARD / 2, y2: b.y, class: 'lw-ttt-edge' });
    svg.append(line);
    return line;
  });
  const groups = nodes.map((n, i) => {
    const { x, y } = at(i);
    const g = el('g', { transform: `translate(${x} ${y})`, class: 'lw-ttt-node' });
    g.append(el('rect', { x: -3, y: -3, width: BOARD + 6, height: BOARD + 6, rx: 5, class: 'lw-ttt-ring' }));
    [...n.board].forEach((c, k) => {
      const cx = (k % 3) * CELL;
      const cy = Math.floor(k / 3) * CELL;
      g.append(el('rect', { x: cx, y: cy, width: CELL, height: CELL, class: k === n.square ? 'lw-ttt-cell lw-ttt-new' : 'lw-ttt-cell' }));
      if (c !== '.') g.append(el('text', { x: cx + CELL / 2, y: cy + CELL / 2 + 4, class: `lw-ttt-mark lw-ttt-${c}` }, c));
    });
    const tag = el('g', { transform: `translate(${BOARD / 2} ${BOARD + 11})`, class: 'lw-ttt-tag' });
    tag.append(el('rect', { x: -14, y: -8, width: 28, height: 15, rx: 4 }), el('text', { y: 3 }, signed(n.value)));
    g.append(tag);
    svg.append(g);
    return { g, tag };
  });

  const board = document.createElement('div');
  board.className = 'lw-ttt lw-ttt-work';
  const squares = Array.from({ length: 9 }, () => {
    const s = document.createElement('span');
    s.className = 'lw-ttt-sq';
    board.append(s);
    return s;
  });
  const status = document.createElement('p');
  status.className = 'lw-status';
  const stack = document.createElement('p');
  stack.className = 'lw-note';
  const side = document.createElement('div');
  side.className = 'lw-ttt-side-panel';
  side.append(board, status, stack);
  const row = document.createElement('div');
  row.className = 'lw-ttt-backup';
  row.append(svg, side);

  let k = 0;
  let timer = 0;
  /** What step `s` does, in words. */
  const say = (s: TraceStep) => {
    const n = nodes[s.node];
    switch (s.kind) {
      case 'start': return `The search starts here with ${n.player} to move. The game is not over, so it tries each empty square in turn.`;
      case 'play': return `${nodes[n.parent].player} plays square ${(n.square ?? 0) + 1}, on the same board, and the search goes one level down${n.over ? '' : ` with ${n.player} to move`}.`;
      case 'end': return `The game is over here: ${words(n.value)}, worth ${signed(n.value)}. That value goes back up.`;
      case 'clear': return `Back up: square ${(nodes[s.child].square ?? 0) + 1} is cleared again, and that move is worth ${signed(nodes[s.child].value)} here.`;
      case 'choose': return `Every square has been tried. ${n.player} is to move, so it takes the ${n.player === 'O' ? 'largest' : 'smallest'} value, ${signed(n.value)}.`;
    }
  };
  const draw = () => {
    const s = steps[k];
    const entered = new Set<number>();
    const done = new Set<number>();
    for (const t of steps.slice(0, k + 1)) {
      if (t.kind === 'start' || t.kind === 'play') entered.add(t.node);
      if (t.kind === 'end' || t.kind === 'choose') done.add(t.node);
    }
    // The positions between the root and the current one are waiting for their children.
    const path = new Set<number>();
    for (let i = s.node; i >= 0; i = nodes[i].parent) path.add(i);
    groups.forEach(({ g, tag }, i) => {
      g.classList.toggle('lw-ttt-unseen', !entered.has(i));
      g.classList.toggle('lw-ttt-here', i === s.node);
      g.classList.toggle('lw-ttt-open', path.has(i) && i !== s.node);
      tag.setAttribute('class', `lw-ttt-tag ${done.has(i) ? tone(nodes[i].value) : 'lw-ttt-hidden'}`);
    });
    edges.forEach((line, i) => {
      if (!line) return;
      const parent = nodes[i].parent;
      const best = done.has(parent) && nodes[i].value === nodes[parent].value;
      line.setAttribute('class', `lw-ttt-edge${entered.has(i) ? ' lw-ttt-walked' : ''}${best ? ' lw-ttt-best' : ''}`);
    });
    [...s.board].forEach((c, i) => {
      squares[i].textContent = c === '.' ? '' : c;
      squares[i].className = `lw-ttt-sq${c === '.' ? '' : ` lw-ttt-${c}`}${i === s.square ? (s.kind === 'clear' ? ' lw-ttt-cleared' : ' lw-ttt-filled') : ''}`;
    });
    status.textContent = `Step ${k + 1} of ${steps.length}. ${say(s)}`;
    stack.textContent = `Calls open: ${path.size} (depth ${nodes[s.node].depth}). One board serves them all: it is filled on the way down and cleared on the way back.`;
    lightLines('alg:minimax', s.lines);
  };
  const stop = () => { clearInterval(timer); timer = 0; };

  host.append(row, controls([
    ['Back', () => { stop(); if (k > 0) { k--; draw(); } }],
    ['Step', () => { stop(); if (k < steps.length - 1) { k++; draw(); } }],
    ['Run', () => { stop(); timer = window.setInterval(() => { if (k < steps.length - 1) { k++; draw(); } else stop(); }, 650); }],
    ['Reset', () => { stop(); k = 0; draw(); }],
  ]));
  draw();
}
