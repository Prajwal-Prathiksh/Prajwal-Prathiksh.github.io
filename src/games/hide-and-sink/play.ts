// Hide & Sink's game on the page (HideAndSink.astro): the setup screen, turns, the computer's shots,
// passing one device between two players, and Play with friends rooms.
//
// One `Game` holds both players and what is known of each sea. On one device both fleets are in
// memory. In a room each phone keeps its own fleet: the host's frame runs the game and sends
// snapshots that carry only public facts (shots, answers, sunk ships), and the guest's phone answers
// shots at its own fleet. Each player publishes a fingerprint of their fleet (rules.ts) when they
// say they are ready and shows the fleet once the game ends, so an answer that contradicts the
// fleet is caught. The secret half (fleet and salt) is kept in localStorage so a reloaded tab can
// carry on.

import { roomLink, type RoomPerson } from '../../multiplayer/room-frame';
import { chooseShot, sampleFleet, type Level } from './engine';
import { fleetEditor } from './fleet-editor';
import {
  SQUARES, allSunk, answer, consistent, coord, emptySea, fingerprint, newSalt, plausible, randomFleet, record,
  shotAt, validFleet, type Answer, type Fleet, type Placement, type Sea,
} from './rules';

/** `human`: plays on this device. `computer`: played by engine.ts here. `remote`: the other phone in a room. */
type Kind = 'human' | 'computer' | 'remote';

interface Player {
  name: string;
  kind: Kind;
  /** Room person id; '' on one device and for a computer. */
  id: string;
  /** Known only on the device that holds it (and to everyone once revealed). */
  fleet: Fleet | null;
  /** Room games: the fleet's fingerprint once the player is ready ('computer' for a computer's fleet). */
  commit: string | null;
  ready: boolean;
}

interface Game {
  players: [Player, Player];
  /** `seas[p]`: what is known of player p's sea, from the other player's shots at it. */
  seas: [Sea, Sea];
  phase: 'setup' | 'play' | 'over';
  /** The player to fire next. */
  turn: 0 | 1;
  /** Who fires first this game. */
  first: 0 | 1;
  /** Room games: a square fired at the remote player, waiting for their answer. */
  pending: number | null;
  winner: 0 | 1 | null;
  /** Fleets shown at the end, with their salts, so either phone can check them. */
  reveal: ({ fleet: Fleet; salt: string } | null)[];
  /** Whether each revealed fleet matched its fingerprint and its answers. */
  verdict: ('ok' | 'bad' | null)[];
  /** Counts the games of a room session, so a guest can tell a new game from the last one. */
  number: number;
}

/** The game as the host sends it to the guest after every change: only what both may see. */
interface Snapshot {
  number: number;
  phase: Game['phase'];
  turn: 0 | 1;
  first: 0 | 1;
  pending: number | null;
  winner: 0 | 1 | null;
  seats: { id: string; name: string; computer: boolean }[];
  ready: boolean[];
  commits: (string | null)[];
  seas: Sea[];
  reveal: Game['reveal'];
  verdict: Game['verdict'];
}

/** The fleet and salt behind this device's fingerprint in a room game. */
const SECRET_KEY = 'hide-and-sink:secret';
/** The host's record of a computer's fleet, after it took over the guest's seat. */
const COMPUTER_KEY = 'hide-and-sink:computer';
/** How long a shot's splash or flash plays, in ms; keep in step with the `.burst` animations. */
const BURST_MS = 1450;
/** The pause before a computer fires, so each shot can be followed. */
const COMPUTER_MS = 1000;
/** On one device, how long both players see a shot land before the board is handed over. */
const HANDOVER_MS = 1500;

// ---- The page ----
const root = document.getElementById('hs')!;
const editor = fleetEditor(root);
const q = <T extends Element = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
const rivalSea = q('.rival .sea');
const homeSea = q('.home .sea');
const rivalTiles = [...rivalSea.querySelectorAll<HTMLButtonElement>('.tile')];
const homeTiles = [...homeSea.querySelectorAll<HTMLElement>('.tile')];
const rivalArt = [...rivalSea.querySelectorAll<SVGGElement>('.boats [data-ship]')];
const rivalFleetIcons = q('.rival .fleet');
const homeFleetIcons = q('.home .fleet');
const titleEl = q('#turn-title');
const noteEl = q<HTMLOutputElement>('#turn-note');
const againEl = q<HTMLButtonElement>('#again');
const help = q('#help');
const form = q<HTMLFormElement>('#options');
const startEl = q<HTMLButtonElement>('#start');
const passEl = q('#pass');

// ---- State ----
type Mode = 'computer' | 'human' | 'host' | 'guest';
let mode: Mode = 'computer';
let level: Level = 'medium';
/** The player whose view the boards show: the person on this device (on one shared device, the one whose turn it is). */
let viewer: 0 | 1 = 0;
/** Pass-and-play setup: which player is hiding their fleet. */
let hiding: 0 | 1 = 0;
let game = newGame(0, 0);
/** A computer's shot or a handover is on its way: no firing until it lands. */
let busy = false;
let paused = false;
let aim: number | null = null;
let timer = 0;
let noteTimer = 0;

// Room state.
let self = '';
let resultSent = false;
/** The guest's last answered shot (`number:square`), so a repeated snapshot is answered once. */
let answered = '';
let revealSent = false;
let salt = '';

const room = roomLink({
  init(message) {
    self = message.self;
    form.classList.add('bare');
    if (message.hosting) {
      mode = 'host';
      if (!restoreHost(message.restore, message.people)) startRoomGame(message.people, 0, 1);
    } else {
      mode = 'guest';
      showSetup();
      startEl.disabled = true;
      help.textContent = `Waiting for ${message.people[0]?.name ?? 'the host'}…`;
    }
  },
  snapshot(message) {
    if (mode === 'guest') applySnapshot(message.snapshot as Snapshot);
  },
  command(message) {
    if (mode === 'host') hostCommand(message.from, message.command as Record<string, unknown>);
  },
  pause() { paused = true; render(); },
  resume() { paused = false; render(); nextActor(); },
  replace(message) { if (mode === 'host') replaceWithComputer(message.id); },
  reseat(message) {
    game.players.forEach((p) => { if (p.id === message.from) p.id = message.to; });
    render();
  },
  end() { paused = true; game.phase = game.phase === 'setup' ? 'setup' : 'over'; render(); },
});

/**
 * In a room, the game fills the screen below the room's own header. The layout sizes itself from
 * the viewport's height (svh units and height-based media queries), which inside the room's frame
 * is the frame's height, while the room sizes the frame to the page's height: with the page's
 * height fixed here, the two cannot chase each other, and the layout fits the real screen. Content
 * that does not fit scrolls inside the game.
 */
function fitFrame() {
  try {
    const frame = window.frameElement as HTMLElement | null;
    const top = frame ? frame.getBoundingClientRect().top + window.parent.scrollY : 0;
    root.style.height = `${Math.max(420, Math.floor(window.parent.innerHeight - top - 12))}px`;
  } catch {
    root.style.height = '';
  }
}
if (room) {
  fitFrame();
  try { window.parent.addEventListener('resize', fitFrame); } catch { /* not the room's page */ }
}

function newGame(number: number, first: 0 | 1): Game {
  const player = (name: string, kind: Kind, id = ''): Player => ({ name, kind, id, fleet: null, commit: null, ready: false });
  return {
    players: [player('Player 1', 'human'), player('Computer', 'computer')],
    seas: [emptySea(), emptySea()],
    phase: 'setup', turn: first, first, pending: null, winner: null,
    reveal: [null, null], verdict: [null, null], number,
  };
}

const other = (p: 0 | 1) => (1 - p) as 0 | 1;
const shipTransform = (p: Placement) => `translate(${p.x * 50 + 25} ${p.y * 50 + 25}) rotate(${p.vertical ? 90 : 0}) translate(-20 0)`;

// ---- Drawing ----

/** Squares shot at in each sea when the boards were last drawn, to play the effect of each new shot once. */
let drawn: { viewer: number; number: number; shots: Set<number>[]; sunk: number[] } | null = null;

function render() {
  const me = viewer;
  const them = other(me);
  const setup = root.classList.contains('setup');
  const fire = canFire();
  paintSea(rivalTiles, game.seas[them], (tile, shot) => {
    (tile as HTMLButtonElement).disabled = !fire || shot;
  });
  paintSea(homeTiles, game.seas[me]);
  // Rival ships appear as they sink, and all of them at the end.
  const shown = game.reveal[them]?.fleet;
  rivalArt.forEach((art, i) => {
    const p = game.seas[them].sunk[i] ?? (game.phase === 'over' ? (shown?.[i] ?? game.players[them].fleet?.[i]) : null);
    art.classList.toggle('gone', !p);
    art.classList.toggle('revealed', Boolean(p) && !game.seas[them].sunk[i]);
    if (p) art.setAttribute('transform', shipTransform(p));
  });
  if (!setup && game.players[me].fleet) editor.set(game.players[me].fleet!);
  icons(rivalFleetIcons, game.seas[them]);
  icons(homeFleetIcons, game.seas[me]);
  if (!setup) {
    titleEl.textContent = title();
    againEl.hidden = !(game.phase === 'over' && mode !== 'guest');
    againEl.textContent = mode === 'host' ? 'Play again' : 'New game';
    if (game.phase === 'over' && !noteTimer) noteEl.value = endNote();
    else if (!noteTimer) noteEl.value = aim === null ? '—' : coord(aim);
  }
  effects();
  if (mode === 'host') room?.send({ type: 'snapshot', snapshot: snapshot(), playing: game.players.map((p) => p.id).filter(Boolean) });
}

function paintSea(tiles: HTMLElement[], sea: Sea, extra?: (tile: HTMLElement, shot: boolean) => void) {
  tiles.forEach((tile, i) => {
    const hit = sea.hits.includes(i);
    const miss = sea.misses.includes(i);
    tile.classList.toggle('hit', hit);
    tile.classList.toggle('miss', miss);
    tile.setAttribute('aria-label', coord(i) + (hit ? ' hit' : miss ? ' miss' : ''));
    extra?.(tile, hit || miss);
  });
}

function icons(el: HTMLElement, sea: Sea) {
  const svgs = [...el.querySelectorAll('svg')];
  svgs.forEach((svg, i) => svg.classList.toggle('lost', Boolean(sea.sunk[i])));
  const afloat = sea.sunk.filter((p) => !p).length;
  el.setAttribute('aria-label', `${afloat} ship${afloat === 1 ? '' : 's'} afloat`);
}

const nameOf = (p: 0 | 1) => (game.players[p].kind === 'computer' ? 'Computer' : game.players[p].name);

function title(): string {
  const me = viewer;
  if (game.phase === 'over') {
    if (mode === 'human') return `${nameOf(game.winner!)} wins!`;
    return game.winner === me ? 'You win!' : mode === 'computer' ? 'You lost' : `${nameOf(game.winner!)} wins`;
  }
  if (game.phase !== 'play') return '';
  if (paused) return 'Paused';
  if (game.turn === me) return game.pending !== null ? 'Fired…' : mode === 'human' ? `${nameOf(me)}'s turn` : 'Your turn';
  return game.players[game.turn].kind === 'computer' ? 'Computer’s turn' : `${nameOf(game.turn)}’s turn`;
}

/** The line under the result: shots taken, or a warning when a revealed fleet did not match its answers. */
function endNote(): string {
  const them = other(viewer);
  if (game.verdict[them] === 'bad') return 'Their fleet didn’t match!';
  if (game.verdict[viewer] === 'bad') return 'Your fleet didn’t match';
  const loser = other(game.winner!);
  return `${game.seas[loser].hits.length + game.seas[loser].misses.length} shots`;
}

/** Plays the splash or flash of each shot that landed since the boards were last drawn. */
function effects() {
  const shots = game.seas.map((sea) => new Set([...sea.hits, ...sea.misses]));
  const sunk = game.seas.map((sea) => sea.sunk.filter(Boolean).length);
  const before = drawn;
  drawn = { viewer, number: game.number, shots, sunk };
  if (!before || before.viewer !== viewer || before.number !== game.number) return;
  game.seas.forEach((sea, s) => {
    const fresh = [...shots[s]].filter((square) => !before.shots[s].has(square));
    if (fresh.length !== 1) return;
    const square = fresh[0];
    const hit = sea.hits.includes(square);
    const sank = sunk[s] > before.sunk[s];
    const mine = s !== viewer;
    burst(mine ? rivalSea : homeSea, square, hit);
    note(mine ? (sank ? 'Sunk!' : hit ? 'Hit!' : 'Miss') : `${coord(square)} ${sank ? 'sunk' : hit ? 'hit' : 'miss'}`);
  });
}

function burst(sea: HTMLElement, square: number, hit: boolean) {
  const el = sea.querySelector<HTMLElement>('.burst')!;
  const tile = sea.querySelectorAll<HTMLElement>('.tile')[square];
  delete el.dataset.effect;
  tile.append(el);
  // Flush the hidden state so a new shot restarts the animation.
  void el.offsetWidth;
  el.dataset.effect = hit ? 'hit' : 'miss';
  window.setTimeout(() => { if (el.parentElement === tile) delete el.dataset.effect; }, BURST_MS);
}

/** Shows a shot's result under the turn for as long as its effect plays. */
function note(text: string) {
  window.clearTimeout(noteTimer);
  noteEl.value = text;
  noteTimer = window.setTimeout(() => {
    noteTimer = 0;
    render();
  }, BURST_MS);
}

// ---- Aiming and firing ----

function canFire() {
  return game.phase === 'play' && game.turn === viewer && game.pending === null && !busy && !paused && passEl.hidden;
}

/** First tap aims at a square, a second tap on the same square fires. */
function select(square: number) {
  if (!canFire() || shotAt(game.seas[other(viewer)], square)) return;
  if (aim === square) return fire(square);
  setAim(square);
  render();
}

function setAim(square: number | null) {
  if (aim !== null) rivalTiles[aim].setAttribute('aria-pressed', 'false');
  aim = square;
  if (square !== null) rivalTiles[square].setAttribute('aria-pressed', 'true');
  rivalSea.querySelectorAll('.row,.col').forEach((label) =>
    label.classList.toggle('lit', square !== null && coord(square).includes(label.textContent!)));
}

function fire(square: number) {
  setAim(null);
  const target = other(viewer);
  if (mode === 'guest') {
    busy = true;
    room?.send({ type: 'command', command: { type: 'fire', square } });
    render();
    return;
  }
  if (game.players[target].kind === 'remote') {
    game.pending = square;
    render();
    return;
  }
  resolve(target, square, answer(game.players[target].fleet!, game.seas[target], square));
}

/** Records the answer to a shot at `target`'s sea, ends the game or passes the turn, and starts whoever acts next. */
function resolve(target: 0 | 1, square: number, result: Answer, placement?: Placement) {
  const sunkAt = result.sunk === null ? undefined : (placement ?? game.players[target].fleet![result.sunk]);
  record(game.seas[target], square, result, sunkAt);
  game.pending = null;
  if (allSunk(game.seas[target])) finish(other(target));
  else game.turn = target;
  render();
  nextActor();
}

/** Starts a computer's shot or, on one shared device, the handover to the next player. */
function nextActor() {
  window.clearTimeout(timer);
  if (game.phase !== 'play' || paused) return;
  const shooter = game.players[game.turn];
  if (shooter.kind === 'computer') {
    busy = true;
    render();
    timer = window.setTimeout(computerShot, COMPUTER_MS);
  } else if (mode === 'human' && game.turn !== viewer) {
    busy = true;
    render();
    const next = game.turn;
    timer = window.setTimeout(() => showPass(next, `${nameOf(next)}, it's your turn to fire.`, () => {
      viewer = next;
      drawn = null;
      busy = false;
      render();
    }), HANDOVER_MS);
  }
}

function computerShot() {
  busy = false;
  if (game.phase !== 'play' || paused) return;
  const target = other(game.turn);
  const square = chooseShot(game.seas[target], mode === 'computer' ? level : 'hard');
  const fleet = game.players[target].fleet!;
  resolve(target, square, answer(fleet, game.seas[target], square));
}

function finish(winner: 0 | 1) {
  game.phase = 'over';
  game.winner = winner;
  window.clearTimeout(timer);
  busy = false;
  if (mode !== 'host') return;
  // The host shows its own fleet (and a computer's) at once; the guest shows theirs in reply.
  game.reveal[0] = { fleet: game.players[0].fleet!, salt };
  if (game.players[1].kind === 'computer') game.reveal[1] = { fleet: game.players[1].fleet!, salt: '' };
  // A guest who lost cannot have won by lying, so the result needs no wait; a guest's win counts
  // only once their fleet has been checked.
  if (winner === 0 || game.players[1].kind === 'computer') sendResult();
}

function sendResult() {
  if (resultSent || game.winner === null) return;
  resultSent = true;
  // A guest whose fleet failed its check loses; a guest's win stands only once their fleet passed.
  const winner = game.verdict[1] === 'bad' ? 0 : game.winner;
  const unverified = winner === 1 && game.verdict[1] !== 'ok';
  const id = game.players[winner].id;
  room?.send({ type: 'result', winners: unverified || !id ? [] : [id] });
}

rivalTiles.forEach((tile, i) => tile.addEventListener('click', () => select(i)));

// ---- Setup on one device ----

function showSetup() {
  window.clearTimeout(timer);
  busy = false;
  setAim(null);
  root.classList.add('setup');
  editor.lock(false);
  passEl.hidden = true;
  window.scrollTo(0, 0);
}

function localSetup() {
  mode = (form.elements.namedItem('opponent') as RadioNodeList).value === 'human' ? 'human' : 'computer';
  game = newGame(0, 0);
  hiding = 0;
  viewer = 0;
  drawn = null;
  form.classList.remove('bare');
  startEl.firstChild!.textContent = 'Start game ';
  showSetup();
  render();
}

function startPlay() {
  root.classList.remove('setup');
  game.phase = 'play';
  game.turn = game.first;
  viewer = mode === 'human' ? game.first : viewer;
  drawn = null;
  window.scrollTo(0, 0);
  render();
  nextActor();
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (mode === 'host' || mode === 'guest') return roomReady();
  mode = (form.elements.namedItem('opponent') as RadioNodeList).value === 'human' ? 'human' : 'computer';
  level = (form.elements.namedItem('level') as RadioNodeList).value as Level;
  if (mode === 'computer') {
    game = newGame(0, 0);
    game.players[0].fleet = editor.fleet();
    game.players[1].fleet = randomFleet();
    viewer = 0;
    return startPlay();
  }
  // Two people on one device: each hides a fleet in turn, with a handover screen between.
  if (hiding === 0) {
    game = newGame(0, 0);
    game.players[1] = { ...game.players[1], name: 'Player 2', kind: 'human' };
    game.players[0].fleet = editor.fleet();
    showPass(1, 'Player 2 hides their fleet next. No peeking, Player 1!', () => {
      hiding = 1;
      form.classList.add('bare');
      editor.set(randomFleet());
      showSetup();
    });
  } else {
    game.players[1].fleet = editor.fleet();
    hiding = 0;
    form.classList.remove('bare');
    showPass(0, 'Player 1 fires first.', () => {
      viewer = 0;
      startPlay();
    });
  }
});

form.addEventListener('change', () => {
  if (mode === 'computer' || mode === 'human') mode = (form.elements.namedItem('opponent') as RadioNodeList).value === 'human' ? 'human' : 'computer';
});

/** The screen the next person takes over from on a shared device, so neither sees the other's fleet. */
function showPass(player: 0 | 1, text: string, go: () => void) {
  q('#pass-title').textContent = `Pass to ${game.players[player].name}`;
  q('#pass-note').textContent = text;
  passEl.hidden = false;
  q<HTMLButtonElement>('#pass-go').onclick = () => {
    passEl.hidden = true;
    go();
  };
  q<HTMLButtonElement>('#pass-go').focus();
}

q<HTMLButtonElement>('#setup-open').addEventListener('click', () => {
  if (game.phase === 'play' && !confirm('Leave this game and go back to setup?')) return;
  const mine = game.players[0].fleet;
  localSetup();
  if (mine) editor.set(mine);
});

againEl.addEventListener('click', () => {
  if (mode === 'host') return startRoomGame(null, game.number + 1, other(game.first));
  const mine = game.players[0].fleet;
  localSetup();
  if (mine) editor.set(mine);
});

// ---- Play with friends: the host ----

/** Host: a new room game between the room's first two people (or the same seats as before when `people` is null). */
function startRoomGame(people: RoomPerson[] | null, number: number, first: 0 | 1) {
  const before = game.players;
  game = newGame(number, first);
  if (people) {
    game.players[0] = { ...game.players[0], name: people[0].name, kind: 'human', id: people[0].id };
    game.players[1] = { ...game.players[1], name: people[1]?.name ?? 'Computer', kind: people[1] ? 'remote' : 'computer', id: people[1]?.id ?? '' };
  } else {
    game.players = before.map((p) => ({ ...p, fleet: null, commit: null, ready: false })) as Game['players'];
  }
  if (game.players[1].kind === 'computer') computerReady();
  resultSent = false;
  viewer = 0;
  drawn = null;
  startEl.firstChild!.textContent = 'Ready ';
  startEl.disabled = false;
  showSetup();
  help.textContent = 'Hide your fleet, then say you’re ready.';
  render();
}

function computerReady() {
  const p = game.players[1];
  p.fleet = randomFleet();
  p.commit = 'computer';
  p.ready = true;
  storeComputer();
}

const storeComputer = () => store(COMPUTER_KEY, { number: game.number, fleet: game.players[1].fleet });

function store(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: a reload cannot resume */ }
}

function load(key: string): Record<string, unknown> | null {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; }
}

/** This device says it is ready: its fleet is fixed and its fingerprint published. */
function roomReady() {
  const me = mode === 'host' ? 0 : viewer;
  const fleet = editor.fleet();
  salt = newSalt();
  const commit = fingerprint(fleet, salt);
  store(SECRET_KEY, { commit, fleet, salt });
  editor.lock(true);
  startEl.disabled = true;
  help.textContent = `Waiting for ${nameOf(other(me))} to hide their fleet…`;
  if (mode === 'guest') {
    room?.send({ type: 'command', command: { type: 'ready', commit } });
    return;
  }
  Object.assign(game.players[0], { fleet, commit, ready: true });
  maybeBegin();
}

function maybeBegin() {
  if (game.phase === 'setup' && game.players.every((p) => p.ready)) startPlay();
  else render();
}

const isSquare = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < SQUARES;

/** Host: a guest's message. Untrusted: each counts only from the guest, at the right moment, and if it is legal. */
function hostCommand(from: string, command: Record<string, unknown>) {
  if (!command || from !== game.players[1].id || game.players[1].kind !== 'remote') return;
  if (command.type === 'ready' && game.phase === 'setup' && !game.players[1].ready && typeof command.commit === 'string') {
    Object.assign(game.players[1], { commit: command.commit, ready: true });
    maybeBegin();
  } else if (command.type === 'fire' && game.phase === 'play' && game.turn === 1 && game.pending === null && !paused
    && isSquare(command.square) && !shotAt(game.seas[0], command.square)) {
    resolve(0, command.square, answer(game.players[0].fleet!, game.seas[0], command.square));
  } else if (command.type === 'answer' && game.phase === 'play' && game.turn === 0 && game.pending === command.square) {
    const result = { hit: command.hit === true, sunk: Number.isInteger(command.sunk) ? (command.sunk as number) : null };
    const placement = command.placement as Placement | undefined;
    if (!plausible(game.seas[1], command.square as number, result, placement)) return;
    resolve(1, command.square as number, result, placement);
  } else if (command.type === 'reveal' && game.phase === 'over' && !game.reveal[1] && typeof command.salt === 'string') {
    const fleet = command.fleet;
    const ok = validFleet(fleet) && fingerprint(fleet, command.salt) === game.players[1].commit && consistent(fleet, game.seas[1]);
    game.verdict[1] = ok ? 'ok' : 'bad';
    if (validFleet(fleet)) game.reveal[1] = { fleet, salt: command.salt };
    sendResult();
    render();
  }
}

/** Host: the guest has left for good; a computer takes their seat with a fleet that agrees with every answer they gave. */
function replaceWithComputer(id: string) {
  const p = game.players[1];
  if (p.id !== id) return;
  Object.assign(p, { kind: 'computer', id: '', name: 'Computer' });
  if (game.phase === 'setup') {
    computerReady();
    return maybeBegin();
  }
  if (game.phase === 'over') {
    sendResult();
    return render();
  }
  p.fleet = sampleFleet(game.seas[1]) ?? randomFleet();
  p.commit = 'computer';
  storeComputer();
  if (game.pending !== null) return resolve(1, game.pending, answer(p.fleet, game.seas[1], game.pending));
  render();
  nextActor();
}

function snapshot(): Snapshot {
  const over = game.phase === 'over';
  return {
    number: game.number, phase: game.phase, turn: game.turn, first: game.first, pending: game.pending, winner: game.winner,
    seats: game.players.map((p) => ({ id: p.id, name: p.name, computer: p.kind === 'computer' })),
    ready: game.players.map((p) => p.ready),
    commits: game.players.map((p) => p.commit),
    seas: game.seas,
    reveal: over ? game.reveal : [null, null],
    verdict: game.verdict,
  };
}

/** Host: picks up a game after the host's tab reloaded, from the last snapshot and this device's secrets. */
function restoreHost(restore: unknown, people: RoomPerson[]): boolean {
  const s = restore as Snapshot | null;
  if (!valid(s)) return false;
  game = fromSnapshot(s, 0);
  const secret = load(SECRET_KEY);
  if (game.players[0].commit && secret?.commit === game.players[0].commit && validFleet(secret.fleet)) {
    game.players[0].fleet = secret.fleet;
    salt = String(secret.salt);
  } else if (game.phase !== 'setup' || game.players[0].ready) {
    game.players[0].fleet = sampleFleet(game.seas[0]) ?? randomFleet();
  }
  if (game.players[1].kind === 'computer') {
    const saved = load(COMPUTER_KEY);
    game.players[1].fleet = saved?.number === game.number && validFleet(saved.fleet) ? saved.fleet : (sampleFleet(game.seas[1]) ?? randomFleet());
  }
  game.players[0].name = people[0]?.name ?? game.players[0].name;
  viewer = 0;
  drawn = null;
  startEl.firstChild!.textContent = 'Ready ';
  if (game.phase === 'setup') {
    showSetup();
    if (game.players[0].ready) { editor.lock(true); startEl.disabled = true; editor.set(game.players[0].fleet!); }
  } else {
    root.classList.remove('setup');
  }
  resultSent = game.phase === 'over';
  render();
  nextActor();
  return true;
}

// ---- Play with friends: the guest ----

function valid(s: Snapshot | null): s is Snapshot {
  return Boolean(s) && Array.isArray(s!.seas) && s!.seas.length === 2 && Array.isArray(s!.seats) && s!.seats.length === 2
    && s!.seas.every((sea) => Array.isArray(sea?.hits) && Array.isArray(sea?.misses) && Array.isArray(sea?.sunk));
}

/** A game rebuilt from a snapshot, seen from player `me` (whose fleet the caller fills in). */
function fromSnapshot(s: Snapshot, me: number): Game {
  return {
    players: s.seats.map((seat, i) => ({
      name: seat.computer ? 'Computer' : seat.name,
      kind: i === me ? 'human' : seat.computer ? 'computer' : 'remote',
      id: seat.id,
      fleet: null,
      commit: s.commits[i],
      ready: s.ready[i],
    })) as Game['players'],
    seas: [s.seas[0], s.seas[1]],
    phase: s.phase, turn: s.turn, first: s.first, pending: s.pending, winner: s.winner,
    reveal: s.reveal, verdict: [...s.verdict], number: s.number,
  };
}

function applySnapshot(s: Snapshot) {
  if (!valid(s)) return;
  const me = s.seats.findIndex((seat) => seat.id === self);
  if (me < 0) return;
  const fresh = s.number !== game.number || mode !== 'guest' || !game.players[me]?.id;
  const keep = game.players[me]?.fleet;
  game = fromSnapshot(s, me);
  viewer = me as 0 | 1;
  busy = false;
  const secret = load(SECRET_KEY);
  if (game.players[me].commit && secret?.commit === game.players[me].commit && validFleet(secret.fleet)) {
    game.players[me].fleet = secret.fleet;
    salt = String(secret.salt);
  } else if (!fresh && keep) {
    game.players[me].fleet = keep;
  }
  if (fresh) {
    answered = '';
    revealSent = false;
    drawn = null;
  }
  if (game.phase === 'setup') {
    if (!root.classList.contains('setup') || fresh) showSetup();
    startEl.firstChild!.textContent = 'Ready ';
    const ready = game.players[me].ready;
    editor.lock(ready);
    startEl.disabled = ready;
    help.textContent = ready ? `Waiting for ${nameOf(other(viewer))} to hide their fleet…` : 'Hide your fleet, then say you’re ready.';
  } else {
    root.classList.remove('setup');
  }
  // A fleet this phone no longer holds (another device took the seat): answer from one that fits.
  if (game.phase !== 'setup' && !game.players[me].fleet) game.players[me].fleet = sampleFleet(game.seas[me]) ?? randomFleet();
  const fleet = game.players[me].fleet;
  const key = `${game.number}:${game.pending}`;
  if (game.phase === 'play' && game.pending !== null && game.turn !== me && fleet && answered !== key) {
    answered = key;
    const result = answer(fleet, game.seas[me], game.pending);
    room?.send({
      type: 'command',
      command: { type: 'answer', square: game.pending, hit: result.hit, sunk: result.sunk, placement: result.sunk === null ? undefined : fleet[result.sunk] },
    });
  }
  if (game.phase === 'over' && !revealSent && fleet) {
    revealSent = true;
    room?.send({ type: 'command', command: { type: 'reveal', fleet, salt } });
  }
  // Check the host's fleet once it is shown.
  const host = other(viewer);
  const shown = game.reveal[host];
  if (shown && game.players[host].kind !== 'computer') {
    game.verdict[host] = fingerprint(shown.fleet, shown.salt) === game.players[host].commit && consistent(shown.fleet, game.seas[host]) ? 'ok' : 'bad';
  }
  render();
}

// ---- Start ----
if (!room) localSetup();

