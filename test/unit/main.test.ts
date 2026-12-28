import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { Agent, createServer, request } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openDb, Settings } from "../../server/state.ts";
import { FAKE_BIN, tempHome, until } from "./helpers.ts";

const MAIN = resolve(import.meta.dirname, "../../server/main.ts");
const LOGIN = "mainiak@example.com";

/** A fresh agent: the global one follows the container proxy settings (NODE_USE_ENV_PROXY), which do not exempt loopback. */
function http(port: number, path: string, body?: unknown): Promise<{ status: number; json: () => any }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, agent: new Agent(), method: body ? "POST" : "GET", headers: { "tailscale-user-login": LOGIN, ...(body ? { "content-type": "application/json" } : {}) } }, (res) => {
      let text = "";
      res.on("data", (d) => { text += d; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, json: () => JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

function run(configFile: string) {
  const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", MAIN], { env: { ...process.env, TIDAL_CONFIG: configFile }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise<number | null>((r) => child.on("exit", (code) => r(code)));
  return { child, exited, log: () => out };
}

describe("server process (T1)", () => {
  it("starts, serves health, stops cleanly on SIGTERM, and keeps state across a restart", async () => {
    const t = tempHome("a");
    try {
      const port = 20000 + Math.floor(Math.random() * 20000);
      const configFile = join(t.home, "tidal.config.json");
      writeFileSync(configFile, JSON.stringify({ allowedLogin: LOGIN, port, dataDir: "data", ghostly: { bin: FAKE_BIN, home: t.home, identities: [{ id: "a", profile: "a" }] } }));
      const get = (path: string) => http(port, path);

      for (let round = 1; round <= 2; round++) {
        const server = run(configFile);
        const status = await until(async () => {
          const res = await get("/api/status").catch(() => null);
          const body = res?.status === 200 ? res.json() as { identities: { connected: boolean }[] } : null;
          return body?.identities[0]?.connected ? body : null;
        }, 15_000, `server up (round ${round})`);
        expect(status.identities).toHaveLength(1);
        expect((await get("/api/health")).json()).toMatchObject({ ok: true });
        if (round === 1) {
          const sent = await http(port, "/api/identities/a/chats/c1/send", { text: "persist me" });
          expect(sent.status).toBe(200);
          await new Promise((r) => setTimeout(r, 500)); // let sent + delivered events land and move the cursor
        }
        server.child.kill("SIGTERM");
        expect(await server.exited).toBe(0);
        await expect(get("/api/health")).rejects.toThrow();
      }
      const db = openDb(join(t.home, "data", "tidal.db"));
      expect(new Settings(db).get<number>("ghostly.cursor.a")).toBe(2);
      expect(new Settings(db).get<number>("metrics.lastNote")).toBeTypeOf("number");
      expect(db.prepare("SELECT kind FROM metric_events ORDER BY id").all().map((r) => (r as { kind: string }).kind)).toEqual(["out", "delivered"]);
      db.close();
    } finally { t.done(); }
  });

  it("1.0.0 item 24: previews open on their own port and stop with the server; a taken port leaves Tidal running", async () => {
    const t = tempHome("a");
    const blocker = createServer();
    try {
      const port = 20000 + Math.floor(Math.random() * 20000), second = port + 1;
      const configFile = join(t.home, "tidal.config.json");
      writeFileSync(configFile, JSON.stringify({
        allowedLogin: LOGIN, port, dataDir: "data", address: "https://tidal.example", previews: { port: second, address: "https://tidal.example:9443" },
        ghostly: { bin: FAKE_BIN, home: t.home, identities: [{ id: "a", profile: "a" }] }, standing: { identity: "a", agents: [{ id: "alleniak", glyph: "al", chat: "c1" }] },
        projects: { dir: "Projects" }, mirrors: { dir: "mirrors" },
      }));
      const site = join(t.home, "mirrors", "alleniak", ".tidal", "previews", "TT", "Site");
      mkdirSync(site, { recursive: true });
      writeFileSync(join(site, "index.html"), '{"page":true}');
      const up = () => until(async () => (await http(port, "/api/health").catch(() => null))?.status === 200, 15_000, "server up");

      const server = run(configFile);
      await up();
      const secret = () => { const db = openDb(join(t.home, "data", "tidal.db")); try { return new Settings(db).get<string>("previews.secret")!; } finally { db.close(); } };
      const first = secret(), key = createHmac("sha256", first).update(JSON.stringify(["alleniak", "TT", "Site"])).digest("base64url");
      const page = await until(() => http(second, `/${key}/alleniak/TT/Site/`).catch(() => null), 5000, "previews up");
      expect([page.status, page.json()]).toEqual([200, { page: true }]);
      expect((await http(second, "/alleniak/TT/Site/")).status).toBe(404);
      server.child.kill("SIGTERM");
      expect(await server.exited).toBe(0);

      await new Promise<void>((done) => blocker.listen(second, "127.0.0.1", done));
      const again = run(configFile);
      await up();
      await until(async () => again.log().includes("previews are off"), 5000, "the reason in the log");
      expect(secret()).toBe(first); // a page keeps its address through a restart
      again.child.kill("SIGTERM");
      expect(await again.exited).toBe(0);
    } finally { blocker.close(); t.done(); }
  }, 40_000);
});
