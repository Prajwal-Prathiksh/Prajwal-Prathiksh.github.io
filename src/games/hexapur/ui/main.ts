/**
 * Hexapur's page script. `state` is the game (rules.ts) and `computer` says which seats the
 * computer plays; every tap becomes an `act(...)` call, then the page is drawn again from the
 * state. Computer players act one action at a time after a short pause (see `pump`), so a human
 * can follow what they do in the ledger under the turn panel.
 *
 * The island is one SVG drawn from board.ts's coordinates. What it lets you tap depends on what
 * the game is waiting for: corners and edges during setup and while building (`mode`), tiles while
 * moving the dacoit. The right-hand panel shows the turn, building, trading, card play and offers;
 * the hand underneath shows the goods and fortune cards of whoever is playing on this device.
 */
import {
  CARDS, COSTS, CREW, EDGES, EDGE_TILES, GOODS, GOOD_COLOURS, HAFTA, HOARDER, KOTWAL_MIN, MONSOON, N_GOODS, N_TILES, PORT_SLOTS, RAID_LIMIT,
  SIPAHI, STEPWELL, THAR, TILES, TILE_NAMES, TILE_VERTICES, TRUNK_MIN, VERTICES, WIN_POINTS, handText, pips,
} from '../board';
import {
  act, canBuild, canBuy, canHafta, handSize, newGame, piecesLeft, playable, points, rates, setupSpots, spots, victimsAt,
  whoActs, type Action, type State,
} from '../rules';
import { makeComputer, type Level, type Policy } from '../ai';
import { unpackNet, type NetModel } from '../net';
import { winChances } from '../outlook';
import { recordResult } from '../../../shared/scores';
import { loadSetup, myName, saveSetup as rememberSetup, setMyName } from '../../../shared/saved';
import { summaryTab, summaryTabs, summaryTitle, type SummaryTab } from './summary';

// ---- Small helpers ----

const root = document.getElementById('hx')!;
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const map = root.querySelector<SVGSVGElement>('#map')!;
const panel = $('#panel'), handEl = $('#hand'), sheet = $<HTMLDialogElement>('#sheet');
const sum = (a: readonly number[]) => a.reduce((x, y) => x + y, 0);

const PATHS = {
  close: 'M6 6l12 12M6 18 18 6',
  next: 'M9 5l7 7-7 7',
  speed: 'M4 16a8 8 0 1 1 16 0M12 16l4-5',
  trade: 'M4 8h14l-4-4m6 12H6l4 4',
  back: 'M15 5l-7 7 7 7',
};
const icon = (id: keyof typeof PATHS) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[id]}"/></svg>`;

/** Colours a seat can play in: strong enough to read on every tile. */
const COLOURS = [
  { id: 'red', name: 'Red', hex: '#d23c2a' },
  { id: 'blue', name: 'Blue', hex: '#2a62c9' },
  { id: 'orange', name: 'Orange', hex: '#ee8913' },
  { id: 'purple', name: 'Purple', hex: '#7e46c4' },
  { id: 'charcoal', name: 'Charcoal', hex: '#34353c' },
  { id: 'magenta', name: 'Magenta', hex: '#c2378a' },
] as const;
const colourHex = (id: string) => COLOURS.find((c) => c.id === id)?.hex ?? '#888';

/** Names the computer players take, one per seat. */
const COMPUTER_NAMES = ['Lakhpati Lal', 'Munimji', 'Kanjoos Kaka', 'Thekedar Tau'];

let toastTimer = 0;
/** A short message over the board for a few seconds. */
function toast(text: string) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { el.hidden = true; }, 2600);
}

// ---- What this device remembers ----

/**
 * The choices this device made last, saved with `rememberSetup` as they change: the seats, the
 * computers' level, the speed and whether win chances show. The first person seat's name is not kept here but in the name
 * every game shares (`myName`).
 */
interface SavedSetup {
  seats: Seat[];
  level: Level;
  /** The pause multiplier, one of `SPEEDS`' values. */
  speed: number;
  /** Whether the player cards show win chances. */
  odds: boolean;
}
const SETUP_GAME = 'hexapur';
const remembered = loadSetup<SavedSetup>(SETUP_GAME);

// ---- Game speed ----

const SPEEDS = [{ v: 1.8, name: 'Slow' }, { v: 1, name: 'Normal' }, { v: 0.45, name: 'Fast' }, { v: 0.15, name: 'Ultra' }];
/** Multiplies every computer pause and animation: 1 is Normal, smaller is faster. */
let pace = SPEEDS.find((s) => s.v === remembered.speed)?.v ?? 1;
function setPace(v: number) {
  pace = v;
  rememberSetup(SETUP_GAME, { speed: v } satisfies Partial<SavedSetup>);
  $('#speed-button').innerHTML = `${icon('speed')}<span class="speed-name">${SPEEDS.find((s) => s.v === v)!.name}</span>`;
  $('#speed-button').title = `Game speed: ${SPEEDS.find((s) => s.v === v)!.name}`;
}
setPace(pace);
/** Sleeps `ms` at Normal speed, scaled by the game speed. */
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, reduceMotion ? Math.min(ms, 60) : ms * pace));

// ---- Computers and win chances ----
// The trained network is a separate download, fetched once the page is up; until it arrives (or
// when none has been trained yet) Hard and the win chances judge with the hand-written evaluator.

const netFiles = import.meta.glob('../data/net.json', { import: 'default' });
let net: NetModel | null = null;
const netLoad = netFiles['../data/net.json'];
if (netLoad) window.setTimeout(() => { netLoad().then((f) => { net = unpackNet(f); if (state) render(); }, () => { /* the evaluator judges */ }); }, 300);

let oddsOn = remembered.odds !== false;
/** Everyone's win chances at the start of each turn (index = `state.turn`), and the final result, for the summary's chart. */
let oddsHistory: number[][] = [];
/** Adds the chances at the start of this turn, or the result once the game is over, to `oddsHistory`. */
function trackOdds() {
  if (!state || state.phase === 'place') return;
  if (state.phase === 'over') { if (oddsHistory.length <= state.turn + 1) oddsHistory.push(state.names.map((_, p) => (p === state.winner ? 1 : 0))); return; }
  while (oddsHistory.length <= state.turn) oddsHistory.push(Array.from(winChances(net, state)));
}

// ---- The game ----

let state!: State;
let playing = false;
/** Per seat: the computer plays it. */
let computer: boolean[] = [];
/** Per seat: the computer player for it (unused for people's seats); built afresh for every game. */
let computers: Policy[] = [];
let level: Level = 'medium';
/** A computer is thinking or an animation is running; taps wait. */
let busy = false;
let log: string[] = [];
/** Counts games started, so a computer's pending move from a game that was left is dropped. */
let gameId = 0;
/** The dice faces being shown while a roll animates, or null to show the state's dice. */
let rolling: [number, number] | null = null;
/** Tiles that just paid out, for a moment's glow. */
let hit = new Set<number>();

const controls = (p: number) => p >= 0 && !computer[p];
const people = () => computer.flatMap((c, p) => (c ? [] : [p]));
/** Whose hand this device shows: the human who must act, else the only human, else nobody. */
function viewer(): number {
  if (!state) return -1;
  const p = whoActs(state);
  if (controls(p)) return p;
  const h = people();
  return h.length === 1 ? h[0] : -1;
}
const isYou = (p: number) => people().length === 1 && people()[0] === p;
const who = (p: number) => (isYou(p) ? 'You' : state.names[p]);
const ink = (p: number) => colourHex(state.colours[p]);

/**
 * What a tap on the island does now, beyond the phase's own taps: building a track, gaon or nagar
 * (corners or edges glow), or a panel being open (trade, card play, hafta, the victim choice).
 */
type Mode = '' | 'track' | 'gaon' | 'nagar' | 'trade' | 'monsoon' | 'hoarder' | 'hafta' | 'victim';
let mode: Mode = '';
/** The tile chosen for the dacoit while picking whom to loot. */
let dacoitTile = -1;
/** Goods being chosen in a panel: discards, hafta, monsoon picks, or the two sides of a trade. */
let draft: number[] = [0, 0, 0, 0, 0];
let wantDraft: number[] = [0, 0, 0, 0, 0];
let tradeTo = -1;
let bankGive = -1, bankGet = -1;
let tradeTab: 'bank' | 'player' = 'bank';

const zero = () => [0, 0, 0, 0, 0];
function setMode(m: Mode) {
  mode = m;
  draft = zero();
  wantDraft = zero();
  if (m !== 'victim') dacoitTile = -1;
}

/** Drops a panel the game has moved past (a build no longer affordable, a card no longer playable). */
function settleMode() {
  const p = whoActs(state);
  if (!controls(p) || state.phase === 'over') { if (mode !== 'victim' || state.phase !== 'dacoit') mode = ''; return; }
  if ((mode === 'track' || mode === 'gaon' || mode === 'nagar') && !canBuild(state, p, mode)) mode = '';
  if ((mode === 'monsoon' || mode === 'hoarder') && !playable(state, p).includes(mode === 'monsoon' ? MONSOON : HOARDER)) mode = '';
  if (mode === 'hafta' && !canHafta(state, p)) mode = '';
  if ((mode === 'trade') && state.phase !== 'act') mode = '';
  if (mode === 'victim' && state.phase !== 'dacoit') mode = '';
}

function render() {
  if (!state) return;
  settleMode();
  drawStatus();
  drawPlayers();
  drawBoard();
  drawPanel();
  drawHand();
}

function drawStatus() {
  const text = state.phase === 'over' ? 'Game over' : state.phase === 'place' ? 'Setup' : `Round ${Math.floor(state.turn / state.names.length) + 1}`;
  $('#status').textContent = text;
}

// ---- Players ----

/** Line icons for the facts on each player's card. */
const FACT_ICONS = {
  goods: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="7" width="11" height="14" rx="2"/><path d="M8.5 3.5H18a2 2 0 0 1 2 2V17"/></svg>',
  fortune: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M12 7.5l1.3 2.7 2.9.4-2.1 2 .5 2.9-2.6-1.4-2.6 1.4.5-2.9-2.1-2 2.9-.4z"/></svg>',
  sipahi: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v5c0 5-3 8.3-7 10-4-1.7-7-5-7-10V6z"/><path d="M12 8v8"/></svg>',
  trail: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18l6-12M21 18 15 6M7.5 14h9M9.5 10h5"/></svg>',
};

/** Hand sizes shown last time, for the gain and loss bubbles. */
let handsShown: number[] = [];

/** A chance as a whole percentage, never claiming certainty before the game is over. */
const percent = (x: number) => `${x > 0.995 ? '>99' : x < 0.005 ? '<1' : Math.round(100 * x)}%`;

function drawPlayers() {
  const turn = whoActs(state);
  const over = state.phase === 'over';
  const odds = oddsOn && !over && state.phase !== 'place' ? winChances(net, state) : null;
  const favourite = odds ? odds.indexOf(Math.max(...odds)) : -1;
  $('#players').innerHTML = state.names.map((name, p) => {
    const own = viewer() === p || over;
    const shown = points(state, p, own);
    const hiddenWells = !own ? '' : state.cards[p][STEPWELL] ? `<i title="Stepwells">+${state.cards[p][STEPWELL]} hidden</i>` : '';
    const fortune = sum(state.cards[p]);
    const badges = [
      state.kotwal === p ? '<em class="badge">Kotwal</em>' : '',
      state.trunk === p ? '<em class="badge">Grand Trunk</em>' : '',
    ].join('');
    return `<div class="player${p === turn && !over ? ' on-turn' : ''}${p === state.winner ? ' winner' : ''}${isYou(p) ? ' you' : ''}" data-player="${p}" style="--c:${ink(p)}">
      <div class="p-top"><b>${esc(name)}</b><strong title="Points">${shown}<small>/${WIN_POINTS}</small></strong></div>
      <div class="p-facts">
        <span title="Goods in hand">${FACT_ICONS.goods}${handSize(state, p)}</span>
        <span title="Fortune cards">${FACT_ICONS.fortune}${fortune}</span>
        <span title="Sipahis played">${FACT_ICONS.sipahi}${state.sipahis[p]}</span>
        <span title="Longest chain of tracks">${FACT_ICONS.trail}${state.trail[p]}</span>
      </div>
      ${badges || hiddenWells ? `<div class="p-badges">${badges}${hiddenWells}</div>` : ''}
      ${odds ? `<div class="p-odds${p === favourite ? ' lead' : ''}" title="Chance of winning from here"><span><i style="width:${(100 * odds[p]).toFixed(1)}%"></i></span><b>${percent(odds[p])}</b></div>` : ''}
    </div>`;
  }).join('') + `<div class="hoard" title="Cards lost to raids and hafta; a Sipahi takes them all"><b>Dacoit's hoard</b>${sum(state.hoard) ? goodsRow(state.hoard) : '<small>empty</small>'}</div>`;
  if (handsShown.length === state.names.length && !reduceMotion) {
    state.names.forEach((_, p) => {
      const d = handSize(state, p) - handsShown[p];
      if (!d) return;
      const card = $(`#players [data-player="${p}"]`);
      const b = document.createElement('span');
      b.className = `bubble ${d > 0 ? 'gain' : 'loss'}`;
      b.textContent = `${d > 0 ? '+' : '−'}${Math.abs(d)}`;
      card.append(b);
      const done = () => b.remove();
      b.animate([{ transform: 'translateY(6px)', opacity: 0 }, { transform: 'none', opacity: 1, offset: 0.15 }, { transform: 'none', opacity: 1, offset: 0.75 }, { transform: 'translateY(-8px)', opacity: 0 }],
        { duration: Math.max(900, 1800 * Math.min(1, pace)), easing: 'ease-out' }).finished.then(done, done);
    });
  }
  handsShown = state.names.map((_, p) => handSize(state, p));
}

// ---- The island ----

const hexPoints = (x: number, y: number, r = 1) => Array.from({ length: 6 }, (_, k) => {
  const a = (Math.PI / 180) * (60 * k - 30);
  return `${(x + r * Math.cos(a)).toFixed(3)},${(y + r * Math.sin(a)).toFixed(3)}`;
}).join(' ');
const TILE_FILL = ['#4f8a3f', '#a3a5aa', '#e9e4d2', '#bccb52', '#b0583a', '#e6c47e'];

/** A small picture of each tile kind, drawn around (0, 0) at about a third of a tile across. */
const GLYPHS = [
  // Teak forest: three trees.
  '<path d="M-.32 .14 -.18 -.2 -.04 .14Z M-.1 .1 .06 -.3 .22 .1Z M.12 .16 .26 -.12 .4 .16Z" fill="#24552a"/><path d="M-.18 .14v.08M.06 .1v.1M.26 .16v.07" stroke="#5a3a1c" stroke-width=".05"/>',
  // Granite quarry: stacked blocks.
  '<path d="M-.32 .16h.3v-.16h-.3Z M.02 .16h.3v-.16h-.3Z M-.15 0h.3v-.16h-.3Z" fill="#6f727a" stroke="#4d5057" stroke-width=".03"/>',
  // Cotton fields: bolls on a stem.
  '<path d="M0 .2V-.02M0 .08l-.16-.1M0 .06l.15-.1" stroke="#6a7d3a" stroke-width=".04" fill="none"/><circle cx="0" cy="-.08" r=".09" fill="#fff" stroke="#c9c2ae" stroke-width=".02"/><circle cx="-.18" cy="-.04" r=".08" fill="#fff" stroke="#c9c2ae" stroke-width=".02"/><circle cx=".17" cy="-.05" r=".08" fill="#fff" stroke="#c9c2ae" stroke-width=".02"/>',
  // Paddy fields: rice stalks.
  '<path d="M-.18 .2q0-.25-.08-.38M0 .2V-.22M.18 .2q0-.25.08-.38" stroke="#5f7a1f" stroke-width=".035" fill="none"/><g fill="#e3c75a"><circle cx="-.25" cy="-.15" r=".04"/><circle cx="-.2" cy="-.06" r=".04"/><circle cx="0" cy="-.25" r=".04"/><circle cx="0" cy="-.15" r=".04"/><circle cx=".25" cy="-.15" r=".04"/><circle cx=".2" cy="-.06" r=".04"/></g>',
  // Pepper hills: a vine of berries under a leaf.
  '<path d="M-.05 -.25q.25 0 .3.2q-.25.02-.3-.2Z" fill="#3f6b2a"/><g fill="#7a1f12"><circle cx="-.1" cy="-.05" r=".055"/><circle cx="0" cy=".02" r=".055"/><circle cx="-.12" cy=".08" r=".055"/><circle cx="-.02" cy=".14" r=".055"/></g>',
  // Thar desert: dunes under the sun.
  '<circle cx=".18" cy="-.18" r=".08" fill="#f19a2b"/><path d="M-.36 .16q.18-.2.36 0q.18-.16.36 0" stroke="#b9873a" stroke-width=".05" fill="none"/>',
];

/** The die face for `n` as SVG dots in a rounded square. */
function die(n: number, cls = '') {
  const spots: Record<number, [number, number][]> = {
    1: [[12, 12]], 2: [[7, 7], [17, 17]], 3: [[7, 7], [12, 12], [17, 17]], 4: [[7, 7], [17, 7], [7, 17], [17, 17]],
    5: [[7, 7], [17, 7], [12, 12], [7, 17], [17, 17]], 6: [[7, 6], [17, 6], [7, 12], [17, 12], [7, 18], [17, 18]],
  };
  return `<svg class="die ${cls}" viewBox="0 0 24 24" aria-label="${n}"><rect x="1.5" y="1.5" width="21" height="21" rx="5"/>${spots[n].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.2"/>`).join('')}</svg>`;
}

/** A gaon (a hut) or nagar (a walled town with a tower) at (x, y), in player `p`'s colour. */
function building(x: number, y: number, p: number, levelOf: number) {
  const c = ink(p);
  if (levelOf === 1) return `<path class="piece" d="M${x - 0.16} ${y + 0.15}v-.16l.16-.15.16.15v.16Z" fill="${c}" />`;
  return `<path class="piece" d="M${x - 0.25} ${y + 0.17}v-.19l.12-.1.12.1v-.12l.13-.13.13.13v.31Z" fill="${c}" />`;
}

/** What the island lets the player on this device tap now. */
function targets(): { vertices: number[]; edges: number[]; tiles: number[] } {
  const none = { vertices: [], edges: [], tiles: [] };
  if (busy || !playing) return none;
  const p = whoActs(state);
  if (!controls(p)) return none;
  if (state.phase === 'place') return state.placing === 'gaon' ? { ...none, vertices: setupSpots(state) } : { ...none, edges: setupSpots(state) };
  if (state.phase === 'dacoit' && mode !== 'victim') return { ...none, tiles: Array.from({ length: N_TILES }, (_, t) => t).filter((t) => t !== state.dacoit) };
  if (state.phase === 'act' && (mode === 'track' || mode === 'gaon' || mode === 'nagar')) {
    const at = spots(state, p, mode);
    return mode === 'track' ? { ...none, edges: at } : { ...none, vertices: at };
  }
  return none;
}

function drawBoard() {
  const t = targets();
  const tileSet = new Set(t.tiles);
  const parts: string[] = [];
  // The coast: shallows, then a sandy beach a little wider than the island, under the tiles.
  for (const tile of TILES) parts.push(`<polygon class="shallows" points="${hexPoints(tile.x, tile.y, 1.32)}"/>`);
  for (const tile of TILES) parts.push(`<polygon class="beach" points="${hexPoints(tile.x, tile.y, 1.13)}"/>`);
  // Ports: two planks from the port's corners out to its marker at sea.
  PORT_SLOTS.forEach((e, i) => {
    const [a, b] = EDGES[e].map((v) => VERTICES[v]);
    // Straight out from the coast: along the line from the land tile's centre through the edge's middle.
    const land = TILES[EDGE_TILES[e][0]];
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const len = Math.hypot(mx - land.x, my - land.y);
    const px = mx + ((mx - land.x) / len) * 0.72, py = my + ((my - land.y) / len) * 0.72;
    const kind = state.ports[i];
    const fill = kind === -1 ? '#fbf6e8' : GOOD_COLOURS[kind];
    const light = kind === -1 || kind === 2 || kind === 3;
    const plank = (v: { x: number; y: number }) => `M${v.x + (px - v.x) * 0.12} ${v.y + (py - v.y) * 0.12}L${px + (v.x - px) * 0.3} ${py + (v.y - py) * 0.3}`;
    parts.push(`<g class="port"><path d="${plank(a)}${plank(b)}"/><circle cx="${px}" cy="${py}" r=".3" fill="${fill}"/><text x="${px}" y="${py + 0.015}" fill="${light ? '#3a2a1a' : '#fff'}">${kind === -1 ? '3:1' : '2:1'}</text><title>${kind === -1 ? 'Port: any 3 goods for 1' : `Port: 2 ${GOODS[kind]} for 1 of anything`}</title></g>`);
  });
  TILES.forEach((tile, i) => {
    const kind = state.tiles[i];
    const n = state.numbers[i];
    const robbed = i === state.dacoit;
    const cls = ['tile', tileSet.has(i) ? 'target' : '', hit.has(i) ? 'hit' : '', i === dacoitTile ? 'chosen' : '', robbed ? 'robbed' : ''].join(' ');
    parts.push(`<g class="${cls}" data-t="${i}"><polygon points="${hexPoints(tile.x, tile.y, 0.96)}" fill="${TILE_FILL[kind]}"/>`);
    // The dacoit stands where the tile's picture would be, and the tile goes dark while he is there.
    if (robbed) parts.push(`<polygon class="shade" points="${hexPoints(tile.x, tile.y, 0.96)}"/><g class="dacoit" transform="translate(${tile.x} ${tile.y - 0.44})"><ellipse cy=".2" rx=".17" ry=".05" fill="#0005"/><path d="M-.15 .2q0-.3.15-.3t.15.3Z" fill="#1f1511"/><circle cy="-.2" r=".11" fill="#1f1511"/><path d="M-.11 -.22h.22v.055h-.22Z" fill="#d2391f"/><path d="M-.13 -.02h.26" stroke="#d2391f" stroke-width=".045"/></g>`);
    else parts.push(`<g transform="translate(${tile.x} ${tile.y - 0.45}) scale(.82)">${GLYPHS[kind]}</g>`);
    if (n) {
      const red = n === 6 || n === 8;
      parts.push(`<circle class="token" cx="${tile.x}" cy="${tile.y + 0.16}" r=".33"/><text class="num${red ? ' red' : ''}" x="${tile.x}" y="${tile.y + 0.12}">${n}</text>`);
      const k = pips(n);
      for (let d = 0; d < k; d++) parts.push(`<circle class="pip${red ? ' red' : ''}" cx="${(tile.x + (d - (k - 1) / 2) * 0.065).toFixed(3)}" cy="${tile.y + 0.34}" r=".02"/>`);
    }
    parts.push(`<title>${TILE_NAMES[kind]}${n ? `, pays on ${n}` : ''}${robbed ? ' (the dacoit is here)' : ''}</title></g>`);
  });
  EDGES.forEach(([a, b], e) => {
    const o = state.eOwner[e];
    if (o < 0) return;
    const A = VERTICES[a], B = VERTICES[b];
    const ax = A.x + (B.x - A.x) * 0.16, ay = A.y + (B.y - A.y) * 0.16, bx = B.x + (A.x - B.x) * 0.16, by = B.y + (A.y - B.y) * 0.16;
    parts.push(`<path class="track" d="M${ax} ${ay}L${bx} ${by}" stroke="${ink(o)}"/>`);
  });
  state.vOwner.forEach((o, v) => { if (o >= 0) parts.push(building(VERTICES[v].x, VERTICES[v].y, o, state.vLevel[v])); });
  for (const e of t.edges) {
    const [a, b] = EDGES[e].map((v) => VERTICES[v]);
    parts.push(`<g class="spot-edge" data-e="${e}"><path class="hit-area" d="M${a.x} ${a.y}L${b.x} ${b.y}"/><path class="glow" d="M${a.x + (b.x - a.x) * 0.2} ${a.y + (b.y - a.y) * 0.2}L${b.x + (a.x - b.x) * 0.2} ${b.y + (a.y - b.y) * 0.2}"/></g>`);
  }
  for (const v of t.vertices) {
    const { x, y } = VERTICES[v];
    parts.push(`<g class="spot" data-v="${v}"><circle class="hit-area" cx="${x}" cy="${y}" r=".34"/><circle class="glow" cx="${x}" cy="${y}" r=".15"/></g>`);
  }
  map.setAttribute('viewBox', '-5.5 -5.15 11 10.3');
  map.innerHTML = parts.join('');
  root.classList.toggle('picking', t.vertices.length + t.edges.length + t.tiles.length > 0);

}

map.addEventListener('click', (ev) => {
  const el = (ev.target as Element).closest('[data-v],[data-e],[data-t]');
  if (!el || busy || !playing) return;
  const p = whoActs(state);
  if (!controls(p)) return;
  const v = el.getAttribute('data-v'), e = el.getAttribute('data-e'), t = el.getAttribute('data-t');
  const tg = targets();
  if (state.phase === 'place') {
    const at = Number(v ?? e);
    if ((v !== null && tg.vertices.includes(at)) || (e !== null && tg.edges.includes(at))) void move({ kind: 'place', at });
    return;
  }
  if (state.phase === 'dacoit' && t !== null && tg.tiles.includes(Number(t))) {
    const tile = Number(t);
    const victims = victimsAt(state, tile, p);
    if (state.dacoitBy === 'hafta' || victims.length <= 1) { void move({ kind: 'dacoit', tile, victim: state.dacoitBy === 'hafta' ? -1 : victims[0] ?? -1 }); return; }
    mode = 'victim';
    dacoitTile = tile;
    render();
    return;
  }
  if (mode === 'track' && e !== null && tg.edges.includes(Number(e))) { void move({ kind: 'build', what: 'track', at: Number(e) }); return; }
  if ((mode === 'gaon' || mode === 'nagar') && v !== null && tg.vertices.includes(Number(v))) void move({ kind: 'build', what: mode, at: Number(v) });
});

// ---- The turn panel ----

/** A row of good chips with counts, skipping goods at zero. */
function goodsRow(hand: readonly number[], all = false) {
  return `<span class="goods">${hand.map((n, g) => (n || all ? `<span class="good" style="--g:${GOOD_COLOURS[g]}" title="${GOODS[g]}"><i></i>${n}</span>` : '')).join('')}</span>`;
}
/** A cost as chips, for the build buttons. */
const costRow = (cost: readonly number[]) => `<span class="cost">${cost.flatMap((n, g) => Array.from({ length: n }, () => `<i style="--g:${GOOD_COLOURS[g]}" title="${GOODS[g]}"></i>`)).join('')}</span>`;

const latest = (count: number) => log.slice(-count).reverse();
const ledger = () => `<ol class="ledger">${latest(4).map((l) => `<li>${esc(l)}</li>`).join('')}</ol>`;

function diceBlock() {
  const d = rolling ?? state.dice;
  if (!d) return '';
  const total = d[0] + d[1];
  return `<div class="dice${rolling ? ' rolling' : ''}">${die(d[0])}${die(d[1])}${rolling ? '' : `<b>${total}</b>`}</div>`;
}

/** Steppers for choosing goods: −/+ for each good, capped by `max` per good. */
function steppers(name: string, values: number[], max: (g: number) => number) {
  return `<div class="steppers">${values.map((n, g) => `<div class="stepper" style="--g:${GOOD_COLOURS[g]}">
    <span class="g-name"><i></i>${GOODS[g]}</span>
    <button type="button" data-step="${name}" data-g="${g}" data-by="-1" ${n <= 0 ? 'disabled' : ''} aria-label="One ${GOODS[g]} fewer">−</button>
    <b>${n}</b>
    <button type="button" data-step="${name}" data-g="${g}" data-by="1" ${n >= max(g) ? 'disabled' : ''} aria-label="One ${GOODS[g]} more">+</button></div>`).join('')}</div>`;
}

/** One good's −/+ pair for the trade grid, capped at `max`. */
const count = (name: string, g: number, n: number, max: number) => `<span class="count"><button type="button" data-step="${name}" data-g="${g}" data-by="-1" ${n <= 0 ? 'disabled' : ''} aria-label="One ${GOODS[g]} fewer">−</button><b>${n}</b><button type="button" data-step="${name}" data-g="${g}" data-by="1" ${n >= max ? 'disabled' : ''} aria-label="One ${GOODS[g]} more">+</button></span>`;

/** Five good buttons for picking one good; `chosen` is pressed, `ok` says which may be picked. */
function goodPicker(name: string, chosen: number, ok: (g: number) => boolean, note: (g: number) => string = () => '') {
  return `<div class="picker">${GOODS.map((gn, g) => `<button type="button" data-pick="${name}" data-g="${g}" style="--g:${GOOD_COLOURS[g]}" aria-pressed="${chosen === g}" ${ok(g) ? '' : 'disabled'}><i></i>${gn}${note(g) ? `<small>${note(g)}</small>` : ''}</button>`).join('')}</div>`;
}

function drawPanel() {
  panel.innerHTML = panelView();
}

function panelView(): string {
  const s = state;
  if (s.phase === 'over') {
    return `<div class="turn-head winner-head" style="--c:${ink(s.winner)}"><b>${esc(who(s.winner))} ${isYou(s.winner) ? 'win' : 'wins'}!</b><small>${points(s, s.winner)} points</small></div>
      <div class="actions col"><button type="button" class="primary" data-action="summary">See the summary</button><button type="button" data-action="new-game">New game</button></div>${ledger()}`;
  }
  const p = whoActs(s);
  const head = (text: string, sub = '') => `<div class="turn-head" style="--c:${ink(p)}"><b>${text}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;

  if (!controls(p)) {
    const doing = s.phase === 'place' ? `placing a ${s.placing}` : s.phase === 'discard' ? 'paying the dacoit' : s.phase === 'dacoit' ? 'moving the dacoit' : s.offer ? 'weighing your offer' : s.phase === 'roll' ? 'about to roll' : 'thinking';
    return `${head(`${esc(s.names[p])}`, doing)}${diceBlock()}${ledger()}`;
  }
  const you = isYou(p) ? 'Your' : `${esc(s.names[p])}'s`;

  if (s.phase === 'place') {
    const second = s.setupStep >= s.names.length;
    return `${head(`${you} ${second ? 'second' : 'first'} ${s.placing}`, s.placing === 'gaon'
      ? `Tap a glowing corner.${second ? ' This gaon starts you with one of each good around it.' : ''}`
      : 'Tap a glowing edge beside your new gaon.')}${ledger()}`;
  }

  if (s.phase === 'discard') {
    const owe = s.owed[p];
    const left = owe - sum(draft);
    return `${head(`The dacoit raids ${isYou(p) ? 'you' : esc(s.names[p])}`, `More than ${RAID_LIMIT} cards: give ${owe} to his hoard.`)}
      ${steppers('draft', draft, (g) => Math.min(s.hands[p][g], draft[g] + left))}
      <div class="actions"><button type="button" class="primary" data-action="discard" ${left ? 'disabled' : ''}>${left ? `Choose ${left} more` : `Give ${owe} cards`}</button></div>`;
  }

  if (s.phase === 'dacoit') {
    if (mode === 'victim' && dacoitTile >= 0) {
      const victims = victimsAt(s, dacoitTile, p);
      return `${head('Loot whom?', `The dacoit goes to the ${TILE_NAMES[s.tiles[dacoitTile]]}.`)}
        <div class="actions col">${victims.map((q) => `<button type="button" data-victim="${q}" style="--c:${ink(q)}" class="victim"><i></i>${esc(s.names[q])}<small>${handSize(s, q)} cards</small></button>`).join('')}
        <button type="button" data-action="victim-back">Choose another tile</button></div>`;
    }
    const why = s.dacoitBy === 'seven' ? 'A 7: move the dacoit and loot someone on his new tile.' : s.dacoitBy === 'sipahi' ? 'Your Sipahi drives him off: move him, loot someone there, and take the hoard.' : 'Paid. Send him to any tile; he loots no one.';
    return `${head('Move the dacoit', why)}<p class="hint">Tap a glowing tile.</p>${ledger()}`;
  }

  if (s.phase === 'roll') {
    const cards = playable(s, p);
    return `${head(`${you} turn`, 'Roll the dice.')}${diceBlock()}
      <div class="actions col">
        <button type="button" class="primary roll" data-action="roll">${die(5)}${die(3)}Roll</button>
        ${cards.includes(SIPAHI) ? '<button type="button" data-play="0">Play Sipahi first</button>' : ''}
        ${canHafta(s, p) && mode !== 'hafta' ? `<button type="button" data-action="hafta">Pay hafta (${HAFTA} cards)</button>` : ''}
      </div>${mode === 'hafta' ? haftaView(p) : ''}${ledger()}`;
  }

  // The act phase.
  if (s.offer) return `${head(`${esc(s.names[s.offer.from])} offers`, '')}${offerView(p)}`;
  if (mode === 'track' || mode === 'gaon' || mode === 'nagar') {
    const free = mode === 'track' && s.freeTracks > 0 ? ` (free: ${s.freeTracks} left)` : '';
    return `${head(`Build a ${mode}${free}`, mode === 'track' ? 'Tap a glowing edge.' : 'Tap a glowing corner.')}${costRow(free ? [0, 0, 0, 0, 0] : COSTS[mode])}
      <div class="actions"><button type="button" data-action="cancel">Done</button></div>`;
  }
  if (mode === 'trade') return tradeView(p);
  if (mode === 'monsoon') {
    return `${head('Good monsoon', 'Pick two goods from the bank.')}${steppers('draft', draft, (g) => Math.min(s.bank[g], draft[g] + 2 - sum(draft)))}
      <div class="actions"><button type="button" data-action="cancel">Back</button><button type="button" class="primary" data-action="monsoon" ${sum(draft) === 2 ? '' : 'disabled'}>Take them</button></div>`;
  }
  if (mode === 'hoarder') {
    return `${head('Hoarder', 'Name a good: everyone hands you all of theirs.')}${goodPicker('hoarder', -1, () => true)}
      <div class="actions"><button type="button" data-action="cancel">Back</button></div>`;
  }
  if (mode === 'hafta') return `${head('Pay hafta', `Give the dacoit ${HAFTA} cards to move him.`)}${haftaView(p)}`;

  const builds = (['track', 'gaon', 'nagar'] as const).map((w) => {
    const left = piecesLeft(s, p)[w];
    const free = w === 'track' && s.freeTracks > 0;
    return `<button type="button" class="build" data-build="${w}" ${canBuild(s, p, w) ? '' : 'disabled'}><b>${w === 'track' ? 'Track' : w === 'gaon' ? 'Gaon' : 'Nagar'}</b>${free ? `<small>${s.freeTracks} free</small>` : costRow(COSTS[w])}<small>${left} left</small></button>`;
  }).join('');
  const cards = playable(s, p);
  const cardButtons = cards.map((c) => `<button type="button" class="card-play" data-play="${c}" title="${CARDS[c].text}">${CARDS[c].name}</button>`).join('');
  return `${head(`${you} turn`, s.freeTracks ? `Road crew: ${s.freeTracks} free track${s.freeTracks > 1 ? 's' : ''}` : '')}
    ${diceBlock()}
    <div class="builds">${builds}<button type="button" class="build" data-action="buy" ${canBuy(s, p) ? '' : 'disabled'}><b>Fortune</b>${costRow(COSTS.card)}<small>${s.deck.length} left</small></button></div>
    <div class="actions wrap">
      <button type="button" data-action="trade">${icon('trade')}Trade</button>
      ${canHafta(s, p) ? '<button type="button" data-action="hafta">Hafta</button>' : ''}
      ${cardButtons}
    </div>
    <div class="actions"><button type="button" class="primary" data-action="end">End turn</button></div>
    ${ledger()}`;
}

function haftaView(p: number): string {
  const left = HAFTA - sum(draft);
  return `${steppers('draft', draft, (g) => Math.min(state.hands[p][g], draft[g] + left))}
    <div class="actions"><button type="button" data-action="cancel">Back</button><button type="button" class="primary" data-action="pay-hafta" ${left ? 'disabled' : ''}>Pay and move him</button></div>`;
}

function offerView(p: number): string {
  const o = state.offer!;
  const can = o.get.every((n, g) => state.hands[p][g] >= n);
  return `<div class="offer"><div><small>${isYou(p) ? 'You get' : `${esc(state.names[p])} gets`}</small>${goodsRow(o.give)}</div><div><small>${isYou(p) ? 'You give' : `${esc(state.names[p])} gives`}</small>${goodsRow(o.get)}</div></div>
    <div class="actions"><button type="button" data-answer="no">Decline</button><button type="button" class="primary" data-answer="yes" ${can ? '' : 'disabled'}>Accept</button></div>`;
}

function tradeView(p: number): string {
  const s = state;
  const tabs = `<div class="tabs"><button type="button" data-tab="bank" aria-pressed="${tradeTab === 'bank'}">Bank and ports</button><button type="button" data-tab="player" aria-pressed="${tradeTab === 'player'}">Players</button></div>`;
  if (tradeTab === 'bank') {
    const r = rates(s, p);
    const rate = bankGive >= 0 ? r[bankGive] : 0;
    const ok = bankGive >= 0 && bankGet >= 0 && bankGive !== bankGet && s.hands[p][bankGive] >= rate && s.bank[bankGet] > 0;
    return `${tabs}<small class="label">Give</small>${goodPicker('give', bankGive, (g) => s.hands[p][g] >= r[g], (g) => `${r[g]} for 1`)}
      <small class="label">Get</small>${goodPicker('get', bankGet, (g) => g !== bankGive && s.bank[g] > 0)}
      <div class="actions"><button type="button" data-action="cancel">Done</button><button type="button" class="primary" data-action="bank-trade" ${ok ? '' : 'disabled'}>${ok ? `Trade ${rate} ${GOODS[bankGive]} for 1 ${GOODS[bankGet]}` : 'Choose goods'}</button></div>`;
  }
  const others = s.names.map((_, q) => q).filter((q) => q !== p);
  const ok = tradeTo >= 0 && sum(draft) > 0 && sum(wantDraft) > 0 && draft.every((n, g) => !(n > 0 && wantDraft[g] > 0));
  return `${tabs}<div class="to">${others.map((q) => `<button type="button" data-to="${q}" style="--c:${ink(q)}" aria-pressed="${tradeTo === q}"><i></i>${esc(s.names[q])}<small>${handSize(s, q)}</small></button>`).join('')}</div>
    <div class="swap"><small></small><small>You give</small><small>You get</small>
    ${GOODS.map((gn, g) => `<span class="g-name" style="--g:${GOOD_COLOURS[g]}"><i></i>${gn}</span>${count('draft', g, draft[g], s.hands[p][g])}${count('want', g, wantDraft[g], 9)}`).join('')}</div>
    <div class="actions"><button type="button" data-action="cancel">Done</button><button type="button" class="primary" data-action="offer" ${ok ? '' : 'disabled'}>Offer</button></div>`;
}

// ---- The hand ----

function drawHand() {
  const p = viewer();
  if (p < 0 || state.phase === 'over') { handEl.innerHTML = ''; return; }
  const fresh = state.fresh[p];
  const cards = state.cards[p].flatMap((n, c) => (n ? [`<span class="fcard${c === STEPWELL ? ' well' : ''}" title="${CARDS[c].text}">${CARDS[c].name}${n > 1 ? ` ×${n}` : ''}${fresh[c] ? '<small>new</small>' : ''}</span>`] : []));
  handEl.innerHTML = `<div class="hand-goods">${state.hands[p].map((n, g) => `<span class="good big${n ? '' : ' none'}" style="--g:${GOOD_COLOURS[g]}" title="${GOODS[g]}"><i></i><b>${n}</b><small>${GOODS[g]}</small></span>`).join('')}</div>
    ${cards.length ? `<div class="hand-cards">${cards.join('')}</div>` : ''}`;
}

// ---- Acting ----

const VERBS: Record<string, string> = {
  gets: 'get', rolls: 'roll', builds: 'build', buys: 'buy', plays: 'play', sends: 'send', trades: 'trade', takes: 'take', loots: 'loot',
  loses: 'lose', pays: 'pay', offers: 'offer', accepts: 'accept', declines: 'decline', founds: 'found', starts: 'start', reaches: 'reach', is: 'are', wins: 'win', collects: 'collect',
};
/** A log line about a player named "You" put in the second person: "You get 2 Rice", "You play Hoarder and collect 3 Rice", "loots a card from you". */
const youify = (line: string) => {
  if (!line.startsWith('You ')) return line.replace(/(?<=\S )You\b/g, 'you');
  const verb = (m: string, v: string) => (VERBS[v] ? m.replace(v, VERBS[v]) : m);
  return line.replace(/^You (\w+)/, verb).replace(/ and (\w+)/g, verb).replace(/(?<=\S )You\b/g, 'you');
};

/** Applies `action` for whoever must act, animating a roll, then lets the computers move. */
async function move(action: Action) {
  if (busy) return;
  const p = whoActs(state);
  await perform(p, action);
  void pump();
}

/** Applies one action and shows it: a rolling animation first for a roll, a glow on the tiles that pay, and toasts for what happens to the player here. */
async function perform(p: number, action: Action) {
  const id = gameId;
  if (action.kind === 'roll') {
    busy = true;
    if (!reduceMotion) {
      for (let i = 0; i < 6; i++) {
        rolling = [1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)];
        drawPanel();
        await wait(70);
      }
    }
    rolling = null;
    busy = false;
    if (id !== gameId) return;
  }
  const lines: string[] = [];
  const before = state.hands.map((h) => [...h]);
  if (!act(state, p, action, lines)) { render(); return; }
  log.push(...lines.map(youify));
  trackOdds();
  if (action.kind === 'roll' && state.dice) {
    const total = state.dice[0] + state.dice[1];
    hit = new Set(Array.from({ length: N_TILES }, (_, t) => t).filter((t) => state.numbers[t] === total && t !== state.dacoit));
    if (total === 7) toast('A 7! The dacoit raids.');
    window.setTimeout(() => { hit = new Set(); if (state && !busy) drawBoard(); }, 1200);
  } else hit = new Set();
  // Stay in the trade panel after a trade, and in a build mode while another of the same can be built.
  if (action.kind === 'build' && canBuild(state, p, action.what)) setMode(action.what);
  else if (action.kind !== 'roll') setMode(mode === 'trade' && state.phase === 'act' && !state.offer ? 'trade' : '');
  // Tell the people at this device what others did to them.
  const here = people();
  if (action.kind === 'dacoit' && action.victim >= 0 && here.includes(action.victim) && !here.includes(p)) {
    const lost = before[action.victim].findIndex((n, g) => n > state.hands[action.victim][g]);
    toast(`${state.names[p]} loots ${lost >= 0 ? `a ${GOODS[lost]}` : 'a card'} from ${who(action.victim) === 'You' ? 'you' : state.names[action.victim]}.`);
  }
  if (action.kind === 'answer' && here.includes(state.current) && !here.includes(p)) toast(`${state.names[p]} ${action.accept ? 'accepts' : 'declines'} your offer.`);
  if (action.kind === 'play' && action.card === HOARDER && !here.includes(p) && here.some((q) => before[q][action.goods![0]] > 0)) toast(`${state.names[p]}'s Hoarder takes your ${GOODS[action.goods![0]]}.`);
  if (state.phase === 'over') finish();
  render();
}

/** Lets computer players act, one action at a time with a pause each, until a person must act or the game ends. */
async function pump() {
  if (busy || !playing) return;
  const id = gameId;
  busy = true;
  render();
  try {
    while (playing && id === gameId && state.phase !== 'over') {
      const p = whoActs(state);
      if (!computer[p]) break;
      const a = computers[p](state, p);
      await wait(a.kind === 'end' ? 350 : state.phase === 'place' ? 500 : a.kind === 'answer' ? 700 : 650);
      if (!playing || id !== gameId) return;
      busy = false;
      await perform(p, a);
      busy = true;
    }
  } finally {
    if (id === gameId) { busy = false; render(); }
  }
}

function finish() {
  playing = false;
  const h = people();
  if (h.length === 1) recordResult('hexapur', state.winner === h[0] ? 'win' : 'loss');
  window.setTimeout(() => { if (state.phase === 'over') showSummary(); }, 900 * pace);
}

panel.addEventListener('click', (ev) => {
  const b = (ev.target as Element).closest('button');
  if (!b || b.disabled || !state) return;
  const d = b.dataset;
  const p = whoActs(state);
  if (d.action === 'summary') { showSummary(); return; }
  if (d.action === 'new-game') { toSetup(); return; }
  if (busy || !controls(p)) return;
  if (d.step) {
    const arr = d.step === 'want' ? wantDraft : draft;
    arr[Number(d.g)] = Math.max(0, arr[Number(d.g)] + Number(d.by));
    drawPanel();
    return;
  }
  if (d.pick === 'give') { bankGive = Number(d.g); if (bankGet === bankGive) bankGet = -1; drawPanel(); return; }
  if (d.pick === 'get') { bankGet = Number(d.g); drawPanel(); return; }
  if (d.pick === 'hoarder') { void move({ kind: 'play', card: HOARDER, goods: [Number(d.g)] }); return; }
  if (d.tab) { tradeTab = d.tab as typeof tradeTab; draft = zero(); wantDraft = zero(); drawPanel(); return; }
  if (d.to) { tradeTo = Number(d.to); drawPanel(); return; }
  if (d.victim) { void move({ kind: 'dacoit', tile: dacoitTile, victim: Number(d.victim) }); return; }
  if (d.answer) { void move({ kind: 'answer', accept: d.answer === 'yes' }); return; }
  if (d.build) { setMode(d.build as Mode); render(); return; }
  if (d.play) {
    const c = Number(d.play);
    if (c === MONSOON) { setMode('monsoon'); render(); return; }
    if (c === HOARDER) { setMode('hoarder'); render(); return; }
    void move({ kind: 'play', card: c }).then(() => { if (c === CREW && canBuild(state, p, 'track')) { setMode('track'); render(); } });
    return;
  }
  switch (d.action) {
    case 'roll': setMode(''); void move({ kind: 'roll' }); break;
    case 'end': setMode(''); void move({ kind: 'end' }); break;
    case 'buy': {
      const before = [...state.cards[p]];
      void move({ kind: 'buy' }).then(() => {
        const c = state.cards[p].findIndex((n, i) => n > before[i]);
        if (c >= 0) toast(`You draw ${CARDS[c].name}: ${CARDS[c].text}`);
      });
      break;
    }
    case 'trade': setMode('trade'); bankGive = bankGet = -1; tradeTo = tradeTo >= 0 && tradeTo !== p ? tradeTo : -1; render(); break;
    case 'hafta': setMode('hafta'); render(); break;
    case 'pay-hafta': void move({ kind: 'hafta', cards: [...draft] }); break;
    case 'cancel': setMode(''); render(); break;
    case 'victim-back': setMode(''); render(); break;
    case 'discard': void move({ kind: 'discard', cards: [...draft] }); break;
    case 'monsoon': {
      const goods = draft.flatMap((n, g) => Array.from({ length: n }, () => g));
      void move({ kind: 'play', card: MONSOON, goods });
      break;
    }
    case 'bank-trade': {
      const give = bankGive, get = bankGet;
      void move({ kind: 'bank', give, get }).then(() => { setMode('trade'); bankGive = state.hands[p][give] >= rates(state, p)[give] ? give : -1; bankGet = -1; render(); });
      break;
    }
    case 'offer': void move({ kind: 'offer', to: tradeTo, give: [...draft], get: [...wantDraft] }); break;
  }
});

// ---- Header, menu and summary ----

/** Opens the sheet with a heading, content and buttons. */
function dialog(heading: string, content: string, actions = '') {
  sheet.innerHTML = `<header><h2 id="sheet-title">${heading}</h2><button type="button" data-action="close" aria-label="Close">${icon('close')}</button></header>
    <div class="scroll">${content}</div>${actions ? `<div class="actions">${actions}</div>` : ''}`;
  if (!sheet.open) sheet.showModal();
}

const RULES = `<ul class="rules">
  <li><b>Setup.</b> Each player places a gaon and a track, then a second pair in reverse order; the second gaon starts you with one of each good around it.</li>
  <li><b>Your turn.</b> Roll: every tile showing that number pays 1 good to each gaon and 2 to each nagar on its corners (not the dacoit's tile). Then trade, build and play one fortune card.</li>
  <li><b>Costs.</b> Track: Teak + Granite. Gaon: Teak + Granite + Cotton + Rice. Nagar (upgrades a gaon): 2 Rice + 3 Spice. Fortune card: Cotton + Rice + Spice.</li>
  <li><b>Placing.</b> No gaon may stand next to another; after setup a gaon must sit at the end of your own track.</li>
  <li><b>Trading.</b> With the bank 4 for 1; a general port 3 for 1; a good's own port 2 for 1. Or offer any trade to another player.</li>
  <li><b>A 7.</b> Everyone holding more than ${RAID_LIMIT} cards gives half to the dacoit's hoard (it holds at most 8; the rest go back to the bank). The roller moves the dacoit and loots a random card from someone on his new tile.</li>
  <li><b>Hafta.</b> Once a turn, give the hoard ${HAFTA} cards to send the dacoit anywhere, looting no one.</li>
  <li><b>Fortune cards.</b> Sipahi (14): move the dacoit, loot, and take the whole hoard. Good monsoon (2): 2 goods from the bank. Hoarder (2): everyone gives you all of one good. Road crew (2): 2 free tracks. Stepwell (5): a hidden point. A card waits a turn after you buy it.</li>
  <li><b>Awards, 2 points each.</b> Kotwal: first to play ${KOTWAL_MIN} Sipahis (taken by anyone who plays more). Grand Trunk: the longest chain of at least ${TRUNK_MIN} tracks; another player's gaon breaks a chain.</li>
  <li><b>Winning.</b> Reach ${WIN_POINTS} points on your own turn.</li>
</ul>`;

function showMenu() {
  dialog('Menu', `<button type="button" class="line" data-action="rules"><span>How to play</span>${icon('next')}</button>
    <button type="button" class="line" data-action="log"><span>Game ledger</span>${icon('next')}</button>
    <button type="button" class="line" data-action="standings"><span>Standings</span>${icon('next')}</button>
    <button type="button" class="line" data-action="odds" aria-pressed="${oddsOn}"><span>Win chances</span><em>${oddsOn ? 'On' : 'Off'}</em></button>
    <button type="button" class="line" data-action="leave"><span>${state.phase === 'over' ? 'New game' : 'Leave game'}</span>${icon('next')}</button>`);
}

/**
 * The end-of-game view (or the standings so far, from the menu) in the sheet, opened on `tab`:
 * standings, the points race, the dice and the game's highlights (see summary.ts).
 */
function showSummary(tab: SummaryTab = 'standings') {
  const v = { state, ink, isYou, odds: oddsHistory };
  const over = state.phase === 'over';
  sheet.innerHTML = `<header><h2 id="sheet-title">${summaryTitle(v)}</h2>
      <nav class="sm-tabs" aria-label="Summary">${summaryTabs(v).map((t) => `<button type="button" data-sum-tab="${t.id}" aria-pressed="${t.id === tab}">${t.name}</button>`).join('')}</nav>
      <button type="button" data-action="close" aria-label="Close">${icon('close')}</button></header>
    <div class="sm-body">${summaryTab(v, tab)}</div>
    ${over ? '<div class="actions"><button type="button" data-action="close">Look at the board</button><button type="button" class="primary" data-action="new-game">New game</button></div>' : ''}`;
  sheet.classList.add('end');
  if (!sheet.open) sheet.showModal();
}

sheet.addEventListener('close', () => sheet.classList.remove('end'));
sheet.addEventListener('click', (ev) => {
  if (ev.target === sheet) { sheet.close(); return; }
  const b = (ev.target as Element).closest('button');
  if (!b) return;
  if (b.dataset.sumTab) { showSummary(b.dataset.sumTab as SummaryTab); return; }
  switch (b.dataset.action) {
    case 'close': sheet.close(); break;
    case 'rules': dialog('How to play', RULES); break;
    case 'log': dialog('Game ledger', `<ol class="full-log">${log.slice().reverse().map((l) => `<li>${esc(l)}</li>`).join('')}</ol>`); break;
    case 'standings': showSummary(); break;
    case 'odds': oddsOn = !oddsOn; rememberSetup(SETUP_GAME, { odds: oddsOn } satisfies Partial<SavedSetup>); render(); showMenu(); break;
    case 'leave': sheet.close(); leave(); break;
    case 'new-game': case 'confirm-leave': sheet.close(); toSetup(); break;
  }
});

root.addEventListener('click', (ev) => {
  const b = (ev.target as Element).closest<HTMLButtonElement>('header button[data-action]');
  if (!b) return;
  switch (b.dataset.action) {
    case 'leave': leave(); break;
    case 'menu': if (state) showMenu(); break;
    case 'speed': { const i = SPEEDS.findIndex((s) => s.v === pace); setPace(SPEEDS[(i + 1) % SPEEDS.length].v); break; }
  }
});

function leave() {
  if (!state || root.dataset.mode === 'setup') { location.href = '/'; return; }
  if (!playing) { toSetup(); return; }
  dialog('Leave this game?', '<p>The game will be lost.</p>', '<button type="button" data-action="close">Keep playing</button><button type="button" class="primary danger" data-action="confirm-leave">Leave game</button>');
}

// ---- Setup ----

interface Seat { kind: 'person' | 'computer' | 'off'; name: string; colour: string }
const seats: Seat[] = [
  { kind: 'person', name: 'You', colour: 'red' },
  { kind: 'computer', name: COMPUTER_NAMES[0], colour: 'blue' },
  { kind: 'computer', name: COMPUTER_NAMES[1], colour: 'orange' },
  { kind: 'computer', name: COMPUTER_NAMES[2], colour: 'purple' },
];
const seatsEl = $('#seats');
const active = () => seats.filter((s) => s.kind !== 'off');
/** A name the page gave (not one typed), so it may follow the seat's kind. */
const givenName = (n: string) => n === 'You' || /^Player \d$/.test(n) || COMPUTER_NAMES.includes(n);

function drawSeats() {
  const seated = active().length;
  seatsEl.innerHTML = seats.map((seat, i) => {
    if (seat.kind === 'off') return '';
    const taken = new Set(seats.filter((s, j) => j !== i && s.kind !== 'off').map((s) => s.colour));
    return `<li class="seat" style="--c:${colourHex(seat.colour)}">
      <input class="seat-name" name="name-${i}" maxlength="16" value="${esc(seat.name)}" aria-label="Player name" autocomplete="off">
      <button type="button" class="kind" data-kind="${i}" aria-label="${seat.kind === 'person' ? 'Person' : 'Computer'}: tap to switch">${seat.kind === 'person' ? 'Person' : 'Computer'}</button>
      <button type="button" class="seat-remove" data-remove="${i}" aria-label="Remove ${esc(seat.name)}" ${seated <= 3 ? 'hidden' : ''}>${icon('close')}</button>
      <span class="colour-pick">${COLOURS.map((c) => `<label title="${c.name}" style="--swatch:${c.hex}"><input type="radio" name="colour-${i}" value="${c.id}" ${c.id === seat.colour ? 'checked' : ''} ${taken.has(c.id) ? 'disabled' : ''} aria-label="${c.name}"></label>`).join('')}</span>
    </li>`;
  }).join('');
  $<HTMLButtonElement>('#add-seat').hidden = seated >= seats.length;
  $('#level-section').hidden = !seats.some((s) => s.kind === 'computer');
  const hints: Record<Level, string> = {
    easy: 'Easy computers settle carelessly and never trade with the bank.',
    medium: 'Medium computers follow sound rules of thumb: the best corners, the cheapest next point.',
    hard: 'Hard computers weigh every move by how it changes their chances of winning, trades included.',
  };
  const lv = (root.querySelector<HTMLInputElement>('input[name="level"]:checked')?.value ?? 'medium') as Level;
  $('#level-hint').textContent = hints[lv];
}

seatsEl.addEventListener('input', (ev) => {
  const el = ev.target as HTMLInputElement;
  const m = el.name.match(/^(name|colour)-(\d)$/);
  if (!m) return;
  const seat = seats[Number(m[2])];
  if (m[1] === 'name') {
    seat.name = el.value;
    if (Number(m[2]) === ownSeat()) setMyName(el.value);
    saveSetup();
    return;
  }
  if (m[1] === 'colour') seat.colour = el.value;
  drawSeats();
  saveSetup();
});
seatsEl.addEventListener('click', (ev) => {
  const k = (ev.target as Element).closest<HTMLButtonElement>('[data-kind]');
  if (k) {
    const i = Number(k.dataset.kind);
    const seat = seats[i];
    const kind = seat.kind === 'person' ? 'computer' : 'person';
    if (givenName(seat.name)) seat.name = kind === 'person' ? (seats.some((s, j) => j !== i && s.kind === 'person') ? `Player ${i + 1}` : 'You') : COMPUTER_NAMES[i];
    seat.kind = kind;
    drawSeats();
    saveSetup();
    return;
  }
  const b = (ev.target as Element).closest<HTMLButtonElement>('[data-remove]');
  if (!b) return;
  seats[Number(b.dataset.remove)].kind = 'off';
  drawSeats();
  saveSetup();
});
$('#add-seat').addEventListener('click', () => {
  const i = seats.findIndex((s) => s.kind === 'off');
  if (i < 0) return;
  const taken = new Set(active().map((s) => s.colour));
  seats[i] = { kind: 'computer', name: COMPUTER_NAMES[i], colour: COLOURS.find((c) => !taken.has(c.id))!.id };
  drawSeats();
  saveSetup();
});
$('#setup').addEventListener('change', (ev) => { if ((ev.target as HTMLInputElement).name === 'level') { drawSeats(); saveSetup(); } });

function saveSetup() {
  const lv = root.querySelector<HTMLInputElement>('input[name="level"]:checked')?.value as Level;
  rememberSetup(SETUP_GAME, { seats, level: lv } satisfies Partial<SavedSetup>);
}
/** The first person seat: whoever holds this device, named with the name every game shares. */
const ownSeat = () => seats.findIndex((s) => s.kind === 'person');
/** Fills the seats and level from the saved setup, skipping seats that no longer fit, then gives the first person the shared name. */
function restoreSetup() {
  const saved = remembered;
  if (Array.isArray(saved.seats) && saved.seats.length === seats.length) {
    saved.seats.forEach((s, i) => {
      if (!s || !['person', 'computer', 'off'].includes(s.kind) || !COLOURS.some((c) => c.id === s.colour)) return;
      seats[i] = { kind: s.kind, name: String(s.name).slice(0, 16), colour: s.colour };
    });
    if (active().length < 3) seats.forEach((s, i) => { if (s.kind === 'off' && active().length < 3) seats[i] = { ...s, kind: 'computer', name: COMPUTER_NAMES[i] }; });
  }
  const lv = root.querySelector<HTMLInputElement>(`input[name="level"][value="${saved.level}"]`);
  if (lv) lv.checked = true;
  const own = myName().slice(0, 16);
  if (own && ownSeat() >= 0) seats[ownSeat()].name = own;
}

$('#setup').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const playersIn = active();
  if (playersIn.length < 3) return;
  level = (root.querySelector<HTMLInputElement>('input[name="level"]:checked')?.value ?? 'medium') as Level;
  saveSetup();
  computer = playersIn.map((s) => s.kind === 'computer');
  computers = playersIn.map(() => makeComputer(level, { model: net }));
  oddsHistory = [];
  state = newGame(playersIn.map((s, i) => ({ name: s.name.trim() || `Player ${i + 1}`, colour: s.colour })), (Math.random() * 2 ** 31) | 0);
  gameId++;
  log = [`${state.names[0]} places first.`];
  playing = true;
  busy = false;
  hit = new Set();
  handsShown = [];
  setMode('');
  root.dataset.mode = 'table';
  $('#setup').hidden = true;
  $('#table').hidden = false;
  goLandscape();
  render();
  void pump();
});

function toSetup() {
  playing = false;
  gameId++;
  busy = false;
  if (sheet.open) sheet.close();
  root.dataset.mode = 'setup';
  $('#table').hidden = true;
  $('#setup').hidden = false;
  drawSeats();
}

/**
 * On a touch device, asks for full screen and a landscape lock when a game starts: the board
 * needs the whole width, and the browser's bars take a third of a sideways phone's height.
 * Browsers that refuse (iPhone Safari has no full screen for pages) keep the normal view.
 */
function goLandscape() {
  if (!matchMedia('(pointer: coarse)').matches || document.fullscreenElement) return;
  const el = document.documentElement;
  el.requestFullscreen?.({ navigationUI: 'hide' }).then(() => {
    const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    return o.lock?.('landscape');
  }).catch(() => { /* stays as it is */ });
}

restoreSetup();
drawSeats();

// ---- Debugging ----
// `?midgame` (on the dev server, or with `?debug`) starts a game with computers already past
// setup and a few turns in, to look at a busy board straight away.
const params = new URLSearchParams(location.search);
if (params.has('midgame') && (import.meta.env.DEV || params.has('debug'))) {
  $<HTMLFormElement>('#setup').requestSubmit();
  const turns = Number(params.get('midgame')) || 12;
  let guard = 0;
  while (state.phase !== 'over' && state.turn < turns && guard++ < 5000) {
    const p = whoActs(state);
    const lines: string[] = [];
    act(state, p, computers[p](state, p), lines);
    log.push(...lines.map(youify));
    trackOdds();
  }
  playing = state.phase !== 'over';
  render();
  void pump();
}
if (import.meta.env.DEV || params.has('debug')) Object.assign(window, { hexapur: { get state() { return state; }, render, N_GOODS, THAR, TILE_VERTICES, handText } });
