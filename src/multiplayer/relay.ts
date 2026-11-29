// The online link for Chowka Bhara rooms: one WebSocket from this page to the
// room relay (worker/chowka-signal.ts). Used by the session layer in
// src/games/chowka-bhara/online-lobby.ts.
//
// Phones freeze background tabs, and Safari drops their sockets within seconds
// of switching apps, so a lost socket is routine rather than an exit. The link
// presents a private seat key on every connection, so the relay returns the
// same seat; it reconnects on its own with back-off, and at once when the page
// becomes visible, regains focus or the network returns; and it pings so a
// socket that died without closing is noticed. Only a refusal or ending that
// the relay names (see FINAL) stops it for good.

/** Which side of the room this page is: the host runs the game and owns the room; guests only talk to the host. */
export type Role = 'host' | 'guest';
/**
 * A guest as the relay reports it to the host. `id` is the relay-assigned seat id (stable across
 * reconnects with the same key); `approved` means the host has let them in, and until then they are
 * a join request; `online` means they have a live socket right now.
 */
export type MemberInfo = { id: string; name: string; approved: boolean; online: boolean };
/** The socket's condition as shown to the player; `closed` is final and the link does not reconnect. */
export type LinkState = 'connecting' | 'online' | 'reconnecting' | 'closed';

/** Callbacks a {@link RelayLink} reports to. Some events reach only one role, as noted on each. */
export type RelayEvents = {
  /**
   * Sent on every successful (re)connect, so it is also the signal that a reconnect worked.
   * The host receives `members` (every guest, let in or waiting); a guest receives `hostName`,
   * `approved` and `hostOnline`.
   */
  welcome(info: { id: string; hostId: string; hostName?: string; approved?: boolean; hostOnline?: boolean; members?: MemberInfo[] }): void;
  /** Host only: a guest asked to join, was let in, or came online or went away. */
  member(member: MemberInfo): void;
  /** Host only: a guest left, was declined, or was removed; their seat id no longer exists in the room. */
  gone(id: string): void;
  /** Host only: a guest changed their name. */
  rename(id: string, name: string): void;
  /** Guest only: the host's socket came back or dropped. The room stays open while the host is away. */
  host(online: boolean, name: string): void;
  /** Guest only: the host let this player in; game messages flow from now on. */
  approved(): void;
  /** A game message. Guests receive only the host's messages, and the host receives only approved guests'. */
  data(from: string, data: Record<string, unknown>): void;
  /**
   * Link state changes. `closed` comes only from the relay, with its reason (`notFound`, `taken`,
   * `full`, `declined`, `ended`, `replaced` or `invalid`); `leave()` and `stop()` end the link
   * without reporting a state.
   */
  state(state: LinkState, reason?: string): void;
};

// Reasons the relay sends in an `error` message before it refuses or ends a connection. The
// socket close that follows is final for these; any other close is a drop and is retried.
const FINAL = new Set(['notFound', 'taken', 'full', 'declined', 'ended', 'replaced', 'elsewhere', 'invalid']);

/**
 * One player's connection to one room on the relay. Nothing happens until `start()`. Messages
 * sent while the socket is not open are dropped, not queued: the host resends the lobby, or the
 * match and its catch-up snapshots, whenever a player comes back.
 */
export class RelayLink {
  /** This player's seat id in the room, from the latest `welcome`; empty until the first one. */
  self = '';
  /** The host's seat id, from the latest `welcome`; empty until the first one. */
  hostId = '';
  private socket: WebSocket | null = null;
  private create: boolean;
  private retry = 0;
  private retryTimer = 0;
  private pingTimer = 0;
  private pongTimer = 0;
  private openTimer = 0;
  private finished = false;
  private lastTick = Date.now();
  private tickTimer = 0;
  private reason = '';
  private readonly wake = () => this.check();
  private readonly onVisible = () => { if (document.visibilityState === 'visible') this.check(); };

  /**
   * @param opts - `base` is the relay's `ws:`/`wss:` origin without a trailing slash; `code` the
   *   six-character room code; `key` this player's private seat key (32 lowercase hex
   *   characters), which must stay the same across reloads to keep the seat; `create` lets a host
   *   create the room if it does not exist yet, and applies only until the first `welcome`, so a
   *   reconnect after the room has closed reports `notFound` instead of opening a new one.
   */
  constructor(
    private opts: { base: string; code: string; role: Role; key: string; name: string; create: boolean },
    private on: RelayEvents,
  ) {
    this.create = opts.create;
  }

  /** Connects and starts watching for the page waking up (visibility, focus, `online`, `pageshow`, and long gaps between timer ticks). */
  start() {
    document.addEventListener('visibilitychange', this.onVisible);
    window.addEventListener('online', this.wake);
    window.addEventListener('pageshow', this.wake);
    window.addEventListener('focus', this.wake);
    // A frozen page's timers stop. A long gap between ticks means we just woke up.
    this.tickTimer = window.setInterval(() => {
      const now = Date.now();
      if (now - this.lastTick > 6000) this.check();
      this.lastTick = now;
    }, 2000);
    this.connect();
  }

  get open() { return this.socket?.readyState === WebSocket.OPEN; }

  /**
   * Sends a game message. From the host, `to` is a guest's seat id or `'*'` for every guest let
   * in; from a guest the relay delivers to the host whatever `to` says, and only once let in.
   */
  send(to: string, data: Record<string, unknown>) { this.raw({ type: 'msg', to, data }); }
  /** Host only: lets a waiting guest in, or declines them (the relay forgets them and closes their socket for good). Accepting when three guests are already seated declines them instead. */
  decide(to: string, accept: boolean) { this.raw({ type: 'decision', to, accept }); }
  /** Host only: takes a guest's seat away; their open socket is closed with `replaced` and their key no longer returns the seat. */
  remove(to: string) { this.raw({ type: 'remove', to }); }
  /** Host only: a locked room refuses new join requests with `full`; guests who already have a seat can still reconnect. */
  lock(locked: boolean) { this.raw({ type: locked ? 'lock' : 'unlock' }); }
  /** A guest's new name reaches the host at once; the host's own name is sent with its next (re)connect. */
  rename(name: string) { this.opts.name = name; if (this.opts.role === 'guest') this.raw({ type: 'name', name }); }

  /** The host ends the room for everyone, or a guest gives up their seat. Final: the link stops and no `closed` state is reported. */
  leave() {
    this.raw({ type: this.opts.role === 'host' ? 'close' : 'leave' });
    this.stop('left');
  }

  /** Stops reconnecting and closes the socket without telling the relay anything, so the seat is kept as if the phone had dropped. */
  stop(reason = 'stopped') {
    this.finished = true;
    window.clearTimeout(this.retryTimer);
    window.clearInterval(this.tickTimer);
    this.clearTimers();
    document.removeEventListener('visibilitychange', this.onVisible);
    window.removeEventListener('online', this.wake);
    window.removeEventListener('pageshow', this.wake);
    window.removeEventListener('focus', this.wake);
    const socket = this.socket;
    this.socket = null;
    // Let a final message flush before closing.
    if (socket) window.setTimeout(() => socket.close(1000, reason), 50);
  }

  private raw(value: unknown) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(value));
  }

  private clearTimers() {
    window.clearInterval(this.pingTimer);
    window.clearTimeout(this.pongTimer);
    window.clearTimeout(this.openTimer);
  }

  private url() {
    const q = new URLSearchParams({ role: this.opts.role, key: this.opts.key, name: this.opts.name });
    if (this.create) q.set('create', '1');
    return `${this.opts.base}/room/${this.opts.code}?${q}`;
  }

  private connect() {
    if (this.finished) return;
    window.clearTimeout(this.retryTimer);
    this.clearTimers();
    const old = this.socket;
    this.socket = null;
    if (old) { old.onclose = old.onmessage = old.onerror = old.onopen = null; try { old.close(); } catch { /* gone */ } }
    this.on.state(this.retry ? 'reconnecting' : 'connecting');
    let socket: WebSocket;
    try { socket = new WebSocket(this.url()); }
    catch { this.later(); return; }
    this.socket = socket;
    this.reason = '';
    // iOS can leave a new socket stuck "connecting" after waking. Give up and retry.
    this.openTimer = window.setTimeout(() => {
      if (this.socket === socket && socket.readyState !== WebSocket.OPEN) { this.retry = Math.max(this.retry, 1); this.connect(); }
    }, 8000);
    socket.onopen = () => {
      if (this.socket !== socket) return;
      window.clearTimeout(this.openTimer);
      this.pingTimer = window.setInterval(() => this.ping(), 15_000);
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      if (event.data === 'pong') { window.clearTimeout(this.pongTimer); return; }
      let message: Record<string, unknown>;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      switch (message.type) {
        case 'welcome': {
          this.retry = 0;
          this.create = false;
          this.self = String(message.id);
          this.hostId = String(message.hostId);
          this.on.state('online');
          this.on.welcome(message as Parameters<RelayEvents['welcome']>[0]);
          break;
        }
        case 'member': this.on.member(message.member as MemberInfo); break;
        case 'gone': this.on.gone(String(message.id)); break;
        case 'rename': this.on.rename(String(message.id), String(message.name)); break;
        case 'host': this.on.host(message.online === true, String(message.name ?? 'The host')); break;
        case 'approved': this.on.approved(); break;
        case 'msg':
          if (message.data && typeof message.data === 'object') this.on.data(String(message.from), message.data as Record<string, unknown>);
          break;
        case 'error': this.reason = String(message.reason); break;
      }
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.clearTimers();
      if (FINAL.has(this.reason)) {
        this.finished = true;
        this.stop(this.reason);
        this.on.state('closed', this.reason);
      } else this.later();
    };
  }

  private later() {
    if (this.finished) return;
    this.on.state('reconnecting');
    const delay = Math.min(8000, 400 * 2 ** this.retry++);
    // A hidden page is frozen anyway; the visibility event reconnects it.
    this.retryTimer = window.setTimeout(() => this.connect(), delay);
  }

  /** A socket that gives no pong within 6 s is treated as dead even though it still looks open. */
  private ping() {
    if (!this.open) return;
    this.socket!.send('ping');
    window.clearTimeout(this.pongTimer);
    this.pongTimer = window.setTimeout(() => { this.retry = Math.max(this.retry, 1); this.connect(); }, 6000);
  }

  /** Called when the page may have woken: reconnect a missing or closing socket at once, or ping an open one to prove it is alive. */
  private check() {
    if (this.finished) return;
    if (!this.socket || this.socket.readyState === WebSocket.CLOSED || this.socket.readyState === WebSocket.CLOSING) {
      this.retry = Math.min(this.retry, 1);
      this.connect();
    } else if (this.open) this.ping();
  }
}
