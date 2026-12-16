# Tidal Terminal — release 1 (agents)

Mainiak's workspace with his NanoClaw agents. Release 0 part A (see `Release 0 — Spec.md` in the shared vault) is the
server: it runs Ghostly daemons, bridges them to the browser, gates access by Tailscale login and logs metrics.
Release 1 (`Release 1 — Spec.md`) adds the app: the agent strip with status lights and a standing chat with every
agent, on phone, tablet and laptop. Built so far: C1–C4, against test identities and a fake status source. C5 (real
agents and NanoClaw status) and C6 (hand tests) wait for release 0 part B.

```sh
npm install
cp tidal.config.example.json tidal.config.json   # set allowedLogin, ghostly.bin, identities, standing chats
npm run build                                     # typecheck + app into web/dist
npm start                                         # listens on 127.0.0.1:8740, behind Tailscale Serve
```

Config: `standing.identity` is the identity Mainiak speaks as; `standing.agents` lists each agent's `id`, placeholder
`glyph` (`al`, `re`, `pi`, `li`, `cr`, `pa`) and standing `chat`. `dev: true` turns on the fake status source's
`POST /api/dev/working {agent, working}`; never in a real install.

Tests:

- `npm test`: unit suite. The server against a stand-in daemon (`test/fixtures/fake-ghostly.mjs`): T1, T2, T6,
  the bridge, standing chats, lights, strip order, presses, uploads and file ranges (T18–T20). The web logic: the
  send-switcher and voice machines (T17, T21) and the safe Markdown renderer.
- `npm run test:browser`: builds the app, then drives it in headless Chromium (`CHROMIUM`, default
  `/usr/bin/chromium`) with a fake microphone: themes and lights (T15), layouts and the phone drawer (T16), the
  send-switcher and Enter (T17), strip order and cards across two clients (T18), live lights and reduced motion (T19),
  voice notes on phone and laptop (T21). Screenshots go to `test-output/r1`.
- `npm run test:live`: T3–T5, T7 and T20 (a card, its press and a file between the two identities) on the real Ghostly network with two fresh profiles in a temp home, deleted
  afterwards. Needs `GHOSTLY_BIN` (defaults to the recon copy) and Chromium. Run `npm run build` first.

API (all behind the gate):

- `GET /api/health`, `GET /api/status`
- `GET /api/identities/:id/chats`, `GET /api/identities/:id/chats/:chat/history?limit=`
- `POST /api/identities/:id/chats/:chat/send {text}`
- `POST /api/identities/:id/chats/:chat/press {message, button}`: answer a card
- `POST /api/identities/:id/chats/:chat/files?name=&voice=1`: upload a file (raw body), sent through the daemon
- `GET /api/identities/:id/files/:file?mime=&name=`: a file from a chat, with byte ranges; sandboxed
- `GET /api/agents`, `PUT /api/strip {order}`: the strip, its lights and Mainiak's order
- `GET /ws`: the stream. `status`, `agents` (strip and lights on any change), and `chat` (the chat's fresh history)

Layouts: wide (laptop, tablet landscape) is strip | standing chats | chat. Compact (width under 900 px, or a portrait
screen under 1100 px) is the chat full screen with the agents in a button-opened left drawer. Touch screens send with
the corner send-switcher (swipe up sends; hold for Voice, Agents, Chat; a tap only pulses); a laptop sends with Enter
and records with a hold on the microphone button. Theme and reduced motion are per device, under Settings.
