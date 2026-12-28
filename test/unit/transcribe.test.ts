import { writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../../server/app.ts";
import { resolveConfig } from "../../server/config.ts";
import { Bridge } from "../../server/ghostly/bridge.ts";
import { Metrics } from "../../server/metrics.ts";
import { openDb } from "../../server/state.ts";
import { audioFormat, Transcriber } from "../../server/transcribe.ts";
import { cornerStep } from "../../web/src/lib/corner.ts";
import { IDLE, SETTLE_MS, step, voiceHold, voiceStep, type Voice } from "../../web/src/lib/gesture.ts";
import { joined } from "../../web/src/lib/transcribe.ts";
import { tempHome, until } from "./helpers.ts";

const cleanups: Array<() => unknown> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });
const LOGIN = "m@example.com", H = { "tailscale-user-login": LOGIN };

/** A stand-in for the transcription service: `answer` decides, and what arrived is kept. */
async function service(answer: (body: Buffer) => { status: number; body: string } | Promise<{ status: number; body: string }>) {
  const seen: Array<{ headers: IncomingHttpHeaders; body: string }> = [];
  let open = 0, most = 0;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    most = Math.max(most, ++open);
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", async () => {
      const body = Buffer.concat(chunks);
      seen.push({ headers: req.headers, body: body.toString() });
      const a = await answer(body);
      open--;
      res.writeHead(a.status, { "content-type": "application/json" }).end(a.body);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanups.push(() => { server.closeAllConnections(); server.close(); });
  const t = tempHome(); cleanups.push(t.done);
  const tokenFile = join(t.home, "token");
  writeFileSync(tokenFile, "s3cret-token\n");
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/transcribe`, tokenFile, home: t.home, seen, most: () => most };
}
const ok = (text: string) => ({ status: 200, body: JSON.stringify({ text }) });

describe("1.0.0 item 22: transcription on the server", () => {
  it("hands over the raw audio with the token and the format, and gives the text back once asked", async () => {
    const s = await service((b) => ok(`heard ${b} `));
    const config = resolveConfig({ allowedLogin: LOGIN, ghostly: { bin: "x", home: s.home, identities: [{ id: "work", profile: "w" }] }, transcription: { url: s.url, tokenFile: s.tokenFile } }, s.home);
    const db = openDb(":memory:");
    const app = await buildApp({ config, db, bridge: new Bridge(), metrics: new Metrics(db) });
    cleanups.push(() => app.close());
    expect((await app.inject({ url: "/api/health", headers: H })).json().transcription).toBe(true);
    const r = await app.inject({ method: "POST", url: "/api/transcriptions", headers: { ...H, "content-type": "audio/mp4" }, payload: Buffer.from("abc") });
    const { id } = r.json();
    const view = async () => (await app.inject({ url: `/api/transcriptions/${id}`, headers: H })).json();
    await until(async () => (await view()).state === "done", 3000, "text");
    expect(await view()).toEqual({ state: "done", text: "heard abc" });
    expect(s.seen[0].headers).toMatchObject({ authorization: "Bearer s3cret-token", "x-audio-format": "m4a" });
    await app.inject({ method: "DELETE", url: `/api/transcriptions/${id}`, headers: H });
    expect((await app.inject({ url: `/api/transcriptions/${id}`, headers: H })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/api/transcriptions", headers: { ...H, "content-type": "audio/webm" }, payload: "" })).statusCode).toBe(400);
    expect((await app.inject({ url: `/api/transcriptions/${id}` })).statusCode).toBe(403);
  });

  it("is off until it is configured", async () => {
    const t = tempHome(); cleanups.push(t.done);
    const config = resolveConfig({ allowedLogin: LOGIN, ghostly: { bin: "x", home: t.home, identities: [{ id: "work", profile: "w" }] } }, t.home);
    const db = openDb(":memory:");
    const app = await buildApp({ config, db, bridge: new Bridge(), metrics: new Metrics(db) });
    cleanups.push(() => app.close());
    expect((await app.inject({ url: "/api/health", headers: H })).json().transcription).toBe(false);
    expect((await app.inject({ method: "POST", url: "/api/transcriptions", headers: { ...H, "content-type": "audio/webm" }, payload: Buffer.from("a") })).statusCode).toBe(404);
  });

  it("one note at a time, a few may wait, and a dropped one is never sent", async () => {
    const s = await service(async (b) => { await new Promise((r) => setTimeout(r, 40)); return ok(String(b)); });
    const t = new Transcriber(s.url, s.tokenFile);
    const ids = ["a", "b", "c", "d", "e"].map((x) => t.start(Buffer.from(x), "webm")!);
    expect(t.start(Buffer.from("f"), "webm")).toBeNull();
    t.drop(ids[1]);
    await until(() => t.view(ids[4])?.state === "done", 3000, "the last");
    expect(ids.map((i) => t.view(i)?.text)).toEqual(["a", undefined, "c", "d", "e"]);
    expect(s.seen.map((x) => x.body)).toEqual(["a", "c", "d", "e"]);
    expect(s.most()).toBe(1);
  });

  it("each failure says what went wrong, without the service's own words", async () => {
    const answers: Record<string, { status: number; body: string }> = { 401: { status: 401, body: "{}" }, 413: { status: 413, body: "{}" }, 400: { status: 400, body: "{}" }, 500: { status: 500, body: '{"error":"/secret/path"}' }, bad: { status: 200, body: "<html>" }, quiet: ok("  ") };
    const s = await service((b) => answers[String(b)]);
    const t = new Transcriber(s.url, s.tokenFile);
    const why = async (x: Transcriber, body: string) => { const id = x.start(Buffer.from(body), "webm")!; await until(() => x.view(id)?.state === "failed", 3000, body); return x.view(id)!.error; };
    expect(await why(t, "401")).toBe("the transcription service refused Tidal's token");
    expect(await why(t, "413")).toBe("the recording is too large to transcribe");
    expect(await why(t, "400")).toBe("the recording could not be read");
    expect(await why(t, "500")).toBe("the transcription service failed (500)");
    expect(await why(t, "bad")).toBe("the transcription service gave no text");
    expect(await why(t, "quiet")).toBe("no words were heard");
    expect(await why(new Transcriber("http://127.0.0.1:1/x", s.tokenFile), "x")).toBe("the transcription service cannot be reached");
    expect(await why(new Transcriber(s.url, join(s.home, "absent")), "x")).toBe("the transcription token could not be read");
  });

  it("a finished text is forgotten after a while", async () => {
    const s = await service(() => ok("x"));
    const t = new Transcriber(s.url, s.tokenFile, 400);
    const id = t.start(Buffer.from("a"), "webm")!;
    await until(() => t.view(id)?.state === "done", 3000, "done");
    await until(() => t.view(id) === null, 3000, "forgotten");
    expect(["audio/webm;codecs=opus", "audio/mp4", "audio/ogg", ""].map(audioFormat)).toEqual(["webm", "m4a", "ogg", "webm"]);
  });
});

describe("1.0.0 item 22: the swipe left", () => {
  const down = { type: "down", x: 100, y: 100, t: 0 } as const, left = { type: "move", x: 50, y: 95, t: 60 } as const;
  it("turns the note into text from the pill and from the corner, with or without text in the box; only while a note is in hand", () => {
    const [pressed] = step(IDLE, down, true);
    expect(step(pressed, left, true)[1]).toBe("voice-transcribe");
    expect(step(pressed, left, false)[1]).toBeNull();
    expect(step(pressed, { ...left, x: 150 }, true)[1]).toBeNull();
    for (const text of [true, false]) expect(cornerStep(cornerStep(IDLE, down, text)[0], left, text)[1]).toBe("voice-transcribe");
  });

  it("the way to the Voice option leads left, so the starting hold counts it only once the note runs", () => {
    let g = voiceHold(100, 100, 0);
    for (const [x, t] of [[70, 100], [30, 400]]) { const [n, e] = step(g, { type: "move", x, y: 100, t }, false); expect(e).toBeNull(); g = n; }
    expect(step(g, { type: "move", x: 28, y: 60, t: 450 }, false)[1]).toBe("voice-send");
    expect(step(g, { type: "move", x: 0, y: 100, t: SETTLE_MS + 10 }, false)[1]).toBeNull();
    expect(step(g, { type: "move", x: -8, y: 100, t: SETTLE_MS + 20 }, false)[1]).toBe("voice-transcribe");
  });

  it("the note stays in hand, held, from recording, paused or held; then it can be sent, tried again or discarded", () => {
    const rec: Voice = { mode: "recording", ms: 1000, at: 5000 };
    expect(voiceStep(rec, { type: "transcribe", t: 7000 })).toEqual([{ mode: "held", ms: 3000 }, "transcribe"]);
    expect(voiceStep({ mode: "paused", ms: 9 }, { type: "transcribe", t: 1 })).toEqual([{ mode: "held", ms: 9 }, "transcribe"]);
    const held: Voice = { mode: "held", ms: 3000 };
    expect(voiceStep(held, { type: "transcribe", t: 1 })[1]).toBe("transcribe");
    expect(voiceStep(held, { type: "send", t: 1 })[1]).toBe("upload");
    expect(voiceStep(held, { type: "discard", t: 1 })[1]).toBe("drop");
    expect(voiceStep({ mode: "off" }, { type: "transcribe", t: 1 })).toEqual([{ mode: "off" }, null]);
  });

  it("the text goes after what the box holds", () => {
    expect([joined("", "b"), joined("a", "b"), joined("a ", "b"), joined("a\n", "b"), joined("  ", "b")]).toEqual(["b", "a b", "a b", "a\nb", "b"]);
  });
});
