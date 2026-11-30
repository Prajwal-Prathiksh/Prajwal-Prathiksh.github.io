// The protocol between the Play with friends room (room.ts) and a game page running inside it.
//
// The room loads a game page as `/playroom/<game>/?room=1` in an iframe on every phone. The
// host's frame runs the real game: its own setup screen with the room's people, the rules and
// any computer players. Guests' frames show the host's snapshots and send their moves to the
// host's frame, which checks them. The room carries the messages between phones, and handles
// presence, pausing and handing an absent player's seats to a computer, so a game only deals
// with its rules and its screen.
//
// A game page calls `roomLink()` once at start-up. It returns null outside a room, so the same
// page serves play on one device.

/** A person in the room. `id` is stable for the session (it survives reconnects). */
export interface RoomPerson { id: string; name: string }

/** Messages from the room to the game frame. */
export type ToGame =
  /**
   * Sent once, after the frame says `ready`. The host's frame shows its setup screen with
   * `people` (host first), or resumes `restore`, its own last snapshot, after the host's tab
   * reloaded. A guest's frame waits for snapshots.
   */
  | { type: 'init'; hosting: boolean; self: string; people: RoomPerson[]; restore: unknown }
  /** Host only: a guest's move, from `from`. The game checks it against its rules. */
  | { type: 'command'; from: string; command: unknown }
  /** Guests only: the host's latest snapshot. */
  | { type: 'snapshot'; snapshot: unknown }
  /** A player in the match is away: hold play until `resume`. */
  | { type: 'pause' }
  | { type: 'resume' }
  /** Host only: person `id` is gone for good; give their seats to computer players. */
  | { type: 'replace'; id: string }
  /** Host only: person `from` is back on another device as `to`; their seats move to `to`. */
  | { type: 'reseat'; from: string; to: string }
  /** The host closed the match; the frame is about to be unloaded. */
  | { type: 'end' };

/** Messages from the game frame to the room. */
export type FromGame =
  | { type: 'ready' }
  /** The page's height in CSS pixels, so the room sizes the frame to fit. */
  | { type: 'height'; height: number }
  /**
   * Host only: the game's state for the guests' frames, after every change. `playing` lists
   * the room people who hold a seat (the room pauses only for them). A snapshot may carry an
   * append-only history in chunks (`historyOffset`, `historyStates`, `historyLabels`): the room
   * reassembles it to catch up a returning guest and to save the match.
   */
  | { type: 'snapshot'; snapshot: unknown; playing: string[] }
  /** Guest only: this phone's move, for the host's frame. */
  | { type: 'command'; command: unknown }
  /** Host only, once per finished game: the people who won (empty for a draw or a computer's win). */
  | { type: 'result'; winners: string[] };

/** Everything a game page needs from the room. */
export interface RoomLink {
  /** Sends a message to the room; see `FromGame`. */
  send(message: FromGame): void;
}

/** The handlers a game page gives `roomLink`, one per `ToGame` type it uses. */
export type RoomHandlers = { [K in ToGame['type']]?: (message: Extract<ToGame, { type: K }>) => void };

/** True when this page is a game frame inside a room. */
export const inRoom = typeof location !== 'undefined' && new URLSearchParams(location.search).has('room') && window.parent !== window;

/**
 * Connects this game page to the room that embeds it: routes the room's messages to `handlers`,
 * reports the page's height whenever it changes, and says `ready` (after which `init` arrives).
 * Null outside a room. Marks the page with `data-room="true"` on `<html>`, so styles can hide
 * what a room does not use (back links, the page's own heading).
 */
export function roomLink(handlers: RoomHandlers): RoomLink | null {
  if (!inRoom) return null;
  const send = (message: FromGame) => window.parent.postMessage({ source: 'room-game', ...message }, location.origin);
  document.documentElement.dataset.room = 'true';
  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin || event.source !== window.parent || event.data?.source !== 'room') return;
    const message = event.data as ToGame;
    (handlers[message.type] as ((m: ToGame) => void) | undefined)?.(message);
  });
  new ResizeObserver(() => send({ type: 'height', height: document.body.scrollHeight + 8 })).observe(document.body);
  send({ type: 'ready' });
  return { send };
}
