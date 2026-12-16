import { EventEmitter } from "node:events";
import { createConnection, type Socket } from "node:net";
import { HELLO, newNonce, provesDaemon, provesGreeting, readDaemonSecret } from "./proof.ts";

export interface GhostlyEvent {
  seq: number;
  id: string;
  type: string;
  at: number;
  chat?: string;
  group?: string;
  [key: string]: unknown;
}

export class DaemonError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const MAX_LINE = 16 * 1024 * 1024;

/**
 * One proved connection to a profile daemon's socket. Requests are matched to answers by id. A connection that
 * subscribes becomes an event stream (one per connection, as the daemon allows), so the bridge keeps two:
 * one for calls, one for events.
 */
export class DaemonConnection extends EventEmitter {
  private readonly socket: Socket;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private closed = false;

  private constructor(socket: Socket) {
    super();
    this.socket = socket;
  }

  /** Connects, checks the greeting and the hello, and resolves once the daemon is proved. */
  static open(socketPath: string, profileDir: string, timeoutMs = 10_000): Promise<DaemonConnection> {
    return new Promise((resolve, reject) => {
      const socket = createConnection(socketPath);
      const conn = new DaemonConnection(socket);
      let stage: "greeting" | "hello" | "ready" = "greeting";
      let secret: Buffer | null = null;
      const nonce = newNonce();
      const fail = (error: Error) => { clearTimeout(timer); socket.destroy(); reject(error); };
      const timer = setTimeout(() => fail(new DaemonError("timeout", `no proved greeting from ${socketPath}`)), timeoutMs);
      let buf = "";
      socket.on("error", (error) => { if (stage !== "ready") fail(error); else conn.shut(error); });
      socket.on("close", () => { if (stage !== "ready") fail(new DaemonError("closed", "socket closed before the daemon was proved")); else conn.shut(); });
      socket.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        if (buf.length > MAX_LINE) { fail(new DaemonError("too_long", "line too long")); return; }
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (!line.trim()) continue;
          let message: unknown;
          try { message = JSON.parse(line); } catch { fail(new DaemonError("bad_line", "daemon wrote a line that is not JSON")); return; }
          if (stage === "greeting") {
            secret = readDaemonSecret(profileDir);
            if (!secret || !provesGreeting(secret, profileDir, message)) { fail(new DaemonError("refused", "greeting did not prove the profile's daemon")); return; }
            stage = "hello";
            socket.write(JSON.stringify({ id: 0, method: HELLO, params: { nonce } }) + "\n");
          } else if (stage === "hello") {
            const answer = message as { id?: unknown; result?: unknown };
            if (answer.id !== 0 || !provesDaemon(secret!, nonce, answer.result)) { fail(new DaemonError("refused", "hello answer did not prove the daemon")); return; }
            stage = "ready";
            clearTimeout(timer);
            resolve(conn);
          } else {
            conn.take(message);
          }
        }
      });
    });
  }

  private take(message: unknown): void {
    const m = message as { id?: number; result?: unknown; error?: { code?: string; message?: string }; event?: GhostlyEvent };
    if (m.event) { this.emit("event", m.event); return; }
    if (typeof m.id !== "number") return;
    const waiter = this.pending.get(m.id);
    if (!waiter) return;
    this.pending.delete(m.id);
    clearTimeout(waiter.timer);
    if (m.error) waiter.reject(new DaemonError(m.error.code ?? "error", m.error.message ?? "daemon error"));
    else waiter.resolve(m.result);
  }

  call<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<T> {
    if (this.closed) return Promise.reject(new DaemonError("closed", "connection closed"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new DaemonError("timeout", `${method} timed out`)); }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.socket.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }

  /** Turns this connection into an event stream from `since` (null: from now). Events arrive as "event". */
  subscribe(since: number | null): Promise<{ subscribed: boolean; lastSeq: number }> {
    return this.call("events.subscribe", since === null ? {} : { since });
  }

  private shut(error?: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const [, waiter] of this.pending) { clearTimeout(waiter.timer); waiter.reject(new DaemonError("closed", "connection closed")); }
    this.pending.clear();
    this.emit("close", error);
  }

  close(): void {
    this.socket.end();
    this.socket.destroy();
    this.shut();
  }

  get isClosed(): boolean { return this.closed; }
}
