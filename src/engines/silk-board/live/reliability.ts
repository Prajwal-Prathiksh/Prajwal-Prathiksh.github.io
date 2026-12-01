// Live figure "reliability": the calibration of the network's win chances, from the summary
// `npm run silk-board:calibrate` wrote (figures/calibration.json). The reader slides the
// temperature outlook.ts sharpens the chances with, from 0.50 to 1.50, and the reliability
// diagram, the log loss, the Brier score and the calibration error follow; the temperature the
// game ships with is marked, and Medium's evaluator can be shown for comparison.

import calibration from '../figures/calibration.json';
import { TEMPERATURE } from '../../../games/silk-board/outlook';
import { htmlEl, polyline, svgEl } from './draw';

const S = 300, P = 40;

export function mount(host: HTMLElement) {
  const sweep = calibration.sweep;
  let k = sweep.findIndex((x) => Math.abs(x.t - TEMPERATURE) < 1e-9);
  let medium = false;
  const X = (v: number) => P + v * S;
  const Y = (v: number) => 10 + (1 - v) * S;

  const svg = svgEl('svg', { viewBox: `0 0 ${S + P + 20} ${S + 50}`, class: 'lw-sb-rel', role: 'img', 'aria-label': 'Reliability diagram' });
  svg.append(svgEl('rect', { x: X(0), y: Y(1), width: S, height: S, class: 'lw-sb-frame' }));
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    svg.append(svgEl('line', { x1: X(v), x2: X(v), y1: Y(0), y2: Y(1), class: 'lw-sb-grid' }));
    svg.append(svgEl('line', { x1: X(0), x2: X(1), y1: Y(v), y2: Y(v), class: 'lw-sb-grid' }));
    const a = svgEl('text', { x: X(v), y: Y(0) + 18, class: 'lw-sb-axis', 'text-anchor': 'middle' });
    a.textContent = `${v * 100}%`;
    const b = svgEl('text', { x: X(0) - 5, y: Y(v) + 5, class: 'lw-sb-axis', 'text-anchor': 'end' });
    b.textContent = `${v * 100}%`;
    svg.append(a, b);
  }
  const xl = svgEl('text', { x: X(0.5), y: Y(0) + 38, class: 'lw-sb-axis', 'text-anchor': 'middle' });
  xl.textContent = 'chance said →';
  const yl = svgEl('text', { x: X(0) + 6, y: Y(1) + 18, class: 'lw-sb-axis' });
  yl.textContent = '↑ share that won';
  svg.append(xl, yl, svgEl('line', { x1: X(0), y1: Y(0), x2: X(1), y2: Y(1), class: 'lw-sb-diagonal' }));
  const med = svgEl('g', { class: 'lw-sb-medium' });
  const net = svgEl('g', { class: 'lw-sb-network' });
  svg.append(med, net);

  /** One judge's bins as a line and dots sized by how many chances fell in each bin. */
  const drawBins = (g: SVGGElement, bins: { said: number; won: number; count: number }[]) => {
    g.replaceChildren(svgEl('polyline', { points: polyline(bins.map((b) => [b.said, b.won]), X, Y) }));
    const most = Math.max(...bins.map((b) => b.count));
    for (const b of bins) g.append(svgEl('circle', { cx: X(b.said), cy: Y(b.won), r: 2.5 + 5 * Math.sqrt(b.count / most) }));
  };

  const label = htmlEl('label', 'lw-cb-slider');
  const input = Object.assign(document.createElement('input'), { type: 'range', min: '0', max: String(sweep.length - 1), step: '1', value: String(k) });
  input.setAttribute('aria-label', 'Temperature');
  const shown = htmlEl('b');
  label.append('T', input, shown);
  const stats = htmlEl('div', 'lw-sb-stats');
  const toggle = htmlEl('button', 'lw-button', 'Show Medium\'s evaluator');
  toggle.type = 'button';
  toggle.addEventListener('click', () => { medium = !medium; draw(); });
  const note = htmlEl('p', 'lw-note');

  const draw = () => {
    const x = sweep[k];
    shown.textContent = x.t.toFixed(2);
    drawBins(net, x.bins);
    if (medium) drawBins(med, calibration.reliability.med.bins); else med.replaceChildren();
    toggle.textContent = medium ? 'Hide Medium\'s evaluator' : 'Show Medium\'s evaluator';
    const best = calibration.best.t;
    stats.innerHTML = `<span>log loss <b>${x.logLoss.toFixed(4)}</b></span><span>Brier score <b>${x.brier.toFixed(4)}</b></span><span>calibration error <b>${(100 * x.ece).toFixed(2)}</b> points</span>`;
    note.textContent = `${Math.abs(x.t - 1) < 1e-9 ? 'The raw network.' : x.t < 1 ? 'Sharpened: favourites get more, outsiders less.' : 'Flattened: every chance moves towards even.'} `
      + `The game ships with ${TEMPERATURE.toFixed(2)}${Math.abs(best - TEMPERATURE) < 1e-9 ? ', the temperature with the lowest log loss' : `; the lowest log loss is at ${best.toFixed(2)}`}. `
      + `${calibration.games.toLocaleString('en-GB')} games, ${calibration.positions.toLocaleString('en-GB')} positions.`;
  };
  input.addEventListener('input', () => { k = Number(input.value); draw(); });

  host.append(label, svg, stats, toggle, note);
  draw();
}
