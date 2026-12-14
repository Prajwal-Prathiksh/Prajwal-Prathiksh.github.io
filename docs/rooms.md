# Play with friends

`/friends/` puts two to four people's phones in one room, online or nearby, and keeps
them connected while they play game after game. Anyone in the room picks a game from those that seat the
room's head count (the rest are greyed out); everyone's page loads it, they play, and anyone can bring everyone back to pick the next one. Each person's wins add up for the session. Room games
are listed with their player counts in `src/games/catalog.ts` (`room`).

## How a game runs in a room

The room (`src/multiplayer/Room.astro`, `room.ts`) loads the game page on every phone as
`/<game>/?room=1` in an iframe. The host's frame runs the real game: its own setup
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

A guest's frame receives the host's snapshots in full, so a game with hidden information (Hide &
Sink's fleets) keeps each player's secret on their own phone: snapshots carry only what both may
see, the guest's frame answers moves against its own secret with a `command`, and each player
publishes a fingerprint of the secret before play and shows it at the end, so a false answer is
caught (`src/games/hide-and-sink/play.ts`). A game whose layout sizes itself from the screen's
height must also fix its own height in a room, since the room sizes the frame to the page.

## Online

- The host creates a room with a six-character code (no 0/O or 1/I/L) and shares it by link,
  share sheet or QR code. An invite link opens a short join screen; up to three friends ask to
  join and the host lets them in. While a game is being played the room accepts no new people.
- Every message travels over one WebSocket per phone to the Cloudflare Worker in
  `worker/room-relay.ts`, one Durable Object per room, so there are no direct connections to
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

## On the same Wi-Fi

An online room also opens a direct WebRTC link between the host and each guest, negotiated
through the relay and with no STUN server, so it connects only when both phones are on the same
network. Messages then go over the direct link, and a person counts as present while either link
is up: a game on the same Wi-Fi carries on if the internet drops, and the relay catches up when
it returns. Joining still needs the internet once, for the six-character code.

## Nearby, with no internet

Phones on the same Wi-Fi or hotspot connect directly over WebRTC data channels, with no internet
and no ICE servers. With no server to look up a short code, each phone has to hand the other its
connection description once: `src/multiplayer/nearby.ts` packs it into a link of about 200
characters (ICE credentials, DTLS fingerprint, role and addresses; the receiver rebuilds a
standard description). The DTLS fingerprint alone is 32 random bytes, so no short code can carry
it.

- The host shows an invite as a QR code and a link. A guest scans it with the Camera, or opens
  the link sent over AirDrop, Nearby Share or a messaging app.
- The guest's page shows a reply, also as a QR code and a link. The host's camera watches for
  reply codes the whole time the room is open, so the guest just holds up their screen; or the
  guest sends the reply link, and opening it on the host's device hands it to the room tab over a
  BroadcastChannel (same browser).
- The service worker keeps the pages on the device, so everyone needs to have opened the site
  once while online. A player who drops pairs again the same way; a phone the host does not
  recognise takes over an away seat. Players can see one another's local network addresses.

### On a flight

Two phones need a network they both reach. In airplane mode with Wi-Fi on, they can both join the
plane's Wi-Fi without paying: many airlines (Delta, Alaska, Southwest, British Airways and others)
let messaging apps through for free, which is enough to send the invite and reply links, and the
game itself then runs directly between the phones if the plane's network lets passengers' devices
reach each other (many public networks block that; it needs trying). Otherwise an Android phone's
hotspot, a laptop sharing a network, or a travel router gives the phones a network. Two iPhones
with no network at all can reach each other only through Apple's peer-to-peer framework
(MultipeerConnectivity), which a native app can use and a web page cannot.

## Testing locally

```sh
npm run build
npm run preview -- --host 127.0.0.1 --port 4324
npm run signal:dev    # in another terminal: the relay on port 8787
```

Open `http://127.0.0.1:4324/friends/` and create a room. Open the invite
link in a private window, join with another name, let them in from the host tab, and pick a
game: both should show the same moves, and a refreshed tab should rejoin. For Nearby, host a
nearby room, open its copied invite link in a private window, and paste the reply link back into
the host's "Paste it instead" box. Phones need HTTPS for the camera and share sheet, so test them through an HTTPS tunnel.

## Deploying the relay

`npx wrangler deploy` publishes `wrangler.jsonc` to Cloudflare. The deploy workflow passes the
GitHub repository variable `PUBLIC_CHOWKA_SIGNAL_URL` (the Worker's `wss://` address) into the
static build; without it the page says online rooms are unavailable, and Nearby still works.
Redeploy the Worker whenever `worker/room-relay.ts` changes.
