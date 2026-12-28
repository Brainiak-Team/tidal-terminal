import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentConfig } from "./config.ts";
import type { Message } from "./ghostly/bridge.ts";
import type { Sent } from "./sessions.ts";
import type { BusyChats, StatusSource } from "./standing.ts";

/**
 * 0.5.2: the state of an agent that runs in Hermes instead of NanoClaw. Hermes's gateway keeps `gateway_state.json` in
 * its home folder and restamps it every minute; the agent's Ghostly plugin adds what that file lacks. Both are read
 * only, and only while a Tidal Terminal client is connected. Emits "change".
 */

export const HERMES_POLL_MS = 2_000;
/** Hermes restamps its state file every 60 s; two missed in a row mean it hangs or is gone. */
export const HERMES_STALE_MS = 150_000;
/** Blockage from this failed model call on, as for NanoClaw's agents (P1 D9). */
export const FAILED_CALLS = 2;
export const STATE_FILE = "gateway_state.json";
export const PLUGIN_FILE = join("plugin-data", "ghostly", "custodian-status.json");

interface Timers { every(fn: () => void, ms: number): unknown; cancel(h: unknown): void }
const realTimers: Timers = {
  every: (fn, ms) => { const t = setInterval(fn, ms); t.unref?.(); return t; },
  cancel: (h) => clearInterval(h as NodeJS.Timeout),
};

interface GatewayFile { pid?: number; start_time?: number | null; gateway_state?: string; active_agents?: number; updated_at?: string; platforms?: { ghostly?: { state?: string } } }
interface PluginFile { pid?: number; working?: number; failures?: number; stopped?: boolean; undelivered?: boolean; gate?: boolean }
export interface HermesState { working: boolean; blocked: boolean; down: boolean }
const DOWN: HermesState = { working: false, blocked: false, down: true };

function readJson<T>(file: string): T | null {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as T;
    return v && typeof v === "object" ? v : null;
  } catch { return null; }
}

/** The process runs, and is the one that wrote the file (its start time, where /proc has one). */
export function processAlive(pid: number, startTime?: number | null): boolean {
  try { process.kill(pid, 0); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "EPERM") return false; }
  if (typeof startTime !== "number") return true;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]) === startTime;
  } catch { return true; }
}

/** One look at a Hermes home folder. */
export function readHermes(home: string, now: number, alive = processAlive): HermesState {
  const g = readJson<GatewayFile>(join(home, STATE_FILE));
  if (!g || typeof g.pid !== "number" || g.pid <= 0 || !alive(g.pid, g.start_time)) return DOWN;
  if (g.gateway_state !== "running" && g.gateway_state !== "degraded") return DOWN;
  const at = Date.parse(g.updated_at ?? "");
  if (!(now - at <= HERMES_STALE_MS)) return DOWN;
  const file = readJson<PluginFile>(join(home, PLUGIN_FILE));
  const p = file?.pid === g.pid ? file : null; // else an earlier process wrote it
  // With its safety gate away the plugin takes no messages and may not connect: that needs Mainiak, so it is a blockage.
  const gateless = p?.gate === false;
  if (!gateless && g.platforms?.ghostly?.state !== "connected") return DOWN;
  return {
    working: (p?.working ?? g.active_agents ?? 0) > 0,
    blocked: gateless || !!p && ((p.failures ?? 0) >= FAILED_CALLS || !!p.stopped || !!p.undelivered),
    down: false,
  };
}

/** The lights of the agents with a Hermes home. */
export class HermesStatus extends EventEmitter implements StatusSource {
  private readonly agents: readonly AgentConfig[];
  private readonly timers: Timers;
  private readonly now: () => number;
  private readonly alive: typeof processAlive;
  private readonly state = new Map<string, HermesState>();
  private watchers = 0;
  private handle: unknown = null;

  constructor(agents: readonly AgentConfig[], opts: { timers?: Timers; now?: () => number; alive?: typeof processAlive } = {}) {
    super();
    this.agents = agents.filter((a) => a.hermes);
    this.timers = opts.timers ?? realTimers;
    this.now = opts.now ?? Date.now;
    this.alive = opts.alive ?? processAlive;
  }

  has(agent: string): boolean { return this.agents.some((a) => a.id === agent); }
  working(agent: string): boolean { return !!this.state.get(agent)?.working; }
  blocked(agent: string): boolean { return !!this.state.get(agent)?.blocked; }
  /** Unknown until the first look: not down. */
  down(agent: string): boolean { return !!this.state.get(agent)?.down; }

  watch(delta: 1 | -1): void {
    const was = this.watchers;
    this.watchers = Math.max(0, was + delta);
    if (!was && this.watchers) {
      this.handle = this.timers.every(() => this.read(), HERMES_POLL_MS);
      this.read();
    } else if (was && !this.watchers) this.timers.cancel(this.handle);
  }

  stop(): void { if (this.watchers) { this.watchers = 1; this.watch(-1); } }

  read(): void {
    let changed = false;
    for (const agent of this.agents) {
      const next = readHermes(agent.hermes!, this.now(), this.alive);
      const prev = this.state.get(agent.id);
      if (prev?.working !== next.working || prev.blocked !== next.blocked || prev.down !== next.down) changed = true;
      this.state.set(agent.id, next);
    }
    if (changed) this.emit("change");
  }
}

/** Each agent's lights from the system it runs in: Hermes for those with a Hermes home, NanoClaw for the rest. */
export class SplitStatus extends EventEmitter implements StatusSource {
  private readonly nano: StatusSource;
  private readonly hermes: HermesStatus;

  constructor(nano: StatusSource, hermes: HermesStatus) {
    super();
    this.nano = nano;
    this.hermes = hermes;
    for (const s of [nano, hermes]) s.on("change", () => this.emit("change"));
    nano.on("scheduled", (agent: string, chat: string | null) => this.emit("scheduled", agent, chat));
  }

  private of(agent: string): StatusSource { return this.hermes.has(agent) ? this.hermes : this.nano; }
  working(agent: string): boolean { return this.of(agent).working(agent); }
  blocked(agent: string): boolean { return !!this.of(agent).blocked?.(agent); }
  down(agent: string): boolean { return !!this.of(agent).down?.(agent); }
  asleep(agent: string): boolean { return !!this.of(agent).asleep?.(agent); }
  busyIn(agent: string): BusyChats { const s = this.of(agent); return s.busyIn?.(agent) ?? { standing: s.working(agent), chats: [] }; }
  scheduled(agent: string, chat: string | null): Sent[] { return this.of(agent).scheduled?.(agent, chat) ?? []; }
  watch(delta: 1 | -1): void { this.nano.watch?.(delta); this.hermes.watch(delta); }
  take(agent: string, messages: readonly Message[]): void { this.of(agent).take?.(agent, messages); }
}
