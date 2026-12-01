// Live figure "judge": the value network at work on the worked example (figures/example.json).
// The reader picks the start of the turn or a first move (and, where the turn meets a chance
// node, the throw that comes); the planner finishes the turn as Hard would, and the figure shows
// what the network reads at that end of the turn (the pawn inputs as four small boards, one per
// player, from red's side), which hidden units fire, and the output. Inputs that differ from
// the start of the turn are marked, so the reader sees which facts a move changes and how the
// judgement follows.

import example from '../figures/example.json';
import { socialGain } from '../../../games/chowka-bhara/ai';
import { netFor, netValue } from '../../../games/chowka-bhara/net';
import { boardOf, throwValues, type Move, type State } from '../../../games/chowka-bhara/rules';
import type { SocialState } from '../../../games/chowka-bhara/social';
import { chalkBoard, COLOURS, moveWords, NAMES } from './chalk';
import { describeInput, networkView, type NetworkView } from './network';
import { expandTurn, type TurnNode } from './turn-tree';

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
  const tree = expandTurn(state, player, example.bank, 0, turnStart, leaf, bonus, 1);
  const firsts = tree.kind === 'choice' ? [...tree.moves].sort((a, b) => b.value - a.value) : [];
  const start = networkView(model, state, social, player, player);
  const chalk = chalkBoard(state, player, 'The end of the turn the network judges');

  let pick = -1;
  let thrown = 2;

  /** The end of the turn after first move `k`: the planner's best line, the chosen throw at a chance node. */
  const finish = (k: number) => {
    const moves: Move[] = [firsts[k].move];
    let node: TurnNode = firsts[k].node;
    let chance = false;
    while (node.kind !== 'end') {
      if (node.kind === 'chance') {
        chance = true;
        node = node.branches.find((b) => b.throw === thrown)!.node;
      } else {
        const best = node.moves.reduce((a, b) => (b.value > a.value ? b : a));
        moves.push(best.move);
        node = best.node;
      }
    }
    return { moves, end: node.state, chance };
  };

  // ---- Controls ----
  const choose = document.createElement('div');
  choose.className = 'lw-seg lw-cb-wrap';
  choose.setAttribute('role', 'group');
  choose.setAttribute('aria-label', 'First move');
  const options = [{ text: 'start of turn', k: -1 }, ...firsts.map((f, k) => ({ text: `${moveWords(f.move)}${f.hits ? ', hits' : ''}`, k }))];
  const optionButtons = options.map(({ text, k }) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.addEventListener('click', () => { pick = k; draw(); });
    choose.append(b);
    return { b, k };
  });
  const throwRow = document.createElement('div');
  throwRow.className = 'lw-seg';
  throwRow.setAttribute('role', 'group');
  throwRow.setAttribute('aria-label', 'The throw the hit earns');
  throwRow.append(Object.assign(document.createElement('span'), { textContent: 'next throw' }));
  const throwButtons = throwValues(board).map((v) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = String(v);
    b.addEventListener('click', () => { thrown = v; draw(); });
    throwRow.append(b);
    return { b, v };
  });

  // ---- The network's view ----
  const view = document.createElement('div');
  view.className = 'lw-cb-view';
  const minis = Array.from({ length: 4 }, () => {
    const box = document.createElement('div');
    box.className = 'lw-mini';
    const grid = document.createElement('div');
    grid.className = 'lw-mini-grid lw-cb-grid';
    grid.style.gridTemplateColumns = `repeat(${board.size}, 1fr)`;
    const cells = Array.from({ length: board.size * board.size }, () => grid.appendChild(document.createElement('i')));
    const cap = document.createElement('span');
    cap.className = 'lw-mini-cap';
    box.append(grid, cap);
    view.append(box);
    return { cells, cap };
  });
  const hidden = document.createElement('div');
  hidden.className = 'lw-mini';
  const hiddenGrid = document.createElement('div');
  hiddenGrid.className = 'lw-mini-grid lw-cb-hidden';
  const units = Array.from({ length: model.hidden }, () => hiddenGrid.appendChild(document.createElement('i')));
  const hiddenCap = document.createElement('span');
  hiddenCap.className = 'lw-mini-cap';
  hidden.append(hiddenGrid, hiddenCap);
  const output = document.createElement('div');
  output.className = 'lw-cb-output';
  view.append(hidden, output);
  const changes = document.createElement('p');
  changes.className = 'lw-note';

  const show = (v: NetworkView) => {
    const was = new Set(start.active);
    const now = new Set(v.active);
    v.players.forEach((p, slot) => {
      const m = minis[slot];
      const old = start.players[slot];
      m.cells.forEach((cell, key) => {
        const r = Math.floor(key / board.size);
        const c = key % board.size;
        const here = p.squares.find((q) => q.r === r && q.c === c);
        const before = old.squares.find((q) => q.r === r && q.c === c);
        cell.className = here ? (here.many ? 'on many' : 'on') : before ? 'gone' : '';
        if (here && (!before || before.many !== here.many)) cell.className += ' new';
        cell.style.setProperty('--c', COLOURS[p.player]);
      });
      m.cap.textContent = `${['you', 'next', 'then', 'last'][slot]}: ${NAMES[p.player]}`;
    });
    const top = Math.max(...v.hidden, 1e-6);
    units.forEach((u, j) => {
      u.style.opacity = v.hidden[j] > 0 ? String(0.25 + 0.75 * v.hidden[j] / top) : '1';
      u.className = v.hidden[j] > 0 ? 'on' : '';
    });
    hiddenCap.textContent = `${v.hidden.filter((h) => h > 0).length} of ${model.hidden} hidden units on`;
    output.innerHTML = `<b>${v.value.toFixed(3)}</b><span>expected placing</span><small>${v.on} of ${v.inputs} inputs on</small>`;
    const turnedOn = v.active.filter((i) => !was.has(i));
    const turnedOff = start.active.filter((i) => !now.has(i));
    const say = (i: number) => {
      const d = describeInput(i, board.size);
      return d.slot === null ? d.text : `${NAMES[(player + d.slot) % 4]}: ${d.text}`;
    };
    changes.textContent = pick < 0
      ? 'The start of the turn. Choose a move to see which inputs it changes.'
      : `${turnedOn.length} inputs switched on, ${turnedOff.length} off${turnedOn.length + turnedOff.length ? `: ${[...turnedOn.map((i) => `+ ${say(i)}`), ...turnedOff.map((i) => `− ${say(i)}`)].slice(0, 6).join('; ')}${turnedOn.length + turnedOff.length > 6 ? '; …' : ''}` : ''}. Outlined squares are new pawn inputs, faded ones lost; numbers such as progress change too.`;
  };

  const draw = () => {
    optionButtons.forEach(({ b, k }) => b.setAttribute('aria-pressed', String(k === pick)));
    throwButtons.forEach(({ b, v }) => b.setAttribute('aria-pressed', String(v === thrown)));
    if (pick < 0) {
      throwRow.hidden = true;
      chalk.setState(state);
      chalk.showMoves([]);
      show(start);
      return;
    }
    const { moves, end, chance } = finish(pick);
    throwRow.hidden = !chance;
    chalk.setState(end);
    chalk.showMoves(moves);
    show(networkView(model, end, social, player, example.nextPlayer));
  };

  const top = document.createElement('div');
  top.className = 'lw-cb-judge';
  const right = document.createElement('div');
  right.className = 'lw-cb-side';
  right.append(view, changes);
  top.append(chalk.svg, right);
  host.append(choose, throwRow, top);
  draw();
}
