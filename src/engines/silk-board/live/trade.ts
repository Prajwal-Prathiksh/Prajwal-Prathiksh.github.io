// Live figure "trade": red's offer in the example position (figures/example.json), weighed on the
// page. The reader slides the cash red adds to the offer; the figure applies the trade with the
// real rules (propose, then accept) on a copy and judges the result with the shipped network,
// showing every player's chance, both sides' gains against the trade margin, and whether green
// would accept, as decide.ts's `answer` decides.

import example from '../figures/example.json';
import { roundsLeft } from '../../../games/silk-board/ai';
import { SPACES } from '../../../games/silk-board/board';
import { tryAction } from '../../../games/silk-board/decide';
import { chances } from '../../../games/silk-board/net';
import { act, cloneState, fromPlain, type State } from '../../../games/silk-board/rules';
import { COLOURS, NAMES, TRADE_MARGIN, hardOptions, loadModel } from './engine';
import { htmlEl, money, pct, polyline, pts, svgEl } from './draw';

const W = 640, H = 220, L = 44, R = 16, T = 12, B = 30;
const LO = -400, HI = 800;

export function mount(host: HTMLElement) {
  const tr = example.trade;
  const ex = fromPlain(example.example.state as Record<string, unknown>);
  const now = example.example.now;
  const partner = tr.to;
  let cash = tr.cash;

  const X = (x: number) => L + ((x - LO) / (HI - LO)) * (W - L - R);
  const Y = (y: number) => T + (1 - (y + 0.25) / 0.5) * (H - T - B);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'lw-sb-chart', role: 'img', 'aria-label': 'Both sides\' gains at each amount of cash' });
  for (const v of [-0.2, 0, 0.2]) {
    svg.append(svgEl('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: 'lw-sb-grid' }));
    const t = svgEl('text', { x: L - 6, y: Y(v) + 5, class: 'lw-sb-axis', 'text-anchor': 'end' });
    t.textContent = v === 0 ? '0' : `${v > 0 ? '+' : '−'}${Math.abs(v * 100)}`;
    svg.append(t);
  }
  for (const m of [-400, 0, 400, 800]) {
    const t = svgEl('text', { x: X(m), y: H - 8, class: 'lw-sb-axis', 'text-anchor': 'middle' });
    t.textContent = m ? money(m) : '0';
    svg.append(t);
  }
  const clip = svgEl('clipPath', { id: 'lw-sb-trade-clip' });
  clip.append(svgEl('rect', { x: L, y: T, width: W - L - R, height: H - T - B }));
  svg.append(clip);
  const inRange = tr.curve.filter((c) => c.cash >= LO - 100 && c.cash <= HI + 100);
  const lines = svgEl('g', { 'clip-path': 'url(#lw-sb-trade-clip)' });
  const mine = svgEl('polyline', { class: 'lw-sb-line', points: polyline(inRange.map((c) => [c.cash, c.me]), X, Y) });
  mine.style.stroke = COLOURS[0];
  const theirs = svgEl('polyline', { class: 'lw-sb-line', points: polyline(inRange.map((c) => [c.cash, c.them]), X, Y) });
  theirs.style.stroke = COLOURS[partner];
  lines.append(mine, theirs, svgEl('line', { x1: L, x2: W - R, y1: Y(TRADE_MARGIN), y2: Y(TRADE_MARGIN), class: 'lw-sb-margin' }));
  const cursor = svgEl('line', { y1: T, y2: H - B, class: 'lw-sb-cursor' });
  svg.append(lines, cursor);

  const label = htmlEl('label', 'lw-cb-slider');
  const input = Object.assign(document.createElement('input'), { type: 'range', min: String(LO), max: String(HI), step: '5', value: String(cash) });
  input.setAttribute('aria-label', 'Cash red adds');
  const shown = htmlEl('b');
  label.append('cash', input, shown);
  const bars = htmlEl('div', 'lw-sb-split');
  const rows = htmlEl('div', 'lw-sb-rows');
  const verdict = htmlEl('p', 'lw-status');
  const what = htmlEl('p', 'lw-note',
    `Red gives ${tr.give.spaces.map((i) => SPACES[i].name).join(' and ')} and the cash; green gives ${tr.take.spaces.map((i) => SPACES[i].name).join(' and ')}. Negative cash means green pays red.`);

  let model: Awaited<ReturnType<typeof loadModel>> | null = null;
  const base = new Float64Array(4);

  /** The position after the trade with `cash` from red to green, or null when the rules refuse it. */
  const traded = (c: number): State | null => {
    const s = cloneState(ex);
    const side = (amount: number, spaces: number[]) => ({ cash: amount, spaces, passes: 0 });
    if (!act(s, 0, { type: 'propose', to: partner, give: side(Math.max(0, c), tr.give.spaces), take: side(Math.max(0, -c), tr.take.spaces) }, now)) return null;
    return s;
  };

  const draw = () => {
    shown.textContent = money(cash);
    cursor.setAttribute('x1', String(X(cash)));
    cursor.setAttribute('x2', String(X(cash)));
    if (!model) return;
    const offered = traded(cash);
    if (!offered) { verdict.textContent = 'The rules refuse this offer: one side cannot pay.'; return; }
    const after = cloneState(offered);
    act(after, partner, { type: 'accept' }, now);
    const p = chances(model, after, roundsLeft(after, now), new Float64Array(4));
    bars.replaceChildren(...[0, 1, 2, 3].map((k) => {
      const seg = htmlEl('span', '', p[k] > 0.07 ? pct(p[k], 0) : '');
      seg.style.flexGrow = String(p[k]);
      seg.style.background = COLOURS[k];
      return seg;
    }));
    rows.replaceChildren(...[0, 1, 2, 3].map((k) => {
      const row = htmlEl('span', 'lw-sb-row');
      row.innerHTML = `<i style="background:${COLOURS[k]}"></i>${NAMES[k]} <b>${pct(p[k])}</b> <small>${pts(p[k] - base[k])} points</small>`;
      return row;
    }));
    // Green's answer, as decide.ts makes it: accepting against declining, from the offer as made.
    const o = hardOptions(model, 4, now);
    const gain = tryAction(offered, partner, { type: 'accept' }, o) - tryAction(offered, partner, { type: 'reject' }, o, 1);
    verdict.textContent = gain > TRADE_MARGIN
      ? `Green gains ${pts(gain, 2)} points, more than the margin of ${(100 * TRADE_MARGIN).toFixed(0)} point: green accepts.`
      : `Green gains ${pts(gain, 2)} points, less than the margin of ${(100 * TRADE_MARGIN).toFixed(0)} point: green declines${tr.cash === cash ? '' : ' (or counters)'}.`;
  };
  input.addEventListener('input', () => { cash = Number(input.value); draw(); });

  host.append(what, label, svg, bars, rows, verdict);
  verdict.textContent = 'Loading the network…';
  draw();
  void loadModel().then((m) => {
    model = m;
    chances(m, ex, roundsLeft(ex, now), base);
    draw();
  });
}
