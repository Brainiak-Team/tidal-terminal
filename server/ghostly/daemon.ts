import { spawn, execFile, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";

export type DaemonStatus = "stopped" | "starting" | "running" | "restarting" | "failed";

export interface DaemonOptions {
  bin: string;
  home: string;
  profile: string;
  /** Backoff after an unexpected exit: first wait, doubling up to the cap. */
  backoffMs?: number;
  backoffCapMs?: number;
  /** How long a start may take before it counts as failed. */
  startTimeoutMs?: number;
}

interface StatusAnswer { running?: boolean; starting?: boolean; socket?: string; pid?: number }

/**
 * Keeps one profile's `ghostly daemon` running in the foreground as a child of the server, the way a service
 * manager would (D17: the server runs every daemon). An unexpected exit restarts it with backoff; a stop is clean.
 * Emits "status" on every change and "ready" with the socket path once the daemon listens.
 */
export class ManagedDaemon extends EventEmitter {
  readonly profile: string;
  readonly profileDir: string;
  private readonly opts: Required<DaemonOptions>;
  private child: ChildProcess | null = null;
  private stopping = false;
  private backoff: number;
  private retryTimer: NodeJS.Timeout | null = null;
  private stableTimer: NodeJS.Timeout | null = null;
  status: DaemonStatus = "stopped";
  socket: string | null = null;
  lastError: string | null = null;
  restarts = 0;

  constructor(opts: DaemonOptions) {
    super();
    this.opts = { backoffMs: 1000, backoffCapMs: 30_000, startTimeoutMs: 60_000, ...opts };
    this.profile = opts.profile;
    this.profileDir = join(opts.home, "profiles", opts.profile);
    this.backoff = this.opts.backoffMs;
  }

  get pid(): number | null { return this.child?.pid ?? null; }

  private set(status: DaemonStatus, error?: string): void {
    this.status = status;
    if (error !== undefined) this.lastError = error;
    this.emit("status", status);
  }

  private env(): NodeJS.ProcessEnv {
    return { ...process.env, GHOSTLY_HOME: this.opts.home };
  }

  /** Runs one `ghostly` command for this profile and parses its JSON answer. */
  command(args: string[], timeoutMs = 30_000): Promise<unknown> {
    return new Promise((resolve, reject) => {
      execFile(this.opts.bin, [...args, "--profile", this.profile], { env: this.env(), timeout: timeoutMs }, (error, stdout, stderr) => {
        const text = stdout.trim();
        if (error && !text) { reject(new Error(stderr.trim() || error.message)); return; }
        try { resolve(JSON.parse(text.split("\n").pop()!)); } catch { reject(new Error(`not JSON: ${text.slice(0, 200)}`)); }
      });
    });
  }

  async start(): Promise<void> {
    this.stopping = false;
    if (this.child) return;
    if (!existsSync(this.profileDir)) { this.set("failed", `no profile "${this.profile}" in ${this.opts.home}`); return; }
    this.set(this.restarts ? "restarting" : "starting");
    const child = spawn(this.opts.bin, ["daemon", "--profile", this.profile], { env: this.env(), stdio: ["ignore", "ignore", "pipe"] });
    this.child = child;
    let stderr = "";
    child.stderr?.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); });
    child.on("exit", (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      this.socket = null;
      if (this.stableTimer) clearTimeout(this.stableTimer);
      if (this.stopping) { this.set("stopped"); return; }
      const why = `daemon exited (${signal ?? code})${stderr ? ": " + stderr.trim().split("\n").pop() : ""}`;
      this.restarts++;
      this.set("restarting", why);
      this.emit("exit", why);
      const wait = this.backoff;
      this.backoff = Math.min(this.backoff * 2, this.opts.backoffCapMs);
      this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.start(); }, wait);
    });
    const deadline = Date.now() + this.opts.startTimeoutMs;
    while (Date.now() < deadline && this.child === child) {
      try {
        const answer = (await this.command(["daemon", "status"], 15_000)) as StatusAnswer;
        if (answer.running && answer.socket && answer.pid === child.pid) {
          this.socket = answer.socket;
          this.set("running", "");
          this.stableTimer = setTimeout(() => { this.backoff = this.opts.backoffMs; }, 60_000);
          this.emit("ready", answer.socket);
          return;
        }
      } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 300));
    }
    if (this.child === child) {
      this.set("failed", "daemon did not start in time");
      child.kill("SIGTERM");
    }
  }

  /** Clean stop: SIGTERM lets the daemon tell contacts it is going and remove its socket. */
  async stop(timeoutMs = 15_000): Promise<void> {
    this.stopping = true;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (this.stableTimer) { clearTimeout(this.stableTimer); this.stableTimer = null; }
    const child = this.child;
    if (!child) { this.set("stopped"); return; }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { child.kill("SIGKILL"); }, timeoutMs);
      child.once("exit", () => { clearTimeout(timer); resolve(); });
      child.kill("SIGTERM");
    });
  }
}
