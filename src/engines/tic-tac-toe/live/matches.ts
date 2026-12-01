// Live figure "matches": the reader picks a player for X and one for O (Hard, Easy or Random) and
// plays games between them a thousand at a time, counting wins and draws. Hard is the game's own
// minimax choice (computerSquare with no randomness); Easy plays a random square 60% of the time
// and Hard's square otherwise, as the game's Easy level does.

import { computerSquare, winner, type Mark } from '../../../games/tic-tac-toe/game';
import { controls } from '../../four-in-a-row/live/board';

type Player = 'hard' | 'easy' | 'random';
const NAMES: Record<Player, string> = { hard: 'Hard', easy: 'Easy', random: 'Random' };
/** The chance of a random square for each player; Easy's is the game's. */
const RANDOMNESS: Record<Player, number> = { hard: 0, easy: 0.6, random: 1 };

export function mount(host: HTMLElement) {
  const players: Record<'X' | 'O', Player> = { X: 'random', O: 'hard' };
  let tally = { X: 0, draw: 0, O: 0 };
  // Hard's square for each position: the search is deterministic, and a thousand games meet the
  // same positions again and again, so each is searched once.
  const memo = new Map<string, number>();
  const hard = (b: Mark[], p: 'X' | 'O') => {
    const k = b.map((m) => m ?? '.').join('') + p;
    if (!memo.has(k)) memo.set(k, computerSquare(b, p, 0));
    return memo.get(k)!;
  };
  const choose = (b: Mark[], p: 'X' | 'O') => {
    if (Math.random() < RANDOMNESS[players[p]]) {
      const open = b.flatMap((m, i) => (m ? [] : [i]));
      return open[Math.floor(Math.random() * open.length)];
    }
    return hard(b, p);
  };
  const game = () => {
    const b: Mark[] = Array(9).fill(null);
    for (let p: 'X' | 'O' = 'X'; !winner(b); p = p === 'X' ? 'O' : 'X') b[choose(b, p)] = p;
    tally[winner(b)!.mark ?? 'draw']++;
  };

  const pickers = (['X', 'O'] as const).map((side) => {
    const row = document.createElement('div');
    row.className = 'lw-seg';
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', `${side} is played by`);
    row.append(Object.assign(document.createElement('span'), { className: 'lw-ttt-side', textContent: side }));
    for (const p of Object.keys(NAMES) as Player[]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = NAMES[p];
      b.addEventListener('click', () => { players[side] = p; tally = { X: 0, draw: 0, O: 0 }; draw(); });
      row.append(b);
    }
    return { side, row };
  });
  const bar = document.createElement('div');
  bar.className = 'lw-ttt-bar';
  const parts = (['X', 'draw', 'O'] as const).map((k) => {
    const span = document.createElement('span');
    span.className = `lw-ttt-part lw-ttt-part-${k}`;
    bar.append(span);
    return { k, span };
  });
  const summary = document.createElement('p');
  summary.className = 'lw-status';

  const draw = () => {
    for (const { side, row } of pickers) {
      row.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === NAMES[players[side]])));
    }
    const n = tally.X + tally.draw + tally.O;
    for (const { k, span } of parts) span.style.flexGrow = String(n ? tally[k] : 1 / 3);
    summary.textContent = n
      ? `${n.toLocaleString('en-IN')} games: X ${tally.X}, draws ${tally.draw}, O ${tally.O}.`
      : `${NAMES[players.X]} as X against ${NAMES[players.O]} as O. Play some games.`;
  };

  host.append(...pickers.map((p) => p.row), bar, summary, controls([
    ['Play 1,000 games', () => { for (let g = 0; g < 1000; g++) game(); draw(); }],
    ['Reset', () => { tally = { X: 0, draw: 0, O: 0 }; draw(); }],
  ]));
  draw();
}
