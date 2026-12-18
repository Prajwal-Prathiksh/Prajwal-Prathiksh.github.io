/**
 * The game summary's tabs as markup: standings, net worth and win chances over the game, awards
 * and the numbers behind them, all from the statistics the rules keep (`State.stats`). Used by
 * ui/main.ts, which opens them in its sheet at the end of a game or on request.
 */
import { GROUP, GROUPS, KIND, K, SPACES, money } from '../board';
import { netWorth, type State } from '../rules';

/** What the summary needs from the page besides the game. */
export interface SummaryView {
  state: State;
  /** Player `p`'s colour as CSS. */
  ink: (p: number) => string;
  /** Player `p`'s token picture. */
  piece: (p: number) => string;
  /** Whether "you" fits player `p` on this device. */
  isYou: (p: number) => boolean;
  /** Everyone's win chances after `k` turns at index `k` (gaps where none were worked out). */
  chances: number[][];
  /** The width the charts are drawn at (px). */
  width: number;
}

/** The summary's tabs, in order, with their labels. */
export const TABS = [['standings', 'Standings'], ['worth', 'Net worth'], ['chances', 'Chances'], ['awards', 'Awards'], ['numbers', 'Numbers']] as const;
export type SummaryTab = (typeof TABS)[number][0];

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** 1 → "1st", 12 → "12th". */
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
const thumb = (i: number) => `/games/silk-board/spaces/small/${SPACES[i].slug}.avif`;
const bandOf = (i: number) => (GROUP[i] >= 0 ? GROUPS[GROUP[i]].colour : KIND[i] === K.metro ? '#384157' : '#139d9e');

/** Players from first place to last: the winner, those still in by net worth, then the bankrupt, last out first. */
export function standings(s: State): number[] {
  const seats = [...s.out.keys()], st = s.stats;
  const alive = seats.filter((p) => !s.out[p]).sort((a, b) => Number(b === s.winner) - Number(a === s.winner) || netWorth(s, b) - netWorth(s, a));
  const out = seats.filter((p) => s.out[p]).sort((a, b) => (st ? st.outTurn[b] - st.outTurn[a] : 0));
  return [...alive, ...out];
}

/** Whether the game recorded its win chances: the chart needs at least two turns of them. */
export const hasChances = (v: SummaryView) => v.chances.filter(Boolean).length >= 2;

/** The tabs this game can show: everything but standings needs statistics, and the chances chart needs chances. */
export const tabsFor = (v: SummaryView) => TABS.filter(([t]) => t === 'standings' || (!!v.state.stats && (t !== 'chances' || hasChances(v))));

/** The markup of one tab; a tab the game cannot show falls back to the standings. */
export function summaryTab(tab: SummaryTab, v: SummaryView): string {
  if (!tabsFor(v).some(([t]) => t === tab)) tab = 'standings';
  return tab === 'worth' ? worth(v) : tab === 'chances' ? chances(v) : tab === 'awards' ? awards(v) : tab === 'numbers' ? numbers(v) : table(v);
}

const chip = (v: SummaryView, p: number) => `<img class="sm-chip" src="${v.piece(p)}" alt="" style="--c:${v.ink(p)}">`;
const nameOf = (v: SummaryView, p: number) => `${esc(v.state.names[p])}${v.isYou(p) ? ' <em class="sm-you">you</em>' : ''}`;

function table(v: SummaryView): string {
  const s = v.state, st = s.stats;
  return `<ol class="sm-standings">${standings(s).map((p, k) => {
    const owned = s.owner.reduce((t, o) => t + (o === p ? 1 : 0), 0);
    const right = s.out[p]
      ? `<b class="sm-out">Bankrupt</b><small>${st && st.outTurn[p] >= 0 ? `on turn ${st.outTurn[p]}` : ''}</small>`
      : `<b>${money(netWorth(s, p))}</b><small>${owned} propert${owned === 1 ? 'y' : 'ies'}</small>`;
    return `<li class="${k < 3 ? `medal m${k + 1}` : ''}${s.out[p] ? ' gone' : ''}"><span class="sm-place">${ordinal(k + 1)}</span>${chip(v, p)}<span class="sm-name">${nameOf(v, p)}</span><span class="sm-right">${right}</span></li>`;
  }).join('')}</ol>`;
}

/** Lines over the game, one per player in their colour, with their names at the right-hand end. */
function chart(v: SummaryView, series: (number[] | undefined)[][], top: number, ticks: number[], tick: (t: number) => string, label: string, extra = ''): string {
  const s = v.state, n = s.out.length;
  const len = Math.max(...series.map((x) => x.length));
  const W = Math.round(Math.max(300, Math.min(640, v.width))), narrow = W < 460;
  const H = narrow ? 210 : 260, L = narrow ? 46 : 56, R = narrow ? 74 : 96, T = 12, B = 28;
  const x = (k: number) => L + (len > 1 ? k / (len - 1) : 0) * (W - L - R);
  const y = (val: number) => T + (1 - val / top) * (H - T - B);
  let grid = ticks.map((t) => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" class="sm-grid"/><text x="${L - 6}" y="${y(t) + 4}" class="sm-axis" text-anchor="end">${tick(t)}</text>`).join('');
  const marks = [0, Math.round((len - 1) / 2), len - 1].filter((val, k, a) => a.indexOf(val) === k);
  grid += marks.map((k, i) => `<text x="${x(k)}" y="${H - 7}" class="sm-axis" text-anchor="${i === 0 ? 'start' : i === marks.length - 1 ? 'end' : 'middle'}">${k ? `Turn ${k}` : 'Start'}</text>`).join('');
  const every = Math.max(1, Math.ceil(len / 240));
  const ends: { p: number; y: number }[] = [];
  let lines = '';
  for (let p = 0; p < n; p++) {
    const pts: string[] = [];
    let last = -1;
    for (let k = 0; k < series[p].length; k++) {
      const val = series[p][k];
      if (val === undefined || (k % every && k !== series[p].length - 1)) continue;
      pts.push(`${x(k).toFixed(1)},${y(val[0]).toFixed(1)}`);
      last = k;
    }
    if (!pts.length) continue;
    lines += `<polyline points="${pts.join(' ')}" fill="none" stroke="${v.ink(p)}" stroke-width="${p === s.winner ? 3.2 : 2.2}" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (s.out[p]) lines += `<path d="M${x(last) - 5} ${y(0) - 5}l10 10m0 -10l-10 10" stroke="${v.ink(p)}" stroke-width="2.4" stroke-linecap="round"/>`;
    else ends.push({ p, y: y(series[p][last]![0]) });
  }
  ends.sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k++) ends[k].y = Math.max(ends[k].y, ends[k - 1].y + 14);
  const cut = narrow ? 9 : 12;
  const names = ends.map((e) => {
    const name = s.names[e.p];
    return `<text x="${W - R + 7}" y="${e.y + 4}" class="sm-end" fill="${v.ink(e.p)}">${esc(name.length > cut ? `${name.slice(0, cut - 1)}…` : name)}</text>`;
  }).join('');
  return `<svg class="sm-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}">${grid}${lines}${names}${extra}</svg>`;
}

function worth(v: SummaryView): string {
  const s = v.state, st = s.stats!;
  let top = 1;
  for (const w of st.worth) for (const val of w) top = Math.max(top, val);
  // A tidy step, so the grid lines land on round sums.
  const mag = 10 ** Math.floor(Math.log10(top / 4));
  const step = mag * [1, 2, 2.5, 5, 10].find((m) => mag * m * 4 >= top)!;
  const series = st.worth.map((w, p) => {
    const end = st.outTurn[p] >= 0 ? Math.min(w.length - 1, st.outTurn[p] + 1) : w.length - 1;
    return w.slice(0, end + 1).map((val) => [val]);
  });
  const peak = st.worth.map((w, p) => ({ p, val: Math.max(...w), k: w.indexOf(Math.max(...w)) })).sort((a, b) => b.val - a.val)[0];
  return `${chart(v, series, step * 4, [0, 1, 2, 3, 4].map((g) => g * step), (t) => (t ? money(t) : '0'), 'Net worth over the game')}
    <p class="sm-caption">Net worth after every turn: cash, property at list price (half if mortgaged) and buildings at half their cost. The richest anyone got was ${esc(s.names[peak.p])}, with ${money(peak.val)} on turn ${Math.min(peak.k, st.turns)}.</p>`;
}

function chances(v: SummaryView): string {
  const n = v.state.out.length;
  const series = Array.from({ length: n }, (_, p) => v.chances.map((h) => (h ? [h[p] * 100] : undefined)));
  return `${chart(v, series, 100, [0, 50, 100], (t) => `${t}%`, 'Win chances over the game')}
    <p class="sm-caption">Each player's chance of winning at the start of every turn, from the network the Hard computer plays with, as if everyone played equally well from there.</p>`;
}

function awards(v: SummaryView): string {
  const s = v.state, st = s.stats!, n = s.out.length;
  const lead = (values: number[]) => { let best = -1; for (let p = 0; p < n; p++) if (values[p] > 0 && (best < 0 || values[p] > values[best])) best = p; return best; };
  const people: [string, string, number[], (val: number) => string][] = [
    ['Landlord', 'Collected the most rent', st.rentCollected, money],
    ['Most generous tenant', 'Paid the most rent', st.rentPaid, money],
    ['Peak fortune', 'Richest at any point', st.worth.map((w) => Math.max(...w)), money],
    ['Builder', 'Built the most flats and towers', st.built, (val) => `${val} built`],
    ['Deal maker', 'Took part in the most trades', st.trades, (val) => `${val} trade${val === 1 ? '' : 's'}`],
    ['Auction hawk', 'Won the most auctions', st.auctionsWon, (val) => `${val} won`],
    ['Silk Board regular', 'Stuck in traffic the most', st.jailed, (val) => `${val} time${val === 1 ? '' : 's'}`],
    ['Road warrior', 'Most laps round Bengaluru', st.laps, (val) => `${val} lap${val === 1 ? '' : 's'}`],
    ['Lucky dice', 'Rolled the most doubles', st.doubles, (val) => `${val} double${val === 1 ? '' : 's'}`],
    ['Taxpayer of the year', 'Paid the most tax', st.taxPaid, money],
  ];
  const cards = people.flatMap(([title, what, values, fmt]) => {
    const p = lead(values);
    return p < 0 ? [] : [`<div class="sm-award" style="--c:${v.ink(p)}">${chip(v, p)}<div><small>${what}</small><b>${title}</b><span>${nameOf(v, p)} · ${fmt(values[p])}</span></div></div>`];
  });
  const best = (values: number[]) => values.reduce((b, val, i) => (val > values[b] ? i : b), 0);
  const place = (i: number, title: string, line: string) => `<div class="sm-award place" style="--c:${bandOf(i)}"><img class="sm-chip" src="${thumb(i)}" alt=""><div><small>${title}</small><b>${esc(SPACES[i].name)}</b><span>${line}</span></div></div>`;
  const golden = best(st.spaceRent), busy = best(st.landings);
  if (st.spaceRent[golden] > 0) cards.push(place(golden, 'Golden address', `${money(st.spaceRent[golden])} in rent`));
  if (st.landings[busy] > 0) cards.push(place(busy, 'Busiest junction', `landed on ${st.landings[busy]} times`));
  return `<div class="sm-awards">${cards.join('') || '<p class="sm-caption">Too early for awards.</p>'}</div>`;
}

function numbers(v: SummaryView): string {
  const s = v.state, st = s.stats!, order = standings(s);
  const rows: [string, (p: number) => string][] = [
    ['Net worth now', (p) => (s.out[p] ? '–' : money(netWorth(s, p)))],
    ['Peak net worth', (p) => money(Math.max(...st.worth[p]))],
    ['Rent collected', (p) => money(st.rentCollected[p])],
    ['Rent paid', (p) => money(st.rentPaid[p])],
    ['Tax paid', (p) => money(st.taxPaid[p])],
    ['Bought on landing', (p) => String(st.bought[p])],
    ['Auctions won', (p) => (st.auctionsWon[p] ? `${st.auctionsWon[p]} · ${money(st.auctionSpend[p])}` : '0')],
    ['Flats and towers built', (p) => String(st.built[p])],
    ['Trades', (p) => String(st.trades[p])],
    ['Laps of the board', (p) => String(st.laps[p])],
    ['Stuck at Silk Board', (p) => String(st.jailed[p])],
    ['Doubles', (p) => String(st.doubles[p])],
  ];
  return `<div class="sm-table-wrap"><table class="sm-table"><thead><tr><th></th>${order.map((p) => `<th>${chip(v, p)}<span>${esc(s.names[p])}</span></th>`).join('')}</tr></thead>
    <tbody>${rows.map(([label, f]) => `<tr><th>${label}</th>${order.map((p) => `<td>${f(p)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
