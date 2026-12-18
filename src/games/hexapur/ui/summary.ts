/**
 * Hexapur's end-of-game view (and the standings so far, from the menu): tabs drawn as HTML from
 * the finished state. Standings show how each player scored; the race charts everyone's points
 * turn by turn; the chances chart everyone's chance of winning turn by turn (when the page
 * tracked them); the dice compare each total's rolls with fair dice; highlights pick out the
 * game's stories (the dacoit's favourite victim, the biggest harvest, the luckiest number).
 * ui/main.ts puts the result in the sheet and switches tabs.
 */
import { pips, STEPWELL, WIN_POINTS } from '../board';
import { points, type State } from '../rules';

/** The tabs, in order. */
const SUMMARY_TABS = [
  { id: 'standings', name: 'Standings' },
  { id: 'race', name: 'The race' },
  { id: 'chances', name: 'Chances' },
  { id: 'dice', name: 'The dice' },
  { id: 'highlights', name: 'Highlights' },
] as const;
export type SummaryTab = (typeof SUMMARY_TABS)[number]['id'];

/** What the summary needs from the page besides the state. */
export interface SummaryView {
  state: State;
  /** Player `p`'s colour. */
  ink: (p: number) => string;
  /** Whether player `p` is the one person playing on this device (named "You"). */
  isYou: (p: number) => boolean;
  /** Everyone's win chances at the start of each turn (seat order), then the result once over; the Chances tab needs two or more. */
  odds?: number[][];
}

/** The tabs to offer for `v`, in order: Chances only when there is a history of them to chart. */
export const summaryTabs = (v: SummaryView) => SUMMARY_TABS.filter((t) => t.id !== 'chances' || (v.odds?.length ?? 0) >= 2);

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const sum = (a: readonly number[]) => a.reduce((x, y) => x + y, 0);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Points shown: everyone's stepwells once the game is over, otherwise only what the table can see. */
const shown = (v: SummaryView, p: number) => points(v.state, p, v.state.phase === 'over');

/** The heading over the tabs. */
export function summaryTitle(v: SummaryView): string {
  const s = v.state;
  if (s.phase !== 'over') return 'Standings so far';
  return `${esc(v.isYou(s.winner) ? 'You' : s.names[s.winner])} ${v.isYou(s.winner) ? 'win' : 'wins'}!`;
}

/** The tab `tab` as HTML. */
export function summaryTab(v: SummaryView, tab: SummaryTab): string {
  switch (tab) {
    case 'standings': return standings(v);
    case 'race': return race(v);
    case 'chances': return chances(v);
    case 'dice': return dice(v);
    case 'highlights': return highlights(v);
  }
}

function standings(v: SummaryView): string {
  const s = v.state;
  const over = s.phase === 'over';
  const order = s.names.map((_, p) => p).sort((a, b) => shown(v, b) - shown(v, a) || (b === s.winner ? 1 : 0) - (a === s.winner ? 1 : 0));
  return `<div class="sm-standings">${order.map((p, i) => {
    let gaons = 0, nagars = 0;
    s.vOwner.forEach((o, c) => { if (o === p) { if (s.vLevel[c] === 1) gaons++; else nagars++; } });
    const chips = [
      gaons ? `<span class="chip-pt">${plural(gaons, 'gaon')}<b>+${gaons}</b></span>` : '',
      nagars ? `<span class="chip-pt">${plural(nagars, 'nagar')}<b>+${nagars * 2}</b></span>` : '',
      s.kotwal === p ? '<span class="chip-pt award">Kotwal<b>+2</b></span>' : '',
      s.trunk === p ? '<span class="chip-pt award">Grand Trunk<b>+2</b></span>' : '',
      over && s.cards[p][STEPWELL] ? `<span class="chip-pt well">${plural(s.cards[p][STEPWELL], 'stepwell')} revealed<b>+${s.cards[p][STEPWELL]}</b></span>` : '',
    ].join('');
    return `<div class="sm-row${p === s.winner ? ' won' : ''}" style="--c:${v.ink(p)}">
      <b class="rank">${i + 1}</b>
      <span class="who">${esc(s.names[p])}${p === s.winner ? '<em>Winner</em>' : ''}<span class="chips">${chips}</span></span>
      <strong>${shown(v, p)}</strong></div>`;
  }).join('')}</div>`;
}

/**
 * Moves end-of-line labels (sorted by `y`, top first) apart so they sit at least 14 units apart,
 * then, if the lowest has run past `bottom`, shifts the bunch up, never above `top`.
 */
function spread(labels: { y: number }[], top: number, bottom: number) {
  for (let i = 1; i < labels.length; i++) labels[i].y = Math.max(labels[i].y, labels[i - 1].y + 14);
  const over = labels.length ? labels[labels.length - 1].y - bottom : 0;
  if (over > 0) for (const l of labels) l.y -= over;
  for (let i = 0; i < labels.length; i++) labels[i].y = Math.max(labels[i].y, top + 14 * i);
}

/** Everyone's points from the end of setup (two gaons each) to now, one entry per turn. */
function history(s: State): number[][] {
  const rows = [s.names.map(() => 2), ...s.stats.points];
  if (s.phase !== 'over') rows.push(s.names.map((_, p) => points(s, p)));
  return rows;
}

function race(v: SummaryView): string {
  const s = v.state;
  const rows = history(s);
  const turns = rows.length - 1;
  const W = 600, H = 230, L = 26, R = 92, T = 10, B = 26;
  const x = (t: number) => L + (t / Math.max(1, turns)) * (W - L - R);
  // A winner can pass 10 (an award or a nagar taking them from 9 to 11), so the scale reaches the top score.
  const top = Math.max(WIN_POINTS, ...rows.flat());
  const y = (pts: number) => T + (1 - pts / top) * (H - T - B);
  const grid = Array.from({ length: Math.floor(top / 2) + 1 }, (_, i) => i * 2).map((pts) =>
    `<path d="M${L} ${y(pts)}H${W - R}" class="grid"/><text x="${L - 6}" y="${y(pts)}" class="axis end">${pts}</text>`).join('');
  const goal = `<path d="M${L} ${y(WIN_POINTS)}H${W - R}" class="goal"/>`;
  const n = s.names.length;
  const roundTicks = Array.from({ length: Math.floor(turns / n) + 1 }, (_, r) => r).filter((r) => r % Math.max(1, Math.ceil(turns / n / 8)) === 0)
    .map((r) => `<text x="${x(r * n)}" y="${H - 8}" class="axis">${r ? r + 1 : 'Round 1'}</text>`).join('');
  // Lines are steps (points change only at a turn), nudged apart a little so equal scores stay visible.
  const lines = s.names.map((_, p) => {
    const off = (p - (n - 1) / 2) * 1.6;
    let d = `M${x(0)} ${y(rows[0][p]) + off}`;
    for (let t = 1; t <= turns; t++) d += `H${x(t)}V${y(rows[t][p]) + off}`;
    const last = rows[turns][p];
    return `<path d="${d}" class="line" stroke="${v.ink(p)}"/><circle cx="${x(turns)}" cy="${y(last) + off}" r="4" fill="${v.ink(p)}"/>`;
  }).join('');
  // End labels, spread so they do not overlap.
  const ends = s.names.map((name, p) => ({ p, name, y: y(rows[turns][p]) })).sort((a, b) => a.y - b.y);
  spread(ends, T + 4, H - 12);
  const labels = ends.map((e) => `<text x="${x(turns) + 9}" y="${e.y}" class="name" fill="${v.ink(e.p)}">${esc(e.name)} ${rows[turns][e.p]}</text>`).join('');

  // Who led, turn by turn: a sole leader only.
  const leaders = rows.map((r) => { const m = Math.max(...r); const top = r.flatMap((v2, p) => (v2 === m ? [p] : [])); return top.length === 1 ? top[0] : -1; });
  let changes = 0, prev = -1;
  const ledFor = new Array<number>(n).fill(0);
  for (const l of leaders) { if (l >= 0) { ledFor[l]++; if (prev >= 0 && l !== prev) changes++; prev = l; } }
  const most = ledFor.indexOf(Math.max(...ledFor));
  const note = Math.max(...ledFor) === 0 ? 'Nobody pulled ahead.'
    : `${esc(s.names[most])} led for ${plural(ledFor[most], 'turn')}${changes ? `; the lead changed hands ${plural(changes, 'time')}` : ', and never gave it up'}.`;
  return `<svg class="sm-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" aria-label="Points after each turn">${grid}${goal}${roundTicks}${lines}${labels}</svg>
    <p class="sm-note">${note}</p>`;
}

/** Everyone's chance of winning at the start of each turn, as lines from 0 to 100%, with a note on the biggest swing. */
function chances(v: SummaryView): string {
  const s = v.state;
  const rows = v.odds ?? [];
  const turns = rows.length - 1;
  const W = 600, H = 230, L = 34, R = 92, T = 10, B = 26;
  const x = (t: number) => L + (t / Math.max(1, turns)) * (W - L - R);
  const y = (c: number) => T + (1 - c) * (H - T - B);
  const grid = [0, 0.25, 0.5, 0.75, 1].map((c) =>
    `<path d="M${L} ${y(c)}H${W - R}" class="grid"/><text x="${L - 6}" y="${y(c)}" class="axis end">${Math.round(c * 100)}%</text>`).join('');
  const n = s.names.length;
  const fair = `<path d="M${L} ${y(1 / n)}H${W - R}" class="goal"/>`;
  const roundTicks = Array.from({ length: Math.floor(turns / n) + 1 }, (_, r) => r).filter((r) => r % Math.max(1, Math.ceil(turns / n / 8)) === 0)
    .map((r) => `<text x="${x(r * n)}" y="${H - 8}" class="axis">${r ? r + 1 : 'Round 1'}</text>`).join('');
  const lines = s.names.map((_, p) => {
    const d = rows.map((row, t) => `${t ? 'L' : 'M'}${x(t).toFixed(1)} ${y(row[p]).toFixed(1)}`).join('');
    return `<path d="${d}" class="line" stroke="${v.ink(p)}" stroke-linejoin="round"/><circle cx="${x(turns)}" cy="${y(rows[turns][p])}" r="4" fill="${v.ink(p)}"/>`;
  }).join('');
  const ends = s.names.map((name, p) => ({ p, name, y: y(rows[turns][p]) })).sort((a, b) => a.y - b.y);
  spread(ends, T + 4, H - 12);
  const labels = ends.map((e) => `<text x="${x(turns) + 9}" y="${e.y}" class="name" fill="${v.ink(e.p)}">${esc(e.name)}</text>`).join('');

  // The biggest change in one player's chances over a single turn, and the winner's lowest point.
  let swing = { p: -1, t: 0, d: 0 };
  for (let t = 1; t <= turns; t++) for (let p = 0; p < n; p++) {
    const d = rows[t][p] - rows[t - 1][p];
    if (t < turns && Math.abs(d) > Math.abs(swing.d)) swing = { p, t, d };
  }
  const pct = (c: number) => `${Math.round(100 * c)}%`;
  const notes: string[] = [];
  if (s.phase === 'over') {
    const low = Math.min(...rows.slice(0, turns).map((r) => r[s.winner]));
    notes.push(`${esc(s.names[s.winner])} won from as low as ${pct(low)}.`);
  }
  if (swing.p >= 0) notes.push(`The biggest swing: ${esc(s.names[swing.p])} ${swing.d > 0 ? 'jumped' : 'fell'} from ${pct(rows[swing.t - 1][swing.p])} to ${pct(rows[swing.t][swing.p])} in round ${Math.floor((swing.t - 1) / n) + 1}.`);
  return `<svg class="sm-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" aria-label="Chances of winning after each turn">${grid}${fair}${roundTicks}${lines}${labels}</svg>
    <p class="sm-note">${notes.join(' ')} The dashed line is an even share.</p>`;
}

function dice(v: SummaryView): string {
  const s = v.state;
  const rolls = s.stats.rolls;
  const total = Math.max(1, sum(rolls));
  const expect = (n: number) => ((n === 7 ? 6 : pips(n)) / 36) * total;
  const top = Math.max(1, ...rolls, ...Array.from({ length: 11 }, (_, i) => expect(i + 2)));
  const W = 600, H = 220, B = 26, T = 18, step = W / 11;
  const h = (c: number) => (c / top) * (H - B - T);
  const bars = Array.from({ length: 11 }, (_, i) => i + 2).map((n, i) => {
    const bx = i * step + step * 0.18, bw = step * 0.64;
    return `<rect x="${bx}" y="${H - B - h(rolls[n])}" width="${bw}" height="${h(rolls[n])}" rx="4" class="${n === 7 ? 'seven' : ''}"/>
      <path d="M${bx - 4} ${H - B - h(expect(n))}h${bw + 8}" class="expect"/>
      <text x="${bx + bw / 2}" y="${H - B - h(rolls[n]) - 5}" class="count">${rolls[n] || ''}</text>
      <text x="${bx + bw / 2}" y="${H - 7}" class="axis">${n}</text>`;
  }).join('');
  // The luckiest and unluckiest numbers on the tiles: rolled most and least often against fair dice.
  const numbers = [2, 3, 4, 5, 6, 8, 9, 10, 11, 12].map((n) => ({ n, got: rolls[n], want: expect(n), ratio: rolls[n] / expect(n) }));
  const hot = numbers.reduce((a, b) => (b.got - b.want > a.got - a.want ? b : a));
  const cold = numbers.reduce((a, b) => (b.got - b.want < a.got - a.want ? b : a));
  const notes = total < 12 ? 'Too few rolls yet to call any number lucky.'
    : `<b>${hot.n}</b> came up ${plural(hot.got, 'time')}, against ${hot.want.toFixed(1)} for fair dice. <b>${cold.n}</b> came up ${plural(cold.got, 'time')}, against ${cold.want.toFixed(1)}. The dacoit raided on ${plural(rolls[7], 'seven')}.`;
  return `<svg class="sm-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" aria-label="How often each total was rolled">${bars}</svg>
    <p class="sm-note">${notes} <span class="key"><i class="k-bar"></i>rolls <i class="k-line"></i>fair dice</span></p>`;
}

function highlights(v: SummaryView): string {
  const s = v.state;
  const st = s.stats;
  const n = s.names.length;
  const lostToDacoit = s.names.map((_, p) => st.robbed[p] + st.raided[p] - st.hafta[p]);
  /** The player (or tied players) with the most of `values`, or null when nobody has any. */
  const leader = (values: number[]) => {
    const m = Math.max(...values);
    if (m <= 0) return null;
    return { who: values.flatMap((x, p) => (x === m ? [p] : [])), value: m };
  };
  const names = (ps: number[]) => ps.map((p) => `<span style="color:${v.ink(p)}">${esc(s.names[p])}</span>`).join(' &amp; ');
  const cards: { title: string; picks: ReturnType<typeof leader>; text: (x: number) => string }[] = [
    { title: 'Biggest harvest', picks: leader(st.produced), text: (x) => `${x} goods from the land` },
    { title: "Dacoit's favourite", picks: leader(lostToDacoit), text: (x) => `${plural(x, 'card')} lost to raids and looting` },
    { title: 'Best Sipahi haul', picks: leader(st.bestHaul), text: (x) => `${plural(x, 'card')} from the hoard in one go` },
    { title: 'Master looter', picks: leader(st.looted), text: (x) => `${plural(x, 'card')} taken by the dacoit's hand` },
    { title: 'Shrewdest trader', picks: leader(st.trades), text: (x) => plural(x, 'trade') },
    { title: 'Hafta payer', picks: leader(st.hafta), text: (x) => `${plural(x, 'card')} paid to move the dacoit` },
    { title: 'Road builder', picks: leader(s.trail), text: (x) => `${plural(x, 'track')} in one unbroken chain` },
    { title: 'Kotwal', picks: s.kotwal >= 0 ? { who: [s.kotwal], value: s.sipahis[s.kotwal] } : null, text: (x) => `${plural(x, 'Sipahi')} sent after the dacoit` },
  ];
  const shownCards = cards.filter((c) => c.picks && c.picks.who.length < n);
  if (!shownCards.length) return '<p class="sm-note">Nothing stood out yet.</p>';
  return `<div class="sm-highlights">${shownCards.map((c) => `<div class="hl"><small>${c.title}</small><b>${names(c.picks!.who)}</b><span>${c.text(c.picks!.value)}</span></div>`).join('')}</div>`;
}
