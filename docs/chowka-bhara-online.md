# Chowka Bhara with friends

`/playroom/chowka-bhara/online/` offers two ways to play on separate phones. In both, the host's
browser runs the rules, throws, computers and deals; guests send commands for their own seat, and
the host checks each one and sends snapshots after throws and moves. Everyone sees their own home
square at the bottom. While a player is away the match pauses; the host can wait, give the seat to
a computer, or restart with one.

The session layer (`src/games/chowka-bhara/online-lobby.ts`) does not care how messages travel:
an online link and a nearby link (`src/multiplayer/`) report the same events.

## Online

- The host creates a room with a six-character code (no 0/O or 1/I/L) and shares it by link,
  share sheet or QR code. An invite link opens a short join screen; up to three friends ask to
  join and the host lets them in.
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

Open `http://127.0.0.1:4324/playroom/chowka-bhara/online/` and create a room. Open the invite
link in a private window, join with another name, let them in from the host tab, and start: both
should show the same throws, moves and history, and a refreshed tab should rejoin. For Nearby,
host a nearby game, open its "Copy the link" invite in a private window, and paste the reply code
back. Phones need HTTPS for the camera and share sheet, so test them through an HTTPS tunnel.

## Deploying the relay

`npx wrangler deploy` publishes `wrangler.jsonc` to Cloudflare. The deploy workflow passes the
GitHub repository variable `PUBLIC_CHOWKA_SIGNAL_URL` (the Worker's `wss://` address) into the
static build; without it the page says online rooms are unavailable, and Nearby still works.
Redeploy the Worker whenever `worker/chowka-signal.ts` changes.
