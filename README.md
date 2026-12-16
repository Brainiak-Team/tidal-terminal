# Tidal Terminal — release 0, part A

The host-free part of release 0 (see `Release 0 — Spec.md` in the shared vault): a server that runs Ghostly daemons,
bridges them to the browser, gates access by Tailscale login, and logs metrics; plus a throwaway unstyled shell (D2).

```sh
npm install
cp tidal.config.example.json tidal.config.json   # set allowedLogin, ghostly.bin, identities
npm run build                                     # typecheck + shell into web/dist
npm start                                         # listens on 127.0.0.1:8740, behind Tailscale Serve
```

Tests:

- `npm test`: unit suite (T1, T2, T6 and the bridge against a stand-in daemon, `test/fixtures/fake-ghostly.mjs`).
- `npm run test:live`: T3–T5 and T7 on the real Ghostly network with two fresh profiles in a temp home, deleted
  afterwards. Needs `GHOSTLY_BIN` (defaults to the recon copy) and Chromium for the T7 screenshot
  (`test-output/t7-shell.png`). Run `npm run build` first so the shell exists.

API (all behind the gate): `GET /api/health`, `GET /api/status`, `GET /api/identities/:id/chats`,
`GET /api/identities/:id/chats/:chat/history?limit=`, `POST /api/identities/:id/chats/:chat/send {text}`,
`GET /ws` (stream: `status`, and `chat` with the chat's fresh history after any change).

License: AGPL-3.0 (`LICENSE`).
