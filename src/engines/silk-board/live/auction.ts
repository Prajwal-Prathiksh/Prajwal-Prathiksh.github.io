// Live figure "auction": the example game's first auction (figures/example.json), judged on the
// page by the shipped network through decide.ts's own `winAt` and `loseValue`. For the bidder the
// reader picks, at their first turn to bid, the chart shows their chance of winning the game if
// they win the lot at each price and if they drop out, and steps through the bisection that finds
// their reservation price, one judgement at a time.

import example from '../figures/example.json';
import { loseValue, winAt } from '../../../games/silk-board/decide';
import { fromPlain } from '../../../games/silk-board/rules';
import { controls } from '../../four-in-a-row/live/board';
import { COLOURS, NAMES, hardOptions, loadModel } from './engine';
import { htmlEl, money, pct, polyline, segmented, svgEl } from './draw';

const W = 640, H = 300, L = 46, R = 16, T = 14, B = 34;

export function mount(host: HTMLElement) {
  const au = { ...example.auction, bidders: [...example.auction.bidders].sort((a, b) => a.p - b.p) };
  const price = au.price;
  const x1 = 3 * price;
  const X = (x: number) => L + (x / x1) * (W - L - R);
  const Y = (y: number) => T + (1 - y / 0.5) * (H - T - B);
  let pick = au.bidders.findIndex((b) => b.p === au.winner);

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'lw-sb-chart', role: 'img', 'aria-label': 'Values at every price' });
  for (const v of [0, 0.25, 0.5]) {
    svg.append(svgEl('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: 'lw-sb-grid' }));
    const t = svgEl('text', { x: L - 6, y: Y(v) + 5, class: 'lw-sb-axis', 'text-anchor': 'end' });
    t.textContent = `${v * 100}%`;
    svg.append(t);
  }
  for (let m = 0; m <= 3; m++) {
    const t = svgEl('text', { x: X(m * price), y: H - 10, class: 'lw-sb-axis', 'text-anchor': 'middle' });
    t.textContent = money(m * price);
    svg.append(t);
  }
  // Every bidder's curve from the worked example, faint; the chosen one is recomputed on the page.
  const faint = au.bidders.map((b) => {
    const line = svgEl('polyline', { class: 'lw-sb-faint', points: polyline(b.curve.map((c) => [c.amount, c.win]), X, Y) });
    line.style.stroke = COLOURS[b.p];
    svg.append(line);
    return line;
  });
  const win = svgEl('polyline', { class: 'lw-sb-line' });
  const lose = svgEl('line', { class: 'lw-sb-lose' });
  const probes = svgEl('g');
  const mark = svgEl('circle', { r: 7, class: 'lw-sb-dot' });
  svg.append(win, lose, probes, mark);

  const who = segmented('bidder', au.bidders.map((b) => NAMES[b.p]), (k) => { pick = k; void draw(); }, au.bidders.map((b) => COLOURS[b.p]));
  const note = htmlEl('p', 'lw-note');
  const log = htmlEl('p', 'lw-status');
  let steps: { lo: number; hi: number; mid: number; ok: boolean }[] = [];
  let shownSteps = 0;
  let current: { lose: number; lowest: number; reservation: number } | null = null;

  const showSteps = () => {
    probes.replaceChildren();
    if (!current) return;
    const b = au.bidders[pick];
    steps.slice(0, shownSteps).forEach((s, k) => {
      const c = svgEl('circle', { cx: X(s.mid), cy: Y(current!.lose), r: k === shownSteps - 1 ? 6 : 4, class: s.ok ? 'lw-sb-ok' : 'lw-sb-no' });
      probes.append(c);
    });
    if (shownSteps === 0) log.textContent = `Bisection between ${money(current.lowest)}, the lowest bid, and ${money(b.state.cash[b.p] as number)}, ${NAMES[b.p]}'s cash.`;
    else {
      const s = steps[shownSteps - 1];
      log.textContent = `Try ${shownSteps} is ${money(s.mid)}, which is ${s.ok ? 'worth winning' : 'too dear'}, so the price lies between ${money(s.ok ? s.mid : s.lo)} and ${money(s.ok ? s.hi : s.mid)}.`
        + (shownSteps === steps.length ? ` The reservation price is ${money(current.reservation)}.` : '');
    }
    mark.style.display = shownSteps === steps.length && current.reservation > 0 ? '' : 'none';
  };

  const draw = async () => {
    who.press(pick);
    const b = au.bidders[pick];
    faint.forEach((f, k) => f.classList.toggle('lw-sb-hide', k === pick));
    win.style.stroke = COLOURS[b.p];
    lose.style.stroke = COLOURS[b.p];
    note.textContent = 'Loading the network…';
    const model = await loadModel();
    const s = fromPlain(b.state as Record<string, unknown>);
    const o = hardOptions(model, 4, b.now);
    const p = b.p;
    const lv = loseValue(s, p, o);
    const lowest = Math.max(s.auctionMin, s.auctionBid + 1), top = s.cash[p];
    const points: [number, number][] = [];
    for (let j = 0; j <= 40; j++) {
      const amount = Math.round(lowest + (Math.min(top, x1) - lowest) * j / 40);
      points.push([amount, winAt(s, p, amount, o)]);
    }
    win.setAttribute('points', polyline(points, X, Y));
    lose.setAttribute('x1', String(X(0)));
    lose.setAttribute('x2', String(X(x1)));
    lose.setAttribute('y1', String(Y(lv)));
    lose.setAttribute('y2', String(Y(lv)));
    // The bisection exactly as `bid` in decide.ts runs it.
    steps = [];
    let reservation = -1;
    if (winAt(s, p, lowest, o) >= lv) {
      let lo = lowest, hi = top;
      if (winAt(s, p, hi, o) < lv) {
        while (hi - lo > 2) {
          const mid = (lo + hi) >> 1;
          const ok = winAt(s, p, mid, o) >= lv;
          steps.push({ lo, hi, mid, ok });
          if (ok) lo = mid; else hi = mid;
        }
      } else lo = hi;
      reservation = lo;
    }
    current = { lose: lv, lowest, reservation };
    mark.setAttribute('cx', String(X(Math.max(0, reservation))));
    mark.setAttribute('cy', String(Y(lv)));
    mark.style.fill = COLOURS[p];
    shownSteps = 0;
    note.textContent = `If ${NAMES[p]} drops out, its chance is ${pct(lv)} (the flat line). The falling line is its chance if it wins the line at each price. ${reservation > 0 ? `The two cross at ${money(reservation)}.` : 'Winning is never worth it.'}`;
    showSteps();
  };

  host.append(who.row, svg, note, log, controls([
    ['Next try', () => { if (shownSteps < steps.length) { shownSteps++; showSteps(); } }],
    ['All tries', () => { shownSteps = steps.length; showSteps(); }],
  ]));
  void draw();
}
