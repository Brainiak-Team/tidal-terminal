import { EventEmitter } from "node:events";
import type { AgentConfig, Config } from "./config.ts";
import type { Bridge, Message } from "./ghostly/bridge.ts";
import type { Sent } from "./sessions.ts";
import type { Settings } from "./state.ts";

/** The status light (0.4.0 P1 D9, amends D21): none when idle; working; waiting on you; blockage. */
export type Light = "idle" | "working" | "waiting" | "blockage";
/** The glyph (P1 D9): lit when awake, unlit when sleeping, its light pulsing on and off when down. */
export type GlyphState = "awake" | "sleeping" | "down";

/** 1.0.0 item 11: where an agent works now: its standing chat, and other chats by the agent's own ids. */
export interface BusyChats { standing: boolean; chats: string[] }

/**
 * What says an agent is working now, and whether its NanoClaw side is down. Emits "change". 0.3.1 infers both from
 * relay traffic (RelayStatus); NanoClaw's own session state replaces it in 0.4.0.
 */
export interface StatusSource extends EventEmitter {
  working(agent: string): boolean;
  /** NanoClaw's side of the agent is away (relay subscription closed; 0.4.0: the CLI fails). */
  down?(agent: string): boolean;
  /** P1 D9 blockage: retrying after the 2nd failed try, usage block, a message not delivered. */
  blocked?(agent: string): boolean;
  /** P1 D13: no running container for the agent. */
  asleep?(agent: string): boolean;
  /** A Tidal Terminal client connected (+1) or left (-1): sources that poll do so only while one is (P1 D13). */
  watch?(delta: 1 | -1): void;
  /** A fresh history of the agent's standing chat, as the work identity sees it. */
  take?(agent: string, messages: readonly Message[]): void;
  /** Item 11: the chats the agent works in. A source without it knows the standing chat only. */
  busyIn?(agent: string): BusyChats;
  /** Item 9: what scheduled tasks sent to a chat (null = the standing chat). A new one emits "scheduled" (agent, chat). */
  scheduled?(agent: string, chat: string | null): Sent[];
}

/** A working light set by hand: tests and the container build (D9). Emits "change". */
export class FakeStatus extends EventEmitter implements StatusSource {
  private readonly flags = { working: new Set<string>(), blocked: new Set<string>(), asleep: new Set<string>(), down: new Set<string>() };
  watchers = 0;
  /** Agent-side ids of chats an agent works in; an agent without an entry works in its standing chat. */
  readonly chats = new Map<string, string[]>();
  readonly sent = new Map<string, Sent[]>();
  busyIn(agent: string): BusyChats { const chats = this.chats.get(agent); return { standing: !chats && this.working(agent), chats: this.working(agent) ? chats ?? [] : [] }; }
  scheduled(agent: string, chat: string | null): Sent[] { return (this.sent.get(agent) ?? []).filter((s) => s.chat === (chat ?? "")); }
  working(agent: string): boolean { return this.flags.working.has(agent); }
  blocked(agent: string): boolean { return this.flags.blocked.has(agent); }
  asleep(agent: string): boolean { return this.flags.asleep.has(agent); }
  down(agent: string): boolean { return this.flags.down.has(agent); }
  watch(delta: 1 | -1): void { this.watchers = Math.max(0, this.watchers + delta); }
  set(agent: string, on: boolean, flag: keyof FakeStatus["flags"] = "working"): void {
    const set = this.flags[flag];
    if (on === set.has(agent)) return;
    if (on) set.add(agent); else set.delete(agent);
    this.emit("change");
  }
}

/**
 * Waiting on you (D1): the newest agent card with buttons that nobody answered. Any message of mine after it (a press
 * is one, a typed reply is one) answers it; so do buttons the agent closed or marked chosen. Returns its message id.
 */
export function waitingOn(messages: readonly Message[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.from === "me") return null;
    if (m.card && !m.card.closed && m.card.chosen === undefined) return m.id;
  }
  return null;
}

/**
 * Working (0.3.1 Q1): the agent has seen my latest messages (its seen emoji, or any reaction of its own, on one of my
 * messages since its last message) and has not answered yet. Its next message ends it.
 */
export function workingOn(messages: readonly Message[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.from !== "me") return false;
    if (m.reactions?.some((r) => r.by !== "me")) return true;
  }
  return false;
}

/**
 * The lights from relay traffic (0.3.1 Q1 C). Down: an agent whose identity is relayed has no open relay subscription
 * (NanoClaw's adapter is away). Working: `workingOn` its standing chat. Work NanoClaw starts on its own (scheduled
 * tasks) does not light. Emits "change". Replaced by NanoClaw's session state in 0.4.0.
 */
export class RelayStatus extends EventEmitter implements StatusSource {
  private readonly agents: readonly AgentConfig[];
  private readonly relayed: ReadonlySet<string>;
  private readonly subscriptions = new Map<string, number>();
  private readonly busy = new Set<string>();

  constructor(agents: readonly AgentConfig[], relayed: ReadonlySet<string>) {
    super();
    this.agents = agents;
    this.relayed = relayed;
  }

  working(agent: string): boolean { return this.busy.has(agent); }

  down(agent: string): boolean {
    const identity = this.agents.find((a) => a.id === agent)?.identity;
    return !!identity && this.relayed.has(identity) && !this.subscriptions.get(identity);
  }

  take(agent: string, messages: readonly Message[]): void {
    const working = workingOn(messages);
    if (working === this.busy.has(agent)) return;
    if (working) this.busy.add(agent); else this.busy.delete(agent);
    this.emit("change");
  }

  /** The relay opened (`up`) or closed one event subscription for an identity. */
  subscription(identity: string, up: boolean): void {
    const was = this.subscriptions.get(identity) ?? 0;
    const now = Math.max(0, was + (up ? 1 : -1));
    if (now) this.subscriptions.set(identity, now); else this.subscriptions.delete(identity);
    if (!was !== !now) this.emit("change");
  }
}

/** 1.0.0 item 16: the custodian looks after the agents instead of working in projects. Her glyph from the design set (D68) marks her. */
const CUSTODIAN_GLYPH = "ka";

export interface AgentView { /** Set apart at the end of the strip, never moved by a drag (item 16). */ apart?: boolean; id: string; glyph: string; chat: string; light: Light; state: GlyphState; waiting: string | null; unread: boolean; /** Has a panel: agents in NanoClaw (0.5.2). */ panel: boolean; /** Item 11: Mainiak's ids of the chats the agent works in now. */ busy?: string[] }

const ORDER_KEY = "strip.order";
/** P1 D9 unread: per agent, the timestamp of the newest message Mainiak has seen in the standing chat. */
const SEEN_KEY = (agent: string) => `seen.${agent}`;

/** The newest message timestamp from the agent's side (not mine), or null. */
function newestFromAgent(messages: readonly Message[]): number | null {
  let t: number | null = null;
  for (const m of messages) if (m.from !== "me" && (t === null || m.timestamp > t)) t = m.timestamp;
  return t;
}

/**
 * The standing chats (D17, D24) and the agent strip (D22, D23): each agent's light, and Mainiak's order, kept on the
 * server so every device shows the same strip. Emits "change" with the agents in order when anything shown changes.
 */
export class Standing extends EventEmitter {
  private readonly config: Config["standing"];
  private readonly bridge: Bridge;
  private readonly settings: Settings;
  private readonly status: StatusSource;
  private readonly waiting = new Map<string, string | null>();
  private readonly newest = new Map<string, number>();
  private last = "";
  /** Mainiak's chat id for an agent's own id of a project chat. */
  chatOf: (agent: string, agentChat: string) => string | undefined = () => undefined;

  constructor(config: Config["standing"], bridge: Bridge, settings: Settings, status: StatusSource) {
    super();
    this.config = config;
    this.bridge = bridge;
    this.settings = settings;
    this.status = status;
    status.on("change", () => this.changed());
  }

  get identity(): string | null { return this.config.identity; }

  agent(id: string): AgentConfig | undefined { return this.config.agents.find((a) => a.id === id); }

  /** Mainiak's order: the saved one, without agents no longer configured, new agents at the end, and the custodian after them all. */
  order(): string[] {
    const known = this.config.agents.map((a) => a.id);
    const saved = (this.settings.get<string[]>(ORDER_KEY) ?? []).filter((id) => known.includes(id));
    const all = [...saved, ...known.filter((id) => !saved.includes(id))];
    const apart = (id: string) => this.agent(id)?.glyph === CUSTODIAN_GLYPH;
    return [...all.filter((id) => !apart(id)), ...all.filter(apart)];
  }

  setOrder(order: unknown): string[] {
    if (!Array.isArray(order) || !order.every((id) => typeof id === "string")) throw Object.assign(new Error("order must be a list of agent ids"), { statusCode: 400 });
    const known = new Set(this.config.agents.map((a) => a.id));
    const unique = [...new Set(order as string[])].filter((id) => known.has(id));
    this.settings.set(ORDER_KEY, unique);
    this.changed();
    return this.order();
  }

  private connected(identity: string): boolean {
    return this.bridge.status().some((s) => s.id === identity && s.connected);
  }

  /** P1 D9 glyph: down when Mainiak's identity, the agent's identity or NanoClaw is away; else sleeping or awake. */
  state(agent: AgentConfig): GlyphState {
    if (!this.config.identity || !this.connected(this.config.identity)) return "down";
    if (agent.identity && !this.connected(agent.identity)) return "down";
    if (this.status.down?.(agent.id)) return "down";
    return this.status.asleep?.(agent.id) ? "sleeping" : "awake";
  }

  /** P1 D9 light. Blockage outranks waiting, waiting outranks working (build card B4). No light while down. */
  light(agent: AgentConfig): Light {
    if (this.state(agent) === "down") return "idle";
    if (this.status.blocked?.(agent.id)) return "blockage";
    if (this.waiting.get(agent.id)) return "waiting";
    if (this.status.working(agent.id)) return "working";
    return "idle";
  }

  /** P1 D9: the standing chat holds a message from the agent newer than the last one Mainiak saw. */
  unread(id: string): boolean {
    const newest = this.newest.get(id);
    const seen = this.settings.get<number>(SEEN_KEY(id));
    return newest !== undefined && seen !== undefined && newest > seen;
  }

  /** Mainiak opened (or is looking at) the agent's standing chat: everything in it so far is seen. */
  seen(id: string): void {
    if (!this.agent(id)) throw Object.assign(new Error(`no agent "${id}"`), { statusCode: 404 });
    const newest = this.newest.get(id);
    if (newest !== undefined) this.settings.set(SEEN_KEY(id), newest);
    this.changed();
  }

  /** Clients connected (+1) or left (-1), passed to the status source (P1 D13). */
  watch(delta: 1 | -1): void { this.status.watch?.(delta); }

  /** Item 11: the chats the agent works in, by Mainiak's ids. None while it is down. */
  private busy(agent: AgentConfig): string[] {
    if (this.state(agent) === "down") return [];
    const { standing, chats } = this.status.busyIn?.(agent.id) ?? { standing: this.status.working(agent.id), chats: [] };
    return [...(standing ? [agent.chat] : []), ...chats.map((c) => this.chatOf(agent.id, c)).filter((c) => c !== undefined)];
  }

  agents(): AgentView[] {
    return this.order().map((id) => {
      const agent = this.agent(id)!;
      const busy = this.busy(agent);
      return { id, glyph: agent.glyph, chat: agent.chat, light: this.light(agent), state: this.state(agent), waiting: this.waiting.get(id) ?? null, unread: this.unread(id), panel: !agent.hermes, ...(agent.glyph === CUSTODIAN_GLYPH ? { apart: true } : {}), ...(busy.length ? { busy } : {}) };
    });
  }

  /** A fresh history of one of the work identity's chats: updates that agent's waiting state. */
  take(identity: string, chat: string, messages: readonly Message[]): void {
    if (identity !== this.config.identity) return;
    const agent = this.config.agents.find((a) => a.chat === chat);
    if (!agent) return;
    this.waiting.set(agent.id, waitingOn(messages));
    const newest = newestFromAgent(messages);
    if (newest !== null) this.newest.set(agent.id, newest);
    // First sight of this chat: what is already there counts as seen.
    if (this.settings.get<number>(SEEN_KEY(agent.id)) === undefined) this.settings.set(SEEN_KEY(agent.id), newest ?? 0);
    this.status.take?.(agent.id, messages);
    this.changed();
  }

  /** Reads every standing chat once, as after a (re)connect, so waiting states are right before any new event. */
  async refreshAll(): Promise<void> {
    const identity = this.config.identity;
    if (!identity || !this.connected(identity)) return;
    await Promise.all(this.config.agents.map(async (agent) => {
      try { this.take(identity, agent.chat, await this.bridge.get(identity).history(agent.chat)); } catch { /* chat not there yet: no card waits */ }
    }));
  }

  /** Emits "change" when what the strip shows differs from the last emitted. */
  changed(): void {
    const agents = this.agents();
    const text = JSON.stringify(agents);
    if (text === this.last) return;
    this.last = text;
    this.emit("change", agents);
  }
}
