// Live figure "explorer": both players' hands, and every move the player to move has, each with
// its value from the game's solution (moveValue): a win or a loss in so many moves, or a draw.
// The reader plays both sides by picking moves. Positions are counted as the Chopsticks page
// counts them (with whose turn it is, hands in either order), and a position that comes up a
// third time ends the game in a draw, as it does there.

import { apply, isDead, key, legalMoves, moveValue, rank, type Hands, type Move } from '../../../games/chopsticks/game';
import { controls } from '../../four-in-a-row/live/board';

const NAMES = ['Red', 'Blue'];

export function mount(host: HTMLElement, props: { me?: Hands; op?: Hands }) {
  const start: [Hands, Hands] = [props.me ?? [1, 1], props.op ?? [1, 1]];
  let hands: [Hands, Hands] = [[...start[0]], [...start[1]]];
  let mover = 0;
  /** How often each position has come up, keyed as the page keys it: whose turn, then the mover's view. */
  let counts = new Map<string, number>();
  const id = () => `${mover}:${key(hands[mover], hands[1 - mover])}`;
  const restart = (from: [Hands, Hands]) => {
    hands = [[...from[0]], [...from[1]]];
    mover = 0;
    history.length = 0;
    counts = new Map([[id(), 1]]);
    draw();
  };
  const history: { hands: [Hands, Hands]; mover: number; counts: Map<string, number> }[] = [];

  const table = document.createElement('div');
  table.className = 'lw-cs-table';
  const rows = [1, 0].map((p) => {
    const row = document.createElement('div');
    row.className = `lw-cs-player lw-cs-p${p}`;
    table.append(row);
    return { p, row };
  });
  const status = document.createElement('p');
  status.className = 'lw-status';
  const list = document.createElement('div');
  list.className = 'lw-cs-moves';

  const say = (me: Hands, op: Hands, m: Move) =>
    m.kind === 'split' ? `split to ${m.into.join('·')}` : `${me[m.from]} onto ${op[m.to]}`;
  const play = (m: Move) => {
    history.push({ hands: [[...hands[0]], [...hands[1]]], mover, counts: new Map(counts) });
    const [mine, theirs] = apply(hands[mover], hands[1 - mover], m);
    hands = mover === 0 ? [mine, theirs] : [theirs, mine];
    mover = 1 - mover;
    if (!isDead(theirs)) counts.set(id(), (counts.get(id()) ?? 0) + 1);
    draw();
  };
  const draw = () => {
    for (const { p, row } of rows) {
      row.replaceChildren(...hands[p].map((n) => {
        const h = document.createElement('span');
        h.className = `lw-cs-hand${n === 0 ? ' lw-cs-out' : ''}`;
        h.innerHTML = `<span class="lw-cs-fingers">${'<i></i>'.repeat(n)}${'<i class="lw-cs-down"></i>'.repeat(4 - n)}</span><b>${n}</b>`;
        return h;
      }));
      row.dataset.turn = String(p === mover);
    }
    const loser = hands.findIndex(isDead);
    list.replaceChildren();
    if (loser >= 0) {
      status.textContent = `${NAMES[1 - loser]} wins: both of ${NAMES[loser].toLowerCase()}’s hands are out.`;
      return;
    }
    const count = counts.get(id()) ?? 1;
    if (count >= 3) {
      status.textContent = 'A draw: this position has come up for the third time.';
      return;
    }
    status.textContent = `${NAMES[mover]} to move${count === 2 ? ' (this position has come up twice; once more is a draw)' : ''}. Each move, with best play from here:`;
    const [me, op] = [hands[mover], hands[1 - mover]];
    const seen = new Set<string>();
    const moves = legalMoves(me, op)
      .map((m) => ({ m, words: say(me, op, m), v: moveValue(me, op, m) }))
      .filter(({ words }) => !seen.has(words) && seen.add(words))
      .sort((a, b) => rank(b.v) - rank(a.v));
    for (const { m, words, v } of moves) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `lw-cs-move ${v.result === 'W' ? 'lw-win' : v.result === 'L' ? 'lw-loss' : 'lw-draw'}`;
      b.innerHTML = `<span>${words}</span><small>${v.result === 'D' ? 'draw' : `${v.result === 'W' ? 'wins' : 'loses'} in ${v.plies}`}</small>`;
      b.addEventListener('click', () => play(m));
      list.append(b);
    }
  };

  host.append(table, status, list, controls([
    ['Undo', () => { const last = history.pop(); if (last) { ({ hands, mover, counts } = last); draw(); } }],
    ['This position', () => restart(start)],
    ['From the start', () => restart([[1, 1], [1, 1]])],
  ]));
  restart(start);
}
