// Live figure "tdreturn": the training targets of self-play TD(λ) (tools/train.ts) for one player
// of the companion's example game (figures/example.json): the network's value at every turn, the
// λ-returns built from those values backwards from the real result, and the result itself. The
// reader picks the player and slides λ between 0 (each target is the next value) and 1 (each
// target is the final placing) and watches the targets move between the two.

import example from '../figures/example.json';
import { COLOURS, NAMES, svgEl } from './chalk';

const W = 600;
const H = 220;

/** The λ-return of every turn for player `p`: the last is the real result, each earlier one `(1 − λ) v[t+1] + λ G[t+1]`. */
export function lambdaReturns(series: number[][], final: number[], p: number, lambda: number): number[] {
  const g = new Array<number>(series.length);
  g[series.length - 1] = final[p];
  for (let t = series.length - 2; t >= 0; t--) g[t] = (1 - lambda) * series[t + 1][p] + lambda * g[t + 1];
  return g;
}

export function mount(host: HTMLElement, props: { lambda?: number; player?: number }) {
  const { series, final } = example.game;
  const n = series.length;
  let lambda = props.lambda ?? 0.7;
  let p = props.player ?? 0;
  const x = (t: number) => 30 + (t / (n - 1)) * (W - 60);
  const y = (v: number) => 10 + (1 - v) * (H - 30);

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'lw-cb-chart', role: 'img', 'aria-label': 'Values and training targets over the example game' });
  for (const v of [0, 1 / 3, 2 / 3, 1]) {
    svg.append(svgEl('line', { x1: 30, x2: W - 30, y1: y(v), y2: y(v), class: 'lw-cb-grid-line' }));
    const t = svgEl('text', { x: W - 26, y: y(v) + 4, class: 'lw-cb-axis' });
    t.textContent = ['last', '3rd', '2nd', '1st'][Math.round(v * 3)];
    svg.append(t);
  }
  const mark = svgEl('line', { x1: x(example.turnNumber - 1), x2: x(example.turnNumber - 1), y1: 10, y2: H - 20, class: 'lw-cb-mark' });
  const values = svgEl('polyline', { class: 'lw-cb-values' });
  const targets = svgEl('polyline', { class: 'lw-cb-targets' });
  const result = svgEl('circle', { r: 7, class: 'lw-cb-result' });
  svg.append(mark, values, targets, result);

  const who = document.createElement('div');
  who.className = 'lw-seg';
  who.setAttribute('role', 'group');
  who.setAttribute('aria-label', 'Player');
  const people = NAMES.map((name, k) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = name;
    b.style.setProperty('--c', COLOURS[k]);
    b.addEventListener('click', () => { p = k; draw(); });
    who.append(b);
    return b;
  });
  const slider = document.createElement('label');
  slider.className = 'lw-cb-slider';
  const input = Object.assign(document.createElement('input'), { type: 'range', min: '0', max: '1', step: '0.05', value: String(lambda) });
  const shown = document.createElement('b');
  slider.append('λ', input, shown);
  input.addEventListener('input', () => { lambda = Number(input.value); draw(); });
  const note = document.createElement('p');
  note.className = 'lw-note';

  const draw = () => {
    people.forEach((b, k) => b.setAttribute('aria-pressed', String(k === p)));
    shown.textContent = lambda.toFixed(2);
    const g = lambdaReturns(series, final, p, lambda);
    values.setAttribute('points', series.map((s, t) => `${x(t).toFixed(1)},${y(s[p]).toFixed(1)}`).join(' '));
    values.style.stroke = COLOURS[p];
    targets.setAttribute('points', g.map((v, t) => `${x(t).toFixed(1)},${y(v).toFixed(1)}`).join(' '));
    result.setAttribute('cx', String(x(n - 1)));
    result.setAttribute('cy', String(y(final[p])));
    const t = example.turnNumber - 1;
    const place = ['last', 'third', 'second', 'first'][Math.round(final[p] * 3)];
    note.textContent = `${NAMES[p]} finished ${place}. At the example turn (dashed) the network said ${series[t][p].toFixed(3)} and the target is ${g[t].toFixed(3)}; the real result, ${n - 1 - t} turns later, weighs λ^${n - 1 - t} ${lambda ** (n - 1 - t) < 1e-4 ? '≈ 0' : `= ${(lambda ** (n - 1 - t)).toFixed(4)}`} in it.`;
  };

  const legend = document.createElement('p');
  legend.className = 'lw-note';
  legend.innerHTML = '<span class="lw-cb-key lw-cb-key-v"></span> the network’s value &nbsp; <span class="lw-cb-key lw-cb-key-g"></span> target &nbsp; <span class="lw-cb-key lw-cb-key-r"></span> real result';
  host.append(who, slider, svg, legend, note);
  draw();
}
