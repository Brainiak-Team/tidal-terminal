import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { dirname } from "node:path";
import { DaemonConnection, type GhostlyEvent } from "./ghostly/client.ts";
import type { Bridge } from "./ghostly/bridge.ts";
import { CHANNEL, type Metrics } from "./metrics.ts";

/**
 * The relay endpoint for NanoClaw's thin Ghostly adapter (D17, spec Q8): a Unix socket, owner-only, no token.
 * Line JSON in the Ghostly daemon's own style, plus an `identity` on every call. Only identities marked
 * `relay: true` are reachable; that flag is the per-profile switch for the cutover waves.
 *
 *   → {"id":1,"method":"relay.hello"}                        ← {"id":1,"result":{"version":1,"identities":[…]}}
 *   → {"id":2,"method":"chat.send","params":{"identity":"regalis","chat":"…","text":"…"}}
 *   → {"id":3,"method":"events.subscribe","params":{"identity":"regalis","since":42}}
 *                                                            ← {"event":{…,"identity":"regalis"}} …
 *
 * A subscribing connection becomes that identity's event stream (one per connection, as with the daemon). It reads
 * the daemon's own journal through its own daemon connection, so `since` replays what the adapter missed. When the
 * daemon goes away the relay connection closes; the adapter reconnects with its last `seq`.
 *
 * 0.3.1: emits "subscription" (identity, up) when an event subscription opens or closes, which drives the down light,
 * and logs each relayed call as a metric of kind `relay` under the agent's identity (Q3).
 */
export const RELAY_VERSION = 1;

/** Daemon calls the adapter may make, with their time limits. Anything else is refused. */
const CALLS: Record<string, number> = {
  "chat.list": 60_000,
  "chat.history": 60_000,
  "chat.send": 60_000,
  "button.press": 60_000,
  // The adapter's seen emoji and reactions, edits, and closing a question card after a press (Relay — Result, host).
  "chat.react": 60_000,
  "chat.edit": 60_000,
  "button.update": 60_000,
  "file.send": 120_000,
  "file.save": 75_000,
};

const MAX_LINE = 1024 * 1024;

interface Request { id?: unknown; method?: unknown; params?: unknown }

export class RelayServer extends EventEmitter {
  private readonly server: Server;
  private readonly sockets = new Set<Socket>();
  private readonly streams = new Set<DaemonConnection>();

  private readonly bridge: Bridge;
  private readonly relayed: ReadonlySet<string>;
  private readonly metrics: Metrics | null;
  readonly path: string;

  constructor(bridge: Bridge, relayed: ReadonlySet<string>, path: string, metrics: Metrics | null = null) {
    super();
    this.metrics = metrics;
    this.bridge = bridge;
    this.relayed = relayed;
    this.path = path;
    this.server = createServer((socket) => this.accept(socket));
  }

  async listen(): Promise<void> {
    mkdirSync(dirname(this.path), { recursive: true });
    if (existsSync(this.path)) rmSync(this.path);
    // Owner-only from the moment it exists: the umask covers the bind, the chmod makes sure.
    const umask = process.umask(0o177);
    try {
      await new Promise<void>((resolve, reject) => {
        this.server.once("error", reject);
        this.server.listen(this.path, () => { this.server.off("error", reject); resolve(); });
      });
    } finally {
      process.umask(umask);
    }
    chmodSync(this.path, 0o600);
  }

  async close(): Promise<void> {
    for (const s of this.streams) s.close();
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    rmSync(this.path, { force: true });
  }

  private accept(socket: Socket): void {
    this.sockets.add(socket);
    let stream: DaemonConnection | null = null;
    let buf = "";
    const write = (message: unknown) => { if (!socket.destroyed) socket.write(JSON.stringify(message) + "\n"); };
    socket.on("close", () => { this.sockets.delete(socket); if (stream) { this.streams.delete(stream); stream.close(); } });
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      if (buf.length > MAX_LINE) { write({ error: { code: "too_long", message: "line too long" } }); socket.destroy(); return; }
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let req: Request;
        try { req = JSON.parse(line) as Request; } catch { write({ error: { code: "bad_line", message: "not JSON" } }); continue; }
        void this.handle(req, write, () => stream, (s) => { stream = s; }, socket);
      }
    });
  }

  private async handle(req: Request, write: (m: unknown) => void, current: () => DaemonConnection | null, setStream: (s: DaemonConnection) => void, socket: Socket): Promise<void> {
    const id = typeof req.id === "number" || typeof req.id === "string" ? req.id : null;
    const fail = (code: string, message: string) => write({ id, error: { code, message } });
    const method = typeof req.method === "string" ? req.method : "";
    const params = req.params && typeof req.params === "object" && !Array.isArray(req.params) ? { ...(req.params as Record<string, unknown>) } : {};

    if (method === "relay.hello") {
      const identities = this.bridge.status().filter((s) => this.relayed.has(s.id)).map((s) => ({ id: s.id, profile: s.profile, connected: s.connected }));
      return write({ id, result: { version: RELAY_VERSION, identities } });
    }

    const identityId = params.identity;
    delete params.identity;
    if (typeof identityId !== "string" || !this.relayed.has(identityId)) return fail("not_relayed", `identity ${String(identityId)} is not relayed`);
    const identity = this.bridge.get(identityId);

    if (method === "events.subscribe") {
      if (current()) return fail("already_subscribed", "this connection already streams events");
      const { socket: daemonSocket } = identity.daemon;
      if (!daemonSocket) return fail("not_connected", `identity ${identityId} is not running`);
      try {
        const conn = await DaemonConnection.open(daemonSocket, identity.daemon.profileDir);
        if (socket.destroyed) { conn.close(); return; }
        setStream(conn);
        this.streams.add(conn);
        conn.on("event", (event: GhostlyEvent) => write({ event: { ...event, identity: identityId } }));
        let up = false;
        conn.on("close", () => {
          this.streams.delete(conn);
          socket.end();
          if (up) { up = false; this.emit("subscription", identityId, false); }
        });
        const since = typeof params.since === "number" ? params.since : null;
        const result = await conn.subscribe(since);
        if (!conn.isClosed) { up = true; this.emit("subscription", identityId, true); }
        return write({ id, result: { ...result, identity: identityId } });
      } catch (error) {
        return fail((error as { code?: string }).code ?? "error", (error as Error).message);
      }
    }

    const timeout = CALLS[method];
    if (!timeout) return fail("unknown_method", `method ${method} is not relayed`);
    const started = Date.now();
    const log = (ok: boolean) => this.metrics?.log({
      channel: CHANNEL, identity: identityId, kind: "relay", exchange: typeof params.chat === "string" ? params.chat : null,
      ms: Date.now() - started, ok, detail: method,
    });
    try {
      const result = await identity.call(method, params, timeout);
      log(true);
      write({ id, result });
    } catch (error) {
      log(false);
      fail((error as { code?: string }).code ?? "error", (error as Error).message);
    }
  }
}
