import { EventEmitter } from "node:events";
import { DaemonConnection, type GhostlyEvent } from "./client.ts";
import { ManagedDaemon, type DaemonStatus } from "./daemon.ts";
import type { Settings } from "../state.ts";

/** Event types after which a chat's history is fetched again (the daemon sends CLI events, not UI state). */
const CHAT_EVENTS = new Set(["message.received", "message.sent", "message.delivery", "message.edited", "message.reaction", "chat.pairing", "chat.connection"]);

export interface ChatSummary { id: string; name: string | null; live: boolean; lastMessageAt: number | null; pairing: string | null }
/** A file or voice note on a message, as the daemon describes it. */
export interface MessageFile { id: string; name: string; size: number; mime: string; voice?: { duration: number; peaks?: number[] }; image?: { width: number; height: number } }
/** Buttons under a message (WISP 406): the text is the question; `chosen` and `closed` once answered. */
export interface ButtonsCard { kind: "buttons"; id: string; buttons: { id: string; label: string; style?: string; once?: boolean }[]; chosen?: string; closed?: boolean }
/** A reaction on a message, as the daemon's `chat.history` reports it: who, which emoji, when. */
export interface Reaction { by: string; emoji: string; at: number }
export interface Message {
  id: string; chat: string; from: string; text: string; timestamp: number; delivery: string | null; nick: string | null;
  file?: MessageFile; card?: ButtonsCard; reactions?: Reaction[];
  /** This message is a press on a button of `messageId`. */
  press?: { messageId: string; button: string; label: string };
  /** 1.0.0 item 9: a scheduled task of the agent sent this. Added by the server, not the daemon. */
  scheduled?: true;
}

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
    return messages.map((m) => ({
      id: m.id, chat: m.chat, from: m.from, text: m.text, timestamp: m.timestamp, delivery: m.delivery, nick: m.nick,
      ...(m.file ? { file: m.file } : {}), ...(m.card?.kind === "buttons" ? { card: m.card } : {}),
      ...(m.press ? { press: { messageId: m.press.messageId, button: m.press.button, label: m.press.label } } : {}),
      ...(Array.isArray(m.reactions) && m.reactions.length ? { reactions: m.reactions.map((r) => ({ by: r.by, emoji: r.emoji, at: r.at })) } : {}),
    }));
  }

  /** A press on a button of the contact's message, as the app's tap (D4). */
  press(chat: string, message: string, button: string): Promise<{ messageId: string; button: string; label: string; replyId: string | null }> {
    return this.call("button.press", { chat, message, button });
  }

  /** Sends a file from disk; `voice` sends it as a voice note (the daemon measures length and waveform). */
  sendFile(chat: string, path: string, opts: { name?: string; mime?: string; voice?: boolean } = {}): Promise<{ chat: string; messageId: string; file: MessageFile }> {
    return this.call("file.send", { chat, path, ...(opts.name ? { name: opts.name } : {}), ...(opts.mime ? { mime: opts.mime } : {}), ...(opts.voice ? { voice: true } : {}) }, 120_000);
  }

  /** Writes a received or sent file to `path`, waiting for it to arrive whole. */
  saveFile(file: string, path: string): Promise<unknown> {
    return this.call("file.save", { file, path, force: true, wait: true, timeout: 60 }, 75_000);
  }

  send(chat: string, text: string): Promise<{ chat: string; messageId: string; delivery: string | null }> {
    return this.call("chat.send", { chat, text });
  }

  /** Sends one of my messages again under the same id (D6). The daemon refuses a delivered message. */
  retry(chat: string, message: string): Promise<{ chat: string; messageId: string }> {
    return this.call("chat.retry", { chat, message });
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
