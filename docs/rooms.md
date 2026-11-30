# Play with friends

`/playroom/friends/` puts two to four people's phones in one room, online or nearby, and keeps
them connected while they play game after game. The host picks a game from those that seat the
room's head count (the rest are greyed out); everyone's page loads it, they play, and the host
brings everyone back to pick the next one. Each person's wins add up for the session. Room games
are listed with their player counts in `src/games/catalog.ts` (`room`).

## How a game runs in a room

The room (`src/multiplayer/Room.astro`, `room.ts`) loads the game page on every phone as
`/playroom/<game>/?room=1` in an iframe. The host's frame runs the real game: its own setup
screen with the room's people (who plays which side, computers for the empty seats, options),
the rules, and any computer players. Guests' frames show the host's snapshots and send their
moves to the host's frame, which checks each one. The room carries the messages between phones
and owns everything about connections: presence, pausing while a player is away, handing an
absent player's seats to a computer, and resuming a host tab that iOS reloads.

The protocol between the room and a game frame is `src/multiplayer/room-frame.ts`: `init`,
`command`, `snapshot`, `pause`, `resume`, `replace`, `reseat` and `end` to the game; `ready`,
`height`, `snapshot`, `command` and `result` from it. A game page calls `roomLink()` once, which
returns null outside a room, so the same page serves play on one device.

### Making a game playable in a room

1. Give its catalog entry a `room: { min, max }`.
2. In its page, call `roomLink()` with handlers, as `src/games/tic-tac-toe/TicTacToe.astro`
   does: show a setup step on the host, keep a map from each side to a room person id, apply
   moves only on the host (a guest's `command` counts only from the person whose turn it is),
   send a `snapshot` after every change and a `result` when a game ends, and hide the page's
   own heading and links under `html[data-room]`.

## Online

- The host creates a room with a six-character code (no 0/O or 1/I/L) and shares it by link,
  share sheet or QR code. An invite link opens a short join screen; up to three friends ask to
  join and the host lets them in. While a game is being played the room accepts no new people.
- Every message travels over one WebSocket per phone to the Cloudflare Worker in
  `worker/chowka-signal.ts`, one Durable Object per room, so there are no direct connections to
  fail on mobile networks.
- A dropped connection never means leaving. Every player keeps a private seat key in local
  storage, and reconnecting with it returns the same seat. `src/multiplayer/relay.ts` reconnects
  with back-off, at once when the page becomes visible or the network returns, and pings every
  15 seconds; the Worker treats a socket silent for 45 seconds as dropped. If the same seat
  connects from a second tab or device, the older one is told and stops.
- A room waits 30 minutes for an absent host and queues join requests meanwhile. The host's
  device keeps the room and the latest game snapshot, so a host tab that iOS reloads resumes the
  match.
- The Worker keeps only the room's seats and keys, deletes them when the room ends, and stores no
  game state. It accepts WebSockets only from `SITE_ORIGIN` (`wrangler.jsonc`). Room codes travel
  in URL fragments, which ordinary HTTP requests do not send, though the relay sees the code in
  its WebSocket path.

## Nearby

Phones on the same Wi-Fi or hotspot connect directly over WebRTC data channels, with no internet
and no ICE servers. `src/multiplayer/nearby.ts` swaps the one-time offer and answer as QR codes:
the host shows an invite, a guest scans it with the phone's Camera, and the host scans the guest's
reply in the page (`src/multiplayer/qr.ts`; jsQR where the browser has no BarcodeDetector, as in
Safari). Each code carries only the ICE credentials, DTLS fingerprint, role and addresses, about
180 characters, and the receiver rebuilds a standard description. The service worker keeps the
pages on the device, so everyone needs to have opened the site once while online. A player who
drops scans a fresh code; a phone the host does not recognise takes over an away seat. Players
can see one another's local network addresses.

## Testing locally

```sh
npm run build
npm run preview -- --host 127.0.0.1 --port 4324
npm run signal:dev    # in another terminal: the relay on port 8787
```

Open `http://127.0.0.1:4324/playroom/friends/` and create a room. Open the invite
link in a private window, join with another name, let them in from the host tab, and pick a
game: both should show the same moves, and a refreshed tab should rejoin. For Nearby,
host a nearby room, open its "Copy the link" invite in a private window, and paste the reply code
back. Phones need HTTPS for the camera and share sheet, so test them through an HTTPS tunnel.

## Deploying the relay

`npx wrangler deploy` publishes `wrangler.jsonc` to Cloudflare. The deploy workflow passes the
GitHub repository variable `PUBLIC_CHOWKA_SIGNAL_URL` (the Worker's `wss://` address) into the
static build; without it the page says online rooms are unavailable, and Nearby still works.
Redeploy the Worker whenever `worker/chowka-signal.ts` changes.
