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

Layout: `server/` (Fastify, Ghostly bridge, SQLite), `web/` (React app), `test/`.

License: AGPL-3.0 (`LICENSE`).
