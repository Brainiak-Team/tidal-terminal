import { existsSync } from "node:fs";
import type { Mirrors } from "./mirrors.ts";
import type { StatusSource } from "./standing.ts";
import type { SwitchStore } from "./switches.ts";

/** D15 safety net: how often idle agents' mirrors are diffed. */
export const SWEEP_MS = 10 * 60_000;

/** 0.5.2: how often a working agent's panel slots are looked at. */
export const SLOTS_MS = 3000;

export interface SyncTimers { every(fn: () => void, ms: number): unknown; cancel(h: unknown): void }
const realTimers: SyncTimers = {
  every: (fn, ms) => { const t = setInterval(fn, ms); t.unref?.(); return t; },
  cancel: (h) => clearInterval(h as NodeJS.Timeout),
};

export interface SyncOptions { hold?: <T>(fn: () => T) => Promise<T>; timers?: SyncTimers; sweepMs?: number }

/**
 * Drives mirror sync (0.4.0 P2 D3, D5, D6, D15). Turn end = the agent's working light goes off. While an agent is
 * idle, outside commits copy out at once and switch flips sync at once; while it works, a flip to Read-only or Off
 * locks at once, its panel slots come in every few seconds (0.5.2), and everything else waits for its turn end. The
 * status source polls for as long as the driver runs. Repo writes run under `hold`, so the Obsidian watcher does not
 * commit them a second time.
 */
export class SyncDriver {
  private readonly was = new Map<string, boolean>();
  private handle: unknown = null;
  private slotsHandle: unknown = null;
  onError?: (err: unknown) => void;
  /** 1.0.0: agents whose last sync failed. Their copies may be behind until one succeeds. */
  private readonly failed = new Set<string>();
  /** 1.0.0: which agents' copies are behind has changed. */
  onBehind?: () => void;
  private shown = "";

  private readonly mirrors: Mirrors;
  private readonly switches: SwitchStore;
  private readonly status: StatusSource;
  private readonly agents: () => string[];
  private readonly opts: SyncOptions;

  constructor(mirrors: Mirrors, switches: SwitchStore, status: StatusSource, agents: () => string[], opts: SyncOptions = {}) {
    this.mirrors = mirrors;
    this.switches = switches;
    this.status = status;
    this.agents = agents;
    this.opts = opts;
  }

  start(): void {
    this.status.watch?.(1);
    this.status.on("change", this.onStatus);
    this.switches.on("change", this.onSwitch);
    for (const a of this.agents()) this.was.set(a, this.status.working(a));
    this.slotsHandle = (this.opts.timers ?? realTimers).every(() => void this.slots(), SLOTS_MS);
    this.handle = (this.opts.timers ?? realTimers).every(() => void this.sweep(), this.opts.sweepMs ?? SWEEP_MS);
    void this.sweep();
  }

  stop(): void {
    this.status.off("change", this.onStatus);
    this.switches.off("change", this.onSwitch);
    if (this.handle !== null) (this.opts.timers ?? realTimers).cancel(this.handle);
    if (this.slotsHandle !== null) (this.opts.timers ?? realTimers).cancel(this.slotsHandle);
    this.handle = this.slotsHandle = null;
    this.status.watch?.(-1);
  }

  /** The repo changed from outside (Obsidian commit, another agent's Direct commit): idle agents copy out now. */
  async outsideCommit(except?: string): Promise<void> {
    for (const a of this.involved()) if (a !== except && !this.status.working(a)) await this.run(a, "outside");
    this.tellBehind();
  }

  /** 1.0.0: agents whose copy lacks something committed: "working" = it comes at turn end; "failed" = the sync broke. */
  behind(): Record<string, "working" | "failed"> {
    const out: Record<string, "working" | "failed"> = {};
    for (const a of this.involved()) {
      if (this.failed.has(a)) out[a] = "failed";
      else if (this.status.working(a) && this.mirrors.stale(a)) out[a] = "working";
    }
    return out;
  }

  private tellBehind(): void {
    try {
      const now = JSON.stringify(this.behind());
      if (now === (this.shown || "{}")) return;
      this.shown = now;
      this.onBehind?.();
    } catch (err) { this.onError?.(err); }
  }

  /** D15: every idle agent, a full turn-end pass (catches edits made with no turn, e.g. a background job). */
  async sweep(): Promise<void> {
    for (const a of this.involved()) if (!this.status.working(a)) await this.run(a, "turnEnd");
  }

  /** 0.5.2: working agents' panel slots come in during the turn; idle agents' come in with the turn end or the sweep. */
  async slots(): Promise<void> {
    for (const a of this.involved()) if (this.status.working(a)) await this.run(a, "slots");
  }

  private readonly onStatus = (): void => {
    for (const a of this.agents()) {
      const now = this.status.working(a);
      const before = this.was.get(a) ?? false;
      this.was.set(a, now);
      if (before && !now && this.involved().includes(a)) void this.run(a, "turnEnd");
    }
  };

  private readonly onSwitch = (e: { agent?: string; projects?: string[] }): void => {
    const targets = e.agent ? [e.agent] : this.involved();
    for (const a of targets) {
      if (this.status.working(a)) {
        try { this.mirrors.lockNow(a); } catch (err) { this.onError?.(err); }
      }
      else void this.run(a, "turnEnd");
    }
  };

  /** Agents with a project or a leftover mirror. */
  private involved(): string[] {
    return this.agents().filter((a) => this.switches.forAgent(a).size > 0 || existsSync(this.mirrors.dir(a)));
  }

  private async run(agent: string, kind: "turnEnd" | "outside" | "slots"): Promise<void> {
    try {
      const hold = this.opts.hold ?? (async <T>(fn: () => T) => fn());
      const r = await hold(() => this.mirrors[kind](agent));
      if (kind !== "slots") { this.failed.delete(agent); this.tellBehind(); }
      if (r.committed.length) await this.outsideCommit(agent);
    } catch (err) {
      this.onError?.(err);
      if (kind !== "slots") { this.failed.add(agent); this.tellBehind(); }
    }
  }
}
