// Live figure "values": a board the reader plays both sides of, with every empty square showing
// its minimax value for the player to move (squareValues, the game's own search). "Computer
// plays" makes the move the Hard computer would.

import { computerSquare, squareValues, winner, type Mark } from '../../../games/tic-tac-toe/game';
import { controls } from '../../four-in-a-row/live/board';

/** A value from squareValues in words: 10 - d is a win d moves on, d - 10 a loss. */
const say = (v: number) => (v > 0 ? `wins in ${10 - v}` : v < 0 ? `loses in ${v + 10}` : 'draw');

export function mount(host: HTMLElement, props: { board?: string }) {
  const start: Mark[] = [...(props.board ?? '.........')].map((c) => (c === '.' ? null : (c as Mark)));
  let board = [...start];
  const history: Mark[][] = [];
  const toMove = (): 'X' | 'O' => (board.filter((m) => m === 'X').length > board.filter((m) => m === 'O').length ? 'O' : 'X');

  const status = document.createElement('p');
  status.className = 'lw-status';
  const grid = document.createElement('div');
  grid.className = 'lw-ttt';
  const squares = Array.from({ length: 9 }, (_, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'lw-ttt-sq';
    b.addEventListener('click', () => play(i));
    grid.append(b);
    return b;
  });
  const note = document.createElement('p');
  note.className = 'lw-note';
  note.textContent = 'Each empty square shows what playing there leads to for the player to move, with best play from both sides; moves are counted for both players.';

  const play = (i: number) => {
    if (board[i] || winner(board)) return;
    history.push([...board]);
    board[i] = toMove();
    draw();
  };
  const draw = () => {
    const over = winner(board);
    const mark = toMove();
    const values = over ? [] : squareValues(board, mark);
    squares.forEach((sq, i) => {
      const m = board[i];
      const v = values[i];
      sq.className = `lw-ttt-sq${m ? ` lw-ttt-${m}` : v == null ? '' : v > 0 ? ' lw-win' : v < 0 ? ' lw-loss' : ' lw-draw'}`;
      sq.textContent = m ?? (v == null ? '' : say(v));
      sq.disabled = Boolean(m || over);
      sq.setAttribute('aria-label', m ? `${m}` : v == null ? 'empty' : `${mark} here ${say(v)}`);
    });
    status.textContent = over ? (over.mark ? `${over.mark} wins.` : 'A draw.') : `${mark} to move.`;
  };

  host.append(status, grid, note, controls([
    ['Computer plays', () => { if (!winner(board)) play(computerSquare(board, toMove())); }],
    ['Undo', () => { if (history.length) { board = history.pop()!; draw(); } }],
    ['Example', () => { board = [...start]; history.length = 0; draw(); }],
    ['Empty board', () => { board = Array(9).fill(null); history.length = 0; draw(); }],
  ]));
  draw();
}
