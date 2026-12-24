import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import type { StatusSource } from "./standing.ts";
import type { Db } from "./state.ts";

/** Where every agent sees its mirror (D1). NanoClaw mounts extra folders under `/workspace/extra/`. */
export const MOUNT_NAME = "projects";

/** The NanoClaw side of the one-time mount (host brief §4 step 3: the mechanism is approved once by Mainiak). */
export interface MountControl {
  /** The agent's container config already has the mirror mount. */
  has(agent: string): Promise<boolean>;
  /** Asks for the mount; NanoClaw may hold it for admin approval. */
  request(agent: string, hostDir: string): Promise<void>;
  restart(agent: string): Promise<void>;
}

/** `ncl` as the server's user. `group` maps a strip agent to its NanoClaw agent group id (P1 host brief 4a). */
export function cliMounts(group: (agent: string) => string | undefined, bin = "ncl"): MountControl {
  const run = (args: string[]) => new Promise<string>((res, rej) => {
    execFile(bin, args, { timeout: 30_000, maxBuffer: 4 << 20 }, (err, out) => (err ? rej(err) : res(out)));
  });
  const id = (agent: string) => {
    const g = group(agent);
    if (!g) throw new Error(`${agent} has no NanoClaw group in the config`);
    return g;
  };
  return {
    async has(agent) {
      const cfg = JSON.parse(await run(["groups", "config", "get", "--id", id(agent)])) as { additional_mounts?: Array<{ containerPath?: string }> };
      return (cfg.additional_mounts ?? []).some((m) => m.containerPath === MOUNT_NAME);
    },
    async request(agent, hostDir) {
      await run(["groups", "config", "add-mount", "--id", id(agent), "--host-path", hostDir, "--container-path", MOUNT_NAME, "--rw"]);
    },
    async restart(agent) {
      await run(["groups", "restart", "--id", id(agent), "--message", "Tidal Terminal: project folder mounted."]);
    },
  };
}

/** How long after a request has failed (or gone unanswered) the next one goes out by itself (0.5.1). */
export const RETRY_MS = 85_000;

export type MountState = "none" | "requested" | "restart" | "ready";

/**
 * First-add setup (D12, D13). "+" on an agent with no mount requests one; the switch shows "setting up" until the
 * mount is in place and the agent has restarted. The restart waits for the agent's turn end (at once if idle);
 * `restartNow` is the "restart now" choice offered when "+" is pressed again. Emits "change" with the agent.
 */
export class MountSetup extends EventEmitter {
  private readonly db: Db;
  private readonly control: MountControl;
  private readonly status: StatusSource;
  private readonly hostDir: (agent: string) => string;
  private readonly now: () => number;
  onError?: (err: unknown) => void;
  /** Agents switched on for any project: one with no mount state had its request fail, and is asked for again (0.5.1). */
  wanted: () => string[] = () => [];
  private readonly asked = new Map<string, number>();
  private readonly asking = new Map<string, Promise<void>>();

  constructor(db: Db, control: MountControl, status: StatusSource, hostDir: (agent: string) => string, now: () => number = Date.now) {
    super();
    this.db = db;
    this.control = control;
    this.status = status;
    this.hostDir = hostDir;
    this.now = now;
    this.status.on("change", () => void this.advanceAll());
  }

  state(agent: string): MountState {
    return (this.db.prepare("SELECT state FROM agent_mounts WHERE agent = ?").get(agent) as { state: MountState } | undefined)?.state ?? "none";
  }

  settingUp(agent: string): boolean {
    const s = this.state(agent);
    return s === "requested" || s === "restart";
  }

  /** Called on "+": nothing if ready; otherwise check, request if missing, and move on as far as possible. */
  async ensure(agent: string): Promise<MountState> {
    if (this.state(agent) === "ready") return "ready";
    if (this.state(agent) === "none") await this.ask(agent);
    await this.advance(agent);
    return this.state(agent);
  }

  /** One request at a time per agent, so NanoClaw never gets two for one mount. */
  private ask(agent: string): Promise<void> {
    const running = this.asking.get(agent);
    if (running) return running;
    const p = (async () => {
      if (await this.control.has(agent)) this.set(agent, "ready"); // mounted earlier (by hand or a past add): no restart
      else { await this.control.request(agent, this.hostDir(agent)); this.set(agent, "requested"); }
    })().catch((err) => {
      // Counted from the failure, not the start: a request that got no answer may still be in progress.
      this.asked.set(agent, this.now());
      setTimeout(() => void this.advanceAll(), RETRY_MS).unref();
      throw err;
    }).finally(() => this.asking.delete(agent));
    this.asking.set(agent, p);
    return p;
  }

  /** "Restart now" (D13): cuts a turn in progress off. */
  async restartNow(agent: string): Promise<void> {
    if (this.state(agent) !== "restart") throw new Error(`${agent} has no restart waiting`);
    await this.control.restart(agent);
    this.set(agent, "ready");
  }

  /** Polled from the sweep and on status changes: approved mounts move to restart; idle agents restart. */
  async advanceAll(): Promise<void> {
    const rows = this.db.prepare("SELECT agent FROM agent_mounts WHERE state != 'ready'").all() as Array<{ agent: string }>;
    const failed = this.wanted().filter((a) => this.state(a) === "none" && this.now() - (this.asked.get(a) ?? -Infinity) >= RETRY_MS);
    for (const agent of failed) {
      try { await this.ask(agent); } catch (err) { this.onError?.(err); }
    }
    for (const r of rows) {
      try { await this.advance(r.agent); } catch (err) { this.onError?.(err); }
    }
  }

  private async advance(agent: string): Promise<void> {
    if (this.state(agent) === "requested" && (await this.control.has(agent))) this.set(agent, "restart");
    if (this.state(agent) === "restart" && !this.status.working(agent)) {
      await this.control.restart(agent);
      this.set(agent, "ready");
    }
  }

  private set(agent: string, state: MountState): void {
    this.db.prepare("INSERT INTO agent_mounts (agent, state, at) VALUES (?, ?, ?) ON CONFLICT(agent) DO UPDATE SET state = excluded.state, at = excluded.at").run(agent, state, this.now());
    this.emit("change", agent);
  }
}
