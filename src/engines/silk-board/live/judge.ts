// Live figure "silkjudge": the example position (figures/example.json) as a board the reader can
// change. Clicking a property hands it to the next owner in turn (the bank, red, blue, green,
// yellow; its flats and mortgage go with the change), and a row of buttons sets how many rounds
// a game would have left. Both judges run on the page: Medium's evaluator (evaluate.ts) and the
// shipped network (net.ts), with the chances the game shows (outlook.ts's temperature), and the
// change in each from the position as it was.

import example from '../figures/example.json';
import { SPACES, PRICE } from '../../../games/silk-board/board';
import { MEDIUM, evaluate } from '../../../games/silk-board/evaluate';
import { chances } from '../../../games/silk-board/net';
import { TEMPERATURE, sharpen } from '../../../games/silk-board/outlook';
import { cloneState, fromPlain, netWorth, type State } from '../../../games/silk-board/rules';
import { controls } from '../../four-in-a-row/live/board';
import { COLOURS, NAMES, loadModel } from './engine';
import { CELL, htmlEl, money, pct, pts, ring, segmented, svgEl, token } from './draw';

/** Rounds left the reader can choose; Infinity is a game played to the last player standing. */
const ENDINGS = [Infinity, 20, 10, 5, 2, 1];

export function mount(host: HTMLElement) {
  const original = fromPlain(example.example.state as Record<string, unknown>);
  let s: State = cloneState(original);
  let ending = 0;

  const board = ring('The example position; click a property to change its owner', (i) => {
    if (!PRICE[i]) return;
    // The next owner in turn: the bank (-1), then each player.
    s.owner[i] = s.owner[i] >= 3 ? -1 : s.owner[i] + 1;
    s.flats[i] = 0;
    s.mortgaged[i] = 0;
    void draw();
  });
  const centre = svgEl('g');
  board.centre.append(centre);
  const ends = segmented('rounds left', ENDINGS.map((e) => (Number.isFinite(e) ? String(e) : 'no end')), (k) => { ending = k; void draw(); });

  const table = htmlEl('div', 'lw-sb-judges');
  const note = htmlEl('p', 'lw-note', 'Click a property on the board to hand it to the next owner: the bank, red, blue, green, yellow.');
  const panel = htmlEl('div', 'lw-sb-side');
  panel.append(ends.row, table, note);
  const wrap = htmlEl('div', 'lw-sb-judge');
  wrap.append(board.svg, panel);

  let model: Awaited<ReturnType<typeof loadModel>> | null = null;

  /** Each judge's chances for `state` with `left` rounds left: Medium's, the network's and the game's. */
  const judge = (state: State, left: number) => {
    const c = cloneState(state);
    if (Number.isFinite(left)) c.rules = { ...c.rules, end: { kind: 'rounds', rounds: 1000 } };
    const medium = Array.from(evaluate(c, { roundsLeft: left }, MEDIUM, new Float64Array(4)));
    const raw = model ? chances(model, c, left, new Float64Array(4)) : null;
    return { medium, network: raw ? Array.from(raw) : null, shown: raw ? Array.from(sharpen(Float64Array.from(raw), TEMPERATURE)) : null };
  };

  const draw = async () => {
    ends.press(ending);
    for (let i = 0; i < 40; i++) {
      const o = s.owner[i];
      board.tiles[i].style.fill = o >= 0 ? `color-mix(in srgb, ${COLOURS[o]} 30%, transparent)` : '';
      board.marks[i].replaceChildren();
      const [x, y, w, h] = board.inner[i];
      if (o >= 0) board.marks[i].append(svgEl('circle', { cx: x + w - 13, cy: y + h - 13, r: 8, fill: COLOURS[o] }));
      if (s.mortgaged[i]) {
        const m = svgEl('text', { x: x + w - 16, y: y + 22, class: 'lw-sb-mortgage' });
        m.textContent = 'M';
        board.marks[i].append(m);
      }
      for (let f = 0; f < s.flats[i] && f < 4; f++) board.marks[i].append(svgEl('rect', { x: x + w - 16 - f * 13, y: y + 8, width: 10, height: 10, class: 'lw-sb-flat' }));
      const here = [0, 1, 2, 3].filter((p) => !s.out[p] && s.pos[p] === i);
      here.forEach((p, k) => board.marks[i].append(token(p, x + 16 + k * 26, y + h - 18, NAMES[p][0].toUpperCase())));
    }
    centre.replaceChildren();
    [0, 1, 2, 3].forEach((p) => {
      const t = svgEl('text', { x: 5.5 * CELL, y: 3.6 * CELL + p * 0.65 * CELL, class: 'lw-sb-mid' });
      t.textContent = `${NAMES[p]}: cash ${money(s.cash[p])}, worth ${money(netWorth(s, p))}`;
      t.style.fill = COLOURS[p];
      centre.append(t);
    });
    if (!model) model = await loadModel();
    const left = ENDINGS[ending];
    const now = judge(s, left), was = judge(original, Infinity);
    const head = '<span></span><b>Medium</b><b>network</b><b>shown</b>';
    table.innerHTML = head + [0, 1, 2, 3].map((p) => {
      const cell = (x: number[] | null, y: number[] | null) => (x && y ? `<span>${pct(x[p])}<small>${pts(x[p] - y[p])}</small></span>` : '<span></span>');
      return `<span><i style="background:${COLOURS[p]}"></i>${NAMES[p]}</span>${cell(now.medium, was.medium)}${cell(now.network, was.network)}${cell(now.shown, was.shown)}`;
    }).join('');
    const changed = [...Array(40).keys()].filter((i) => s.owner[i] !== original.owner[i]);
    note.textContent = changed.length || Number.isFinite(left)
      ? `Changes from the example: ${changed.map((i) => `${SPACES[i].name} to ${s.owner[i] < 0 ? 'the bank' : NAMES[s.owner[i]]}`).join(', ') || 'nothing on the board'}${Number.isFinite(left) ? `; ${left} round${left === 1 ? '' : 's'} left` : ''}. The small numbers are the change in points from the example as it was.`
      : 'Click a property on the board to hand it to the next owner: the bank, red, blue, green, yellow.';
  };

  host.append(wrap, controls([['Back to the example', () => { s = cloneState(original); ending = 0; void draw(); }]]));
  void draw();
}
