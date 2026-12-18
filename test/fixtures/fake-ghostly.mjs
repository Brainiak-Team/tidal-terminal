#!/usr/bin/env node
// A stand-in for the `ghostly` command, enough for unit tests: `daemon --profile P` runs a daemon on the profile's
// socket with the real greeting/hello proofs; `daemon status --profile P` answers like the real one. State and the
// event journal live in the profile folder, so a restarted daemon replays from a cursor the way the real one does.
// `test.receive` {chat, text, card?, file?} stands in for a message arriving from a contact; a received file's bytes
// are given as `bytes` (base64). `button.press`, `file.send` and `file.save` keep the real methods' shapes.
import { createHmac, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

const args = process.argv.slice(2);
const profile = args[args.indexOf("--profile") + 1];
const dir = join(process.env.GHOSTLY_HOME, "profiles", profile);
const sock = join(dir, "daemon.sock");
const lockFile = join(dir, "daemon.lock");
const stateFile = join(dir, "fake-state.json");
const blobs = join(dir, "fake-files");

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

if (args[0] === "daemon" && args[1] === "status") {
  const pid = existsSync(lockFile) ? Number(readFileSync(lockFile, "utf8").trim()) : 0;
  const running = pid > 0 && alive(pid) && existsSync(sock);
  console.log(JSON.stringify(running ? { running: true, socket: sock, pid } : { running: false }));
  process.exit(0);
}
if (args[0] !== "daemon") { console.error("fake ghostly: unsupported command"); process.exit(2); }

const secret = randomBytes(32);
const proof = (role, nonce) => createHmac("sha256", secret).update(`ghostly-${role}:${nonce}`).digest("hex");
const state = existsSync(stateFile)
  ? JSON.parse(readFileSync(stateFile, "utf8"))
  : { seq: 0, journal: [], chats: [{ id: "c1", name: "Test chat", live: true, lastMessageAt: null, pairing: null }], messages: [] };
const save = () => writeFileSync(stateFile, JSON.stringify(state));
const subscribers = new Set();

function emit(event) {
  const e = { seq: ++state.seq, id: randomBytes(6).toString("hex"), at: Date.now(), ...event };
  state.journal.push(e);
  save();
  for (const s of subscribers) s.write(JSON.stringify({ event: e }) + "\n");
}

function message(chat, from, text, delivery, extra = {}) {
  const m = { id: randomBytes(8).toString("hex"), chat, from, text, timestamp: Date.now(), delivery, nick: from === "me" ? null : "peer", ...extra };
  state.messages.push(m);
  const c = state.chats.find((x) => x.id === chat);
  if (c) c.lastMessageAt = m.timestamp;
  return m;
}

const methods = {
  "chat.list": () => ({ chats: state.chats }),
  "chat.history": ({ chat, limit = 50 }) => {
    if (!state.chats.some((c) => c.id === chat)) throw { code: "not_found", message: `no chat ${chat}` };
    return { messages: state.messages.filter((m) => m.chat === chat).slice(-limit) };
  },
  "chat.send": ({ chat, text }) => {
    if (!state.chats.some((c) => c.id === chat)) throw { code: "not_found", message: `no chat ${chat}` };
    const m = message(chat, "me", text, "sending");
    emit({ type: "message.sent", chat, messageId: m.id });
    // Release 2 tests: a text containing "#fail" fails to deliver, so it can be retried.
    const outcome = text.includes("#fail") ? "failed" : "delivered";
    setTimeout(() => { m.delivery = outcome; emit({ type: "message.delivery", chat, messageId: m.id, delivery: outcome, ...(outcome === "failed" ? { error: "peer offline" } : {}) }); }, 20);
    return { chat, messageId: m.id, delivery: "sending" };
  },
  // As the real daemon: only my own message, never a delivered one; same id.
  "chat.retry": ({ chat, message: ref }) => {
    const m = state.messages.find((x) => x.chat === chat && x.id === ref);
    if (!m) throw { code: "not_found", message: "no such message" };
    if (m.from !== "me") throw { code: "invalid", message: "Only your own messages can be sent again" };
    if (m.delivery === "delivered") throw { code: "invalid", message: "Nothing to send again: it was delivered" };
    m.delivery = "sending";
    setTimeout(() => { m.delivery = "delivered"; emit({ type: "message.delivery", chat, messageId: m.id, delivery: "delivered" }); }, 20);
    return { chat, messageId: m.id };
  },
  "test.react": ({ chat, message: ref, emoji, by = "peer-key" }) => {
    const m = state.messages.find((x) => x.chat === chat && x.id === ref);
    if (!m) throw { code: "not_found", message: "no such message" };
    m.reactions = [...(m.reactions ?? []), { by, emoji, at: Date.now() }];
    emit({ type: "message.reaction", chat, messageId: m.id, by, emoji, removed: false, mine: false });
    return { ok: true };
  },
  "button.press": ({ chat, message: ref, button }) => {
    const target = state.messages.find((m) => m.chat === chat && m.id === ref && m.from !== "me");
    if (!target) throw { code: "not_found", message: "no such message from someone else" };
    const b = target.card?.buttons.find((x) => x.id === button);
    if (!b) throw { code: "not_found", message: `no button ${button}` };
    const m = message(chat, "me", b.label, "sending", { press: { messageId: target.id, button: b.id, label: b.label } });
    emit({ type: "message.sent", chat, messageId: m.id });
    return { chat, messageId: target.id, button: b.id, label: b.label, replyId: m.id };
  },
  "file.send": ({ chat, path, name, mime, voice }) => {
    if (!state.chats.some((c) => c.id === chat)) throw { code: "not_found", message: `no chat ${chat}` };
    const id = `${chat}-out-${randomBytes(6).toString("hex")}`;
    mkdirSync(blobs, { recursive: true });
    copyFileSync(path, join(blobs, id));
    const file = { id, name: name ?? path.split("/").pop(), size: statSync(path).size, mime: mime ?? "application/octet-stream", ...(voice ? { voice: { duration: 1000 } } : {}) };
    const m = message(chat, "me", file.name, "sending", { file });
    emit({ type: "message.sent", chat, messageId: m.id });
    return { chat, messageId: m.id, file };
  },
  "file.save": ({ file, path }) => {
    if (!existsSync(join(blobs, file))) throw { code: "not_found", message: `no file ${file}` };
    copyFileSync(join(blobs, file), path);
    return { file, path };
  },
  // Relay pass-through checks: answer with what was asked.
  "chat.react": ({ chat, message, emoji }) => ({ chat, message, emoji }),
  "chat.edit": ({ chat, message, text }) => ({ chat, message, text }),
  "button.update": ({ chat, message, chosen, closed }) => ({ chat, message, chosen, closed }),
  "test.receive": ({ chat, text, card, file, bytes }) => {
    if (file && bytes) { mkdirSync(blobs, { recursive: true }); writeFileSync(join(blobs, file.id), Buffer.from(bytes, "base64")); }
    const m = message(chat, "peer-key", text, null, { ...(card ? { card } : {}), ...(file ? { file } : {}) });
    emit({ type: "message.received", chat, messageId: m.id });
    return { messageId: m.id };
  },
};

const server = createServer((socket) => {
  const at = Date.now();
  socket.write(JSON.stringify({ greeting: { pid: process.pid, at, proof: proof("greeting", `${process.pid}:${at}`) } }) + "\n");
  let hello = false;
  let buf = "";
  socket.on("error", () => {});
  socket.on("close", () => subscribers.delete(socket));
  socket.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const req = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      const reply = (body) => socket.write(JSON.stringify({ id: req.id, ...body }) + "\n");
      if (!hello) {
        if (req.method !== "daemon.hello") { socket.destroy(); return; }
        hello = true;
        reply({ result: { proof: proof("daemon", req.params.nonce) } });
        continue;
      }
      if (req.method === "events.subscribe") {
        const since = req.params?.since;
        if (typeof since === "number") for (const e of state.journal.filter((x) => x.seq > since)) socket.write(JSON.stringify({ event: e }) + "\n");
        subscribers.add(socket);
        reply({ result: { subscribed: true, lastSeq: state.seq } });
        continue;
      }
      const fn = methods[req.method];
      if (!fn) { reply({ error: { code: "unknown_method", message: req.method } }); continue; }
      try { reply({ result: fn(req.params ?? {}) }); } catch (e) { reply({ error: e }); }
    }
  });
});

rmSync(sock, { force: true });
writeFileSync(join(dir, "daemon.secret"), secret.toString("hex"), { mode: 0o600 });
writeFileSync(lockFile, String(process.pid));
server.listen(sock);
const stop = () => { server.close(); rmSync(sock, { force: true }); rmSync(lockFile, { force: true }); process.exit(0); };
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
