// Live figure "solver": the reader plays on a board, and after every move the game's own solver
// (in a worker, solver.worker.ts) proves what each column leads to: a win, a draw or a loss, and
// with which coin. While it searches, the negamax lines of the algorithm on the page light up.

import { CELLS, Position, WIDTH, lastMoverWon } from '../../../games/four-in-a-row/rules';
import { lightLines } from '../../live';
import { controls, makeBoard } from './board';
import type { SolveReply, SolveRequest } from './solver.worker';

/** How long a proof may run before the figure gives up on a position, in milliseconds. */
const BUDGET = 6000;

/** A score (see Solver) in words, from the side of the player to move. */
function verdict(score: number | null): { text: string; kind: string } {
  if (score === null) return { text: 'full', kind: 'full' };
  if (score > 0) return { text: `wins, coin ${CELLS / 2 + 1 - score}`, kind: 'win' };
  if (score < 0) return { text: `loses, coin ${CELLS / 2 + 1 + score}`, kind: 'loss' };
  return { text: 'draw', kind: 'draw' };
}

export function mount(host: HTMLElement, props: { moves?: number[] }) {
  const start = props.moves ?? [];
  let moves = [...start];
  let asked = 0;
  const board = makeBoard();
  const chips = document.createElement('div');
  chips.className = 'lw-verdicts';
  const chip = Array.from({ length: WIDTH }, () => chips.appendChild(document.createElement('span')));
  const status = document.createElement('p');
  status.className = 'lw-status';
  const worker = new Worker(new URL('./solver.worker.ts', import.meta.url), { type: 'module' });

  worker.onmessage = (e: MessageEvent<SolveReply>) => {
    const r = e.data;
    if (r.id !== asked) return;
    lightLines('alg:negamax', []);
    host.classList.remove('lw-busy');
    const stats = `${(r.nodes / 1e6).toFixed(r.nodes < 1e6 ? 2 : 1)} million positions in ${(r.ms / 1000).toFixed(1)} s`;
    if (r.timedOut) {
      chip.forEach((c) => { c.textContent = '?'; c.className = 'lw-verdict'; });
      status.textContent = `Too early to prove in ${BUDGET / 1000} s (${stats}). Here the computer reads its opening book instead; play a few more coins.`;
      return;
    }
    r.scores!.forEach((s, c) => {
      const v = verdict(s);
      chip[c].textContent = v.text;
      chip[c].className = `lw-verdict lw-${v.kind}`;
    });
    const best = Math.max(...r.scores!.map((s) => s ?? -99));
    status.textContent = `${best > 0 ? 'A win is proven.' : best === 0 ? 'Best play draws.' : 'Every column loses against perfect play.'} Searched ${stats}.`;
  };

  const draw = () => {
    const pos = Position.from(moves);
    board.set(moves);
    board.disable(new Set(Array.from({ length: WIDTH }, (_, c) => c).filter((c) => !pos.canPlay(c))));
    if (lastMoverWon(pos) || moves.length >= CELLS) {
      chip.forEach((c) => { c.textContent = ''; c.className = 'lw-verdict'; });
      status.textContent = lastMoverWon(pos) ? 'Four in a row: the game is over.' : 'The board is full: a draw.';
      return;
    }
    chip.forEach((c) => { c.textContent = '…'; c.className = 'lw-verdict lw-thinking'; });
    status.textContent = 'Solving…';
    host.classList.add('lw-busy');
    lightLines('alg:negamax', [4, 5, 6, 7]);
    const request: SolveRequest = { id: ++asked, moves: [...moves], budget: BUDGET };
    worker.postMessage(request);
  };
  board.onColumn((col) => {
    const pos = Position.from(moves);
    if (lastMoverWon(pos) || !pos.canPlay(col)) return;
    moves.push(col);
    draw();
  });

  const note = document.createElement('p');
  note.className = 'lw-note';
  note.textContent = 'Under each column: what playing there leads to for the player to move, and on which coin of theirs the game ends with perfect play from both sides.';
  host.append(board.svg, chips, status, note, controls([
    ['Undo', () => { if (moves.length) { moves.pop(); draw(); } }],
    ['Example', () => { moves = [...start]; draw(); }],
  ]));
  draw();
}
