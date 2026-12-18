/**
 * Silk Board's page script. `state` is the game (rules.ts) and `computer` says who a computer
 * plays; every tap becomes an `act(...)` call, then the page is drawn again from the state. A roll
 * is animated after the rules have applied it (dice in the board's centre, then the token hopping
 * round the deeds), so the state is always the truth and the board only catches up. Computer
 * players act after a short pause (see `pump`). In a Play with friends room the host's phone runs
 * the game and sends snapshots; guests send their moves back as commands (see the room section).
 *
 * The board's centre shows one view at a time (see `mode`): the turn, an auction, a trade being
 * made or answered, a deed or set, a player's properties, or one of the footer's property tools.
 */
import {
  GROUPS, SPACES, N_SPACES, PRICE, GROUP, GROUP_SPACES, BUILD, KIND, K, TOWER, METRO_RENT, UTILITIES, UTILITY_FACTOR,
  JAIL, JAIL_FINE, JAIL_TURNS, SALARY, PARK_BONUS, MAX_FLATS, MAX_TOWERS, money,
} from '../board';
import {
  CLASSIC_BANK, DECKS, MAX_COUNTERS, act, bankLeft, cloneState, fromPlain, mortgageFee, netWorth, newGame, rentFor, toPlain,
  unmortgageCost, whoActs, type Action, type Rules, type State, type Trade, type TradeSide,
} from '../rules';
import { makeComputers, randomAction, type Level } from '../ai';
import { unpackNet, type NetModel } from '../net';
import { winChances } from '../outlook';
import type { Policy } from '../match';
import { COMPUTER_NAMES, PLAYER_COLOURS, TOKENS, assignColours, colourById } from '../colours';
import { recordResult } from '../../../shared/scores';
import { loadSetup, myName, saveSetup as rememberSetup, setMyName } from '../../../shared/saved';
import { roomLink, type RoomLink, type RoomPerson } from '../../../multiplayer/room-frame';
import { ordinal, standings, summaryTab, tabsFor, type SummaryTab, type SummaryView } from './summary';

// ---- Small helpers ----

const root = document.getElementById('silk')!;
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const board = $('#board'), tiles = $('#tiles'), center = $('#center'), details = $('#details'), sheet = $<HTMLDialogElement>('#sheet');

const PATHS = {
  mortgage: 'M2 9h18L11 3 2 9Zm3 3v7m5-7v7m-8 2h11m2-6h7m-3-3 3 3-3 3',
  unmortgage: 'M2 9h18L11 3 2 9Zm3 3v7m5-7v7m-8 2h11m9-6h-7m3-3-3 3 3 3',
  build: 'M2 11l9-8 9 8M5 9v12h7V14H9v7m10-8v8m-4-4h8',
  demolish: 'M2 11l9-8 9 8M5 9v12h7V14H9v7m7-4h7',
  roll: 'M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3ZM7.5 7.5h.4m8 0h.4m-4.5 4.5h.4m-4.7 4.5h.4m8 0h.4',
  close: 'M6 6l12 12M6 18 18 6',
  next: 'M9 5l7 7-7 7',
  check: 'M4 12l5 5L20 6',
  speed: 'M4 16a8 8 0 1 1 16 0M12 16l4-5',
  chevron: 'M7 10l5 5 5-5',
};
const icon = (id: keyof typeof PATHS) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[id]}"/></svg>`;

/** Three-letter names on the deeds, by board index. */
const CODES = 'GO KEN LOT HOS TAX PUR ECT ? BEG BOM JAM YEL PWR DEV KRP GRN WFD LOT MAR BGR PARK JPN ? BSK RAJ YLW HSR BEL H₂O SAR JAM MAL BAS LOT JAY PNK ? KOR TAX IND'.split(' ');
const TOKEN_NAMES: Record<string, string> = { auto: 'Auto', bike: 'Bike', convertible: 'Convertible', mpv: 'MPV', sedan: 'Sedan', bus: 'Bus' };

/**
 * The ten sets the players' cards and the colour rail show: the eight colour groups, then the
 * metro lines and the utilities.
 */
const setId = (n: number) => SPACES[n].group ?? (SPACES[n].kind === 'metro' ? 8 : SPACES[n].kind === 'utility' ? 9 : -1);
const SETS = [...GROUPS.map((g) => ({ name: g.name, colour: g.colour })), { name: 'Namma Metro', colour: '#384157' }, { name: 'Utilities', colour: '#139d9e' }]
  .map((g, i) => ({ ...g, deeds: SPACES.flatMap((_, n) => (setId(n) === i ? [n] : [])) }));
const setInk = (n: number) => SETS[setId(n)]?.colour ?? 'transparent';
const groupName = (n: number) => SETS[setId(n)]?.name ?? 'Bengaluru';
const art = (n: number, small = true) => `/games/silk-board/spaces/${small ? 'small/' : ''}${SPACES[n].slug}.avif`;
const pieceSrc = (token: string, colour: string) => `/games/silk-board/pieces/${token}-${colour}.avif`;

/** Grid area of board space `i`: the perimeter runs from the lower right, anticlockwise on screen. */
function position(i: number) {
  const x = i < 10 ? 10 - i : i < 20 ? 0 : i < 30 ? i - 20 : 10;
  const y = i < 10 ? 10 : i < 20 ? 20 - i : i < 30 ? 0 : i - 30;
  return `grid-area:${y + 1}/${x + 1}`;
}

let toastTimer = 0;
/** A short message over the footer for a few seconds. */
function toast(text: string) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { el.hidden = true; }, 2600);
}

// ---- What this device remembers ----

/**
 * The choices this device made last, saved with `rememberSetup`: the setup form (seats and every
 * rule), the computers' level, the speed and whether win chances show. The first person seat's
 * name is not kept here but in the name every game shares (`myName`).
 */
interface SavedSetup {
  seats: Omit<Seat, 'owner'>[];
  /** The setup form's other fields, by input name. */
  fields: Record<string, string>;
  level: Level;
  /** The pause multiplier, one of `SPEEDS`' values. */
  speed: number;
  odds: boolean;
}
const SETUP_GAME = 'silk-board';
const remembered = loadSetup<SavedSetup>(SETUP_GAME);

// ---- Game speed ----

const SPEEDS = [{ v: 1.8, name: 'Slow' }, { v: 1, name: 'Normal' }, { v: 0.4, name: 'Fast' }, { v: 0.2, name: 'Very fast' }, { v: 0.1, name: 'Ultra' }];
/** Multiplies every pause and animation: 1 is Normal, smaller is faster. */
let pace = SPEEDS.find((s) => s.v === remembered.speed)?.v ?? 1;
function setPace(v: number) {
  pace = v;
  rememberSetup(SETUP_GAME, { speed: v } satisfies Partial<SavedSetup>);
  $('#speed-button').innerHTML = `${icon('speed')}${SPEEDS.find((s) => s.v === v)!.name}`;
}
setPace(pace);
/** Sleeps `ms` at Normal speed, scaled by the game speed. */
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, reduceMotion ? Math.min(ms, 60) : ms * pace));

// ---- Computer level and win chances ----
// Hard judges with the trained network, a separate download (about 150 KB) fetched only when
// Hard or the win chances need it; without it Hard plays like Medium and the chances stay hidden.

let level: Level = remembered.level === 'easy' || remembered.level === 'medium' ? remembered.level : 'hard';
let netLoad: Promise<NetModel | null> | null = null;
const loadNet = () => (netLoad ??= import('../data/net.json').then((m) => unpackNet(m.default)).catch(() => null));

let oddsOn = remembered.odds !== false;
let oddsNet: NetModel | null = null;
let oddsLoading = false;
/** Every player's chance of winning now; null while the chances are off or the network is loading. */
let odds: Float64Array | null = null;
/** The chances after `k` turns at index `k`, as `state.stats.worth` is indexed, for the summary's chart. */
let oddsHistory: number[][] = [];
let oddsGame = -1;
/** A chance as the cards print it: whole percent, with the ends shown as "<1%" and ">99%". */
const percent = (c: number) => (c < 0.005 ? '<1%' : c > 0.995 ? '>99%' : `${Math.round(c * 100)}%`);

/** Works the chances out for the position on the board, and records them once per turn. */
function updateOdds() {
  if (!oddsOn || !state) { odds = null; return; }
  if (!oddsNet) {
    if (!oddsLoading) { oddsLoading = true; loadNet().then((m) => { oddsNet = m; if (m && state) render(); }); }
    odds = null;
    return;
  }
  if (oddsGame !== gameId) { oddsGame = gameId; oddsHistory = []; }
  odds = winChances(oddsNet, state, Date.now());
  if (state.stats) {
    // A finished game's last sample is the result itself, where net worth takes its last one too.
    const k = state.phase === 'over' ? state.stats.worth[0].length - 1 : state.stats.turns;
    if (state.phase === 'over' || oddsHistory[k] === undefined) oddsHistory[k] = Array.from(odds);
  }
}

/** `me`'s chance now and after `after` (a copy of the game, or null): "31% → 44%", or '' without chances. */
function swing(me: number, after: State | null): string {
  if (!oddsOn || !oddsNet || !after || state.phase === 'over') return '';
  const a = Math.round(winChances(oddsNet, state, Date.now())[me] * 100), b = Math.round(winChances(oddsNet, after, Date.now())[me] * 100), d = b - a;
  return `<span class="swing">Win chance <b>${a}% → ${b}%</b>${d ? ` <em class="${d > 0 ? 'up' : 'down'}">${d > 0 ? '+' : '−'}${Math.abs(d)}</em>` : ''}</span>`;
}

if (level === 'hard' || oddsOn) setTimeout(loadNet, 1500);

// ---- Play with friends: who is who ----

/** The room this page plays in, or null on one device; set in the room section. */
let room: RoomLink | null = null;
/** This phone runs the room's game; a guest's phone shows the host's snapshots. */
let hosting = false;
/** This phone's room person id. */
let self = '';
/** Per player: the room person who plays them, empty for a computer. All empty on one device. */
let owners: string[] = [];
/** A player in the room's match is away; the host holds computer turns. */
let paused = false;
/** Names the game being played, so a guest knows when the host starts a new one. */
let match = '';

// ---- The game ----

let state!: State;
/** Whether a game is on the table (as opposed to setup). */
let playing = false;
/** Per player: whether a computer plays them. */
let computer: boolean[] = [];
let computers: Policy = makeComputers('medium', 2);
/** True while a roll animates; taps wait. */
let busy = false;
let log: string[] = [];
/** Bumped by every new game, so animations and computer turns of an abandoned game stop. */
let gameId = 0;
/** Per player: short tags for the deeds' owner stamps, unique within the game. */
let tags: string[] = [];

/** Whether a tap on this phone may act for player `p`: on one device every person, in a room only this phone's person. */
const controls = (p: number) => p >= 0 && (room ? owners[p] === self && !!self : !computer[p]);
/** Whether "you" fits player `p`: this phone's person in a room, or the only person at a one-device table. */
const isYou = (p: number) => (room ? owners[p] === self : !computer[p] && computer.filter((c) => !c).length === 1);
/**
 * The person the board is drawn for (their deeds marked as theirs): this phone's person in a room;
 * on one device the current player if a person, else the only person at the table, else nobody.
 */
function viewer(): number {
  if (!state) return -1;
  if (room) return owners.indexOf(self);
  if (!computer[state.current] && !state.out[state.current]) return state.current;
  const people = computer.flatMap((c, p) => (c || state.out[p] ? [] : [p]));
  return people.length === 1 ? people[0] : -1;
}
const colourOf = (p: number) => PLAYER_COLOURS.find((c) => c.id === state.colours[p]) ?? PLAYER_COLOURS[p % PLAYER_COLOURS.length];
const ink = (p: number) => colourOf(p).hex;
const piece = (p: number) => pieceSrc(state.tokens[p], colourOf(p).id);
const car = (p: number, cls = 'car') => `<img class="${cls}" alt="${esc(state.names[p])}" src="${piece(p)}">`;
/** "You" for this device's only person, else the name. */
const who = (p: number) => (isYou(p) ? 'You' : state.names[p]);

/** Owner tags: a name's first letter where no other name starts with it, else its initials or first two letters. */
function makeTags(names: string[]): string[] {
  const options = names.map((n, p) => {
    const words = n.trim().split(/\s+/);
    return [n[0], words.map((w) => w[0]).join('').slice(0, 2), n.slice(0, 2), `${n[0]}${p + 1}`].map((t) => t.toUpperCase());
  });
  const used = new Set<string>();
  return options.map((list, p) => {
    const tag = list.find((t) => !used.has(t) && options.every((o, q) => q === p || o[0] !== t)) ?? list.find((t) => !used.has(t)) ?? list[3];
    used.add(tag);
    return tag;
  });
}

/** Where each token is drawn: the state's positions, except a token on its way (-1) during a roll. */
let shownPos: number[] = [];
const carsAt = (n: number) => state.names.map((_, p) => (!state.out[p] && shownPos[p] === n ? car(p) : '')).join('');

// ---- The centre's views ----

const TOOLS = { mortgage: 'Mortgage', unmortgage: 'Unmortgage', build: 'Build', demolish: 'Demolish' } as const;
type Tool = keyof typeof TOOLS;
const TOOL_ACTION = { build: 'build', demolish: 'sell', mortgage: 'mortgage', unmortgage: 'unmortgage' } as const;
const isTool = (m: string): m is Tool => Object.hasOwn(TOOLS, m);

/**
 * What the board's centre shows: `board` the turn; `inspect` the deed or set of `selected`;
 * `portfolio` player `focus`'s properties; `sets` every set's owners; a tool's choices; `trade`
 * and `review` an offer being made; `offer` an offer made to this phone's player; `auction` the
 * auction under way. The state can override it: an auction or an incoming offer takes the centre.
 */
let mode = 'board';
let selected = 0;
let focus = -1;

/** Player `p` may change their properties now (build, sell, mortgage): it is their move, on this phone. */
const canManage = (p: number) => p >= 0 && !busy && state.phase !== 'over' && !state.trade && whoActs(state) === p && controls(p)
  && (state.phase === 'roll' || state.phase === 'act' || state.phase === 'debt');
/** Player `p` may open a trade now: their own turn, before or after the roll, with nothing pending. */
const canTrade = (p: number) => p >= 0 && !busy && p === state.current && controls(p) && !state.trade
  && (state.phase === 'roll' || state.phase === 'act') && state.out.some((o, q) => !o && q !== p);
/** Whose properties the footer's tools change: whoever must act, when this phone plays them. */
const manager = () => (state && playing && state.phase !== 'over' ? whoActs(state) : -1);

/** Drops a view the game has moved past, and takes the centre for an auction or an offer that needs an answer. */
function settleMode() {
  const t = state.phase === 'over' ? null : state.trade;
  if (state.phase === 'auction') { if (mode !== 'inspect' || !controls(state.auctionTurn)) mode = 'auction'; return; }
  if (mode === 'auction') mode = 'board';
  if (t && controls(t.to)) {
    if ((mode === 'trade' || mode === 'review') && countering && countering.round === t.round && countering.from === t.from) return;
    countering = null;
    if (mode !== 'inspect' && mode !== 'portfolio' && mode !== 'sets') mode = 'offer';
    return;
  }
  if (mode === 'offer') mode = 'board';
  if ((mode === 'trade' || mode === 'review') && (countering ? !t : !canTrade(tradeMe()))) { mode = 'board'; countering = null; }
  if (isTool(mode) && !canManage(manager())) mode = 'board';
}

// ---- Drawing ----

/** Draws everything from the state. */
function render() {
  if (!state || !playing) return;
  updateOdds();
  settleMode();
  root.dataset.mode = mode;
  root.dataset.count = String(state.out.length);
  root.classList.toggle('managing', isTool(mode));
  drawHeader();
  drawPlayers();
  drawTiles();
  if (!rolling) drawCentre();
  drawDetails();
  drawFooter();
  watchSummary();
}

function drawHeader() {
  const end = state.rules.end;
  let text = '';
  if (state.phase === 'over') text = 'Game over';
  else if (end.kind === 'rounds') text = end.rounds - state.round <= 1 ? 'Last round' : `Round ${state.round + 1} / ${end.rounds}`;
  else if (end.kind === 'time') {
    const left = Math.max(0, state.endsAt - Date.now());
    text = left ? `${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')} left` : 'Last turn';
  } else text = `Round ${state.round + 1}`;
  const el = $('#status');
  if (el.textContent !== text) el.textContent = text;
}
setInterval(() => { if (playing && state?.rules.end.kind === 'time') drawHeader(); }, 1000);

/** The ten sets as a strip of deed slots, filled where player `p` holds the deed. */
function slots(p: number) {
  return `<span class="slots">${[[0, 1, 2, 3, 8], [4, 5, 6, 7, 9]].map((row) => `<span>${row.map((g) => `<i>${SETS[g].deeds.map((n) =>
    `<em data-slot="${n}" style="--set:${setInk(n)}" class="${state.owner[n] === p ? 'held' : ''}${state.owner[n] === p && state.mortgaged[n] ? ' pawned' : ''}"></em>`).join('')}</i>`).join('')}</span>`).join('')}</span>`;
}

/** Cash shown on each card last time, for the gain and loss bubbles. */
let cashShown: number[] = [];

function drawPlayers() {
  const turn = state.phase === 'over' ? -1 : whoActs(state);
  const me = viewer();
  $('#players').innerHTML = state.names.map((name, p) => {
    const out = !!state.out[p];
    const where = out ? 'Bankrupt' : state.jail[p] >= 0 && shownPos[p] === JAIL ? 'Stuck at Silk Board' : shownPos[p] >= 0 ? SPACES[shownPos[p]].name : 'On the move';
    const chance = odds && !out && state.phase !== 'over' ? `<em class="chance">${percent(odds[p])}</em>` : '';
    return `<button type="button" data-player="${p}" class="${p === me ? 'you' : ''}${p === turn ? ' on-turn' : ''}${out ? ' out' : ''}${p === state.winner ? ' winner' : ''}" style="--c:${ink(p)}" aria-pressed="${p === focus && mode === 'portfolio'}">
      ${car(p)}<span><b>${esc(name)}</b><strong>${money(state.cash[p])}</strong><small>${where}</small></span>
      <span class="worth">Worth <strong>${out ? '–' : money(netWorth(state, p))}</strong>${chance}</span>${slots(p)}</button>`;
  }).join('');
  // A bubble on each card whose cash changed since it was last drawn.
  if (cashShown.length === state.cash.length && !reduceMotion) {
    state.cash.forEach((c, p) => {
      const d = c - cashShown[p];
      if (!d || state.out[p]) return;
      const card = $(`#players [data-player="${p}"]`);
      const b = document.createElement('span');
      b.className = `bubble ${d > 0 ? 'gain' : 'loss'}`;
      b.textContent = `${d > 0 ? '+' : '−'}${money(Math.abs(d))}`;
      card.append(b);
      const done = () => b.remove();
      b.animate([{ transform: 'translateY(6px)', opacity: 0 }, { transform: 'none', opacity: 1, offset: 0.15 }, { transform: 'none', opacity: 1, offset: 0.75 }, { transform: 'translateY(-10px)', opacity: 0 }],
        { duration: Math.max(900, 2000 * Math.min(1, pace)), easing: 'ease-out' }).finished.then(done, done);
    });
  }
  cashShown = Array.from(state.cash);
}

/** Flats (1–4) or a tower (5) on space `n`, as small houses or a tower. */
function building(n: number, compact = false) {
  const level = state.flats[n];
  if (!level) return '';
  const tower = level === TOWER;
  const shape = tower
    ? '<path fill="#a32e25" d="M3 23V6h3V3h4V0h4v3h4v3h3v17z"/><path fill="#e95a3f" d="M3 6h12v17H3zM6 3h9v3H6z"/><path stroke="#fff1c9" stroke-width="2" d="M6 9h7M6 13h7M6 17h7M17 9h2M17 13h2M17 17h2"/><path fill="#68201c" d="M8 20h4v3H8z"/>'
    : '<path fill="#07523c" d="M2 11 10 3h6l7 8v11H2z"/><path fill="#129664" d="M2 11 10 4l7 7v11H2z"/><path fill="#064831" d="M0 11 9 1h7l8 10h-8L9 5l-7 8z"/><path fill="#ffefb8" d="M5 13h4v4H5zm6 1h4v8h-4z"/>';
  const glyph = `<svg viewBox="0 0 24 24" aria-hidden="true">${shape}</svg>`;
  return `<span class="building ${tower ? 'tower' : 'flats'}" aria-label="${buildingName(n)}">${compact ? glyph + (tower ? '' : level) : glyph.repeat(tower ? 1 : level)}</span>`;
}
const buildingName = (n: number) => (state.flats[n] === TOWER ? 'Tower' : state.flats[n] === 1 ? '1 flat' : `${state.flats[n]} flats`);

/** Who holds deed `n`, in a word, for badges. */
const holder = (n: number) => (state.mortgaged[n] ? 'Mortgaged' : state.owner[n] >= 0 ? who(state.owner[n]) : SPACES[n].price ? 'For sale' : 'City space');
const badge = (n: number) => {
  const o = state.owner[n];
  return `<span class="badge${o >= 0 && o === viewer() ? ' mine' : ''}" style="--c:${o >= 0 ? ink(o) : 'var(--muted)'}">${esc(holder(n))}</span>`;
};
const title = (n: number) => [SPACES[n].name, holder(n), ...(state.flats[n] ? [buildingName(n)] : []),
  ...state.names.filter((_, p) => !state.out[p] && shownPos[p] === n).map((name) => `${name} here`)].join(' · ');

/** Which tiles the current view lets the player tap, and which it marks. */
function tileState(n: number): { enabled: boolean; pressed: boolean; dim: boolean; extra: string } {
  if (mode === 'trade' || mode === 'review') {
    const ok = tradableBy(tradeMe(), n) || tradableBy(partner, n);
    return { enabled: ok, pressed: picks.has(n), dim: !ok, extra: '' };
  }
  if (isTool(mode)) {
    const ok = toolChoices.includes(n);
    return { enabled: ok, pressed: (pending.get(n) ?? 0) > 0, dim: false, extra: '' };
  }
  if (mode === 'auction') return { enabled: false, pressed: false, dim: false, extra: n === state.auctionSpace ? ' lot' : '' };
  const id = setId(selected);
  const related = mode === 'inspect' && id >= 0 && setId(n) === id;
  const dim = mode === 'portfolio' && focus >= 0 && state.owner[n] !== focus && shownPos[focus] !== n;
  return { enabled: true, pressed: mode === 'inspect' && n === selected, dim, extra: related ? ' related' : '' };
}

function drawTiles() {
  const me = viewer();
  tiles.innerHTML = SPACES.map((s, n) => {
    const o = state.owner[n], here = carsAt(n), f = state.flats[n];
    const t = tileState(n);
    const cls = `tile${state.mortgaged[n] ? ' mortgaged' : ''}${o >= 0 && o === me ? ' mine' : ''}${f ? ' built' : ''} ${o >= 0 ? 'owned' : s.price ? 'open' : 'special'}${here ? ' occupied' : ''}${t.dim ? ' dim' : ''}${t.extra}`;
    const count = isTool(mode) ? pending.get(n) ?? 0 : 0;
    return `<button type="button" data-tile="${n}" aria-label="${esc(title(n))}" title="${esc(title(n))}" class="${cls}" style="${position(n)};--c:${o >= 0 ? ink(o) : 'var(--muted)'};--set:${setInk(n)}" aria-pressed="${t.pressed}" ${t.enabled ? '' : 'disabled'}${count > 1 ? ` data-count="${count}"` : ''}>
      ${s.price ? '<i></i>' : ''}<b>${CODES[n]}</b>${s.price ? `<span class="stamp">${o < 0 ? '–' : o === me && !f ? 'You' : tags[o]}</span>` : ''}${building(n, true)}${here ? `<span class="cars">${here}</span>` : ''}</button>`;
  }).join('');
}

/** What a visit to space `n` costs now, or for a deed nobody owns, what it starts at. */
function rentLine(n: number): string {
  const s = SPACES[n], o = state.owner[n];
  if (KIND[n] === K.utility) {
    const held = o >= 0 ? [...UTILITIES].filter((j) => state.owner[j] === o).length : 1;
    return `${UTILITY_FACTOR[held]}× dice`;
  }
  if (o >= 0 && !state.mortgaged[n]) return money(rentFor(state, n, -2, 7));
  return money(KIND[n] === K.metro ? METRO_RENT[1] : s.rent?.[0] ?? 0);
}

/** A line on what a space that cannot be owned does. */
function spaceNote(n: number): string {
  const s = SPACES[n];
  switch (s.kind) {
    case 'start': return `Collect ${money(SALARY)} each time you pass`;
    case 'tax': return s.taxRate ? `Pay ${money(s.tax!)} or ${Math.round(s.taxRate * 100)}% of your worth, whichever is less` : `Pay ${money(s.tax!)}`;
    case 'card': return `Draw a ${s.deck === 'kismat' ? 'Kismat' : 'Lottery'} card`;
    case 'jail': return `Just passing · stuck here, pay ${money(JAIL_FINE)} or roll doubles`;
    case 'park': return state.rules.park === 'pot' ? `The jackpot holds ${money(state.pot)}` : state.rules.park === 'bonus' ? `Landing here pays ${money(PARK_BONUS)}` : 'A free rest';
    case 'go-to-jail': return 'Straight to Silk Board, without passing Majestic';
    default: return groupName(n);
  }
}

/** The facts under a deed: buildings, rent and what a flat costs, or what the space does. */
function facts(n: number): string {
  const s = SPACES[n], f = state.flats[n];
  if (state.mortgaged[n]) return '<div class="facts">Mortgaged · No rent</div>';
  if (!s.price) return `<div class="facts"><span>${esc(spaceNote(n))}</span></div>`;
  if (f) return `<div class="facts"><span class="development">${building(n)} <b>${buildingName(n)}</b></span><span>Rent <b>${rentLine(n)}</b></span></div>`;
  return `<div class="facts"><span>Rent <b>${rentLine(n)}</b></span>${s.group !== undefined ? `<span>Flat <b>${money(BUILD[n])}</b></span>` : `<span>Price <b>${money(PRICE[n])}</b></span>`}</div>`;
}

/** The painting of space `n` with its name, set and holder over it. */
function scene(n: number, kicker = '') {
  const s = SPACES[n];
  const here = state.names.filter((_, p) => !state.out[p] && shownPos[p] === n);
  return `<div class="scene" style="--set:${setInk(n)}"><img src="${art(n, false)}" alt=""><div class="caption"><small>${s.price ? '<i class="swatch"></i>' : ''}${esc(kicker || groupName(n))}${here.length ? ` · ${esc(here.join(' + '))} here` : ''}</small><h2>${esc(s.name)}</h2><span>${badge(n)} ${s.price ? money(PRICE[n]) : ''}</span></div></div>`;
}

/** A turn card over the painting of space `n`: a heading, then whatever `body` holds. */
const turnScene = (n: number, body: string, cls = '') => `<div class="scene turn-scene" style="--set:${setInk(n)}"><img alt="" src="${art(n, false)}"><div class="turn-card ${cls}">${body}</div></div>`;
const where = (p: number, text: string) => `<button type="button" class="where" data-inspect="${state.pos[p]}">${car(p)}<span>${esc(text)}</span>${icon('next')}</button>`;
const diceButton = (label: string) => `<button type="button" data-act="roll"><span class="dice">${icon('roll')}${icon('roll')}</span>${label}</button>`;

/** The latest log lines, newest first, for the turn cards. */
const latest = (count: number) => log.slice(-count).reverse();

/** The board's centre for the turn, when no other view has it. */
function turnView(): string {
  const p = whoActs(state), mine = controls(p), name = state.names[p], at = state.pos[p];
  const yourTurn = isYou(p) ? 'Your turn' : `${name}'s turn`;
  const t = state.trade;
  if (state.phase === 'over') {
    const w = state.winner;
    const kept = state.out.filter((o) => !o).length > 1;
    return turnScene(state.pos[w], `<img class="hero" src="${piece(w)}" alt=""><h2>${isYou(w) ? 'You win!' : `${esc(state.names[w])} wins`}</h2>
      <p>${kept ? `Richest with ${money(netWorth(state, w))}` : 'Last one standing'}</p>
      <div class="row"><button type="button" class="ghost" data-action="summary">Game summary</button>${!room || hosting ? '<button type="button" data-action="new-game">New game</button>' : ''}</div>`, 'over');
  }
  if (t) {
    const wait = `${t.to === p ? who(t.to) : state.names[t.to]} ${isYou(t.to) ? 'are' : 'is'} considering ${isYou(t.from) ? 'your' : `${esc(state.names[t.from])}'s`} ${t.round ? 'counter-offer' : 'offer'}…`;
    return turnScene(state.pos[t.from], `${car(t.to, 'car hero')}<h2>Trade offer</h2><p>${esc(wait)}</p>${controls(t.from) && !computer[t.to] ? '<div class="row"><button type="button" class="ghost" data-act="withdraw">Withdraw offer</button></div>' : ''}`);
  }
  if (!mine) {
    const doing = state.phase === 'roll' ? (computer[p] ? 'Rolling…' : `Waiting for ${name} to roll`)
      : state.phase === 'buy' ? `Deciding on ${SPACES[at].name}…`
        : state.phase === 'debt' ? `Owes ${money(state.debt)}, raising cash…`
          : computer[p] ? 'Finishing the turn…' : `${name} is building, trading or ending the turn`;
    return turnScene(at, `<h2>${esc(yourTurn)}</h2>${where(p, doing)}${latest(1).map((l) => `<p class="news">${esc(l)}</p>`).join('')}`);
  }
  switch (state.phase) {
    case 'roll':
      if (state.jail[p] >= 0) {
        return turnScene(at, `<h2>Stuck at Silk Board</h2><p>Try ${state.jail[p] + 1} of ${JAIL_TURNS} · doubles get you out</p>${diceButton('Roll for doubles')}
          <div class="row"><button type="button" class="ghost" data-act="pay-fine" ${state.cash[p] < JAIL_FINE ? 'disabled' : ''}>Pay ${money(JAIL_FINE)}</button>${state.passes[p] ? '<button type="button" class="ghost" data-act="use-pass">Use pass</button>' : ''}</div>`);
      }
      return turnScene(at, `<h2>${esc(yourTurn)}</h2>${diceButton('Roll dice')}${where(p, SPACES[at].name)}`);
    case 'buy':
      return `${scene(at, 'For sale')}<div class="sets">${facts(at)}<div class="center-actions">
        <button type="button" data-act="buy" ${state.cash[p] < PRICE[at] ? 'disabled' : ''}>Buy · ${money(PRICE[at])}</button><button type="button" data-act="decline">Auction</button></div>
        ${state.cash[p] < PRICE[at] ? `<small class="short">You have ${money(state.cash[p])}: not enough to buy it outright.</small>` : ''}</div>`;
    case 'debt': {
      const to = state.debtTo >= 0 ? `to ${esc(state.names[state.debtTo])}` : 'to the bank';
      return turnScene(at, `<h2>You owe ${money(state.debt)}</h2><p>${to} · you have ${money(state.cash[p])}</p>
        <div class="row"><button type="button" data-act="pay-debt" ${state.cash[p] < state.debt ? 'disabled' : ''}>Pay ${money(state.debt)}</button></div>
        <div class="row"><button type="button" class="ghost" data-tool="mortgage">Mortgage</button><button type="button" class="ghost" data-tool="demolish">Sell buildings</button><button type="button" class="ghost danger" data-action="bankrupt">Go bankrupt</button></div>`, 'debt');
    }
    default: {
      const again = state.again;
      return `${scene(at)}<div class="sets"><div class="news-list">${latest(2).map((l) => `<p>${esc(l)}</p>`).join('')}</div><div class="center-actions">
        ${again ? `<button type="button" data-act="roll-again">${icon('roll')} Roll again</button>` : '<button type="button" data-act="end-turn">End turn</button>'}
        ${canTrade(p) ? '<button type="button" data-action="trade">Trade</button>' : ''}</div></div>`;
    }
  }
}

/** A deed and its set, or a space's painting, with what can be done with it. */
function inspectView(n: number): string {
  const id = setId(n), o = state.owner[n];
  const me = tradeMe();
  const top = id < 0 ? scene(n) : `<div class="scene" style="--set:${setInk(n)}"><div class="book"><h3><i class="swatch"></i>${esc(SETS[id].name)}<small>${SETS[id].deeds.filter((d) => state.owner[d] < 0).length} for sale</small></h3><div>${SETS[id].deeds.map((d) => {
    const here = state.names.filter((_, p) => !state.out[p] && shownPos[p] === d);
    return `<button type="button" data-inspect="${d}" aria-pressed="${d === n}"><img src="${art(d)}" alt=""><span>${esc(SPACES[d].name)}<small>${money(PRICE[d])}${here.length ? ` · ${esc(here.join(' + '))} here` : ''}</small></span>${building(d, true)}${badge(d)}</button>`;
  }).join('')}</div></div></div>`;
  const trade = o >= 0 && o !== me && canTrade(me) && tradableBy(o, n)
    ? `<button type="button" data-partner="${o}" data-request="${n}">Trade for it</button>` : '';
  return `${top}<div class="sets">${facts(n)}<div class="center-actions"><button type="button" data-action="dismiss">Back to game</button>${trade}</div></div>`;
}

/** An inline panel in the board's centre: a heading bar, the content, and a bar of buttons. */
const panel = (heading: string, content: string, actions: string, close = true) =>
  `<div class="inline"><div class="bar"><b>${heading}</b>${close ? `<button type="button" data-action="dismiss" aria-label="Close">${icon('close')}</button>` : ''}</div>${content}<div class="bar bottom">${actions}</div></div>`;

function portfolioView(p: number): string {
  const mine = [...Array(N_SPACES).keys()].filter((n) => state.owner[n] === p);
  const rows = mine.map((n) => `<button type="button" class="location" data-inspect="${n}"><img alt="" src="${art(n)}"><span><small><i class="swatch" style="--set:${setInk(n)}"></i>${esc(groupName(n))}${state.flats[n] ? ` · ${buildingName(n)}` : ''}${state.mortgaged[n] ? ' · Mortgaged' : ''}</small><b>${esc(SPACES[n].name)}</b></span><span><strong>${state.mortgaged[n] ? '–' : rentLine(n)}</strong><small>rent</small></span>${icon('next')}</button>`).join('');
  const status = [`Cash <b>${money(state.cash[p])}</b>`, `Worth <b>${money(netWorth(state, p))}</b>`, state.passes[p] ? `<b>${state.passes[p]}</b> pass${state.passes[p] > 1 ? 'es' : ''}` : ''].filter(Boolean).join('<span>·</span>');
  const me = tradeMe();
  const action = p !== me && canTrade(me) && !state.out[p] ? `<button type="button" class="primary" data-partner="${p}">Trade with ${esc(state.names[p])}</button>`
    : p === me && canTrade(me) ? '<button type="button" class="primary" data-action="trade">Trade</button>'
      : '<button type="button" class="primary" data-action="dismiss">Back to game</button>';
  return panel(`${esc(state.names[p])} · ${mine.length} propert${mine.length === 1 ? 'y' : 'ies'}`,
    `<div class="portfolio"><p class="status">${status}</p>${rows || '<p class="empty">Nothing yet.</p>'}</div>`, action);
}

function setsView(): string {
  const me = viewer();
  return panel('Property sets', `<div class="scroll"><div class="sets">${SETS.map((g) => `<div><span><i class="swatch" style="--set:${g.colour}"></i>${esc(g.name)}</span>${g.deeds.map((n) => {
    const o = state.owner[n];
    return `<button type="button" data-inspect="${n}" aria-label="${esc(title(n))}" title="${esc(title(n))}" style="--c:${o >= 0 ? ink(o) : 'var(--muted)'}" class="${o < 0 ? 'free' : ''}${state.mortgaged[n] ? ' pawned' : ''}">${o < 0 ? '–' : o === me ? 'You' : tags[o]}</button>`;
  }).join('')}</div>`).join('')}</div></div>`, '<button type="button" class="primary" data-action="dismiss">Back to game</button>');
}

function drawCentre() {
  // The trade panel holds cash fields being typed in: it is updated in place, not redrawn.
  if (mode === 'trade' && center.querySelector('.deeds[data-trade]')?.getAttribute('data-trade') === tradeKey()) { updateOffer(); return; }
  const n = selected;
  center.style.setProperty('--set', setInk(n));
  let html: string;
  switch (mode) {
    case 'auction': html = auctionView(); break;
    case 'offer': html = offerView(); break;
    case 'trade': html = tradeView(); break;
    case 'review': html = reviewView(); break;
    case 'inspect': html = inspectView(n); break;
    case 'portfolio': html = portfolioView(focus); break;
    case 'sets': html = setsView(); break;
    default: html = isTool(mode) ? toolView(mode) : turnView();
  }
  center.innerHTML = html;
  if (mode === 'trade') updateOffer();
  if (mode === 'offer') guardOffer();
}

/** The line under the board: the latest event, or what the current view needs to say. */
function drawDetails() {
  let html = '';
  if (mode === 'inspect') {
    const id = setId(selected);
    html = `<div class="rail">${SETS.map((g, i) => `<button type="button" data-inspect="${g.deeds[0]}" aria-label="${esc(g.name)}" title="${esc(g.name)}" aria-pressed="${i === id}" style="--set:${g.colour}"></button>`).join('')}</div>`;
  } else if (isTool(mode)) html = toolBalance();
  else if (mode === 'trade') html = `<div class="hint">Tap glowing deeds to add them · Tap a player to switch</div>`;
  else if (mode === 'review') html = reviewNote();
  else if (mode === 'offer') html = offerNote();
  else if (mode === 'auction') html = `<div class="hint">${state.auctionLot ? `The bank's last ${state.auctionLot === 2 ? 'towers' : 'flats'} · opens at ${money(state.auctionMin)}` : `Auction · ${esc(groupName(state.auctionSpace))} · List price ${money(PRICE[state.auctionSpace])}`}${state.auctionQueue.length ? ` · ${state.auctionQueue.length} more to come` : ''}</div>`;
  else if (mode === 'portfolio') html = `<div class="hint">${state.out[focus] ? 'Bankrupt' : `At ${esc(SPACES[state.pos[focus]].name)}`} · Tap a property to see it</div>`;
  else {
    const line = log[log.length - 1] ?? '';
    const p = subjectOf(line);
    html = `<button type="button" class="event" data-action="log">${p >= 0 ? car(p) : ''}<span>${esc(line).replace(/₹[\d.,]+\s?(?:Cr|L)/g, (m) => `<b>${m}</b>`)}</span>${icon('next')}</button>`;
  }
  details.innerHTML = html;
}

/** The player a log line is about: the one whose name it starts with, or -1. */
function subjectOf(line: string): number {
  let best = -1;
  state.names.forEach((n, p) => { if (line.startsWith(n) && (best < 0 || n.length > state.names[best].length)) best = p; });
  return best;
}

function drawFooter() {
  const p = manager();
  const manage = canManage(p);
  // Trades start from a player's card, a deed, or the turn card after the roll, not from here.
  const html = (Object.keys(TOOLS) as Tool[]).map((t) => `<button type="button" data-tool="${t}" aria-pressed="${mode === t}" ${manage ? '' : 'disabled'}>${icon(t)}${TOOLS[t]}</button>`).join('');
  const footer = $('footer');
  if (footer.innerHTML !== html) footer.innerHTML = html;
}

// ---- The footer's tools: build, demolish, mortgage and pay off, several deeds at once ----

/** Per deed, how many times the chosen tool applies there (several flats can go up on one deed). */
const pending = new Map<number, number>();
/** The deeds the open tool can still change, given what is already chosen. */
let toolChoices: number[] = [];

/**
 * Plays `plan` for player `p` on a copy of the game, a step at a time: builds level the cheapest
 * deeds first and sales the tallest, so the even-building rule holds at every step. Returns the
 * copy, the deeds in the order they were changed, and whether every step was allowed. A build
 * that sends the bank's last building to auction stops the plan there.
 */
function planned(tool: Tool, p: number, plan: Map<number, number>) {
  const s = cloneState(state), steps: number[] = [], left = new Map(plan), type = TOOL_ACTION[tool];
  for (;;) {
    const todo = [...left.keys()].filter((n) => left.get(n)! > 0);
    if (!todo.length) return { s, steps, ok: true };
    todo.sort((a, b) => (tool === 'build' ? s.flats[a] - s.flats[b] : tool === 'demolish' ? s.flats[b] - s.flats[a] : a - b));
    let moved = false;
    for (const n of todo) {
      if (!act(s, p, { type, space: n }, Date.now())) continue;
      steps.push(n);
      left.set(n, left.get(n)! - 1);
      moved = true;
      if (s.phase === 'auction') return { s, steps, ok: true };
    }
    if (!moved) return { s, steps, ok: false };
  }
}

/** Whether one more use of `tool` on deed `n` fits the plan so far. */
function canAdd(tool: Tool, p: number, n: number): boolean {
  const plan = new Map(pending);
  plan.set(n, (plan.get(n) ?? 0) + 1);
  return planned(tool, p, plan).ok;
}

function toolCost(tool: Tool, n: number) {
  return tool === 'mortgage' ? PRICE[n] / 2 : tool === 'unmortgage' ? -unmortgageCost(n) : tool === 'build' ? -BUILD[n] : BUILD[n] / 2;
}

function openTool(tool: Tool) {
  const p = manager();
  if (!canManage(p)) return;
  pending.clear();
  focus = -1;
  mode = tool;
  render();
}

function toolView(tool: Tool): string {
  const p = manager();
  const owned = [...Array(N_SPACES).keys()].filter((n) => state.owner[n] === p);
  toolChoices = owned.filter((n) => (pending.get(n) ?? 0) > 0 || canAdd(tool, p, n));
  const rows = toolChoices.map((n) => {
    const count = pending.get(n) ?? 0;
    const level = state.flats[n];
    const after = level + (tool === 'build' ? Math.max(1, count) : -Math.max(1, count));
    const name = (l: number) => (l >= TOWER ? 'Tower' : l === 1 ? '1 flat' : `${l} flats`);
    const desc = tool === 'build' || tool === 'demolish' ? `${level ? name(level) : 'No flats'} → ${after ? name(after) : 'No flats'}` : groupName(n);
    const amount = toolCost(tool, n) * Math.max(1, count);
    return `<button type="button" data-change="${n}" style="--set:${setInk(n)}" aria-pressed="${count > 0}"><i>${icon('check')}</i><span>${esc(SPACES[n].name)}<small>${desc}</small></span>${count > 1 ? `<em>×${count}</em>` : ''}<b>${amount > 0 ? '+' : '−'}${money(Math.abs(amount))}</b></button>`;
  }).join('');
  const why = tool === 'build' ? 'Build on whole sets with no mortgages, evenly across the set'
    : tool === 'demolish' ? 'Sell buildings back to the bank at half price, evenly across the set'
      : tool === 'mortgage' ? 'Mortgage for half the price; sell the set’s buildings first' : `Pay off a mortgage with ${Math.round(100 * 0.1)}% interest`;
  return panel(TOOLS[tool], `<div class="changes">${rows || `<p>Nothing to ${TOOLS[tool].toLowerCase()} now.<small>${why}.</small></p>`}</div>`,
    '<button type="button" data-action="select-all">Select all</button><button type="button" class="primary" data-action="apply"></button>');
}

/** The cash line under the board and the Apply button, for the tool's current choices. */
function toolBalance(): string {
  const tool = mode as Tool, p = manager();
  const plan = planned(tool, p, pending);
  const chosen = [...pending.values()].reduce((a, b) => a + b, 0);
  const after = plan.s.cash[p];
  const apply = center.querySelector<HTMLButtonElement>('[data-action="apply"]');
  if (apply) {
    apply.disabled = !chosen || !plan.ok;
    apply.textContent = !plan.ok ? 'Not enough cash' : `${TOOLS[tool]}${chosen ? ` · ${money(Math.abs(after - state.cash[p]))}` : ''}`;
  }
  const all = center.querySelector<HTMLButtonElement>('[data-action="select-all"]');
  if (all) { all.disabled = !toolChoices.length; all.textContent = chosen && toolChoices.every((n) => pending.has(n)) ? 'Clear' : 'Select all'; }
  const left = bankLeft(state);
  const bank = tool === 'build' && (left.flats !== null || left.towers !== null) ? `<small>Bank: ${left.flats ?? '∞'} flats · ${left.towers ?? '∞'} towers</small>` : '';
  const owe = state.phase === 'debt' ? `<small>Owes ${money(state.debt)}</small>` : '';
  return `<div class="balance"><span>${chosen} selected${bank}${owe}</span><b>Cash ${money(state.cash[p])} → ${money(after)}</b></div>`;
}

/** A tap on a deed in a tool: one more use where the plan allows it, else back to none. */
function toggleChange(n: number) {
  const tool = mode as Tool, p = manager();
  const count = pending.get(n) ?? 0;
  const stacks = tool === 'build' || tool === 'demolish';
  if ((count === 0 || stacks) && canAdd(tool, p, n)) pending.set(n, count + 1);
  else pending.delete(n);
  render();
}

async function applyTool() {
  const tool = mode as Tool, p = manager();
  const { steps, ok } = planned(tool, p, pending);
  if (!ok || !steps.length) return;
  pending.clear();
  mode = 'board';
  selected = steps[0];
  for (const n of steps) {
    if (state.phase === 'auction' || whoActs(state) !== p) break;
    await personDoes({ type: TOOL_ACTION[tool], space: n });
  }
  render();
}

// ---- Trading ----

/** Whether deed `n` belongs to `p` and may change hands: no buildings anywhere in its group. */
const tradableBy = (p: number, n: number) => p >= 0 && state.owner[n] === p && (GROUP[n] < 0 || [...GROUP_SPACES[GROUP[n]]].every((j) => !state.flats[j]));
/** What a deed is worth in a trade: its price, half if mortgaged. */
const tradeValue = (n: number) => (state.mortgaged[n] ? PRICE[n] / 2 : PRICE[n]);

let partner = -1;
/** Deeds in the offer, from either side. */
const picks = new Set<number>();
/** Cash (lakhs) and passes in the offer: index 0 is what you give, 1 what you get. */
let cashDraft = [0, 0];
let passDraft = [0, 0];
/** The offer being answered while the trade panel makes a counter-offer, or null for a new offer. */
let countering: Trade | null = null;
/** Whose side "You" is in the trade panel: the player answering in a counter, else whoever is on turn. */
const tradeMe = () => (countering ? countering.to : state.current);
const tradeKey = () => `${tradeMe()}:${partner}:${countering ? countering.round : -1}`;

function startTrade(q: number, want?: number) {
  const me = tradeMe();
  if (!countering && !canTrade(me)) return;
  if (q === me || q < 0 || state.out[q]) q = state.names.findIndex((_, r) => r !== me && !state.out[r]);
  const keep = (mode === 'trade' || mode === 'review') && partner >= 0;
  if (!keep || q !== partner) {
    for (const n of [...picks]) if (state.owner[n] !== me) picks.delete(n);
    cashDraft = [keep ? cashDraft[0] : 0, 0];
    passDraft = [keep ? passDraft[0] : 0, 0];
    if (!keep) picks.clear();
  }
  partner = q;
  if (want !== undefined && tradableBy(q, want)) picks.add(want);
  focus = -1;
  mode = 'trade';
  render();
}

/** The offer as it stands: `give` is what you hand over, `take` what you ask for. */
function tradeSides(): { give: TradeSide; take: TradeSide } {
  const me = tradeMe();
  return {
    give: { cash: cashDraft[0], spaces: [...picks].filter((n) => state.owner[n] === me), passes: passDraft[0] },
    take: { cash: cashDraft[1], spaces: [...picks].filter((n) => state.owner[n] === partner), passes: passDraft[1] },
  };
}
const sideWorth = (t: TradeSide) => t.cash + t.passes * JAIL_FINE + t.spaces.reduce((v, n) => v + tradeValue(n), 0);
const tradeAction = (): Action => {
  const { give, take } = tradeSides();
  return countering ? { type: 'counter', give, take } : { type: 'propose', to: partner, give, take };
};

function tradeView(): string {
  const me = tradeMe();
  const sides = [me, partner].map((p, j) => `<section style="--c:${ink(p)}">
    <h3>${car(p)}${j ? 'You get' : 'You give'}</h3>
    <label>₹ L<input aria-label="Cash in lakhs to ${j ? 'receive' : 'give'}" type="number" min="0" max="${state.cash[p]}" step="10" inputmode="numeric" data-cash="${j}" value="${cashDraft[j] || ''}" placeholder="0"></label>
    ${state.passes[p] ? `<button type="button" class="pass-chip" data-pass="${j}" aria-pressed="${passDraft[j] > 0}">Corridor pass${state.passes[p] > 1 ? `es ${passDraft[j]}/${state.passes[p]}` : ''}</button>` : ''}
    <div class="tray" id="tray${j}"></div>
    <div class="sum">Total <b id="sum${j}"></b></div></section>`).join('');
  const heading = countering ? `Counter-offer to ${esc(state.names[partner])}` : `Trade with ${esc(state.names[partner])}`;
  return panel(heading, `<div class="deeds" data-trade="${tradeKey()}">${sides}</div>`,
    '<button type="button" data-action="clear">Clear</button><button type="button" class="primary" data-action="review">Review offer</button>');
}

/** Redraws the trays and totals of the trade panel in place. */
function updateOffer() {
  const { give, take } = tradeSides();
  [give, take].forEach((side, j) => {
    const sum = center.querySelector(`#sum${j}`), tray = center.querySelector(`#tray${j}`);
    if (!sum || !tray) return;
    sum.textContent = money(sideWorth(side));
    tray.innerHTML = side.spaces.map((n) => `<button type="button" data-deed="${n}" style="--set:${setInk(n)}" aria-label="Take ${esc(SPACES[n].name)} out"><span>${esc(SPACES[n].name)}<small>${money(tradeValue(n))}${state.mortgaged[n] ? ' · mortgaged' : ''}</small></span> ${icon('close')}</button>`).join('')
      || `<small>${j ? 'Tap their glowing deeds' : 'Tap your glowing deeds'}</small>`;
  });
  const review = center.querySelector<HTMLButtonElement>('[data-action="review"]');
  if (review) review.disabled = !give.spaces.length && !take.spaces.length && !give.cash && !take.cash && !give.passes && !take.passes;
}

/** Whether `side`'s deeds would complete a set for `receiver`. */
function completes(receiver: number, side: TradeSide): string[] {
  return [...new Set(side.spaces.filter((n) => GROUP[n] >= 0).map((n) => GROUP[n]))]
    .filter((g) => [...GROUP_SPACES[g]].every((j) => state.owner[j] === receiver || side.spaces.includes(j)) && ![...GROUP_SPACES[g]].every((j) => state.owner[j] === receiver))
    .map((g) => GROUPS[g].name);
}

/** One side of an offer as a list: deeds, cash, passes, and a badge for a set it completes. */
function sideList(side: TradeSide, receiver: number): string {
  const rows = [
    ...side.spaces.map((n) => `<p style="--set:${setInk(n)}" class="deed">${esc(SPACES[n].name)}<small>${money(tradeValue(n))}${state.mortgaged[n] ? ' · mortgaged' : ''}</small></p>`),
    ...(side.cash ? [`<p>Cash<small>${money(side.cash)}</small></p>`] : []),
    ...(side.passes ? [`<p>Green corridor pass${side.passes > 1 ? `es ×${side.passes}` : ''}<small>${money(JAIL_FINE * side.passes)}</small></p>`] : []),
  ];
  const done = completes(receiver, side).map((g) => `<p class="done">Completes ${isYou(receiver) ? 'your' : esc(`${state.names[receiver]}'s`)} ${esc(g)}</p>`);
  return `<div class="list">${done.join('')}${rows.join('') || '<p>Nothing</p>'}</div>`;
}

function reviewView(): string {
  const me = tradeMe();
  const { give, take } = tradeSides();
  return panel(`${countering ? 'Counter-offer' : 'Offer'} to ${esc(state.names[partner])}`, `<div class="deeds review">
    <section style="--c:${ink(me)}"><h3>You give <b>${money(sideWorth(give))}</b></h3>${sideList(give, partner)}</section>
    <section style="--c:${ink(partner)}"><h3>You get <b>${money(sideWorth(take))}</b></h3>${sideList(take, me)}</section></div>`,
  `<button type="button" data-action="edit">Edit</button><button type="button" class="primary" data-action="send" ${tradeOk() ? '' : 'disabled'}>Send ${countering ? 'counter' : 'offer'}</button>`);
}

const tradeOk = () => act(cloneState(state), tradeMe(), tradeAction(), Date.now());

/** Under the board while reviewing: whether the offer works, mortgage interest, and the swing in your chance. */
function reviewNote(): string {
  const me = tradeMe();
  const { give, take } = tradeSides();
  const ok = tradeOk();
  const yourFee = mortgageFee(take.spaces, state.mortgaged), theirFee = mortgageFee(give.spaces, state.mortgaged);
  let after: State | null = null;
  if (ok) {
    const c = cloneState(state), now = Date.now();
    if (act(c, me, tradeAction(), now) && c.trade && act(c, c.trade.to, { type: 'accept' }, now)) after = c;
  }
  const diff = sideWorth(take) - sideWorth(give);
  const verdict = Math.abs(diff) <= (sideWorth(take) + sideWorth(give)) * 0.05 ? 'About even' : diff > 0 ? `${money(diff)} in your favour` : `${money(-diff)} in their favour`;
  const fees = [yourFee ? `you pay ${money(yourFee)} interest` : '', theirFee ? `${state.names[partner]} pays ${money(theirFee)} interest` : ''].filter(Boolean).join(' · ');
  return `<div class="hint review-note"><span>${ok ? verdict : fees ? 'Not enough cash for the mortgage interest' : 'That offer does not work'}${fees && ok ? ` · ${esc(fees)}` : ''}</span>${swing(me, after)}</div>`;
}

// ---- An offer to this phone's player ----

/** When the offer's answer buttons wake up (performance clock), so a quick tap meant for Roll cannot answer it. */
let offerAwake = 0;
let offerSeen = '';
const OFFER_GUARD_MS = 700;

function offerView(): string {
  const t = state.trade!;
  return panel(`${car(t.from, 'car mini')}${esc(state.names[t.from])} ${t.round ? `counters · ${t.round} of ${MAX_COUNTERS}` : 'offers a trade'}`, `<div class="deeds review">
    <section style="--c:${ink(t.to)}"><h3>You get <b>${money(sideWorth(t.give))}</b></h3>${sideList(t.give, t.to)}</section>
    <section style="--c:${ink(t.from)}"><h3>You give <b>${money(sideWorth(t.take))}</b></h3>${sideList(t.take, t.from)}</section></div>`,
  `<button type="button" data-offer="reject">Decline</button><button type="button" data-offer="counter" ${t.round >= MAX_COUNTERS ? 'disabled' : ''}>Counter</button><button type="button" class="primary" data-offer="accept">Accept</button>`, false);
}

/** Puts the answer buttons to sleep for a moment when a new offer arrives. */
function guardOffer() {
  const key = JSON.stringify(state.trade);
  if (key !== offerSeen) { offerSeen = key; offerAwake = performance.now() + OFFER_GUARD_MS; }
  const left = offerAwake - performance.now();
  if (left <= 0) return;
  center.querySelectorAll<HTMLButtonElement>('[data-offer="accept"],[data-offer="reject"]').forEach((b) => { b.disabled = true; });
  setTimeout(() => center.querySelectorAll<HTMLButtonElement>('[data-offer="accept"],[data-offer="reject"]').forEach((b) => { b.disabled = false; }), left);
}

function offerNote(): string {
  const t = state.trade!;
  const diff = sideWorth(t.give) - sideWorth(t.take);
  const fee = mortgageFee(t.give.spaces, state.mortgaged);
  const c = cloneState(state);
  const after = act(c, t.to, { type: 'accept' }, Date.now()) ? c : null;
  const verdict = diff >= 0 ? `You gain ${money(diff)} by list price` : `You give ${money(-diff)} more by list price`;
  return `<div class="hint review-note"><span>${verdict}${fee ? ` · you pay ${money(fee)} interest` : ''}${t.round >= MAX_COUNTERS ? ' · no more counters' : ''}</span>${swing(t.to, after)}</div>`;
}

function counterOffer() {
  const t = state.trade;
  if (!t || !controls(t.to) || t.round >= MAX_COUNTERS) return;
  countering = t;
  partner = t.from;
  picks.clear();
  for (const n of [...t.take.spaces, ...t.give.spaces]) picks.add(n);
  cashDraft = [t.take.cash, t.give.cash];
  passDraft = [t.take.passes, t.give.passes];
  mode = 'trade';
  render();
}

// ---- The auction ----

let bidDraft = 0;
let auctionKey = '';
/** Per player: their highest bid in the auction under way, for the paddles. */
let auctionBids: number[] = [];

/** The bid a quick raise makes: `step` over the highest bid, never under the opening price. */
const raiseTo = (step: number) => (state.auctionBid ? state.auctionBid + step : Math.max(state.auctionMin, state.auctionLot ? state.auctionMin + (step === 10 ? 0 : step) : step));

function auctionView(): string {
  const key = `${state.auctionSpace}:${state.auctionLot}:${state.auctionQueue.length}`;
  if (key !== auctionKey) { auctionKey = key; auctionBids = state.names.map(() => 0); bidDraft = 0; }
  const lead = state.auctionLeader, bid = state.auctionBid, turn = state.auctionTurn, n = state.auctionSpace;
  if (lead >= 0) auctionBids[lead] = Math.max(auctionBids[lead], bid);
  const mine = turn >= 0 && controls(turn);
  const min = Math.max(state.auctionMin, bid + 1);
  if (mine && (bidDraft < min || bidDraft > state.cash[turn])) bidDraft = Math.min(state.cash[turn], raiseTo(10));
  const paddles = state.names.map((name, q) => {
    if (state.out[q]) return '';
    const inIt = (state.auctionIn & (1 << q)) !== 0;
    const value = !inIt ? 'Out' : q === lead ? money(bid) : q === turn ? (mine ? 'Your bid' : 'Thinking…') : auctionBids[q] ? money(auctionBids[q]) : '—';
    return `<div class="paddle${q === lead ? ' leading' : ''}${inIt ? '' : ' out'}${q === turn ? ' turn' : ''}" style="--c:${ink(q)}">${car(q)}<span>${esc(isYou(q) ? 'You' : name)}<b>${value}</b></span></div>`;
  }).join('');
  const heading = state.auctionLot ? `${state.auctionLot === 2 ? 'A tower' : 'A flat'} for ${esc(SPACES[n].name)}` : `<i class="swatch" style="--set:${setInk(n)}"></i>${esc(SPACES[n].name)}`;
  const high = lead >= 0 ? (isYou(lead) ? 'You lead' : `${esc(state.names[lead])} leads`) : state.auctionLot ? 'Opens at' : 'No bids yet';
  const cash = mine ? state.cash[turn] : 0;
  const controlsHtml = mine ? `<div class="bid"><button type="button" data-bid="-10" aria-label="Ten lakh less" ${bidDraft - 10 < min ? 'disabled' : ''}>−</button><span>Your bid <b>${money(bidDraft)}</b></span><button type="button" data-bid="10" aria-label="Ten lakh more" ${bidDraft + 10 > cash ? 'disabled' : ''}>+</button></div>
    <div class="raise">${[50, 100, 250].map((step) => `<button type="button" data-raise="${step}" ${raiseTo(step) > cash ? 'disabled' : ''}>+${money(step)}</button>`).join('')}<small>You have ${money(cash)}</small></div>` : '';
  return panel(heading, `<div class="sale"><div class="high"><span>${high}</span><strong>${bid ? money(bid) : state.auctionLot ? money(state.auctionMin) : money(0)}</strong></div><div class="paddles">${paddles}</div>${controlsHtml}</div>`,
    mine ? `<button type="button" data-act="pass-bid">Pass</button><button type="button" class="primary" data-act="bid" ${bidDraft < min || bidDraft > cash ? 'disabled' : ''}>Place bid · ${money(bidDraft)}</button>`
      : `<span class="waiting">${turn >= 0 ? `${esc(state.names[turn])} is bidding…` : 'Closing…'}</span>`, false);
}

// ---- Headlines and the end of the game ----

const summaryShown = new Set<string>();
let summaryTimer = 0;
let summaryTabNow: SummaryTab = 'standings';
const myOut = () => state.out.findIndex((o, p) => o === 1 && controls(p));

/** Opens the summary when the game ends, or when this phone's player goes bankrupt, once each. */
function watchSummary() {
  const kind = state.phase === 'over' ? 'over' : myOut() >= 0 ? `out:${myOut()}` : '';
  if (!kind || summaryShown.has(kind)) return;
  summaryShown.add(kind);
  clearTimeout(summaryTimer);
  summaryTimer = window.setTimeout(() => { if (playing) openSummary(kind); }, 1400);
  if (kind === 'over') finishGame();
}

const summaryView = (): SummaryView => ({ state, ink, piece, isYou, chances: oddsGame === gameId ? oddsHistory : [], width: Math.min(innerWidth - 18, 480) - 28 });

/** The summary in the sheet: 'over' at the end, 'out:<seat>' for a bankrupt player, '' for standings so far. */
function openSummary(kind: string) {
  const over = state.phase === 'over' && kind === 'over';
  const order = standings(state);
  const p = over ? state.winner : kind.startsWith('out:') ? Number(kind.slice(4)) : order[0];
  const turns = state.stats?.turns;
  const stopped = over && state.out.filter((o) => !o).length > 1;
  const byRounds = state.rules.end.kind === 'rounds';
  const kicker = over ? `${stopped ? (byRounds ? 'Last round played' : "Time's up") : 'Last one standing'}${turns ? ` · ${turns} turns` : ''}` : kind ? 'Bankrupt' : `So far${turns ? ` · ${turns} turns` : ''}`;
  const heading = over ? (isYou(p) ? 'You win!' : `${state.names[p]} wins`)
    : kind ? `${isYou(p) ? 'You are' : `${state.names[p]} is`} out, in ${ordinal(order.indexOf(p) + 1)} place` : `${isYou(p) ? 'You lead' : `${state.names[p]} leads`}`;
  const sub = over ? (stopped ? `Richest ${byRounds ? `after ${state.round} rounds` : 'when the clock ran out'}, with ${money(netWorth(state, p))}.` : `The last one left on the streets of Bengaluru, with ${money(netWorth(state, p))}.`)
    : kind ? 'The others play on: watch how it ends, or start again.' : `With ${money(netWorth(state, p))} in cash, property and buildings.`;
  const v = summaryView();
  const canRestart = !room || hosting;
  const actions = over ? `<button type="button" data-action="close">Close</button>${canRestart ? '<button type="button" class="primary" data-action="new-game">New game</button>' : ''}`
    : kind ? `${canRestart ? '<button type="button" data-action="new-game">New game</button>' : ''}<button type="button" class="primary" data-action="close">Keep watching</button>`
      : '<button type="button" class="primary" data-action="close">Back to game</button>';
  dialog(`<span class="sm-head"><img src="${piece(p)}" alt=""><span><small>${esc(kicker)}</small>${esc(heading)}<small>${esc(sub)}</small></span></span>`,
    `<div class="tabs sm-tabs">${tabsFor(v).map(([t, label]) => `<button type="button" data-sm="${t}" aria-pressed="${t === summaryTabNow}">${label}</button>`).join('')}</div><div class="sm-body">${summaryTab(summaryTabNow, v)}</div>`,
    actions, 'sm-sheet');
}

/** The game that last reported its end, so a finished game is counted once. */
let finished = -1;
function finishGame() {
  if (finished === gameId) return;
  finished = gameId;
  if (room) {
    const winner = owners[state.winner];
    if (hosting) room.send({ type: 'result', winners: winner ? [winner] : [] });
    return;
  }
  const people = computer.flatMap((c, p) => (c ? [] : [p]));
  if (people.length === 1) recordResult('silk-board', state.winner === people[0] ? 'win' : 'loss');
}

// ---- Moves ----

/**
 * The roll being played out: whose, and which stage. While it is set the board's centre shows the
 * dice and the token walks; the rest of the page waits.
 */
let rolling: { p: number } | null = null;

/** Applies `action` for `player`, animating a roll, then redraws. False (nothing changed) when the rules refuse it. */
async function perform(player: number, action: Action): Promise<boolean> {
  const before = state.pos[player];
  const wasJailed = state.jail[player] >= 0;
  const lines: string[] = [];
  if (!act(state, player, action, Date.now(), lines)) return false;
  log.push(...lines);
  broadcast(action.type === 'roll' ? { player, before, wasJailed } : undefined);
  if (action.type === 'roll') {
    const id = gameId;
    await animateRoll(player, before, wasJailed);
    if (id !== gameId) return true;
  }
  render();
  return true;
}

/** Lets computers act, one action at a time with a pause between, until a person must act or the game ends. */
async function pump() {
  const id = gameId;
  while (id === gameId && playing && state.phase !== 'over') {
    const p = whoActs(state);
    if (!computer[p]) break;
    await wait(state.phase === 'auction' ? 420 : 650);
    while (paused && id === gameId) await sleep(250);
    if (id !== gameId) return;
    await perform(p, computers(state, p, Date.now()));
  }
}

/** A person's tap: apply it (or send it to the host), then let computers take over if it is their turn. */
async function personDoes(action: Action) {
  if (busy || !playing) return;
  const p = whoActs(state);
  if (!controls(p)) return;
  if (paused) { toast('Waiting for everyone to be back'); return; }
  if (room && !hosting) { room.send({ type: 'command', command: { action } }); return; }
  if (await perform(p, action)) pump();
  else toast('That is not allowed right now');
}

/** After doubles: ends the roll's follow-up and throws the extra roll, as one tap. */
async function rollAgain() {
  const p = whoActs(state);
  await personDoes({ type: 'end-turn' });
  if (room && !hosting) { personDoes({ type: 'roll' }); return; }
  if (state.phase === 'roll' && whoActs(state) === p && !state.trade) await personDoes({ type: 'roll' });
}

// ---- The roll on the board: dice in the centre, then the token hopping round ----

/** Pips on a die face, as cells of a 3 × 3 grid. */
const PIPS: Record<number, number[]> = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
const dieFace = (v: number) => Array.from({ length: 9 }, (_, k) => `<i${PIPS[v].includes(k) ? ' class="on"' : ''}></i>`).join('');

/**
 * Plays out a roll the rules have already applied: the dice, the token's walk to where they sent
 * it, the card it drew there, and any move the card or a trip to Silk Board made after.
 */
async function animateRoll(p: number, before: number, wasJailed: boolean) {
  busy = true;
  rolling = { p };
  const id = gameId;
  try {
    shownPos = Array.from(state.pos);
    shownPos[p] = before;
    focus = -1;
    if (mode !== 'board') mode = 'board';
    root.dataset.mode = mode;
    drawTiles();
    drawFooter();
    const [a, b] = state.dice!;
    center.innerHTML = turnScene(before, `<h2>${esc(isYou(p) ? 'You roll' : `${state.names[p]} rolls`)}</h2><div class="roll-dice"><span class="die">${dieFace(1)}</span><span class="die">${dieFace(1)}</span></div><p class="total">&nbsp;</p>`, 'rolling');
    const dice = [...center.querySelectorAll<HTMLElement>('.die')];
    const throwMs = Math.max(240, 720 * pace);
    if (!reduceMotion) {
      dice.forEach((d, k) => d.animate([{ transform: 'translateY(-30%) rotate(-200deg) scale(.7)' }, { transform: 'translateY(4%) rotate(12deg) scale(1.05)', offset: 0.8 }, { transform: 'none' }], { duration: throwMs + k * 60, easing: 'cubic-bezier(.2,.8,.3,1)' }));
      const t0 = performance.now();
      while (performance.now() - t0 < throwMs && id === gameId) {
        dice.forEach((d) => { d.innerHTML = dieFace(1 + Math.floor(Math.random() * 6)); });
        await sleep(70);
      }
    }
    if (id !== gameId) return;
    dice[0].innerHTML = dieFace(a);
    dice[1].innerHTML = dieFace(b);
    const total = center.querySelector('.total');
    if (total) total.innerHTML = `<b>${a + b}</b>${a === b ? ' · Doubles!' : ''}`;
    await wait(280);
    const to = state.pos[p];
    const landed = (before + a + b) % N_SPACES;
    const jailed = state.jail[p] >= 0;
    if (to === before && wasJailed) { await wait(300); return; }
    // A third double sends the player straight to Silk Board without moving by the dice.
    if (jailed && !wasJailed && KIND[landed] !== K.card && KIND[landed] !== K.goToJail) { await jump(p, before, to); return; }
    if (landed !== before) await hop(p, before, landed);
    if (id !== gameId) return;
    if (state.cardIndex >= 0 && KIND[landed] === K.card) {
      const card = DECKS[state.cardDeck][state.cardIndex];
      const deck = state.cardDeck === 0 ? 'kismat' : 'lottery';
      center.innerHTML = turnScene(landed, `<div class="drawn ${deck}"><small>${deck === 'kismat' ? 'Kismat' : 'Lottery'}</small><p>${esc(card.text)}</p></div>`, 'card');
      if (!reduceMotion) center.querySelector('.drawn')?.animate([{ transform: 'rotateY(80deg) scale(.8)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 380, easing: 'cubic-bezier(.2,.9,.3,1.2)' });
      await wait(computer[p] ? 1500 : 1300);
    }
    if (id !== gameId) return;
    if (to !== landed) {
      const card = state.cardIndex >= 0 ? DECKS[state.cardDeck][state.cardIndex] : null;
      if (jailed || card?.effect.kind === 'move-by') await jump(p, landed, to);
      else await hop(p, landed, to);
    }
  } finally {
    if (id === gameId) {
      rolling = null;
      busy = false;
      shownPos = Array.from(state.pos);
      board.querySelector('.runner')?.remove();
    }
  }
}

/** The centre of tile `n` in the board's coordinates. */
function tileCentre(n: number) {
  const el = tiles.querySelector<HTMLElement>(`[data-tile="${n}"]`)!;
  return { x: el.offsetLeft + el.offsetWidth / 2, y: el.offsetTop + el.offsetHeight / 2, w: el.offsetWidth };
}

/** The token of player `p`, lifted off its tile to move: drawn over the board until the roll ends. */
function runner(p: number, from: number) {
  board.querySelector('.runner')?.remove();
  shownPos[p] = -1;
  drawTiles();
  const img = document.createElement('img');
  img.className = 'runner';
  img.src = piece(p);
  img.alt = '';
  const c = tileCentre(from);
  img.style.width = `${c.w * 1.25}px`;
  img.style.transform = `translate(${c.x}px, ${c.y}px)`;
  board.append(img);
  return img;
}

/** Walks player `p`'s token forward one space at a time from `from` to `to`. */
async function hop(p: number, from: number, to: number) {
  const img = runner(p, from);
  const id = gameId;
  const step = Math.max(28, (computer[p] ? 130 : 160) * pace);
  for (let at = from; at !== to && id === gameId;) {
    const next = (at + 1) % N_SPACES;
    const a = tileCentre(at), b = tileCentre(next);
    if (!reduceMotion) {
      await img.animate([
        { transform: `translate(${a.x}px, ${a.y}px)` },
        { transform: `translate(${(a.x + b.x) / 2}px, ${(a.y + b.y) / 2 - a.w * 0.45}px) scale(1.12)`, offset: 0.5 },
        { transform: `translate(${b.x}px, ${b.y}px)` },
      ], { duration: step, easing: 'ease-in-out' }).finished.catch(() => {});
    }
    img.style.transform = `translate(${b.x}px, ${b.y}px)`;
    at = next;
  }
  settle(p, to);
}

/** Moves player `p`'s token straight from `from` to `to` in one arc (a trip to Silk Board, a card's move back). */
async function jump(p: number, from: number, to: number) {
  const img = runner(p, from);
  const a = tileCentre(from), b = tileCentre(to);
  if (!reduceMotion) {
    await img.animate([
      { transform: `translate(${a.x}px, ${a.y}px)` },
      { transform: `translate(${(a.x + b.x) / 2}px, ${Math.min(a.y, b.y) - a.w * 1.6}px) scale(1.4)`, offset: 0.5 },
      { transform: `translate(${b.x}px, ${b.y}px)` },
    ], { duration: Math.max(260, 620 * pace), easing: 'ease-in-out' }).finished.catch(() => {});
  }
  settle(p, to);
}

/** Puts the moving token back on tile `n`. */
function settle(p: number, n: number) {
  board.querySelector('.runner')?.remove();
  shownPos[p] = n;
  drawTiles();
}

// ---- Taps ----

root.addEventListener('input', (e) => {
  const el = e.target as HTMLInputElement;
  if (el.dataset.cash === undefined) return;
  const j = Number(el.dataset.cash);
  cashDraft[j] = Math.min(Number(el.max), Math.max(0, Math.floor(Number(el.value) || 0)));
  if (el.value && Number(el.value) !== cashDraft[j]) el.value = String(cashDraft[j]);
  updateOffer();
});

root.addEventListener('click', (e) => {
  const button = (e.target as Element).closest('button');
  if (!button || button.disabled) return;
  const d = button.dataset;
  if (d.action === 'leave') { leave(); return; }
  if (button.closest('#setup')) return;
  if (!playing || !state) return;
  if (d.act) {
    sheet.close();
    if (d.act === 'roll-again') { rollAgain(); return; }
    if (d.act === 'withdraw') { personDoesAs(state.trade?.from ?? -1, { type: 'reject' }); return; }
    if (d.act === 'bid') { personDoes({ type: 'bid', amount: bidDraft }); return; }
    personDoes({ type: d.act } as Action);
    return;
  }
  if (d.tool) {
    sheet.close();
    if (isTool(d.tool)) { if (mode === d.tool) { mode = 'board'; render(); } else openTool(d.tool); }
    return;
  }
  if (d.offer) {
    if (performance.now() < offerAwake) return;
    if (d.offer === 'counter') counterOffer();
    else { mode = 'board'; personDoes({ type: d.offer as 'accept' | 'reject' }); }
    return;
  }
  if (d.bid || d.raise) {
    const turn = state.auctionTurn;
    const min = Math.max(state.auctionMin, state.auctionBid + 1);
    bidDraft = d.raise ? raiseTo(Number(d.raise)) : bidDraft + Number(d.bid);
    bidDraft = Math.max(min, Math.min(state.cash[turn] ?? 0, bidDraft));
    drawCentre();
    return;
  }
  if (d.change !== undefined) { toggleChange(Number(d.change)); return; }
  if (d.tile !== undefined) { tapTile(Number(d.tile)); return; }
  if (d.player !== undefined) { tapPlayer(Number(d.player)); return; }
  if (d.inspect !== undefined) {
    sheet.close();
    selected = Number(d.inspect);
    focus = -1;
    if (mode !== 'auction' && mode !== 'offer') mode = 'inspect';
    render();
    return;
  }
  if (d.partner !== undefined) { sheet.close(); startTrade(Number(d.partner), d.request ? Number(d.request) : undefined); return; }
  if (d.deed !== undefined) { picks.delete(Number(d.deed)); updateOffer(); drawTiles(); return; }
  if (d.pass !== undefined) {
    const j = Number(d.pass), p = j ? partner : tradeMe();
    passDraft[j] = (passDraft[j] + 1) % (state.passes[p] + 1);
    center.innerHTML = tradeView();
    updateOffer();
    return;
  }
  if (d.sm) { summaryTabNow = d.sm as SummaryTab; sheet.querySelector('.sm-body')!.innerHTML = summaryTab(summaryTabNow, summaryView()); sheet.querySelectorAll<HTMLElement>('[data-sm]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sm === d.sm))); return; }
  if (d.speed) { setPace(Number(d.speed)); sheet.close(); return; }
  switch (d.action) {
    case 'close': sheet.close(); break;
    case 'dismiss': mode = countering ? 'offer' : 'board'; countering = null; focus = -1; render(); break;
    case 'trade':
      sheet.close();
      if (mode === 'trade' || mode === 'review') { mode = countering ? 'offer' : 'board'; countering = null; render(); break; }
      startTrade(focus >= 0 && focus !== tradeMe() ? focus : state.owner[selected] >= 0 && state.owner[selected] !== tradeMe() ? state.owner[selected] : partner);
      break;
    case 'clear': picks.clear(); cashDraft = [0, 0]; passDraft = [0, 0]; center.querySelectorAll<HTMLInputElement>('[data-cash]').forEach((i) => { i.value = ''; }); updateOffer(); drawTiles(); break;
    case 'review': mode = 'review'; render(); break;
    case 'edit': mode = 'trade'; render(); break;
    case 'send': {
      const action = tradeAction();
      const me = tradeMe();
      mode = 'board';
      countering = null;
      picks.clear();
      personDoesAs(me, action);
      break;
    }
    case 'select-all': {
      const tool = mode as Tool, p = manager();
      if (toolChoices.every((n) => pending.has(n))) pending.clear();
      else for (const n of toolChoices) if (!pending.has(n) && canAdd(tool, p, n)) pending.set(n, 1);
      render();
      break;
    }
    case 'apply': applyTool(); break;
    case 'menu': openMenu(); break;
    case 'speed': openSpeed(); break;
    case 'log': openLog(); break;
    case 'sets': sheet.close(); mode = 'sets'; render(); break;
    case 'credits': dialog('Vehicle credits', $('#credits').innerHTML); break;
    case 'summary': openSummary(state.phase === 'over' ? 'over' : myOut() >= 0 ? `out:${myOut()}` : ''); break;
    case 'odds': oddsOn = !oddsOn; rememberSetup(SETUP_GAME, { odds: oddsOn } satisfies Partial<SavedSetup>); render(); openMenu(); break;
    case 'rules': openRules(); break;
    case 'bankrupt':
      dialog('Go bankrupt?', `<p>${esc(state.names[whoActs(state)])} leaves the game. ${state.debtTo >= 0 ? `${esc(state.names[state.debtTo])} takes everything you own.` : 'The bank takes everything you own.'}</p>`,
        '<button type="button" data-action="close">Keep playing</button><button type="button" class="primary danger" data-action="confirm-bankrupt">Go bankrupt</button>');
      break;
    case 'confirm-bankrupt': sheet.close(); personDoes({ type: 'bankrupt' }); break;
    case 'new-game': sheet.close(); toSetup(); break;
    case 'confirm-leave': sheet.close(); toSetup(); break;
  }
});

/** A tap acting for player `p` specifically (a trade's sender), which `personDoes` would take for whoever acts. */
async function personDoesAs(p: number, action: Action) {
  if (busy || !controls(p)) return;
  if (paused) { toast('Waiting for everyone to be back'); return; }
  if (room && !hosting) { room.send({ type: 'command', command: { action, as: p } }); return; }
  if (await perform(p, action)) pump();
  else toast('That offer does not work');
}

function tapTile(n: number) {
  if (isTool(mode)) { toggleChange(n); return; }
  if (mode === 'trade' || mode === 'review') {
    if (!tradableBy(tradeMe(), n) && !tradableBy(partner, n)) return;
    if (mode === 'review') mode = 'trade';
    if (!picks.delete(n)) picks.add(n);
    render();
    return;
  }
  if (mode === 'auction' || mode === 'offer') return;
  focus = -1;
  // A second tap on the deed being shown goes back to the turn.
  if (mode === 'inspect' && selected === n) mode = 'board';
  else { selected = n; mode = 'inspect'; }
  render();
}

function tapPlayer(p: number) {
  sheet.close();
  if (mode === 'trade' || mode === 'review') {
    if (!countering && p !== tradeMe() && !state.out[p]) startTrade(p);
    return;
  }
  if (mode === 'auction' || mode === 'offer') return;
  if (focus === p && mode === 'portfolio') { focus = -1; mode = 'board'; }
  else { focus = p; mode = 'portfolio'; }
  render();
}

// ---- The sheet: menu, speed, log, rules, confirmations and the summary ----

function dialog(heading: string, body: string, actions = '', kind = '') {
  sheet.className = kind;
  sheet.innerHTML = `<header><h2 id="sheet-title">${heading}</h2><button type="button" aria-label="Close" data-action="close">${icon('close')}</button></header><div class="scroll">${body}</div>${actions ? `<div class="actions">${actions}</div>` : ''}`;
  if (!sheet.open) sheet.showModal();
}
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });

function openMenu() {
  const left = bankLeft(state);
  const bank = left.flats === null && left.towers === null ? 'Unlimited' : `${left.flats ?? '∞'} flats · ${left.towers ?? '∞'} towers left`;
  const pot = state.rules.park === 'pot' ? `<p class="line"><span>Cubbon Park jackpot</span><b>${money(state.pot)}</b></p>` : '';
  dialog('Silk Board', `
    <button type="button" class="line" data-action="sets"><span>Property sets</span>${icon('next')}</button>
    <button type="button" class="line" data-action="log"><span>Game log</span>${icon('next')}</button>
    <button type="button" class="line" data-action="summary"><span>${state.phase === 'over' ? 'Game summary' : 'Standings so far'}</span>${icon('next')}</button>
    <button type="button" class="line" data-action="odds" role="switch" aria-checked="${oddsOn}"><span>Win chances<small>Each player's chance of winning, on their card and in trades</small></span><i class="switch"></i></button>
    <button type="button" class="line" data-action="speed"><span>Game speed</span><b>${SPEEDS.find((s) => s.v === pace)!.name}</b></button>
    <button type="button" class="line" data-action="rules"><span>This game's rules</span>${icon('next')}</button>
    <p class="line"><span>Buildings in the bank</span><b>${bank}</b></p>${pot}
    <button type="button" class="line" data-action="credits"><span>Vehicle credits</span>${icon('next')}</button>
    <button type="button" class="line" data-action="leave"><span>${state.phase === 'over' ? 'New game' : 'Leave game'}</span>${icon('next')}</button>`);
}

function openSpeed() {
  dialog('Game speed', `<p>How fast dice, moves and the computers' turns play out.</p><div class="tabs">${SPEEDS.map((s) => `<button type="button" data-speed="${s.v}" aria-pressed="${s.v === pace}">${s.name}</button>`).join('')}</div>`);
}

function openLog() {
  dialog('Game log', `<ol class="log">${log.slice(-200).reverse().map((l) => {
    const p = subjectOf(l);
    return `<li>${p >= 0 ? car(p) : '<span class="car"></span>'}<span>${esc(l)}</span></li>`;
  }).join('')}</ol>`);
}

function openRules() {
  const r = state.rules;
  const end = r.end.kind === 'last' ? 'Last one standing' : r.end.kind === 'time' ? `Timed: richest after ${r.end.minutes} minutes` : `Richest after ${r.end.rounds} rounds`;
  const bank = r.bank.flats === null ? 'Unlimited buildings' : `${r.bank.flats} flats and ${r.bank.towers} towers`;
  const rows: [string, string][] = [
    ['Game length', end],
    ['Computers', computer.some(Boolean) ? level[0].toUpperCase() + level.slice(1) : 'None'],
    ['Bank', bank],
    ['Cubbon Park', HINTS[r.park]],
    ['Bank runs short', HINTS[`shortage-${r.shortage}`]],
    ['Bankrupt to a player', HINTS[`btp-${r.bankruptToPlayer}`]],
    ['Bankrupt to the bank', HINTS[`btb-${r.bankruptToBank}`]],
    ['Passing Majestic', `Collect ${money(SALARY)}`],
    ['Silk Board', `Pay ${money(JAIL_FINE)}, use a pass, or roll doubles within ${JAIL_TURNS} tries`],
  ];
  dialog("This game's rules", rows.map(([k, v]) => `<p class="rule"><b>${k}</b><span>${esc(v)}</span></p>`).join(''));
}

// ---- Setup ----

/**
 * A setup row. `colour` is the colour id the player chose, or '' to take their token's own
 * colour (see `assignColours`); `owner` is the room person who plays it (Play with friends only).
 */
type Seat = { kind: 'person' | 'computer' | 'off'; name: string; token: string; colour: string; owner?: string };
const seats: Seat[] = [
  { kind: 'person', name: 'Player 1', token: 'auto', colour: '' },
  { kind: 'computer', name: COMPUTER_NAMES.bike, token: 'bike', colour: '' },
  { kind: 'computer', name: COMPUTER_NAMES.convertible, token: 'convertible', colour: '' },
  { kind: 'off', name: 'Player 4', token: 'mpv', colour: '' },
  { kind: 'off', name: 'Player 5', token: 'sedan', colour: '' },
  { kind: 'off', name: 'Player 6', token: 'bus', colour: '' },
];
const form = $<HTMLFormElement>('#setup');
const seatsEl = $('#seats');
const active = () => seats.filter((s) => s.kind !== 'off');
const seatColours = () => assignColours(active());
/** A name the page gave (not one typed), so it may follow the seat's kind and token. */
const givenName = (name: string) => /^(Player|Computer) \d+$/.test(name) || Object.values(COMPUTER_NAMES).includes(name);

/** Redraws the seat rows: each in the colour it will play in, a token or colour another seat holds greyed out. */
function renderSeats() {
  let k = 0;
  const seated = active().length;
  const colours = seatColours();
  seatsEl.innerHTML = seats.map((seat, i) => {
    if (seat.kind === 'off') return '';
    const mine = colours[k++];
    const others = seats.filter((s, j) => j !== i && s.kind !== 'off');
    const taken = new Set(others.map((s) => s.token));
    const chosen = new Set(others.map((s) => s.colour).filter(Boolean));
    const held = !!seat.owner;
    const kind = room
      ? `<span class="room-kind">${held ? (seat.owner === self ? 'You' : 'Friend') : 'Computer'}</span>`
      : `<span class="tabs kind" role="radiogroup" aria-label="Who plays">${(['person', 'computer'] as const).map((kd) =>
        `<label><input type="radio" name="kind-${i}" value="${kd}" ${kd === seat.kind ? 'checked' : ''}/><span>${kd === 'person' ? 'Person' : 'Computer'}</span></label>`).join('')}</span>`;
    return `<li class="seat" style="--c:${colourById(mine).hex}">
      <img class="seat-piece" src="${pieceSrc(seat.token, mine)}" alt="">
      <input class="seat-name" name="name-${i}" maxlength="18" value="${esc(seat.name)}" aria-label="Player name" autocomplete="off" ${held ? 'readonly' : ''}>
      ${kind}
      <button type="button" class="seat-remove" data-remove="${i}" aria-label="Remove ${esc(seat.name)}" ${seated <= 2 || held ? 'hidden' : ''}>${icon('close')}</button>
      <span class="token-pick" role="radiogroup" aria-label="Vehicle">${TOKENS.map((t) =>
        `<label title="${TOKEN_NAMES[t]}"><input type="radio" name="token-${i}" value="${t}" ${t === seat.token ? 'checked' : ''} ${taken.has(t) ? 'disabled' : ''}><img src="${pieceSrc(t, mine)}" alt="${TOKEN_NAMES[t]}"></label>`).join('')}</span>
      <span class="colour-pick" role="radiogroup" aria-label="Colour">${PLAYER_COLOURS.map((c) =>
        `<label title="${c.name}" style="--swatch:${c.hex}"><input type="radio" name="colour-${i}" value="${c.id}" ${c.id === mine ? 'checked' : ''} ${chosen.has(c.id) ? 'disabled' : ''} aria-label="${c.name}"></label>`).join('')}</span>
    </li>`;
  }).join('');
  $<HTMLButtonElement>('#add-seat').hidden = seated >= seats.length;
  $('#level-section').hidden = !seats.some((s) => s.kind === 'computer');
}

const HINTS: Record<string, string> = {
  last: 'Play until everyone else is bankrupt.',
  time: 'When time runs out, the richest player wins: cash plus what their property and buildings would fetch.',
  rounds: 'A round is over when everyone still in has had a turn. After the last round, the richest player wins.',
  none: 'A free rest, nothing more.',
  pot: 'Taxes, fines and repair bills pile up in the park, and whoever lands there takes the lot.',
  bonus: `Landing in the park pays ${money(PARK_BONUS)}.`,
  classic: '32 flats and 12 towers, as in the classic game. When they run out, nobody can build until someone sells.',
  unlimited: 'The bank never runs out: build as much as you can afford.',
  custom: 'Your own stock. A scarce bank makes buildings a race; a tower gives four flats back to the bank.',
  'level-easy': 'Casual: buys and builds sensibly, now and then misjudges a deal, and never offers trades.',
  'level-medium': 'A sound game by the numbers: builds where rent pays, keeps cash for rent, trades to complete groups.',
  'level-hard': 'Trained by playing itself across every setup: judges when to buy, bid, build and trade best.',
  'shortage-auction': 'Classic: when more players could build than the bank has buildings left, each of the last ones goes to the highest bidder.',
  'shortage-first': 'Whoever builds first gets the last flats and towers.',
  'btp-classic': 'The creditor gets the cash, everything owned, and the buildings sold back at half price; they pay 10% interest on each mortgage they take over.',
  'btp-simple': 'The creditor gets the cash and everything owned; buildings are lost, and mortgages pass over free.',
  'btb-auction': 'Every property is auctioned at once, its mortgage cleared.',
  'btb-return': 'Properties go back to the bank, for anyone who lands on them to buy.',
};

function showHints() {
  const f = new FormData(form);
  $('#end-hint').textContent = HINTS[String(f.get('end'))];
  $('#level-hint').textContent = HINTS[`level-${f.get('level')}`];
  $('#park-hint').textContent = HINTS[String(f.get('park'))];
  $('#bank-hint').textContent = HINTS[String(f.get('bank'))];
  $('#shortage-hint').textContent = HINTS[`shortage-${f.get('shortage')}`] + (f.get('bank') === 'unlimited' ? ' (An unlimited bank never runs short.)' : '');
  $('#btp-hint').textContent = HINTS[`btp-${f.get('bankruptToPlayer')}`];
  $('#btb-hint').textContent = HINTS[`btb-${f.get('bankruptToBank')}`];
  const changed = [f.get('park') !== 'none', f.get('shortage') !== 'auction', f.get('bankruptToPlayer') !== 'classic', f.get('bankruptToBank') !== 'auction'].filter(Boolean).length;
  $('#adv-summary').textContent = changed ? `${changed} change${changed > 1 ? 's' : ''} from classic` : 'Classic';
  $('#bank-custom').hidden = f.get('bank') !== 'custom';
  $('#minutes').hidden = f.get('end') !== 'time';
  $('#rounds').hidden = f.get('end') !== 'rounds';
  $('#minutes-custom').hidden = f.get('end') !== 'time' || f.get('minutes') !== 'custom';
  $('#rounds-custom').hidden = f.get('end') !== 'rounds' || f.get('rounds') !== 'custom';
}

/** How the game chosen in setup ends; a custom length is clamped to its input's range. */
function endRule(f: FormData): Rules['end'] {
  const length = (preset: string, custom: string, min: number, max: number) => {
    const v = f.get(preset) === 'custom' ? Math.floor(Number(f.get(custom))) : Number(f.get(preset));
    return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : min;
  };
  if (f.get('end') === 'time') return { kind: 'time', minutes: length('minutes', 'minutes-custom', 5, 600) };
  if (f.get('end') === 'rounds') return { kind: 'rounds', rounds: length('rounds', 'rounds-custom', 1, 500) };
  return { kind: 'last' };
}

/** The bank chosen in setup: classic, unlimited (null) or the custom counts, clamped to what the board can hold. */
function bankRule(f: FormData): Rules['bank'] {
  const kind = f.get('bank');
  if (kind === 'unlimited') return { flats: null, towers: null };
  if (kind !== 'custom') return CLASSIC_BANK;
  const n = (name: string, max: number) => Math.max(0, Math.min(max, Math.floor(Number(f.get(name)) || 0)));
  return { flats: n('bank-flats', MAX_FLATS), towers: n('bank-towers', MAX_TOWERS) };
}

/** Saves the setup form as it stands, so the next visit starts from it; a room's setup is never saved. */
function saveSetup() {
  if (room) return;
  const fields: Record<string, string> = {};
  for (const [k, v] of new FormData(form)) if (!/^(kind|token|colour|name)-|^level$/.test(k)) fields[k] = String(v);
  rememberSetup(SETUP_GAME, { seats: seats.map(({ owner: _, ...s }) => s), fields } satisfies Partial<SavedSetup>);
}
/** The first person seat: whoever holds this device, named with the name every game shares. */
const ownSeat = () => seats.findIndex((s) => s.kind === 'person');
/** Fills the setup form from the saved setup, skipping values that no longer fit, then gives the first person the shared name. */
function restoreSetup() {
  restoreSeats();
  const own = myName().slice(0, 18);
  if (own && ownSeat() >= 0) seats[ownSeat()].name = own;
}
function restoreSeats() {
  if (!Array.isArray(remembered.seats) || remembered.seats.length !== seats.length) return;
  remembered.seats.forEach((s, i) => {
    if (!s || !['person', 'computer', 'off'].includes(s.kind) || !(TOKENS as readonly string[]).includes(s.token)) return;
    seats[i] = { kind: s.kind, name: String(s.name).slice(0, 18), token: s.token, colour: PLAYER_COLOURS.some((c) => c.id === s.colour) ? s.colour : '' };
  });
  if (active().length < 2 || new Set(active().map((s) => s.token)).size !== active().length) return;
  for (const [k, v] of Object.entries(remembered.fields ?? {})) {
    const el = form.elements.namedItem(k);
    if (el instanceof RadioNodeList) { for (const r of el) if (r instanceof HTMLInputElement && r.value === v) r.checked = true; }
    else if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) el.value = v;
  }
}

form.querySelectorAll<HTMLButtonElement>('[data-bank]').forEach((b) => b.addEventListener('click', () => {
  const input = $<HTMLInputElement>(`#bank-${b.dataset.bank}`);
  input.value = String(Math.max(0, Math.min(Number(input.max), (Number(input.value) || 0) + Number(b.dataset.by))));
}));
form.addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement;
  const [field, at] = input.name.split('-');
  const i = Number(at);
  if (field === 'kind') {
    const seat = seats[i];
    if (givenName(seat.name)) {
      const n = seats.filter((s, j) => j < i && s.kind === 'person').length + 1;
      seat.name = input.value === 'person' ? `Player ${n}` : COMPUTER_NAMES[seat.token];
    }
    seat.kind = input.value as Seat['kind'];
    renderSeats();
  } else if (field === 'token') {
    const seat = seats[i];
    if (seat.kind === 'computer' && givenName(seat.name)) seat.name = COMPUTER_NAMES[input.value];
    seat.token = input.value;
    renderSeats();
  } else if (field === 'colour') { seats[i].colour = input.value; renderSeats(); }
  else if (field === 'name') {
    seats[i].name = input.value.trim() || `Player ${i + 1}`;
    if (i === ownSeat()) setMyName(input.value);
  } else {
    if (field === 'level') {
      level = input.value as Level;
      if (!room) rememberSetup(SETUP_GAME, { level } satisfies Partial<SavedSetup>);
      if (level === 'hard') loadNet();
    }
    showHints();
  }
  saveSetup();
});
$('#add-seat').addEventListener('click', () => {
  const i = seats.findIndex((s) => s.kind === 'off');
  if (i < 0) return;
  const used = new Set(active().map((s) => s.token));
  seats[i].kind = 'computer';
  if (used.has(seats[i].token)) seats[i].token = TOKENS.find((t) => !used.has(t))!;
  seats[i].name = COMPUTER_NAMES[seats[i].token];
  renderSeats();
  saveSetup();
});
seatsEl.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-remove]');
  if (!b) return;
  seats[Number(b.dataset.remove)].kind = 'off';
  renderSeats();
  saveSetup();
});

form.addEventListener('submit', (e) => {
  e.preventDefault();
  if (room && !hosting) return;
  const f = new FormData(form);
  const rules: Rules = {
    end: endRule(f),
    park: f.get('park') as Rules['park'],
    bank: bankRule(f),
    shortage: f.get('shortage') as Rules['shortage'],
    bankruptToPlayer: f.get('bankruptToPlayer') as Rules['bankruptToPlayer'],
    bankruptToBank: f.get('bankruptToBank') as Rules['bankruptToBank'],
  };
  saveSetup();
  const players = active();
  const colours = seatColours();
  state = newGame(players.map((s, k) => ({ name: s.name, token: s.token, colour: colours[k] })), rules, (Math.random() * 2 ** 31) | 0, Date.now(), true);
  computer = players.map((s) => s.kind === 'computer');
  owners = players.map((s) => (s.kind === 'person' && s.owner) || '');
  log = [`${state.names[0]} goes first.`];
  if (midgame) log = skipAhead(midgame);
  match = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  beginPlay(true);
});

/**
 * `?midgame=20` (with `?debug`, or on the dev server) starts the game set up on the page 20 rounds
 * in, every seat played by a Medium computer until then, so the board already has owners,
 * buildings and mortgages; `&players=6` seats computers up to that many players.
 */
const params = new URLSearchParams(location.search);
const debug = import.meta.env.DEV || params.has('debug');
const midgame = debug && params.has('midgame') ? Math.max(1, Number(params.get('midgame')) || 20) : 0;

/** Plays `rounds` rounds of `state` with computers in every seat, stopping at a person's roll. Returns the log's last lines. */
function skipAhead(rounds: number): string[] {
  const start = toPlain(state);
  const person = computer.findIndex((c) => !c);
  if (person < 0) return log;
  const now = Date.now();
  for (let attempt = 0; attempt < 20; attempt++) {
    const s = fromPlain(start);
    s.seed = (Math.random() * 2 ** 31) | 0;
    const bots = makeComputers('medium', s.out.length);
    const lines: string[] = [];
    for (let n = 0; n < 20_000 && s.phase !== 'over'; n++) {
      const p = whoActs(s);
      if (s.round >= rounds && p === person && s.phase === 'roll' && !s.trade && s.jail[p] < 0) { state = s; return lines.slice(-60); }
      if (!act(s, p, bots(s, p, now), now, lines)) act(s, p, randomAction(s, p), now, lines);
    }
  }
  return log;
}

/** Shows the board for `state` (new, restored or a host's snapshot) and, when `run`, lets computers start. */
async function beginPlay(run: boolean) {
  const id = ++gameId;
  summaryShown.clear();
  summaryTabNow = 'standings';
  if (run) computers = makeComputers(level, state.out.length, { model: level === 'hard' ? await loadNet() : null });
  if (id !== gameId) return;
  busy = false;
  rolling = null;
  playing = true;
  mode = 'board';
  focus = -1;
  countering = null;
  selected = state.pos[state.current];
  tags = makeTags(state.names);
  shownPos = Array.from(state.pos);
  cashShown = [];
  form.hidden = true;
  $('#table').hidden = false;
  root.scrollTop = 0;
  render();
  broadcast();
  if (run) pump();
}

/** Back from the game to setup. */
function toSetup() {
  gameId++;
  playing = false;
  busy = false;
  rolling = null;
  sheet.close();
  root.dataset.mode = 'setup';
  root.classList.remove('managing');
  $('#table').hidden = true;
  form.hidden = false;
  renderSeats();
  broadcast();
}

/** The header's back button: from setup to Pocket Arcade; from a game to setup, after asking while it is still on. */
function leave() {
  if (!playing) { location.href = '/'; return; }
  if (state.phase === 'over') { toSetup(); return; }
  if (room && !hosting) { toast('Only the host can end the game'); return; }
  dialog('Leave this game?', '<p>The game will be lost.</p>', '<button type="button" data-action="close">Keep playing</button><button type="button" class="primary danger" data-action="confirm-leave">Leave game</button>');
}

// ---- Play with friends ----
// In a room (src/multiplayer/room-frame.ts) the host's phone runs the game: its setup seats the
// room's people, its rules engine applies every move, and its computers play the empty seats.
// After each change it sends a snapshot: the whole state (a few kilobytes), the seat owners, the
// end of the log, and for a roll where the token started, so guests animate the same dice and
// walk. A guest's tap becomes a `command` the host checks: it counts only from the person whose
// seat is to act (or, to withdraw an offer, the seat that made it), and the rules refuse the rest.

/** What the host sends after every change; `state` is null while the host is setting up. */
interface Snapshot {
  v: 1;
  match: string;
  state: Record<string, unknown> | null;
  owners: string[];
  /** The last lines of the log, and how many lines the whole log has. */
  log: string[];
  logLength: number;
  /** Set when the change is a roll: who rolled, from which space, and whether from Silk Board. */
  roll?: { player: number; before: number; wasJailed: boolean };
  host: string;
}
const isSnapshot = (x: unknown): x is Snapshot => !!x && typeof x === 'object' && (x as Snapshot).v === 1 && Array.isArray((x as Snapshot).owners);
const SNAPSHOT_LOG = 200;
let hostName = '';

/** Host: sends the game (or that setup is open) to the guests. No-op outside a room or on a guest. */
function broadcast(roll?: Snapshot['roll']) {
  if (!room || !hosting) return;
  const snapshot: Snapshot = {
    v: 1, match, host: hostName,
    state: playing ? toPlain(state) : null,
    owners: playing ? owners : [],
    log: playing ? log.slice(-SNAPSHOT_LOG) : [],
    logLength: playing ? log.length : 0,
    roll,
  };
  room.send({ type: 'snapshot', snapshot, playing: playing ? [...new Set(owners.filter(Boolean))] : [] });
}

/** Host: the setup rows for the room's people (host first), then nothing else; computers can be added. */
function seatRoom(people: RoomPerson[]) {
  seats.forEach((seat, i) => {
    const person = people[i];
    seat.kind = person ? 'person' : 'off';
    seat.owner = person?.id;
    seat.name = person ? person.name.slice(0, 18) : `Player ${i + 1}`;
    seat.token = TOKENS[i];
    seat.colour = '';
  });
  renderSeats();
}

/** Host: a guest's move. Waits out the host's own animation so a quick tap is not lost. */
async function hostCommand(from: string, command: unknown) {
  const c = command as { action?: Action; as?: number } | null;
  const action = c?.action;
  if (!playing || !action || typeof action.type !== 'string') return;
  const id = gameId;
  while (busy && id === gameId) await sleep(50);
  if (id !== gameId || paused || state.phase === 'over') return;
  // Withdrawing an offer comes from its sender, who is not the one to act while it waits.
  const p = action.type === 'reject' && typeof c?.as === 'number' && state.trade?.from === c.as ? c.as : whoActs(state);
  if (p < 0 || owners[p] !== from) return;
  if (await perform(p, action)) pump();
}

/** Guest: snapshots in arrival order, played one at a time so each roll animates in turn. */
const inbox: Snapshot[] = [];
let draining = false;
async function drainInbox() {
  if (draining) return;
  draining = true;
  while (inbox.length) {
    const snap = inbox.shift()!;
    // Behind by more than a snapshot: skip straight to the newest without animating.
    if (inbox.length) continue;
    await showSnapshot(snap);
  }
  draining = false;
}

/** Guest: brings the board to a snapshot, animating its roll when the game was already showing. */
async function showSnapshot(snap: Snapshot) {
  hostName = snap.host || hostName;
  if (!snap.state) {
    if (playing) toSetup();
    match = '';
    showRoomNote();
    return;
  }
  const fresh = snap.match !== match || !playing;
  state = fromPlain(snap.state);
  owners = snap.owners;
  computer = owners.map((o) => !o);
  log = snap.log;
  if (fresh) { match = snap.match; await beginPlay(false); return; }
  if (snap.roll) {
    const id = gameId;
    await animateRoll(snap.roll.player, snap.roll.before, snap.roll.wasJailed);
    if (id !== gameId) return;
  }
  shownPos = Array.from(state.pos);
  render();
}

/** The line under the setup heading: who sets up, for a guest; who plays, for the host. */
function showRoomNote() {
  const note = $('#room-note');
  note.hidden = false;
  note.textContent = hosting
    ? 'Choose everyone’s vehicle and the rules. Add computers for more players.'
    : `Waiting for ${hostName || 'the host'} to choose the vehicles and rules…`;
}

room = roomLink({
  init(message) {
    hosting = message.hosting;
    self = message.self;
    hostName = message.people[0]?.name ?? '';
    root.classList.toggle('guest', !hosting);
    const restore = message.restore;
    if (hosting && isSnapshot(restore) && restore.state) {
      state = fromPlain(restore.state);
      owners = restore.owners;
      computer = owners.map((o) => !o);
      log = restore.log;
      match = restore.match;
      seatRoom(message.people);
      beginPlay(true);
    } else if (hosting) seatRoom(message.people);
    showRoomNote();
  },
  command(message) { if (hosting) hostCommand(message.from, message.command); },
  snapshot(message) {
    if (hosting || !isSnapshot(message.snapshot)) return;
    inbox.push(message.snapshot);
    drainInbox();
  },
  pause() { paused = true; },
  resume() { paused = false; },
  replace(message) {
    // Gone for good: a computer takes over their seat.
    seats.forEach((seat) => { if (seat.owner === message.id) { seat.owner = undefined; seat.kind = 'computer'; } });
    renderSeats();
    if (!playing) return;
    owners = owners.map((o) => (o === message.id ? '' : o));
    computer = owners.map((o) => !o);
    broadcast();
    render();
    pump();
  },
  reseat(message) {
    seats.forEach((seat) => { if (seat.owner === message.from) seat.owner = message.to; });
    owners = owners.map((o) => (o === message.from ? message.to : o));
    broadcast();
  },
  end() { gameId++; },
});

if (room) {
  // The room sizes its frame to the page; the game fills a fixed height that fits the room's screen.
  const fit = () => { document.body.style.height = `${Math.round(Math.max(480, Math.min(1400, window.parent.innerHeight - 24)))}px`; };
  fit();
  window.parent.addEventListener('resize', fit);
} else restoreSetup();
const savedLevel = form.querySelector<HTMLInputElement>(`input[name="level"][value="${level}"]`);
if (savedLevel) savedLevel.checked = true;
renderSeats();
showHints();

if (midgame && !room) {
  const want = Number(params.get('players')) || 0;
  while (active().length < Math.min(6, want)) $('#add-seat').click();
  form.requestSubmit();
}

if (debug) Object.assign(window, { silk: { get state() { return state; }, get mode() { return mode; }, get busy() { return busy; }, render, setPace } });
