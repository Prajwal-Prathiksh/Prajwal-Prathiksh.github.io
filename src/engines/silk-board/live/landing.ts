// Live figure "landing": the board's Markov chain (odds.ts) at work. The reader picks the space a
// token starts on and makes moves one at a time; each space shows the chance that the token is
// there after that many moves, as a shade and a percentage, and the middle of the board gives the
// total variation distance from the long-run distribution, which the reader can also show. Every
// step multiplies by `NEXT`, the matrix the computers' landing shares come from.

import { SPACES } from '../../../games/silk-board/board';
import { NEXT } from '../../../games/silk-board/odds';
import { controls } from '../../four-in-a-row/live/board';
import { CELL, htmlEl, pct, ring, svgEl } from './draw';

const N = 40;

const step = (pi: Float64Array) => {
  const next = new Float64Array(N);
  for (let i = 0; i < N; i++) if (pi[i]) for (let j = 0; j < N; j++) next[j] += pi[i] * NEXT[i * N + j];
  return next;
};

export function mount(host: HTMLElement) {
  let stationary = new Float64Array(N).fill(1 / N);
  for (let k = 0; k < 1000; k++) stationary = step(stationary);
  let start = 0;
  let moves = 0;
  let longRun = false;
  let pi = new Float64Array(N);

  const board = ring('Where a token can be after each move', (i) => {
    if (SPACES[i].kind === 'go-to-jail') return;
    start = i;
    reset();
  });
  const labels = board.inner.map(([x, y, w, h], i) => {
    const t = svgEl('text', { x: x + w / 2, y: y + h - 8, class: 'lw-sb-share' });
    board.marks[i].append(t);
    return t;
  });
  const title = svgEl('text', { x: 5.5 * CELL, y: 4.6 * CELL, class: 'lw-sb-big' });
  const sub = svgEl('text', { x: 5.5 * CELL, y: 5.2 * CELL, class: 'lw-sb-mid' });
  const sub2 = svgEl('text', { x: 5.5 * CELL, y: 5.65 * CELL, class: 'lw-sb-mid' });
  board.centre.append(title, sub, sub2);
  const status = htmlEl('p', 'lw-note');

  const tv = (a: Float64Array, b: Float64Array) => a.reduce((t, x, i) => t + Math.abs(x - b[i]), 0) / 2;
  const draw = () => {
    const shown = longRun ? stationary : pi;
    const top = Math.max(...shown);
    for (let i = 0; i < N; i++) {
      board.tiles[i].style.fill = `color-mix(in srgb, var(--terra) ${Math.round(80 * shown[i] / top)}%, transparent)`;
      labels[i].textContent = shown[i] >= 0.0005 ? pct(shown[i]) : '';
      board.tiles[i].classList.toggle('lw-sb-start', !longRun && i === start);
    }
    if (longRun) {
      title.textContent = 'The long run';
      sub.textContent = 'where a token is, averaged over many moves';
      sub2.textContent = '';
    } else {
      title.textContent = `After ${moves} move${moves === 1 ? '' : 's'}`;
      sub.textContent = `from ${SPACES[start].name} (${start})`;
      sub2.textContent = `distance from the long run: ${tv(pi, stationary).toFixed(3)}`;
    }
    status.textContent = longRun
      ? `Silk Board holds ${pct(stationary[10])} of tokens in the long run; "Stuck in traffic" (30) holds none, as it sends tokens on at once.`
      : 'Click a space to start there. The shade and the number are the chance that the token is on that space.';
  };
  const reset = () => { pi = new Float64Array(N); pi[start] = 1; moves = 0; longRun = false; draw(); };
  const advance = (k: number) => { for (let m = 0; m < k; m++) pi = step(pi); moves += k; longRun = false; draw(); };

  host.append(board.svg, controls([
    ['One move', () => advance(1)],
    ['Ten moves', () => advance(10)],
    ['Start again', reset],
    ['Long run', () => { longRun = !longRun; draw(); }],
  ]), status);
  reset();
}
