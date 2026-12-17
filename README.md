# Tidal Terminal

Mainiak's web workspace for chatting with his NanoClaw agents, on phone, tablet and laptop. A Node server runs Ghostly
daemons and bridges them to a React app in the browser. Access is limited to one Tailscale login.

Specs live in the shared Obsidian vault under `Tidal Terminal/` (PRD, `Release 0 — Spec.md`, `Release 1 — Spec.md`).
They are the source of truth.

```sh
npm install
cp tidal.config.example.json tidal.config.json   # then edit it
npm run build
npm start                                         # 127.0.0.1:8740, served through Tailscale Serve
```

`tidal.config.json` is never committed. Keep `dev` off in a real install.

Tests: `npm test` (unit), `npm run test:browser` (headless Chromium), `npm run test:live` (real Ghostly network, temp profiles).

## Relay for NanoClaw

NanoClaw's thin Ghostly adapter reaches agent identities through a Unix socket, `<dataDir>/relay.sock` (override:
`relay.socket`). It is owner-only (0600) with no token, so NanoClaw must run as the same user. It is opened only when
some identity in `ghostly.identities` has `"relay": true`; that flag switches one profile over per cutover wave.

One JSON object per line, in the Ghostly daemon's style, with an `identity` on every call:

- `relay.hello` → `{ version: 1, identities: [{ id, profile, connected }] }` (relayed identities only)
- `chat.list`, `chat.history`, `chat.send`, `chat.react`, `chat.edit`, `button.press`, `button.update`, `file.send`,
  `file.save`: passed to that identity's daemon
- `events.subscribe` `{ identity, since? }`: the connection becomes that identity's event stream, each event with
  `identity` added; `since` replays from the daemon's journal. The stream closes if the daemon stops; reconnect with
  the last `seq`.

Errors: `not_relayed`, `unknown_method`, `already_subscribed`, `not_connected`, or the daemon's own code.

Layout: `server/` (Fastify, Ghostly bridge, SQLite), `web/` (React app), `test/`.

License: AGPL-3.0 (`LICENSE`).
