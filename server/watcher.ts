import { watch, type FSWatcher } from "node:fs";
import { ownerOf } from "./mirrors.ts";
import { OBSIDIAN_AUTHOR, type ProjectStore } from "./projects.ts";

/**
 * Obsidian edits into git (0.4.0 P1 D6; PRD D8, D9 server side). Every change under `Tidal Projects/` restarts an idle
 * timer; after `idleMs` of quiet the server commits everything outstanding as "Obsidian". The server's own commits leave
 * nothing outstanding, so the timer finding a clean tree commits nothing. Release 3 adds the Commit button and Summarise.
 */

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = {
  set: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  clear: (h) => clearTimeout(h as NodeJS.Timeout),
};

export const IDLE_MS = 5 * 60_000;

/** 1.0.0: how long after a change on disk the project list is compared, so a folder made in Obsidian shows at once. */
export const LIST_MS = 400;

const editsMessage = (n: number) => `Obsidian edits (${n} file${n === 1 ? "" : "s"})`;

export class ObsidianWatcher {
  private readonly store: ProjectStore;
  private readonly idleMs: number;
  private readonly timers: Timers;
  private handle: unknown = null;
  private fsWatcher: FSWatcher | null = null;
  /** While > 0 the server is writing (sync, create); a commit is put off until it finishes. */
  private holds = 0;
  private due = false;
  private listHandle: unknown = null;
  private listed: string | null = null;
  onCommit?: (files: string[]) => void;
  onError?: (err: unknown) => void;
  /** 1.0.0: a project appeared, went or was renamed on disk. */
  onProjects?: () => void;

  constructor(store: ProjectStore, opts: { idleMs?: number; timers?: Timers } = {}) {
    this.store = store;
    this.idleMs = opts.idleMs ?? IDLE_MS;
    this.timers = opts.timers ?? realTimers;
  }

  /** Watches the folder (recursive). Changes inside `.git` are ignored. */
  start(): void {
    this.listed = this.list();
    this.fsWatcher = watch(this.store.root, { recursive: true }, (_event, name) => {
      const path = String(name ?? "");
      if (path === ".git" || path.startsWith(".git/") || path.startsWith(".git\\")) return;
      this.changed();
    });
    this.fsWatcher.on("error", (err) => this.onError?.(err));
  }

  stop(): void {
    this.fsWatcher?.close();
    this.fsWatcher = null;
    if (this.handle !== null) this.timers.clear(this.handle);
    this.handle = null;
    if (this.listHandle !== null) this.timers.clear(this.listHandle);
    this.listHandle = null;
  }

  /** A change was seen: restart the idle timer. */
  changed(): void {
    if (this.handle !== null) this.timers.clear(this.handle);
    this.handle = this.timers.set(() => { this.handle = null; this.fire(); }, this.idleMs);
    if (this.listHandle === null) this.listHandle = this.timers.set(() => { this.listHandle = null; this.compare(); }, LIST_MS);
  }

  private list(): string { return JSON.stringify(this.store.list().map((p) => [p.path, p.name])); }

  private compare(): void {
    try {
      const now = this.list();
      const same = now === this.listed;
      this.listed = now;
      if (!same) this.onProjects?.();
    } catch (err) { this.onError?.(err); }
  }

  /**
   * 1.0.0 commit on send: outstanding edits in exactly these projects (never a parent's or child's), now. Everything else
   * keeps its idle timer. Throws when git refuses, so the caller can say the copies may be behind.
   */
  commitFor(names: string[]): string[] {
    const projects = this.store.list();
    const files = this.store.dirty().filter((f) => { const o = ownerOf(f, projects); return !!o && names.includes(o.name); });
    if (!files.length || !this.store.commitPaths(files, editsMessage(files.length), OBSIDIAN_AUTHOR)) return [];
    return files;
  }

  /** Runs `fn` with commits put off; a commit that fell due meanwhile runs after it. */
  async hold<T>(fn: () => T | Promise<T>): Promise<T> {
    this.holds++;
    try { return await fn(); } finally {
      this.holds--;
      if (this.holds === 0 && this.due) { this.due = false; this.fire(); }
    }
  }

  /** Commits outstanding edits as "Obsidian". Returns the files committed. */
  fire(): string[] {
    if (this.holds > 0) { this.due = true; return []; }
    try {
      const files = this.store.dirty();
      if (!files.length) return [];
      if (!this.store.commitAll(editsMessage(files.length), OBSIDIAN_AUTHOR)) return [];
      this.onCommit?.(files);
      return files;
    } catch (err) {
      this.onError?.(err);
      return [];
    }
  }
}
