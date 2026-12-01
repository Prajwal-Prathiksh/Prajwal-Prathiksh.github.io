// Live figure "planner": the worked example's position (figures/example.json), the throws in hand,
// and the value the turn planner gives every first move, computed on the page with the game's own
// planner, value network and deal side of hits, as the Hard computer plays. The reader changes the
// throws in hand and picks a first move to see what follows it: the best way to spend the rest of
// the hand, or, after a hit, the chance node with every throw's value. The board draws the move
// and the line after it, and the algorithm's lines light up as the plan runs.

import example from '../figures/example.json';
import { socialGain } from '../../../games/chowka-bhara/ai';
import { netFor, netValue } from '../../../games/chowka-bhara/net';
import { planOptions } from '../../../games/chowka-bhara/plan';
import { boardOf, throwValues, type State } from '../../../games/chowka-bhara/rules';
import type { SocialState } from '../../../games/chowka-bhara/social';
import { lightLines } from '../../live';
import { chalkBoard, moveWords } from './chalk';
import { bestLine, expandTurn, type MoveBranch, type TurnNode } from './turn-tree';

const fixed = (v: number) => v.toFixed(3);

export function mount(host: HTMLElement) {
  const state = example.state as unknown as State;
  const turnStart = example.turnStart as unknown as State;
  const social = example.social as unknown as SocialState;
  const player = example.player;
  const board = boardOf(state);
  const model = netFor(state);
  const leaf = (end: State) => netValue(model, end, social, player, example.nextPlayer);
  const bonus = (before: State, after: State, hits: { player: number; pawn: number }[]) =>
    hits.length ? socialGain(before, after, player, hits, social).gain : 0;
  const chalk = chalkBoard(state, player, 'The board in the example, squares numbered along red’s path');

  // ---- The throws in hand: two choices, the second optional ----
  const values = throwValues(board);
  let hand = [...example.bank];
  const picker = document.createElement('div');
  picker.className = 'lw-hand';
  const choice = (slot: number) => {
    const group = document.createElement('div');
    group.className = 'lw-seg';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', slot ? 'Second value' : 'First value');
    for (const v of slot ? [0, ...values] : values) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = v === 0 ? 'none' : String(v);
      b.setAttribute('aria-pressed', String((hand[slot] ?? 0) === v));
      b.addEventListener('click', () => {
        hand = slot ? (v ? [hand[0], v] : [hand[0]]) : [v, ...hand.slice(1)];
        group.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        plan();
      });
      group.append(b);
    }
    return group;
  };
  const label = document.createElement('span');
  label.textContent = 'In hand';
  picker.append(label, choice(0), choice(1));

  const list = document.createElement('ol');
  list.className = 'lw-plan';
  const detail = document.createElement('div');
  detail.className = 'lw-cb-detail';
  const status = document.createElement('p');
  status.className = 'lw-status';

  /** What follows a first move, in a few lines: the next choice, the chance node, or the end. */
  const explain = (m: MoveBranch) => {
    detail.replaceChildren();
    const head = document.createElement('p');
    head.className = 'lw-cb-head';
    const node: TurnNode = m.node;
    const line = bestLine(node);
    chalk.showMoves([m.move, ...line.map((l) => l.move)]);
    if (node.kind === 'chance') {
      lightLines('alg:plan', [7]);
      head.textContent = `Hits: a throw is owed. Its value is the average over the throws${m.bonus ? `, plus ${m.bonus.toFixed(4)} for the deal side of the hit` : ''}:`;
      const table = document.createElement('div');
      table.className = 'lw-cb-chance';
      for (const b of node.branches) {
        const rest = bestLine(b.node);
        const row = document.createElement('div');
        row.innerHTML = `<b>${b.throw}</b><span>${(b.chance * 16).toFixed(0)}/16</span><span class="lw-cb-then">${rest.length ? rest.map((r) => moveWords(r.move)).join('; ') : 'judged as it stands'}</span><span>${fixed(b.node.value)}</span>`;
        row.addEventListener('pointerenter', () => chalk.showMoves([m.move, ...rest.map((r) => r.move)]));
        table.append(row);
      }
      const sum = document.createElement('p');
      sum.className = 'lw-cb-sum';
      sum.textContent = `Average ${fixed(node.value)}${m.bonus ? ` + ${m.bonus.toFixed(4)} = ${fixed(m.value)}` : ''}.`;
      detail.append(head, table, sum);
    } else if (node.kind === 'choice') {
      lightLines('alg:plan', [9, 10]);
      head.textContent = 'Then the rest of the hand, each judged at the end of the turn:';
      const rows = document.createElement('div');
      rows.className = 'lw-cb-chance lw-cb-next';
      for (const n of [...node.moves].sort((a, b) => b.value - a.value)) {
        const row = document.createElement('div');
        row.className = n.value === node.value ? 'lw-cb-best' : '';
        row.innerHTML = `<span class="lw-cb-then">${moveWords(n.move)}${n.hits ? ' (hits, then a throw)' : ''}</span><span>${fixed(n.value)}</span>`;
        row.addEventListener('pointerenter', () => chalk.showMoves([m.move, n.move, ...bestLine(n.node).map((l) => l.move)]));
        rows.append(row);
      }
      detail.append(head, rows);
    } else {
      lightLines('alg:plan', [8]);
      head.textContent = node.rollback
        ? `Nothing else can move: the turn rolls back, judged ${fixed(node.value)}.`
        : `The turn ends here, judged ${fixed(node.value)}.`;
      detail.append(head);
    }
  };

  const plan = () => {
    lightLines('alg:plan', [2, 3]);
    const started = performance.now();
    const { leaves } = planOptions(state, player, hand, 0, turnStart, leaf, bonus, 1);
    const ms = performance.now() - started;
    const tree = expandTurn(state, player, hand, 0, turnStart, leaf, bonus, 1);
    list.replaceChildren();
    detail.replaceChildren();
    chalk.showMoves([]);
    if (tree.kind !== 'choice') {
      status.textContent = 'No pawn can use these values: the turn would roll back.';
      return;
    }
    const moves = [...tree.moves].sort((a, b) => b.value - a.value);
    const lo = Math.min(...moves.map((o) => o.value)) - 0.01;
    const hi = Math.max(...moves.map((o) => o.value));
    const rows = moves.map((o, k) => {
      const li = document.createElement('li');
      li.tabIndex = 0;
      li.className = k === 0 ? 'lw-best' : '';
      li.innerHTML = `<span class="lw-plan-move">${moveWords(o.move)}${o.hits ? ' <em>hits</em>' : ''}</span>
        <span class="lw-plan-track"><span class="lw-plan-bar" style="width:${((o.value - lo) / (hi - lo)) * 100}%"></span></span>
        <span class="lw-plan-value">${fixed(o.value)}</span>`;
      const pick = () => {
        rows.forEach((r) => r.removeAttribute('aria-current'));
        li.setAttribute('aria-current', 'true');
        explain(o);
      };
      li.addEventListener('click', pick);
      li.addEventListener('focus', pick);
      li.addEventListener('pointerenter', pick);
      list.append(li);
      return li;
    });
    rows[0].setAttribute('aria-current', 'true');
    explain(moves[0]);
    status.textContent = `${moves.length} first moves; ${leaves} different ends of turn judged, in ${ms.toFixed(1)} ms. Point at a move.`;
  };

  const layout = document.createElement('div');
  layout.className = 'lw-planner';
  const side = document.createElement('div');
  side.className = 'lw-cb-side';
  side.append(picker, list, detail, status);
  layout.append(chalk.svg, side);
  host.append(layout);
  plan();
  setTimeout(() => lightLines('alg:plan', []), 1200);
}
