// Live figure "noise": how the Easy level chooses (ai.ts): the planner's value of each of the
// example's first moves (figures/example.json) plus normal noise, the highest sum played. The
// reader picks the noise (none is Hard; the game's Easy uses 0.008) and lets the computer choose a
// thousand times, watching how often each move is played.

import example from '../figures/example.json';
import { controls } from '../../four-in-a-row/live/board';

/** One draw from the standard normal distribution (Box–Muller, as ai.ts draws Easy's noise). */
const gaussian = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

export function mount(host: HTMLElement, props: { sigma?: number }) {
  const easy = props.sigma ?? 0.008;
  const levels: [string, number][] = [['Hard: 0', 0], [`Easy: ${easy}`, easy], [String(easy * 2.5), easy * 2.5], [String(easy * 5), easy * 5]];
  let sigma = easy;
  const options = example.options;
  let counts = options.map(() => 0);

  const seg = document.createElement('div');
  seg.className = 'lw-seg lw-cb-auto';
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', 'Noise');
  seg.append(Object.assign(document.createElement('span'), { textContent: 'noise' }));
  const buttons = levels.map(([label, s]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('click', () => { sigma = s; counts = counts.map(() => 0); draw(); });
    seg.append(b);
    return { b, s };
  });
  const list = document.createElement('ol');
  list.className = 'lw-plan';
  const rows = options.map((o) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="lw-plan-move">pawn ${o.pawn + 1}: ${o.value}, square ${o.from} → ${o.to}${o.hits ? ' <em>hits</em>' : ''} <small>(${o.score.toFixed(3)})</small></span>
      <span class="lw-plan-track"><span class="lw-plan-bar"></span></span><span class="lw-plan-value"></span>`;
    list.append(li);
    return li;
  });
  const status = document.createElement('p');
  status.className = 'lw-status';

  const draw = () => {
    buttons.forEach(({ b, s }) => b.setAttribute('aria-pressed', String(s === sigma)));
    const total = counts.reduce((a, b) => a + b, 0);
    rows.forEach((li, i) => {
      const share = total ? counts[i] / total : 0;
      li.querySelector<HTMLElement>('.lw-plan-bar')!.style.width = `${share * 100}%`;
      li.querySelector('.lw-plan-value')!.textContent = total ? `${(share * 100).toFixed(1)}%` : '';
    });
    status.textContent = total
      ? `${total.toLocaleString('en-IN')} choices with noise ${sigma}. In brackets, each move's value.`
      : 'Let the computer choose; in brackets, each move\'s value from the planner.';
  };
  const choose = (n: number) => {
    for (let k = 0; k < n; k++) {
      let best = 0;
      let top = -Infinity;
      options.forEach((o, i) => { const v = o.score + sigma * gaussian(); if (v > top) { top = v; best = i; } });
      counts[best]++;
    }
    draw();
  };
  host.append(seg, list, status, controls([
    ['Choose 1,000 times', () => choose(1000)],
    ['Reset', () => { counts = counts.map(() => 0); draw(); }],
  ]));
  draw();
}
