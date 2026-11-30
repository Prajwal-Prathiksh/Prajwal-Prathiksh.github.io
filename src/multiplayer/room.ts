// Play with friends: the room session, the page script of /playroom/friends/ (Room.astro).
// It has no exports; it wires up that page's markup by element id.
//
// A room is a group of up to four people connected for a session: online through the
// Cloudflare relay (RelayLink), or nearby over direct WebRTC (NearbyHost / NearbyGuest). Both
// links report the same events, so everything below works the same either way. People stay
// connected across games: the host picks a game, everyone's page loads it in an iframe, they
// play, and the host brings everyone back to pick the next one.
//
// Every phone runs the chosen game page in the frame (`/playroom/<game>/?room=1`). The host's
// frame runs the real game; guests' frames show its snapshots and send their moves to it. The
// protocol between this page and a game frame is in room-frame.ts.
//
// Messages between phones are JSON objects with a `type`. Host to guests: room (the whole room
// state, after every change), start, snapshot, pause, resume, end. Guests to host: name,
// pick (start a game: anyone in the room may choose), back (return everyone to the room) and
// command.
//
// In an online room the host also opens a direct WebRTC link to each guest, negotiated through
// the relay, with no STUN server: it connects only when both phones are on the same network.
// Messages then go over the direct link when it is open, and a person counts as present while
// either link is up, so a game on the same Wi-Fi carries on if the internet drops.
//
// The URL fragment says what this tab is doing, so a reload resumes it: #host=<code> and
// #nearby-host=<id> for a host, #room=<code> for an online invite, #join=<packed offer> for a
// nearby invite, #reply=<packed answer> for a guest's reply opened on the host's device (handed
// to the room tab over a BroadcastChannel), and #game=<slug> to preselect a game when a game
// page links here. Local storage
// keeps the player's name (room-name), each online guest's seat key (room-online:<code>:guest),
// each nearby guest's id (room-nearby:<id>), and the host's room with the running game's latest
// snapshot (room-host:<mode>:<code>), so a host tab that iOS reloads in the background resumes.
import { games } from '../games/catalog';
import { RelayLink, type MemberInfo, type LinkState } from './relay';
import { NearbyHost, NearbyGuest, HOST_ID, randomId, unpack, isReply } from './nearby';
import { qrSvg, QrScanner } from './qr';
import type { FromGame, RoomPerson, ToGame } from './room-frame';

/** A person in the room; `ready` means connected right now. */
type Person = RoomPerson & { ready: boolean };
/**
 * The room as the host keeps it and sends it to every guest after each change: its people (host
 * first, then in joining order), the game being played (null between games), and each person's
 * wins this session.
 */
type RoomState = { type: 'room'; people: Person[]; game: string | null; wins: Record<string, number>; hostName?: string };
type Mode = 'online' | 'nearby';
/** The game's latest snapshot as the room keeps it (opaque, apart from its optional history fields). */
type Snapshot = Record<string, unknown>;
/** What the host keeps in local storage to resume after a reload. `time` is when it was saved (ms since the epoch). */
type SavedHost = { mode: Mode; code: string; key: string; self: string; name: string; room: RoomState; snapshot: Snapshot | null; time: number };
type Data = Record<string, unknown>;

const ROOM_GAMES = games.filter((g) => g.room);
const MAX_PEOPLE = 4;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---- Elements ----
const nameInput = $<HTMLInputElement>('name');
const entry = $('entry');
const entryStatus = $('entry-status');
const roomView = $('room');
const status = $('status');
const linkStateEl = $('link-state');
const requestsEl = $('requests');
const frame = $<HTMLIFrameElement>('game-frame');
const matchNote = $('match-note');
const matchAlert = $('match-alert');
const matchAlertText = $('match-alert-text');
const scannerDialog = $<HTMLDialogElement>('scanner');
const scannerStatus = $('scanner-status');
const reconnectDialog = $<HTMLDialogElement>('match-reconnect');

// ---- Small helpers ----
const store = {
  get<T>(key: string): T | null { try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; } },
  set(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } },
  del(key: string) { try { localStorage.removeItem(key); } catch { /* Private browsing. */ } },
};
const hexKey = () => randomId(16);
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const newCode = () => [...crypto.getRandomValues(new Uint8Array(6))].map((n) => CODE_ALPHABET[n % CODE_ALPHABET.length]).join('');
const normaliseCode = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '');
const validCode = (code: string) => /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/.test(code);
const prettyCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;
const pageBase = `${location.origin}/playroom/friends/`;
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
/**
 * A host's saved room older than this (ms) is not resumed. An online room usually ends sooner,
 * once the relay has waited 30 minutes for its host; this limit mostly bounds nearby rooms.
 */
const HOST_TTL = 3 * 60 * 60_000;
const gameInfo = (slug: string | null) => ROOM_GAMES.find((g) => g.slug === slug) ?? null;
const fits = (slug: string, people: number) => { const r = gameInfo(slug)?.room; return !!r && people >= r.min && people <= r.max; };

const newRoom = (): RoomState => ({ type: 'room', people: [], game: null, wins: {} });
/** A well-formed RoomState from untrusted input (a host's message or a saved room). */
function roomOf(value: unknown): RoomState {
  const raw = (value ?? {}) as Partial<RoomState>;
  const people = Array.isArray(raw.people) ? raw.people.filter((p) => typeof p?.id === 'string')
    .slice(0, MAX_PEOPLE).map((p) => ({ id: p.id, name: String(p.name ?? 'Player').slice(0, 24), ready: p.ready === true })) : [];
  const wins: Record<string, number> = {};
  for (const [id, n] of Object.entries(raw.wins ?? {})) if (Number.isInteger(n)) wins[id] = n as number;
  return { type: 'room', people, game: gameInfo(raw.game ?? null) ? raw.game! : null, wins, hostName: raw.hostName };
}

/**
 * The relay's WebSocket origin: PUBLIC_CHOWKA_SIGNAL_URL from the build, or a local relay on port
 * 8787 when the page is served from localhost; empty when online rooms are unavailable.
 */
const relayBase = (() => {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  const raw = import.meta.env.PUBLIC_CHOWKA_SIGNAL_URL || (local ? `ws://${location.hostname}:8787` : '');
  if (!raw) return '';
  const url = new URL(raw, location.href);
  if (url.protocol === 'http:') url.protocol = 'ws:';
  if (url.protocol === 'https:') url.protocol = 'wss:';
  return url.href.replace(/\/$/, '');
})();

// ---- Session state ----
let mode: Mode | null = null;
let hosting = false;
let self = '';
let code = ''; // online room code, or the nearby room's id
let hostKey = ''; // the host's relay seat key; empty in nearby rooms
let hostName = 'The host';
let relay: RelayLink | null = null;
let nearbyHost: NearbyHost | null = null;
let nearbyGuest: NearbyGuest | null = null;
let hostOnline = true;

let room: RoomState = newRoom();
/** The game a game page linked here with (#game=<slug>), shown first in the picker. */
let suggested: string | null = null;
/** This phone's frame holds a game (between `start` and `end`). */
let playing = false;
let gameReady = false;
let restoreSnapshot: Snapshot | null = null;
/** Messages for the game frame, held until it reports ready. */
const frameQueue: ToGame[] = [];
/** Host: the people holding a seat in the running game, from its latest snapshot. */
let inGame = new Set<string>();
/** Host: people in the running game who are away; the game is paused while any are. */
const offline = new Set<string>();
/** Host: the frame's latest snapshot, with its whole history reassembled, for catch-up and the saved room. */
let latestSnapshot: Snapshot | null = null;
let fullHistoryStates: unknown[] = [];
let fullHistoryLabels: string[] = [];
/** Host: the visible join request rows, by seat id. */
const requests = new Map<string, HTMLElement>();

function cleanName() { return nameInput.value.trim().replace(/\s+/g, ' ').slice(0, 24) || 'Player'; }
nameInput.value = store.get<string>('room-name') ?? '';

/** Shows a status line, on the entry screen or in the room, whichever is visible; errors are announced as alerts. */
function say(message: string, error = false, el: HTMLElement = roomView.hidden ? entryStatus : status) {
  el.textContent = message;
  el.classList.toggle('error', error);
  el.setAttribute('role', error ? 'alert' : 'status');
}

function showLinkState(state: LinkState | 'direct' | 'lost') {
  const text = { connecting: 'Connecting…', online: '● Connected', reconnecting: 'Reconnecting…', closed: 'Closed', direct: '● Direct link', lost: 'Disconnected' }[state];
  linkStateEl.hidden = false;
  linkStateEl.textContent = text;
  linkStateEl.className = `link-state ${state === 'online' || state === 'direct' ? 'online' : state === 'reconnecting' || state === 'connecting' ? 'reconnecting' : ''}`;
}

// ---- Sending, whichever link is active ----
/**
 * Sends to one person, or with `'*'` to every guest; a guest's message goes to the host whatever
 * `to` says. In an online room each recipient with an open direct link gets it there, and the
 * rest through the relay.
 */
function sendTo(to: string, data: Data) {
  if (relay) {
    const targets = to === '*' ? room.people.filter((p) => p.id !== self).map((p) => p.id) : [hosting ? to : relay.hostId];
    for (const id of targets) {
      if (!sendDirect(id, data)) relay.send(id, data);
    }
  }
  nearbyHost?.send(to, data);
  nearbyGuest?.send(to, data);
}
const toHost = (data: Data) => sendTo(relay?.hostId || HOST_ID, data);
const tellGuests = (data: Data) => sendTo('*', data);

/** Posts a message to this phone's game frame, or queues it until the frame reports ready. */
function postFrame(message: ToGame) {
  if (gameReady && frame.contentWindow) frame.contentWindow.postMessage({ source: 'room', ...message }, location.origin);
  else frameQueue.push(message);
}

// ---- Online rooms: direct links on the same network ----
/** Direct links by the other side's id: the host has one per guest, a guest one to the host. */
const direct = new Map<string, { pc: RTCPeerConnection; channel: RTCDataChannel | null }>();
/** Online host: the guests the relay reports connected; a person is here while this or their direct link is up. */
const relayOnline = new Set<string>();
const directOpen = (id: string) => direct.get(id)?.channel?.readyState === 'open';
/** Sends `data` to `id` over its direct link; false when there is none open. */
function sendDirect(id: string, data: Data) {
  const channel = direct.get(id)?.channel;
  if (channel?.readyState !== 'open') return false;
  try { channel.send(JSON.stringify(data)); return true; } catch { return false; }
}
function closeDirect(id: string) {
  const link = direct.get(id);
  if (!link) return;
  direct.delete(id);
  link.pc.onconnectionstatechange = null;
  if (link.channel) link.channel.onclose = null;
  link.pc.close();
}
function closeAllDirect() { for (const id of [...direct.keys()]) closeDirect(id); }

/** Wires a direct link's data channel: messages go to the same handlers as the relay's, and its closing may mean the person is gone. */
function attachChannel(id: string, channel: RTCDataChannel) {
  const link = direct.get(id);
  if (!link) return;
  link.channel = channel;
  channel.onmessage = (event) => {
    let data: Data;
    try { data = JSON.parse(String(event.data)); } catch { return; }
    if (hosting) onHostData(id, data);
    else onGuestData(data);
  };
  channel.onopen = () => {
    if (hosting) { if (!relayOnline.has(id)) peerUp(id); }
    else { hostPresence(true); showLinkState('online'); }
    render();
  };
  channel.onclose = () => {
    closeDirect(id);
    if (hosting) { if (!relayOnline.has(id)) peerDown(id); }
    else if (!relay?.open) hostPresence(false);
  };
}

/** A direct link to `id`, created if missing; its ICE candidates and descriptions travel through the relay as `rtc` messages. */
function directLink(id: string) {
  let link = direct.get(id);
  if (link) return link;
  // No ICE servers: only addresses on the local network, so it connects only on the same network.
  const pc = new RTCPeerConnection({ iceServers: [] });
  link = { pc, channel: null };
  direct.set(id, link);
  pc.onicecandidate = (event) => { if (event.candidate) relay?.send(id, { type: 'rtc', candidate: event.candidate.toJSON() }); };
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') closeDirect(id); };
  pc.ondatachannel = (event) => attachChannel(id, event.channel);
  return link;
}

/** Online host: offers a direct link to a guest who just came online through the relay. */
async function offerDirect(id: string) {
  if (!relay || direct.has(id)) return;
  const { pc } = directLink(id);
  attachChannel(id, pc.createDataChannel('room', { ordered: true }));
  try {
    await pc.setLocalDescription(await pc.createOffer());
    relay.send(id, { type: 'rtc', description: pc.localDescription!.toJSON() });
  } catch { closeDirect(id); }
}

/** Handles a relay `rtc` message: the other side's description (answering an offer) or one of its ICE candidates. */
async function onRtc(from: string, data: Data) {
  if (!relay) return;
  try {
    if (data.description) {
      const description = data.description as RTCSessionDescriptionInit;
      if (description.type === 'offer') closeDirect(from);
      const { pc } = directLink(from);
      await pc.setRemoteDescription(description);
      if (description.type === 'offer') {
        await pc.setLocalDescription(await pc.createAnswer());
        relay.send(from, { type: 'rtc', description: pc.localDescription!.toJSON() });
      }
    } else if (data.candidate) {
      await direct.get(from)?.pc.addIceCandidate(data.candidate as RTCIceCandidateInit);
    }
  } catch { /* A failed direct link only means messages keep going through the relay. */ }
}

// ---- Host: saving the room on this device ----
let saveTimer = 0;
const savedKey = (m: Mode, c: string) => `room-host:${m}:${c}`;
/** Host: writes the room, and the running game's latest snapshot, to local storage. */
function saveHostNow() {
  window.clearTimeout(saveTimer);
  saveTimer = 0;
  if (!hosting || !mode || !code) return;
  const saved: SavedHost = { mode, code, key: hostKey, self, name: cleanName(), room, snapshot: room.game ? latestSnapshot : null, time: Date.now() };
  // Storage full: keep the room without the long move history.
  if (!store.set(savedKey(mode, code), saved)) store.set(savedKey(mode, code), { ...saved, snapshot: null });
}
/**
 * Host: saves the room within 1.5 s, batching the snapshots that arrive after every move. Hiding
 * or leaving the page saves at once, since iOS may discard a background tab without warning.
 */
function saveHost() { if (!saveTimer) saveTimer = window.setTimeout(saveHostNow, 1500); }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveHostNow(); });
window.addEventListener('pagehide', saveHostNow);
/** Deletes this room's saved host state, and any saved host, guest key or nearby id older than a day. */
function forgetHost() {
  if (mode && code) store.del(savedKey(mode, code));
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith('room-host:') && !key.startsWith('room-online:') && !key.startsWith('room-nearby:')) continue;
      const value = store.get<{ time?: number }>(key);
      if (!value?.time || Date.now() - value.time > 86_400_000) store.del(key);
    }
  } catch { /* storage unavailable */ }
}

// ---- Rendering the room ----
const peopleEl = $('people');
const pickerEl = $('game-picker');

/** Redraws the people and the game picker from `room` and the local role; it sends nothing (see `broadcast`). */
function render() {
  const hostId = hosting ? self : (relay?.hostId || HOST_ID);
  peopleEl.innerHTML = room.people.map((p) => {
    const who = [p.id === self ? 'you' : '', p.id === hostId ? 'host' : ''].filter(Boolean).join(' · ');
    const wins = room.wins[p.id] ?? 0;
    return `<li class="person ${p.ready ? 'here' : 'away'}">
      <span class="presence" title="${p.ready ? 'Here' : 'Away'}">${p.ready ? '●' : '○'}</span>
      <span class="person-name"><strong>${escapeHtml(p.name)}</strong>${who ? `<small>${who}</small>` : ''}</span>
      <span class="wins" title="Games won this session">${wins ? `${wins} win${wins === 1 ? '' : 's'}` : ''}</span>
    </li>`;
  }).join('') + (room.people.length < MAX_PEOPLE ? '<li class="person open"><span class="presence">+</span><span class="person-name muted">Room for more</span></li>' : '');
  const count = room.people.length;
  const waitingOn = room.people.filter((p) => !p.ready).map((p) => p.name);
  // The cards are the Playroom's own (GameCard.astro), rendered once by the page: here they are
  // only switched on or off, given a note, and the game a page linked here with comes first.
  const inRoom = room.people.some((p) => p.id === self);
  for (const card of pickerEl.querySelectorAll<HTMLButtonElement>('[data-game]')) {
    const game = card.dataset.game!;
    const ok = fits(game, count);
    card.disabled = !inRoom || !ok || waitingOn.length > 0;
    card.querySelector('.card-note')!.textContent = ok ? '' : count < 2 ? 'Needs a friend in the room' : `Not for ${count} players`;
    (card.parentElement as HTMLElement).style.order = game === suggested ? '-1' : '0';
  }
  $('picker-note').textContent = count < 2 ? 'Invite a friend to start playing.'
    : waitingOn.length ? `Waiting for ${waitingOn.join(', ')} to come back.`
    : 'Anyone in the room can pick the next game.';
  for (const [, row] of requests) {
    const accept = row.querySelector<HTMLButtonElement>('.accept');
    if (accept) accept.disabled = room.people.length >= MAX_PEOPLE || !!room.game;
  }
}

/** Redraws, and on the host also sends the whole room to every guest and saves it. Call after any room change. */
function broadcast() {
  render();
  if (hosting) {
    tellGuests({ ...room, hostName: cleanName() });
    saveHost();
  }
}

// ---- Host: people arriving and leaving ----
/** The person for `id`, adding them between games if there is room (and updating the name when given); null when they cannot join now. */
function personFor(id: string, name?: string) {
  let person = room.people.find((p) => p.id === id);
  if (!person && !room.game && room.people.length < MAX_PEOPLE) {
    person = { id, name: name || 'Player', ready: false };
    room.people.push(person);
  }
  if (person && name) person.name = name;
  return person ?? null;
}

/**
 * Nearby rooms only: during a game, a phone the host does not know (a lost device id after private
 * browsing, or a friend taking over) steps into the place of the first player who is away. Online
 * players keep their place through their relay key instead.
 */
function takeOverAwaySeat(id: string, name?: string) {
  if (!room.game || mode !== 'nearby' || !offline.size) return;
  const old = [...offline][0];
  const person = room.people.find((p) => p.id === old);
  if (!person) return;
  person.id = id;
  if (name) person.name = name;
  offline.delete(old);
  nearbyHost?.drop(old);
  inGame.delete(old);
  inGame.add(id);
  postFrame({ type: 'reseat', from: old, to: id });
}

/** A person's link came up. During a game the host sends them the game and its catch-up snapshots, and resumes once nobody is away. False when there is no place for them. */
function peerUp(id: string, name?: string) {
  if (!room.people.some((p) => p.id === id)) takeOverAwaySeat(id, name);
  const person = personFor(id, name);
  if (!person) return false;
  person.ready = true;
  if (room.game) {
    offline.delete(id);
    sendTo(id, { type: 'start', game: room.game, hostName: cleanName() });
    sendCatchup(id);
    if (offline.size) sendTo(id, { type: 'pause', name: offlineNames() });
    else resumeGame();
    say(`${person.name} is back.`);
  }
  broadcast();
  return true;
}

/** A person's link dropped: their place is kept, and during a game it pauses if they are playing. */
function peerDown(id: string, name?: string) {
  const person = personFor(id, name);
  if (!person) return;
  person.ready = false;
  if (room.game) markOffline(id);
  broadcast();
}

/** The relay forgot a person. Between games they leave the room; during one they count as away, so the host can wait or hand their place to a computer. */
function removePerson(id: string) {
  if (room.game && inGame.has(id)) { markOffline(id); return; }
  room.people = room.people.filter((p) => p.id !== id);
  broadcast();
}

/** Online host: shows or updates a guest's join request with Let in / Decline buttons. */
function showRequest(member: MemberInfo) {
  let row = requests.get(member.id);
  if (!row) {
    row = document.createElement('div');
    row.className = 'request';
    const text = document.createElement('span');
    const accept = document.createElement('button');
    accept.className = 'btn primary accept';
    accept.textContent = 'Let in';
    const decline = document.createElement('button');
    decline.className = 'btn';
    decline.textContent = 'Decline';
    accept.onclick = () => { relay?.decide(member.id, true); clearRequest(member.id); };
    decline.onclick = () => { relay?.decide(member.id, false); clearRequest(member.id); };
    row.append(text, accept, decline);
    requests.set(member.id, row);
    requestsEl.append(row);
  }
  row.querySelector('span')!.textContent = `${member.name} wants to join${member.online ? '.' : ' (away right now).'}`;
  render();
}
function clearRequest(id: string) { requests.get(id)?.remove(); requests.delete(id); }

/** Host: a message from a guest. During a game only commands pass, to the host's frame, which checks them; between games guests can rename themselves. */
function onHostData(from: string, data: Data) {
  if (room.game) {
    if (data.type === 'command' && JSON.stringify(data).length < 2048) postFrame({ type: 'command', from, command: data.command });
    else if (data.type === 'back' && room.people.some((p) => p.id === from)) backToRoom();
    return;
  }
  if (data.type === 'pick' && typeof data.game === 'string' && room.people.some((p) => p.id === from)) { startGame(data.game); return; }
  const person = room.people.find((p) => p.id === from);
  if (person && data.type === 'name' && typeof data.name === 'string') {
    person.name = data.name.trim().slice(0, 24) || 'Player';
    broadcast();
  }
}

// ---- Host: catch-up, pausing, computers ----
/** Host: sends a returning guest the latest snapshot with the whole history, in chunks with ascending `historyOffset`. */
function sendCatchup(to: string) {
  if (!latestSnapshot) return;
  if (!('historyOffset' in latestSnapshot)) { sendTo(to, { type: 'snapshot', snapshot: latestSnapshot }); return; }
  // Long histories go in small ordered chunks so no single message is huge.
  const chunk = 16;
  for (let offset = 0; offset < Math.max(1, fullHistoryStates.length); offset += chunk) {
    sendTo(to, { type: 'snapshot', snapshot: { ...latestSnapshot, historyOffset: offset,
      historyStates: fullHistoryStates.slice(offset, offset + chunk), historyLabels: fullHistoryLabels.slice(offset, offset + chunk) } });
  }
}

function offlineNames() {
  return [...offline].map((id) => room.people.find((p) => p.id === id)?.name ?? 'A player').join(', ');
}

/** Shows the game banner; `which` picks its recovery buttons (host: a computer takes over; nearby: that and a reconnect code; guest: rescan). */
function showAlert(text: string, which: 'host' | 'guest' | 'nearby' | null) {
  matchAlert.hidden = false;
  matchAlertText.textContent = text;
  $('host-recovery').hidden = which !== 'host' && which !== 'nearby';
  $('nearby-recovery').hidden = which !== 'nearby';
  $('guest-recovery').hidden = which !== 'guest';
}
function clearAlert() { matchAlert.hidden = true; }

/** Host: marks a player of the running game away and pauses it on every phone. */
function markOffline(id: string) {
  if (!room.game || !inGame.has(id) || offline.has(id)) return;
  offline.add(id);
  const person = room.people.find((p) => p.id === id);
  if (person) person.ready = false;
  showAlert(`${offlineNames()} ${offline.size > 1 ? 'are' : 'is'} away. The game is paused until they're back.`, mode === 'nearby' ? 'nearby' : 'host');
  postFrame({ type: 'pause' });
  tellGuests({ type: 'pause', name: offlineNames() });
}

/** Host: resumes the game on every phone, if nobody playing is away. */
function resumeGame() {
  if (!room.game || offline.size) return;
  clearAlert();
  postFrame({ type: 'resume' });
  tellGuests({ type: 'resume' });
}

/** Host: hands every away player's seats to computers, removes them from the room (and the relay, so their key no longer returns), and resumes. */
$<HTMLButtonElement>('continue-bot').onclick = () => {
  if (!hosting || !offline.size) return;
  for (const id of offline) {
    postFrame({ type: 'replace', id });
    relay?.remove(id);
    nearbyHost?.drop(id);
    room.people = room.people.filter((p) => p.id !== id);
    inGame.delete(id);
  }
  offline.clear();
  broadcast();
  resumeGame();
};

// ---- The game frame ----
/** Shows the game view and loads `game` in the frame; `restore` (host) resumes from a saved snapshot. */
function openGame(game: string, restore: Snapshot | null = null) {
  playing = true;
  stopReplyScan();
  gameReady = false;
  restoreSnapshot = restore;
  latestSnapshot = restore;
  fullHistoryStates = Array.isArray(restore?.historyStates) ? [...restore.historyStates as unknown[]] : [];
  fullHistoryLabels = Array.isArray(restore?.historyLabels) ? [...restore.historyLabels as string[]] : [];
  frameQueue.length = 0;
  if (!restore) { offline.clear(); inGame = new Set(); }
  clearAlert();
  entry.hidden = true;
  roomView.hidden = true;
  $('match').hidden = false;
  document.querySelector('h1')!.textContent = gameInfo(game)?.name ?? 'Playing';
  document.querySelector('.intro')?.setAttribute('hidden', '');
  $('back-to-room').hidden = false;
  matchNote.textContent = hosting
    ? `You're hosting${mode === 'online' ? ` room ${prettyCode(code)}` : ''}. If you switch apps, the game waits for you.`
    : `${hostName} is hosting.`;
  frame.title = gameInfo(game)?.name ?? 'Game';
  frame.src = `/playroom/${game}/?room=1`;
}

/** Leaves the game view on this phone and shows the room again, keeping everyone connected. */
function closeGame(message = '') {
  if (!playing) return;
  postFrame({ type: 'end' });
  playing = false;
  gameReady = false;
  frame.src = 'about:blank';
  offline.clear();
  latestSnapshot = null;
  clearAlert();
  $('match').hidden = true;
  roomView.hidden = false;
  document.querySelector('h1')!.textContent = 'Play with friends';
  say(message);
  render();
  if (nearbyHost) startReplyScan();
}

/** Host: starts `game` for everyone in the room. */
function startGame(game: string) {
  if (!hosting || room.game || !fits(game, room.people.length) || room.people.some((p) => !p.ready)) return;
  room.game = game;
  relay?.lock(true);
  tellGuests({ type: 'start', game, hostName: cleanName() });
  broadcast();
  openGame(game);
  saveHost();
}
// Anyone in the room may pick: a guest's pick goes to the host, which starts it if it still fits.
pickerEl.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-game]');
  if (!button || button.disabled) return;
  if (hosting) startGame(button.dataset.game!);
  else toHost({ type: 'pick', game: button.dataset.game });
});

/** Host: ends the game for everyone and brings them back to the room. */
function backToRoom() {
  if (!hosting || !room.game) return;
  room.game = null;
  inGame = new Set();
  relay?.lock(false);
  tellGuests({ type: 'end' });
  closeGame('Pick the next game.');
  broadcast();
}
$<HTMLButtonElement>('back-to-room').onclick = () => { if (hosting) backToRoom(); else toHost({ type: 'back' }); };

// Messages from this phone's game frame: `ready` (send it `init` and anything queued),
// `snapshot` (host: keep it, forward it, save), `command` (guest: forward to the host),
// `result` (host: count the win) and `height`.
window.addEventListener('message', (event) => {
  if (event.origin !== location.origin || event.source !== frame.contentWindow || event.data?.source !== 'room-game') return;
  const message = event.data as FromGame;
  if (message.type === 'ready' && playing) {
    gameReady = true;
    const people = room.people.map(({ id, name }) => ({ id, name }));
    frame.contentWindow?.postMessage({ source: 'room', type: 'init', hosting, self, people, restore: hosting ? restoreSnapshot : null } satisfies ToGame & { source: string }, location.origin);
    restoreSnapshot = null;
    for (const queued of frameQueue.splice(0)) frame.contentWindow?.postMessage({ source: 'room', ...queued }, location.origin);
    if (hosting && offline.size) postFrame({ type: 'pause' });
  } else if (message.type === 'snapshot' && hosting && room.game) {
    const snapshot = message.snapshot as Snapshot;
    inGame = new Set(Array.isArray(message.playing) ? message.playing.filter((id) => room.people.some((p) => p.id === id)) : []);
    const offset = snapshot?.historyOffset;
    if (typeof offset === 'number' && Array.isArray(snapshot.historyStates) && Array.isArray(snapshot.historyLabels)) {
      if (offset === 0) { fullHistoryStates = []; fullHistoryLabels = []; }
      if (offset === fullHistoryStates.length) {
        fullHistoryStates.push(...snapshot.historyStates);
        fullHistoryLabels.push(...snapshot.historyLabels as string[]);
      }
      latestSnapshot = { ...snapshot, historyOffset: 0, historyStates: fullHistoryStates, historyLabels: fullHistoryLabels };
    } else latestSnapshot = snapshot;
    tellGuests({ type: 'snapshot', snapshot });
    saveHost();
  } else if (message.type === 'command' && !hosting && playing) {
    toHost({ type: 'command', command: message.command });
  } else if (message.type === 'result' && hosting && room.game && Array.isArray(message.winners)) {
    for (const id of message.winners) if (room.people.some((p) => p.id === id)) room.wins[id] = (room.wins[id] ?? 0) + 1;
    broadcast();
  } else if (message.type === 'height' && playing && Number.isFinite(message.height)) {
    frame.style.height = `${Math.max(420, Math.min(4000, message.height))}px`;
  }
});

// ---- Guest: messages from the host ----
/** Guest: a message from the host; game messages go on to this phone's frame. */
function onGuestData(data: Data) {
  if (typeof data.hostName === 'string') hostName = data.hostName.slice(0, 24);
  if (data.type === 'start' && typeof data.game === 'string' && gameInfo(data.game)) {
    if (!playing) openGame(data.game);
  } else if (data.type === 'pause' && playing) {
    showAlert(`${String(data.name ?? 'A player')} is away. The game is paused until they're back.`, null);
    postFrame({ type: 'pause' });
  } else if (data.type === 'resume' && playing) {
    clearAlert();
    postFrame({ type: 'resume' });
  } else if (data.type === 'snapshot' && playing) {
    postFrame({ type: 'snapshot', snapshot: data.snapshot });
  } else if (data.type === 'end') {
    closeGame('Back in the room. Pick the next game.');
  } else if (data.type === 'room' && Array.isArray(data.people)) {
    const first = !room.people.some((p) => p.id === self);
    room = roomOf(data);
    render();
    if (!playing && first) say('You are in. Pick a game together.');
  }
}

/** Guest: shows that the host came back or went away. An online room waits for its host; a nearby guest must scan a fresh code from the host. */
function hostPresence(online: boolean) {
  const was = hostOnline;
  hostOnline = online;
  if (online) {
    if (playing) clearAlert();
    else if (!was) say(`${hostName} is back.`);
    return;
  }
  const text = mode === 'online'
    ? `${hostName} stepped away. The room waits for them, and the game carries on when they're back.`
    : `Lost the connection to ${hostName}. Ask them to show a code to reconnect, then scan it.`;
  if (playing) showAlert(text, mode === 'nearby' ? 'guest' : null);
  else say(text);
  if (mode === 'nearby') {
    $('rescan').hidden = playing;
    showLinkState('lost');
  }
}

// ---- Room view setup ----
function showRoom(kind: 'online-host' | 'online-guest' | 'nearby-host' | 'nearby-guest') {
  entry.hidden = true;
  // Inside a room the screen is for the room and its games; the intro returns on the entry screen.
  document.querySelector('.intro')?.setAttribute('hidden', '');
  roomView.hidden = playing;
  $('room-kind').textContent = kind.startsWith('online') ? 'Online room' : 'Nearby room';
  $('online-invite').hidden = kind !== 'online-host' && kind !== 'online-guest';
  $('invite-qr').hidden = true;
  $('share').hidden = $('copy').hidden = $('show-qr').hidden = false;
  if (kind === 'online-guest') { $('share').hidden = $('show-qr').hidden = true; }
  $('nearby-invite').hidden = kind !== 'nearby-host';
  $('nearby-reply').hidden = kind !== 'nearby-guest';
  $('rescan').hidden = true;
  $('leave').textContent = hosting ? 'Close room' : 'Leave';
  render();
}

/** Stops every link and the scanner, clears the session and the URL fragment, and returns to the entry screen with `message`. Saved state is left alone. */
function resetToEntry(message = '', error = false) {
  stopReplyScan();
  closeAllDirect();
  relayOnline.clear();
  relay?.stop(); relay = null;
  nearbyHost?.stop(); nearbyHost = null;
  nearbyGuest?.stop(); nearbyGuest = null;
  stopScanner();
  mode = null; hosting = false; self = ''; code = '';
  room = newRoom();
  for (const id of [...requests.keys()]) clearRequest(id);
  if (playing) { playing = false; frame.src = 'about:blank'; }
  $('match').hidden = true;
  roomView.hidden = true;
  entry.hidden = false;
  linkStateEl.hidden = true;
  showInvite(null);
  history.replaceState(null, '', location.pathname);
  say(message, error, entryStatus);
}

// ---- Online: host ----
/** The player-facing text for a relay's final close reason; anything else reads as the relay being unreachable. */
function relayReasonText(reason: string | undefined, role: 'host' | 'guest') {
  switch (reason) {
    case 'notFound': return role === 'host' ? 'That room has closed. Create a new one.' : 'No room with that code. It may have closed, or the code has a typo.';
    case 'full': return 'That room is full, or a game is being played. Try again when it ends.';
    case 'declined': return 'The host declined your request.';
    case 'ended': return role === 'host' ? 'The room has closed.' : 'The host closed the room.';
    case 'replaced': return 'The host gave your place to someone else.';
    case 'elsewhere': return 'This room is open in another tab or on another device.';
    default: return 'Could not reach the room service. Check your internet and try again.';
  }
}

/** Hosts an online room: `create` makes a new room, otherwise it resumes one (after a reload) with the saved host key. Sets the fragment to `#host=<code>`. */
function hostOnlineRoom(roomCode: string, key: string, create: boolean) {
  if (!relayBase) { say('Online rooms are not set up on this copy of the site.', true); return; }
  mode = 'online'; hosting = true; code = roomCode; hostKey = key;
  history.replaceState(null, '', `#host=${code}`);
  $('room-code').textContent = prettyCode(code);
  showRoom('online-host');
  let welcomed = false;
  relay = new RelayLink({ base: relayBase, code, role: 'host', key, name: cleanName(), create }, {
    welcome(info) {
      welcomed = true;
      self = info.id;
      const mine = room.people.find((p) => p.id === self);
      if (!mine) room.people.unshift({ id: self, name: cleanName(), ready: true });
      else { mine.ready = true; mine.name = cleanName(); }
      for (const member of info.members ?? []) {
        if (!member.approved) { if (!room.game) showRequest(member); continue; }
        if (member.online) { relayOnline.add(member.id); peerUp(member.id, member.name); offerDirect(member.id); }
        else { relayOnline.delete(member.id); if (!directOpen(member.id)) peerDown(member.id, member.name); }
      }
      // People the relay no longer knows (removed while away).
      for (const person of [...room.people]) if (person.id !== self && !(info.members ?? []).some((m) => m.id === person.id)) removePerson(person.id);
      if (!room.game) say(room.people.length > 1 ? 'Room ready.' : 'Room ready. Share the code or the invite.');
      relay?.lock(!!room.game);
      broadcast();
    },
    member(member) {
      if (!member.approved) {
        if (room.game) return;
        showRequest(member);
        if (member.online) say(`${member.name} wants to join.`);
        return;
      }
      clearRequest(member.id);
      if (member.online) { relayOnline.add(member.id); peerUp(member.id, member.name); offerDirect(member.id); }
      else { relayOnline.delete(member.id); if (!directOpen(member.id)) peerDown(member.id, member.name); }
    },
    gone(id) { relayOnline.delete(id); closeDirect(id); clearRequest(id); if (room.people.some((p) => p.id === id)) removePerson(id); render(); },
    rename(id, name) {
      const person = room.people.find((p) => p.id === id);
      if (person && !room.game) { person.name = name; broadcast(); }
      const row = requests.get(id);
      if (row) row.querySelector('span')!.textContent = `${name} wants to join.`;
    },
    host() { /* We are the host. */ },
    approved() { /* Only guests are approved. */ },
    data: (from, data) => { if (data.type === 'rtc') onRtc(from, data); else onHostData(from, data); },
    state(state, reason) {
      // With direct links open, a lost relay matters only once it is final.
      if (state !== 'closed' && direct.size && [...direct.keys()].some(directOpen)) { showLinkState('direct'); return; }
      showLinkState(state);
      if (state === 'closed') {
        // A new code that is already in use: try another.
        if (reason === 'taken' && !welcomed && create) { relay = null; hostOnlineRoom(newCode(), key, true); return; }
        forgetHost();
        resetToEntry(relayReasonText(reason, 'host'), true);
      } else if (state === 'reconnecting' && !playing) say('Reconnecting to the room… your room is kept while you are away.');
    },
  });
  relay.start();
}

$<HTMLButtonElement>('create').onclick = () => {
  store.set('room-name', cleanName());
  room = newRoom();
  hostOnlineRoom(newCode(), hexKey(), true);
};

const inviteLink = () => `${pageBase}#room=${code}`;
$<HTMLButtonElement>('share').onclick = async () => {
  const data = { title: 'Play with friends', text: `Join my game room. Room code ${prettyCode(code)}`, url: inviteLink() };
  if (navigator.share) {
    try { await navigator.share(data); return; }
    catch (error) { if ((error as Error).name === 'AbortError') return; }
  }
  await copyText(inviteLink(), $<HTMLButtonElement>('share'));
};
$<HTMLButtonElement>('copy').onclick = () => copyText(inviteLink(), $<HTMLButtonElement>('copy'));
$<HTMLButtonElement>('show-qr').onclick = () => {
  const box = $('invite-qr');
  box.hidden = !box.hidden;
  $('show-qr').setAttribute('aria-expanded', String(!box.hidden));
  $('show-qr').textContent = box.hidden ? 'Show QR' : 'Hide QR';
  if (!box.hidden) box.innerHTML = qrSvg(inviteLink(), `Invite code for room ${code}`);
};

/** Opens the share sheet for `url` (AirDrop, Nearby Share, messaging apps), or copies it where there is none. */
async function shareLink(url: string, text: string, button: HTMLButtonElement) {
  if (navigator.share) {
    try { await navigator.share({ title: 'Play with friends', text, url }); return; }
    catch (error) { if ((error as Error).name === 'AbortError') return; }
  }
  await copyText(url, button);
}

async function copyText(text: string, button: HTMLButtonElement) {
  const label = button.textContent;
  try { await navigator.clipboard.writeText(text); button.textContent = 'Copied'; }
  catch { window.prompt('Copy this:', text); }
  window.setTimeout(() => { button.textContent = label; }, 1800);
}

// ---- Online: guest ----
/** The online guest's private seat key for this room from local storage, or a new one; a key unused for a day is replaced. */
function guestKeyFor(roomCode: string) {
  const saved = store.get<{ key: string; time: number }>(`room-online:${roomCode}:guest`);
  if (saved && /^[a-f0-9]{32}$/.test(saved.key) && Date.now() - saved.time < 86_400_000) {
    store.set(`room-online:${roomCode}:guest`, { key: saved.key, time: Date.now() });
    return saved.key;
  }
  const key = hexKey();
  store.set(`room-online:${roomCode}:guest`, { key, time: Date.now() });
  return key;
}

/** Joins an online room as a guest (or rejoins it with the saved key); sets the fragment to `#room=<code>`. */
function joinOnline(roomCode: string) {
  if (!relayBase) { say('Online rooms are not set up on this copy of the site.', true); return; }
  store.set('room-name', cleanName());
  mode = 'online'; hosting = false; code = roomCode;
  history.replaceState(null, '', `#room=${code}`);
  $('room-code').textContent = prettyCode(code);
  room = newRoom();
  showRoom('online-guest');
  say('Connecting to the room…');
  relay = new RelayLink({ base: relayBase, code, role: 'guest', key: guestKeyFor(code), name: cleanName(), create: false }, {
    welcome(info) {
      self = info.id;
      hostName = info.hostName ?? hostName;
      hostPresence(info.hostOnline !== false);
      if (!info.approved) say(`Asked ${hostName} to let you in. Waiting…${info.hostOnline === false ? ` (${hostName} is away right now.)` : ''}`);
      else if (!playing && info.hostOnline !== false) say('Back in the room.');
    },
    member() { /* Only the host hears about members. */ },
    gone() { /* Only the host hears this. */ },
    rename() { /* Only the host hears this. */ },
    host(online, name) { hostName = name; if (online || !directOpen(relay?.hostId ?? '')) hostPresence(online); },
    approved() { say(`${hostName} let you in.`); },
    data: (from, data) => { if (data.type === 'rtc') onRtc(from, data); else onGuestData(data); },
    state(state, reason) {
      if (state !== 'closed' && directOpen(relay?.hostId ?? '')) { showLinkState('direct'); return; }
      showLinkState(state);
      if (state === 'closed') {
        store.del(`room-online:${code}:guest`);
        resetToEntry(relayReasonText(reason, 'guest'), true);
      } else if (state === 'reconnecting') {
        if (playing) showAlert('Reconnecting…', null);
        else say('Reconnecting…');
      }
    },
  });
  relay.start();
}

$<HTMLFormElement>('join-form').onsubmit = (event) => {
  event.preventDefault();
  const typed = normaliseCode($<HTMLInputElement>('code-input').value);
  if (!validCode(typed)) { say('Room codes are six letters and numbers, like KQ7M2X.', true, entryStatus); return; }
  joinOnline(typed);
};

// ---- Nearby: host ----
/** The invite being made, if any; a reply is connected only after it finishes. */
let inviting: Promise<void> | null = null;
/**
 * Host: replaces the shown invite with a fresh one for the next person (in `target`, the room's
 * QR box by default), or says the room is full. Each invite connects one phone, so this runs
 * after every reply.
 */
async function refreshInvite(target: HTMLElement = $('offer-qr')) {
  if (!nearbyHost) return;
  if (room.people.length >= MAX_PEOPLE && !offline.size) {
    target.innerHTML = '<p class="muted">The room is full.</p>';
    $<HTMLInputElement>('offer-link').value = '';
    return;
  }
  target.innerHTML = '<p class="muted">Making a code…</p>';
  // A used code must never be offered again.
  $<HTMLInputElement>('offer-link').value = '';
  const job = nearbyHost.invite(pageBase).then((link) => {
    target.innerHTML = qrSvg(link, 'Invite code for this nearby room');
    $<HTMLInputElement>('offer-link').value = link;
  }).catch(() => {
    target.innerHTML = '<p class="muted">This browser could not make a direct connection code.</p>';
  });
  inviting = job;
  await job;
}

/** Hosts a nearby room with id `id`; `restored` after a reload, when every guest must scan a new code. Sets the fragment to `#nearby-host=<id>`. */
async function hostNearby(id: string, restored = false) {
  mode = 'nearby'; hosting = true; code = id; self = HOST_ID; hostKey = '';
  history.replaceState(null, '', `#nearby-host=${code}`);
  const mine = room.people.find((p) => p.id === HOST_ID);
  if (!mine) room.people.unshift({ id: HOST_ID, name: cleanName(), ready: true });
  else { mine.ready = true; mine.name = cleanName(); }
  nearbyHost = new NearbyHost(code, cleanName(), {
    peer(peerId, name, online) {
      if (online) {
        if (!peerUp(peerId, name)) { nearbyHost?.drop(peerId); say(`${name} could not join right now.`, true); }
      } else peerDown(peerId, name);
    },
    data: onHostData,
  });
  showRoom('nearby-host');
  showLinkState('direct');
  // Allowing the camera up front lets the browser offer its plain local
  // address instead of a private .local name, which some hotspots cannot
  // resolve. The host needs the camera to scan replies anyway.
  try {
    say('Allow the camera so you can scan your friends\' codes.');
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    await refreshInvite();
    for (const track of stream.getTracks()) track.stop();
    startReplyScan();
  } catch {
    await refreshInvite();
  }
  say(restored ? 'Your friends need to scan a new code to reconnect.' : 'Show the code to a friend.');
  broadcast();
}

$<HTMLButtonElement>('nearby-host').onclick = () => {
  store.set('room-name', cleanName());
  room = newRoom();
  hostNearby(randomId(4));
};

// The host's camera watches for reply codes the whole time the room is open between games, so
// pairing a phone is: they scan the invite, then hold their screen up to the host's.
let replyScanner: QrScanner | null = null;
/** The last reply code seen by the camera; the same code held in view is accepted once. */
let lastReply = '';
async function startReplyScan() {
  if (replyScanner || !nearbyHost || playing) return;
  const status = $('reply-scan-status');
  replyScanner = new QrScanner($<HTMLVideoElement>('reply-video'), (text) => {
    if (!isReply(text) || text === lastReply) return false;
    lastReply = text;
    acceptReply(text);
    return false;
  });
  $('reply-scan').hidden = false;
  $('scan-reply').hidden = true;
  status.textContent = 'Watching for a reply code…';
  try { await replyScanner.start(); }
  catch { stopReplyScan(); status.textContent = 'The camera is not available. Use the reply link or paste the code.'; }
}
function stopReplyScan() {
  replyScanner?.stop();
  replyScanner = null;
  $('reply-scan').hidden = true;
  $('scan-reply').hidden = false;
}

/** A reply code from text that may be the code itself or a reply link (`…#reply=<code>`). */
const replyFrom = (text: string) => {
  const match = text.match(/#reply=([^&\s]+)/);
  return match ? decodeURIComponent(match[1]) : text.trim();
};

/** Host: connects a guest from their reply code, reports the outcome, and shows a fresh invite either way. */
async function acceptReply(text: string, after?: () => void) {
  if (!nearbyHost) return;
  if (inviting) await inviting;
  say('Connecting to their phone…');
  try {
    const { name } = await nearbyHost.accept(text);
    say(`${name} joined.`);
    after?.();
    await refreshInvite();
  } catch (error) {
    say((error as Error).message, true);
    await refreshInvite();
  }
}

$<HTMLButtonElement>('scan-reply').onclick = () => openScanner('Scan the code on their phone', (text) => {
  if (!isReply(text)) { scannerStatus.textContent = 'That is not a reply code. Scan the code on your friend\'s phone.'; return false; }
  acceptReply(text);
  return true;
});
$<HTMLFormElement>('paste-reply').onsubmit = (event) => {
  event.preventDefault();
  const field = $<HTMLTextAreaElement>('reply-text');
  const text = replyFrom(field.value);
  if (text) { field.value = ''; acceptReply(text); }
};
$<HTMLButtonElement>('share-offer').onclick = () => {
  const link = $<HTMLInputElement>('offer-link').value;
  if (link) shareLink(link, 'Join my game: open this link on the same Wi-Fi.', $<HTMLButtonElement>('share-offer'));
};

// A reply link opened on the host's device lands in a new tab, which hands it to the room tab.
const pairing = 'BroadcastChannel' in window ? new BroadcastChannel('room-pairing') : null;
if (pairing) pairing.onmessage = (event) => {
  if (event.data?.type !== 'reply' || !nearbyHost || typeof event.data.reply !== 'string') return;
  pairing.postMessage({ type: 'taken' });
  acceptReply(event.data.reply);
};

// A dropped player rejoins during a game by scanning a fresh code.
$<HTMLButtonElement>('match-invite').onclick = async () => {
  const body = $('reconnect-body');
  body.innerHTML = '<p>1. They scan this with their Camera.</p><div class="qr-box" id="reconnect-qr"></div><p>2. Then you scan theirs.</p><button class="btn primary" id="reconnect-scan" type="button">Scan their code</button>';
  reconnectDialog.showModal();
  await refreshInvite($('reconnect-qr'));
  $<HTMLButtonElement>('reconnect-scan').onclick = () => {
    reconnectDialog.close();
    openScanner('Scan the code on their phone', (text) => {
      if (!isReply(text)) return false;
      acceptReply(text);
      return true;
    });
  };
};
$<HTMLButtonElement>('reconnect-close').onclick = () => reconnectDialog.close();

// ---- Nearby: guest ----
/** This phone's id in nearby room `id`, kept in local storage so that rejoining with a fresh code returns the same place. */
function nearbyGuestId(id: string) {
  const key = `room-nearby:${id}`;
  const saved = store.get<{ id: string; time: number }>(key);
  const guestId = saved?.id && /^[a-f0-9]{16}$/.test(saved.id) ? saved.id : randomId(8);
  store.set(key, { id: guestId, time: Date.now() });
  return guestId;
}

/** Guest: reads a nearby invite and shows the reply code for the host to scan. From inside a running game of the same room it reconnects, showing the reply over the game. */
async function joinNearby(payload: string) {
  const offer = await unpack<{ v: 1; r: string; o: string; n: string; s: string }>(payload);
  if (!offer?.r) { resetToEntry('That code could not be read. Ask the host to show a new one.', true); return; }
  const rejoin = playing && mode === 'nearby' && code === offer.r;
  nearbyGuest?.stop();
  mode = 'nearby'; hosting = false; code = offer.r; hostName = offer.n || 'The host';
  history.replaceState(null, '', location.pathname);
  self = nearbyGuestId(code);
  if (!rejoin) {
    room = newRoom();
    showRoom('nearby-guest');
  }
  $('reply-host').textContent = hostName;
  replyName.value = nameInput.value;
  say('Making your reply code…');
  try {
    const { guest, reply } = await NearbyGuest.join(payload, self, cleanName(), {
      open() {
        $('nearby-reply').hidden = true;
        $('rescan').hidden = true;
        showLinkState('direct');
        hostPresence(true);
        toHost({ type: 'name', name: cleanName() });
        if (!playing) say(`Connected to ${hostName}. Pick a game together.`);
      },
      peer(_id, _name, online) { if (!online) hostPresence(false); },
      data: (_from, data) => onGuestData(data),
    });
    nearbyGuest = guest;
    if (rejoin) {
      $('reconnect-body').innerHTML = `<p>Show this to ${escapeHtml(hostName)} so they can scan it.</p><div class="qr-box">${qrSvg(reply, 'Your reply code')}</div>`;
      reconnectDialog.showModal();
      const close = window.setInterval(() => { if (guest.open) { reconnectDialog.close(); window.clearInterval(close); } }, 300);
    } else {
      $('reply-qr').innerHTML = qrSvg(reply, 'Your reply code');
      $<HTMLInputElement>('reply-copy').value = `${pageBase}#reply=${encodeURIComponent(reply)}`;
      say(`Waiting for ${hostName} to scan your code.`);
    }
  } catch (error) {
    say((error as Error).message, true);
  }
}
$<HTMLButtonElement>('copy-offer').onclick = () => copyText($<HTMLInputElement>('offer-link').value, $<HTMLButtonElement>('copy-offer'));
$<HTMLButtonElement>('copy-reply').onclick = () => copyText($<HTMLInputElement>('reply-copy').value, $<HTMLButtonElement>('copy-reply'));
$<HTMLButtonElement>('share-reply').onclick = () =>
  shareLink($<HTMLInputElement>('reply-copy').value, 'My reply: open this on the phone hosting the game.', $<HTMLButtonElement>('share-reply'));

// ---- The scanner ----
let scanner: QrScanner | null = null;
function stopScanner() { scanner?.stop(); scanner = null; if (scannerDialog.open) scannerDialog.close(); }
/** Opens the camera dialog; `onCode` returns true to accept a code and close it, false to keep scanning. */
function openScanner(heading: string, onCode: (text: string) => boolean) {
  $('scanner-title').textContent = heading;
  scannerStatus.textContent = 'Starting the camera…';
  scannerDialog.showModal();
  scanner = new QrScanner($<HTMLVideoElement>('scanner-video'), (text) => {
    const done = onCode(text);
    if (done) window.setTimeout(stopScanner, 0);
    return done;
  });
  scanner.start().then(() => { scannerStatus.textContent = 'Hold the code inside the frame.'; })
    .catch(() => { scannerStatus.textContent = 'The camera is not available. Allow camera access, or paste the code instead.'; });
}
$<HTMLButtonElement>('scanner-close').onclick = stopScanner;
scannerDialog.addEventListener('close', () => { scanner?.stop(); scanner = null; });

/** The raw nearby invite payload from a URL fragment. Read without URLSearchParams, which would turn `+` into a space. */
const joinPayloadIn = (hash: string) => hash.match(/(?:^|[#&])join=([^&]*)/)?.[1] ?? '';

/** Handles a scanned host code: a nearby invite link joins that room, an online invite link joins that room; anything else keeps the scanner open. */
function scannedInvite(text: string) {
  const hash = text.includes('#') ? text.slice(text.indexOf('#') + 1) : '';
  const params = new URLSearchParams(hash);
  const join = joinPayloadIn(hash);
  const roomCode = normaliseCode(params.get('room') ?? '');
  if (join) { store.set('room-name', cleanName()); joinNearby(join); return true; }
  if (validCode(roomCode)) { joinOnline(roomCode); return true; }
  scannerStatus.textContent = 'That is not a room invite.';
  return false;
}
$<HTMLButtonElement>('scan-join').onclick = () => openScanner('Scan the host\'s code', scannedInvite);
$<HTMLButtonElement>('rescan-button').onclick = () => openScanner('Scan the host\'s new code', scannedInvite);
$<HTMLButtonElement>('match-rescan').onclick = () => openScanner('Scan the host\'s new code', scannedInvite);

// ---- Leaving ----
$<HTMLButtonElement>('leave').onclick = () => {
  if (hosting && room.people.length > 1 && !window.confirm('Close the room for everyone?')) return;
  forgetHost();
  if (relay) relay.leave();
  relay = null;
  closeAllDirect();
  if (!hosting && mode === 'online') store.del(`room-online:${code}:guest`);
  resetToEntry(hosting ? 'Room closed.' : 'You left the room.');
};

// ---- Names ----
/** The reply screen's own name box, for guests who arrive from the Camera; it mirrors the main one. */
const replyName = $<HTMLInputElement>('reply-name');
replyName.addEventListener('input', () => { nameInput.value = replyName.value; });
replyName.addEventListener('change', () => nameInput.dispatchEvent(new Event('change')));
nameInput.onchange = () => {
  store.set('room-name', cleanName());
  if (hosting) {
    const person = room.people.find((p) => p.id === self);
    if (person) { person.name = cleanName(); broadcast(); }
    nearbyHost?.rename(cleanName());
  } else if (mode === 'online') relay?.rename(cleanName());
  else if (mode === 'nearby') toHost({ type: 'name', name: cleanName() });
};
window.addEventListener('beforeunload', saveHostNow);

// ---- Offline readiness ----
/** Shows whether the service worker has cached this page and every room game, which nearby play without internet needs; while not, rechecks every few seconds once the service worker is active. */
async function checkOffline() {
  const el = $('offline-ready');
  if (!('serviceWorker' in navigator) || !('caches' in window)) return;
  el.hidden = false;
  try {
    const pages = ['/playroom/friends/index.html', ...ROOM_GAMES.map((g) => `/playroom/${g.slug}/index.html`)];
    const found = await Promise.all(pages.map((p) => caches.match(new URL(p, location.origin).href, { ignoreSearch: true })));
    if (found.every(Boolean)) {
      el.textContent = '✓ Saved on this phone. Nearby rooms work without internet.';
      el.classList.add('ok');
      return;
    }
  } catch { /* caches can be blocked */ }
  el.textContent = 'Saves itself for offline play after a first visit with internet. Everyone should open it once beforehand.';
  navigator.serviceWorker.ready.then(() => window.setTimeout(checkOffline, 4000)).catch(() => {});
}
checkOffline();

// ---- Arriving at the page ----
/** Resumes hosting from the saved room after a reload, with the running game and its last snapshot. False when nothing recent is saved for this room. */
function restoreHost(m: Mode, roomCode: string) {
  const saved = store.get<SavedHost>(savedKey(m, roomCode));
  if (!saved || Date.now() - saved.time > HOST_TTL) return false;
  if (saved.name && !nameInput.value) nameInput.value = saved.name;
  room = roomOf(saved.room);
  room.people = room.people.map((p) => ({ ...p, ready: false }));
  code = roomCode;
  hosting = true; mode = m; self = saved.self;
  if (room.game) {
    openGame(room.game, saved.snapshot);
    inGame = new Set(room.people.map((p) => p.id));
    // Everyone else counts as away until their link says they are back.
    for (const p of room.people) if (p.id !== saved.self) markOffline(p.id);
  }
  if (m === 'online') hostOnlineRoom(roomCode, saved.key, false);
  else hostNearby(roomCode, true);
  return true;
}

let invitedCode: string | null = null;
/**
 * An online invite link (or the room's QR code) opens a short join screen: the room, the
 * player's name and one button. The full page, for creating or hosting a room, is one tap away.
 * Null shows the full page again.
 */
function showInvite(roomCode: string | null) {
  invitedCode = roomCode;
  $('invite-head').hidden = $('invite-join').hidden = !roomCode;
  $('modes').hidden = !!roomCode;
  if (roomCode) $('invite-code').textContent = prettyCode(roomCode);
  document.querySelector('h1')!.textContent = roomCode ? 'Join a room' : 'Play with friends';
  document.querySelector('.intro')?.toggleAttribute('hidden', !!roomCode);
}
$('invite-go').onclick = () => { if (invitedCode) joinOnline(invitedCode); };
nameInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && invitedCode) { event.preventDefault(); joinOnline(invitedCode); }
});
$('invite-other').onclick = () => {
  showInvite(null);
  say('', false, entryStatus);
  history.replaceState(null, '', location.pathname);
};

const params = new URLSearchParams(location.hash.slice(1));
const invitedRoom = params.get('room');
const hostRoom = params.get('host');
const nearbyRoom = params.get('nearby-host');
const joinPayload = joinPayloadIn(location.hash.slice(1));
suggested = gameInfo(params.get('game')) ? params.get('game') : null;

if (hostRoom && validCode(hostRoom)) {
  if (!restoreHost('online', hostRoom)) resetToEntry('That room has closed. Create a new one.');
} else if (nearbyRoom && /^[a-f0-9]{8}$/.test(nearbyRoom)) {
  if (!restoreHost('nearby', nearbyRoom)) resetToEntry('That nearby room has ended. Host a new one.');
} else if (params.has('reply')) {
  // A guest's reply link opened on the host's device: pass it to the room tab and say what happened.
  const reply = replyFrom(location.hash);
  history.replaceState(null, '', location.pathname);
  $('modes').hidden = true;
  say('Passing the reply to your room…', false, entryStatus);
  let taken = false;
  if (pairing) {
    pairing.addEventListener('message', (event) => {
      if (event.data?.type !== 'taken') return;
      taken = true;
      say('Done. Your friend is joining; you can close this tab and go back to the room.', false, entryStatus);
    });
    pairing.postMessage({ type: 'reply', reply });
  }
  window.setTimeout(() => {
    if (!taken) say('No room is open in this browser. Open the link on the device hosting the game, in the browser where its room is open.', true, entryStatus);
  }, 2000);
} else if (joinPayload) {
  joinNearby(joinPayload);
} else if (invitedRoom) {
  const typed = normaliseCode(invitedRoom);
  if (validCode(typed)) {
    $<HTMLInputElement>('code-input').value = typed;
    // A returning guest (refresh, or iOS reloading the tab) goes straight back in.
    if (store.get(`room-online:${typed}:guest`)) joinOnline(typed);
    else {
      showInvite(typed);
      nameInput.focus();
    }
  } else say('That invite link is not valid. Ask your friend for a new one.', true, entryStatus);
} else if (params.has('nearby') || params.has('online')) {
  $(`mode-${params.has('nearby') ? 'nearby' : 'online'}`).classList.add('highlight');
}
if (suggested) $('suggested').textContent = `To play ${gameInfo(suggested)!.name}, start a room and invite your friends.`;

if (!relayBase) {
  $<HTMLButtonElement>('create').disabled = true;
  $<HTMLButtonElement>('join').disabled = true;
  $('mode-online').querySelector('p')!.textContent = 'Online rooms are not set up on this copy of the site.';
}
