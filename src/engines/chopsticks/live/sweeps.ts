// Live figure "sweeps": the solution table of every position, filled sweep by sweep as the
// retrograde analysis fills it. The values come from the game's own solution (outcome); a win or
// a loss in n moves is exactly what the analysis's nth sweep labels, so the figure shows each
// position once its sweep has run. The lines of @alg:solve that a sweep runs light up. Picking a
// square shows that position's moves and what the table says of each after the current sweep,
// which is the reason the position is labelled when it is (or is not labelled yet).

import { apply, isDead, legalMoves, outcome, type Hands, type Move, type Outcome } from '../../../games/chopsticks/game';
import { lightLines } from '../../live';
import { controls } from '../../four-in-a-row/live/board';

/** Every hand pair with a live hand, smaller hand first, as the table's rows and columns. */
const HANDS: Hands[] = [];
for (let a = 0; a <= 4; a++) for (let b = a; b <= 4; b++) if (a || b) HANDS.push([a, b]);
/** A pair of hands as the table names it, smaller hand first. */
const label = (h: Hands) => [...h].sort((a, b) => a - b).join('·');
const say = (me: Hands, op: Hands, m: Move) => (m.kind === 'split' ? `split to ${m.into.join('·')}` : `${me[m.from]} onto ${op[m.to]}`);
const value = (o: Outcome) => (o.result === 'D' ? 'a draw' : `${o.result === 'W' ? 'a win' : 'a loss'} in ${o.plies}`);

export function mount(host: HTMLElement, props: { me?: Hands; op?: Hands }) {
  const values = HANDS.map((me) => HANDS.map((op) => outcome(me, op)));
  const last = Math.max(...values.flat().map((o) => o.plies));
  let sweep = 0;
  let timer = 0;
  const find = (h: Hands) => HANDS.findIndex((x) => x[0] === Math.min(...h) && x[1] === Math.max(...h));
  let picked = [find(props.me ?? [1, 1]), find(props.op ?? [1, 4])];

  const grid = document.createElement('div');
  grid.className = 'lw-cs-grid';
  grid.style.gridTemplateColumns = `auto repeat(${HANDS.length}, 1fr)`;
  grid.append(document.createElement('span'));
  for (const h of HANDS) grid.append(Object.assign(document.createElement('span'), { className: 'lw-cs-head', textContent: label(h) }));
  const cells = HANDS.map((me, i) => {
    grid.append(Object.assign(document.createElement('span'), { className: 'lw-cs-head lw-cs-row', textContent: label(me) }));
    return HANDS.map((op, j) => {
      const cell = document.createElement('span');
      cell.className = 'lw-cs-cell';
      cell.title = `You ${label(me)}, them ${label(op)}`;
      cell.addEventListener('click', () => { picked = [i, j]; draw(); });
      grid.append(cell);
      return cell;
    });
  });
  const status = document.createElement('p');
  status.className = 'lw-status';
  const note = document.createElement('p');
  note.className = 'lw-note';
  note.textContent = 'Rows: the hands of the player to move. Columns: the opponent’s. Green wins, red loses, grey is a draw. Tap a square to see why.';
  const why = document.createElement('div');
  why.className = 'lw-cs-why';

  /** The selected position's moves, each with what the table holds for it after the current sweep. */
  const explain = () => {
    const [i, j] = picked;
    const me = HANDS[i];
    const op = HANDS[j];
    const o = values[i][j];
    const shown = o.result !== 'D' && o.plies <= sweep;
    const head = document.createElement('p');
    head.className = 'lw-cs-why-head';
    head.textContent = `You ${label(me)}, them ${label(op)}: `
      + (shown ? `${value(o)}, labelled on sweep ${o.plies}.`
        : sweep > last ? 'never labelled, so a draw: no move reaches a loss for them, and some move avoids their wins.'
        : 'not labelled yet.');
    const seen = new Set<string>();
    const items = legalMoves(me, op).filter((m) => !seen.has(say(me, op, m)) && Boolean(seen.add(say(me, op, m)))).map((m) => {
      const [mine, theirs] = apply(me, op, m);
      const li = document.createElement('li');
      if (isDead(theirs)) {
        li.className = 'lw-loss-for-them';
        li.textContent = `${say(me, op, m)}: knocks out their last hand`;
        return li;
      }
      const c = outcome(theirs, mine);
      const known = c.result !== 'D' && c.plies <= Math.min(sweep, last);
      li.className = known ? (c.result === 'L' ? 'lw-loss-for-them' : 'lw-win-for-them') : '';
      li.textContent = `${say(me, op, m)} → them ${label(theirs)}, you ${label(mine)}: `
        + (known ? `${c.result === 'L' ? 'they lose' : 'they win'} in ${c.plies}` : sweep > last ? 'a draw' : 'not labelled');
      return li;
    });
    const list = document.createElement('ul');
    list.append(...items);
    why.replaceChildren(head, list);
  };

  const draw = () => {
    const done = sweep > last;
    let wins = 0;
    let losses = 0;
    values.forEach((row, i) => row.forEach((o, j) => {
      const shown = o.result !== 'D' && o.plies <= sweep;
      if (shown && o.result === 'W') wins++;
      if (shown && o.result === 'L') losses++;
      cells[i][j].dataset.v = shown ? o.result : done && o.result === 'D' ? 'D' : '';
      cells[i][j].classList.toggle('lw-cs-picked', i === picked[0] && j === picked[1]);
    }));
    status.textContent = sweep === 0 ? 'Nothing labelled yet.'
      : done ? `Sweep ${sweep} labels nothing new: ${wins} wins, ${losses} losses, and ${HANDS.length ** 2 - wins - losses} draws.`
      : `After sweep ${sweep}: ${wins} wins and ${losses} losses labelled.`;
    lightLines('alg:solve', sweep === 0 ? [] : done ? [7] : [2, 3, 4, 5, 6]);
    explain();
  };
  const step = () => { if (sweep <= last) { sweep++; draw(); } };
  const stop = () => { clearInterval(timer); timer = 0; };

  host.append(status, grid, note, why, controls([
    ['Next sweep', () => { stop(); step(); }],
    ['Run all', () => { stop(); timer = window.setInterval(() => { step(); if (sweep > last) stop(); }, 260); }],
    ['Reset', () => { stop(); sweep = 0; draw(); }],
  ]));
  draw();
}
