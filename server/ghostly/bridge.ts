import { EventEmitter } from "node:events";
import { DaemonConnection, type GhostlyEvent } from "./client.ts";
import { ManagedDaemon, type DaemonStatus } from "./daemon.ts";
import type { Settings } from "../state.ts";

/** Event types after which a chat's history is fetched again (the daemon sends CLI events, not UI state). */
const CHAT_EVENTS = new Set(["message.received", "message.sent", "message.delivery", "message.edited", "message.reaction", "chat.pairing", "chat.connection"]);

export interface ChatSummary { id: string; name: string | null; live: boolean; lastMessageAt: number | null; pairing: string | null }
export interface Message { id: string; chat: string; from: string; text: string; timestamp: number; delivery: string | null; nick: string | null }

export interface IdentityStatus { id: string; profile: string; daemon: DaemonStatus; connected: boolean; restarts: number; lastError: string | null }

/**
 * One identity's link to its daemon (D15–D17): a managed daemon, a call connection and an event connection.
 * Emits "event" for every daemon event, "chat" with a chat id when that chat's history may have changed,
 * and "status" on any change. Reconnects when a connection drops; restarts come from the managed daemon.
 */
export class IdentityBridge extends EventEmitter {
  readonly id: string;
  readonly daemon: ManagedDaemon;
  private readonly settings: Settings;
  private calls: DaemonConnection | null = null;
  private events: DaemonConnection | null = null;
  private stopped = false;
  private lastSeq: number | null;

  constructor(id: string, daemon: ManagedDaemon, settings: Settings) {
    super();
    this.id = id;
    this.daemon = daemon;
    this.settings = settings;
    this.lastSeq = settings.get<number>(this.cursorKey) ?? null;
    daemon.on("status", () => this.emit("status"));
    // A stopped bridge stays away even if someone else starts its daemon: it would advance the shared cursor.
    daemon.on("ready", (socket: string) => { if (!this.stopped) void this.connect(socket); });
    daemon.on("exit", () => this.drop());
  }

  private get cursorKey(): string { return `ghostly.cursor.${this.id}`; }

  get status(): IdentityStatus {
    return { id: this.id, profile: this.daemon.profile, daemon: this.daemon.status, connected: !!this.calls && !this.calls.isClosed, restarts: this.daemon.restarts, lastError: this.daemon.lastError };
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.daemon.start();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.drop();
    await this.daemon.stop();
  }

  private drop(): void {
    // References first: a closing connection's "close" handler must see it is no longer current.
    const { calls, events } = this;
    this.calls = null;
    this.events = null;
    calls?.close();
    events?.close();
    this.emit("status");
  }

  private connecting = false;

  private async connect(socket: string): Promise<void> {
    if (this.connecting) return;
    this.connecting = true;
    try {
      this.drop();
      const calls = await DaemonConnection.open(socket, this.daemon.profileDir);
      const events = await DaemonConnection.open(socket, this.daemon.profileDir);
      events.on("event", (event: GhostlyEvent) => this.take(event));
      const lost = () => {
        if (this.calls !== calls) return;
        this.drop();
        if (!this.stopped && this.daemon.status === "running" && this.daemon.socket) setTimeout(() => { if (this.daemon.socket) void this.connect(this.daemon.socket); }, 1000);
      };
      calls.on("close", lost);
      events.on("close", lost);
      this.calls = calls;
      this.events = events;
      // Replay what came while we were away (the journal keeps the last 10,000 events), so no message is missed.
      await events.subscribe(this.lastSeq === null ? null : this.lastSeq);
      this.emit("status");
      this.emit("connected");
    } catch (error) {
      this.daemon.lastError = `connect: ${(error as Error).message}`;
      this.emit("status");
      if (!this.stopped && this.daemon.status === "running") setTimeout(() => { if (this.daemon.socket) void this.connect(this.daemon.socket); }, 2000);
    } finally {
      this.connecting = false;
    }
  }

  private take(event: GhostlyEvent): void {
    if (typeof event.seq === "number") {
      this.lastSeq = event.seq;
      this.settings.set(this.cursorKey, event.seq);
    }
    this.emit("event", event);
    if (CHAT_EVENTS.has(event.type) && typeof event.chat === "string") this.emit("chat", event.chat);
  }

  private conn(): DaemonConnection {
    if (!this.calls || this.calls.isClosed) throw new Error(`identity ${this.id} is not connected`);
    return this.calls;
  }

  call<T>(method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    return this.conn().call<T>(method, params, timeoutMs);
  }

  async chats(): Promise<ChatSummary[]> {
    const { chats } = await this.call<{ chats: ChatSummary[] }>("chat.list");
    return chats.map((c) => ({ id: c.id, name: c.name, live: c.live, lastMessageAt: c.lastMessageAt, pairing: c.pairing }));
  }

  async history(chat: string, limit = 50): Promise<Message[]> {
    const { messages } = await this.call<{ messages: Message[] }>("chat.history", { chat, limit });
    return messages.map((m) => ({ id: m.id, chat: m.chat, from: m.from, text: m.text, timestamp: m.timestamp, delivery: m.delivery, nick: m.nick }));
  }

  send(chat: string, text: string): Promise<{ chat: string; messageId: string; delivery: string | null }> {
    return this.call("chat.send", { chat, text });
  }
}

/** Every identity the server runs, under one roof. Re-emits each identity's events tagged with its id. */
export class Bridge extends EventEmitter {
  readonly identities = new Map<string, IdentityBridge>();

  add(identity: IdentityBridge): void {
    this.identities.set(identity.id, identity);
    identity.on("event", (event: GhostlyEvent) => this.emit("event", identity.id, event));
    identity.on("chat", (chat: string) => this.emit("chat", identity.id, chat));
    identity.on("status", () => this.emit("status", identity.id, identity.status));
  }

  get(id: string): IdentityBridge {
    const identity = this.identities.get(id);
    if (!identity) throw Object.assign(new Error(`no identity ${id}`), { statusCode: 404 });
    return identity;
  }

  status(): IdentityStatus[] {
    return [...this.identities.values()].map((i) => i.status);
  }

  async start(): Promise<void> {
    await Promise.all([...this.identities.values()].map((i) => i.start()));
  }

  async stop(): Promise<void> {
    await Promise.all([...this.identities.values()].map((i) => i.stop()));
  }
}
