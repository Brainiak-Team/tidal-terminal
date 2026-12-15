import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { Agent, request } from "node:http";
import { writeFileSync } from "node:fs";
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
});
