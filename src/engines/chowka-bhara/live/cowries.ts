// Live figure "cowries": the reader throws four cowrie shells, one throw or a hundred at a time,
// and watches the share of each throw settle towards its chance. The shells are the game's own
// drawings (<CowrieSprite />, included by the page): mouth up counts, all four down is 8.

/** Each throw value and its chance, lowest first, as rules.ts's throwOdds gives them. */
type Odds = [number, number][];

const NS = 'http://www.w3.org/2000/svg';
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

export function mount(host: HTMLElement, props: { odds?: Odds }) {
  const odds: Odds = props.odds ?? [[1, 0.25], [2, 0.375], [3, 0.25], [4, 0.0625], [8, 0.0625]];
  const counts = new Map(odds.map(([v]) => [v, 0]));
  let total = 0;

  const tray = document.createElement('div');
  tray.className = 'lw-tray';
  const shells = Array.from({ length: 4 }, () => {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 32');
    svg.classList.add('lw-shell');
    const use = document.createElementNS(NS, 'use');
    use.setAttribute('href', '#cowrie-back');
    svg.append(use);
    tray.append(svg);
    return { svg, use };
  });
  const result = document.createElement('p');
  result.className = 'lw-throw';
  result.textContent = 'Throw the shells.';

  const chart = document.createElement('div');
  chart.className = 'lw-odds';
  const bars = new Map(odds.map(([v, p]) => {
    const col = document.createElement('div');
    col.className = `lw-odds-col${v === 4 || v === 8 ? ' lw-bonus' : ''}`;
    col.innerHTML = `<span class="lw-odds-share"></span><span class="lw-odds-track"><span class="lw-odds-bar"></span><span class="lw-odds-mark" style="bottom:${(p / 0.45) * 100}%" title="Chance: ${(p * 100).toFixed(1)}%"></span></span><b>${v}</b><small>${v === 4 ? 'chowka' : v === 8 ? 'bhara' : ''}</small>`;
    chart.append(col);
    return [v, col] as const;
  }));
  const tally = document.createElement('p');
  tally.className = 'lw-note';

  const draw = () => {
    for (const [v, col] of bars) {
      const share = total ? counts.get(v)! / total : 0;
      col.querySelector<HTMLElement>('.lw-odds-bar')!.style.height = `${Math.min(100, (share / 0.45) * 100)}%`;
      col.querySelector('.lw-odds-share')!.textContent = total ? `${(share * 100).toFixed(1)}%` : '';
    }
    tally.textContent = total
      ? `${total.toLocaleString('en-IN')} throws. The bars are the shares so far; the lines are the chances, C(4, k) / 16.`
      : 'The lines are each throw\'s chance; throw to fill the bars.';
  };
  /** One throw: four fair shells; returns the value they show. */
  const one = () => {
    const up = shells.map(() => Math.random() < 0.5);
    const n = up.filter(Boolean).length;
    const value = n === 0 ? 8 : n;
    counts.set(value, counts.get(value)! + 1);
    total++;
    return { up, value };
  };
  const show = ({ up, value }: { up: boolean[]; value: number }) => {
    shells.forEach((s, i) => {
      s.use.setAttribute('href', up[i] ? '#cowrie-mouth' : '#cowrie-back');
      if (!reduce) s.svg.animate([
        { transform: `translateY(-26px) rotate(${(i % 2 ? 1 : -1) * 220}deg) scale(.8)` },
        { transform: `rotate(${(i - 1.5) * 9}deg)` },
      ], { duration: 520 + i * 70, easing: 'cubic-bezier(.2, .9, .3, 1.15)' });
      s.svg.style.rotate = `${(i - 1.5) * 9}deg`;
    });
    result.innerHTML = `<b>${value}</b> ${value === 8 ? 'bhara: no shell mouth up. Throw again!' : value === 4 ? 'chowka: all four mouth up. Throw again!' : `shell${value > 1 ? 's' : ''} mouth up.`}`;
  };

  const button = (label: string, run: () => void, main = false) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `lw-button${main ? ' lw-main' : ''}`;
    b.textContent = label;
    b.addEventListener('click', run);
    return b;
  };
  const row = document.createElement('div');
  row.className = 'lw-controls';
  row.append(
    button('Throw', () => { show(one()); draw(); }, true),
    button('Throw 100', () => { let last = one(); for (let k = 1; k < 100; k++) last = one(); show(last); draw(); }),
    button('Throw 10,000', () => { let last = one(); for (let k = 1; k < 10000; k++) last = one(); show(last); draw(); }),
    button('Reset', () => { counts.forEach((_, v) => counts.set(v, 0)); total = 0; result.textContent = 'Throw the shells.'; draw(); }),
  );
  host.append(tray, result, row, chart, tally);
  draw();
}
