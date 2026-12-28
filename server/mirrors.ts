import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { chmodLock, type MirrorLock } from "./mirror-lock.ts";
import { isStanding, PANEL_DIR, slotFile, standingProject } from "./panel-path.ts";
import type { Author, Project, ProjectStore } from "./projects.ts";
import type { Db } from "./state.ts";
import type { SwitchState, SwitchStore } from "./switches.ts";

/**
 * Per-agent mirrors (0.4.0 P2 D1–D7, D15). A mirror is plain files (D2): `<root>/<agent>/<project path>/…`, holding
 * every project the agent is in, Off included until its turn end (D6). The server keeps its own record of what it last
 * wrote (`mirror_files`, git blob ids) and is the only git user.
 *
 * Sync runs at turn boundaries (D3): `turnEnd` takes the agent's changes in, then copies outside changes out;
 * `outside` copies out to idle agents at once, and `slots` takes finished panel slots in while the agent works. Changed files go by the state of the project that owns them (the
 * deepest project folder holding the file): Direct commits under the agent's name, Approval becomes a queue item and
 * stays in the mirror (D7), Read-only and Off reset from the repo (D5 backstop). A project with a tightening flip not
 * yet handled sends its changes to the queue whatever its state (D6). Ignored files never sync in (D4).
 *
 * Locks (D5): Read-only and Off projects are locked through a `MirrorLock` (mirror-lock.ts). On the host that is the
 * immutable flag, which the agent (same user as this server) cannot clear; an agent's write fails at once. Locks
 * apply at a tightening flip and after every sync; loosening unlocks at the next sync. The lock binds the server
 * too, so every write into a mirror happens between `unlockAll` and `lockAll`.
 */

/** Files the server keeps at the mirror root; never synced in. */
export const ACCESS_FILE = "_access.md";
export const SERVER_DIR = ".tidal";
/** 1.0.0 item 24: finished pages an agent wants seen, in its own folder but outside every project. */
export const PREVIEW_DIR = `${SERVER_DIR}/previews`;
export const NOTES_FILE = "notes.jsonl";
const STATE_TEXT = { direct: "Direct", approval: "Approval", readonly: "Read-only", off: "Off" } as const;

export type QueueKind = "approval" | "conflict";
/** "ignore-file": a .gitignore edit, which always waits for review, Direct included (D19 rework, Mainiak Dec 19 2026). */
export type QueueReason = "approval" | "tightened" | "outside" | "ignore-file";
const isIgnoreFile = (p: string) => p === ".gitignore" || p.endsWith("/.gitignore");
export interface QueueFile {
  path: string;
  /** Blob the agent started from (null = new file). */
  base: string | null;
  /** The agent's version (null = deleted). */
  proposed: string | null;
  /** Conflicts: the repo's version now (null = deleted there). */
  theirs?: string | null;
}
export interface QueueItem {
  id: number;
  agent: string;
  project: string;
  kind: QueueKind;
  reason: QueueReason;
  files: QueueFile[];
  status: "open" | "rejected" | "restored" | "approved";
  note: string | null;
  at: number;
}

export interface SyncResult {
  committed: string[];
  queued: number[];
  reset: string[];
  copiedOut: string[];
  cleared: string[];
}

export function blobId(data: Buffer): string {
  return createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");
}

export const MAINIAK_AUTHOR = { name: "Mainiak", email: "mainiak@tidal.local" };
export function agentAuthor(agent: string): Author {
  return { name: agent, email: `${agent}@tidal.local` };
}

/** 0.5.2: how long a slot file must rest before it is taken in mid-turn, so a half-written one is not. */
export const SLOT_SETTLE_MS = 500;

const LOCKED: ReadonlySet<SwitchState> = new Set(["readonly", "off"]);

interface Held { project: Project; state: SwitchState }

export class Mirrors {
  readonly root: string;
  private readonly db: Db;
  private readonly store: ProjectStore;
  private readonly switches: SwitchStore;
  private readonly now: () => number;
  /** A one-line note for the agent's next prompt (D8). */
  onNote?: (agent: string, text: string) => void;
  /** Queue items for P5 and commits for listeners. */
  onQueue?: (item: QueueItem) => void;
  onCommit?: (agent: string, files: string[]) => void;
  /** 0.5.0: has Mainiak locked this panel slot? Locked slots return to the project's version. */
  slotLocked?: (project: string, file: string) => boolean;
  /** 0.5.0 part 2: a promoted project has no slots, so its `panel/` files queue like any other. */
  hasSlots?: (project: string) => boolean;

  /** D5 locks. Tests and dev default to chmod; the host passes `socketLock()` (main.ts). */
  readonly lock: MirrorLock;

  /** Tidal shows page previews, so `_access.md` says where they go. */
  previews = false;

  constructor(root: string, db: Db, store: ProjectStore, switches: SwitchStore, now: () => number = Date.now, lock?: MirrorLock) {
    this.root = root;
    this.lock = lock ?? chmodLock(root);
    this.db = db;
    this.store = store;
    this.switches = switches;
    this.now = now;
  }

  dir(agent: string): string { return join(this.root, agent); }

  /** 1.0.0: does the project hold a committed change this agent's copy lacks? Files with a pending edit of its own do not count. */
  stale(agent: string): boolean {
    const held = this.held(agent);
    const projects = this.projects(agent);
    const on = (path: string) => { const o = ownerOf(path, projects); const h = o && held.get(o.name); return !!h && h.state !== "off"; };
    const head = this.headBlobs();
    for (const [path, blob] of head) {
      if (!on(path)) continue;
      const rec = this.record(agent, path);
      if (rec?.pending == null && rec?.hash !== blob) return true;
    }
    const rows = this.db.prepare("SELECT path FROM mirror_files WHERE agent = ? AND pending IS NULL AND hash IS NOT NULL").all(agent) as Array<{ path: string }>;
    return rows.some((r) => !head.has(r.path) && on(r.path));
  }

  /** D3: the agent's turn ended. Changes in, then outside changes out, then clear Off/removed projects and lock. */
  turnEnd(agent: string): SyncResult {
    const result: SyncResult = { committed: [], queued: [], reset: [], copiedOut: [], cleared: [] };
    const held = this.held(agent);
    const projects = this.projects(agent);
    const tightened = new Set(this.switches.tightened(agent));
    this.unlockAll(agent, held);

    // In: what changed since the server last wrote.
    const changes = this.changes(agent, projects);
    const byProject = new Map<string, Array<{ path: string; base: string | null; current: string | null; pending: string | null }>>();
    for (const c of changes) {
      const owner = ownerOf(c.path, projects);
      if (!owner) continue; // Outside every project folder: never synced (left in place).
      const list = byProject.get(owner.name) ?? [];
      list.push(c);
      byProject.set(owner.name, list);
    }
    const direct: string[] = [];
    for (const [name, all] of byProject) {
      const state = held.get(name)?.state ?? "off";
      let files = all;
      if (state === "direct" || state === "approval") {
        // 0.5.0: a locked slot holds in every state; other slots skip approval (kickoff Q4), unless the switch just tightened.
        const project = projects.find((p) => p.name === name)!;
        const slot = (path: string) => (this.hasSlots?.(name) === false ? null : slotFile(project, path));
        const locked = files.filter((f) => { const s = slot(f.path); return s !== null && !!this.slotLocked?.(name, s); });
        if (locked.length) {
          for (const f of locked) { this.restore(agent, f.path); result.reset.push(f.path); }
          this.note(agent, `Locked by Mainiak: edits to ${locked.map((f) => f.path).join(", ")} were not kept.`);
          files = files.filter((f) => !locked.includes(f));
        }
        if (state === "approval" && !tightened.has(name)) {
          direct.push(...files.filter((f) => slot(f.path) !== null).map((f) => f.path));
          files = files.filter((f) => slot(f.path) === null);
        }
        if (!files.length) continue;
      }
      if (tightened.has(name) || state === "approval") {
        const id = this.queue(agent, name, "approval", tightened.has(name) ? "tightened" : "approval",
          files.map((f) => ({ path: f.path, base: f.base, proposed: f.current })));
        for (const f of files) this.setRecord(agent, f.path, f.base, f.current ?? "");
        result.queued.push(id);
      } else if (state === "direct") {
        const ignoreFiles = files.filter((f) => isIgnoreFile(f.path));
        if (ignoreFiles.length) {
          result.queued.push(this.queue(agent, name, "approval", "ignore-file", ignoreFiles.map((f) => ({ path: f.path, base: f.base, proposed: f.current }))));
          for (const f of ignoreFiles) this.setRecord(agent, f.path, f.base, f.current ?? "");
        }
        direct.push(...files.filter((f) => !isIgnoreFile(f.path)).map((f) => f.path));
      } else {
        for (const f of files) { this.restore(agent, f.path); result.reset.push(f.path); }
        this.note(agent, `${name} is ${state === "off" ? "Off" : "Read-only"} for you: edits to ${files.map((f) => f.path).join(", ")} were not kept.`);
      }
    }
    for (const name of tightened) this.switches.clearTightened(agent, name);
    if (direct.length) this.commitDirect(agent, direct, result);

    // Out, then clear what the agent no longer holds (after its edits were handled, D6, D14).
    this.copyOut(agent, held, result);
    for (const [name, h] of held) {
      if (h.state !== "off") continue;
      this.clearProject(agent, h.project, projects);
      result.cleared.push(name);
    }
    for (const path of this.recordedProjects(agent, projects)) {
      if (held.has(path.name)) continue;
      this.clearProject(agent, path, projects);
      result.cleared.push(path.name);
    }
    this.clearVanished(agent, projects);
    // P5 D5: held files repeat their note every turn until Mainiak resolves them.
    const heldPaths = this.items(agent).filter((i) => i.status === "open" && i.kind === "conflict").flatMap((i) => i.files.map((f) => f.path));
    if (heldPaths.length) this.note(agent, `Held: ${heldPaths.join(", ")} changed in the project while you edited. Your version is kept here and the project keeps its own until Mainiak resolves the conflict.`);
    this.lockAll(agent);
    return result;
  }

  /**
   * 0.5.2: panel slots written during a turn come in without waiting for its end, so a progress slot moves while the
   * agent works. Only plain cases: a slot written in full (untouched for `SLOT_SETTLE_MS`), unlocked, in a project the
   * agent may write to, and unchanged in the repo. Everything else, deletions included, waits for `turnEnd`. Nothing is
   * copied out and no lock moves, so the agent's other files are not touched while it works.
   */
  slots(agent: string): SyncResult {
    const result: SyncResult = { committed: [], queued: [], reset: [], copiedOut: [], cleared: [] };
    const tightened = new Set(this.switches.tightened(agent));
    const ready: string[] = [];
    for (const [name, { project, state }] of this.held(agent)) {
      if ((state !== "direct" && state !== "approval") || tightened.has(name) || this.hasSlots?.(name) === false) continue;
      const dir = join(this.dir(agent), project.path, PANEL_DIR);
      if (!existsSync(dir)) continue;
      for (const file of readdirSync(dir)) {
        const path = `${project.path}/${PANEL_DIR}/${file}`;
        if (slotFile(project, path) === null || this.slotLocked?.(name, file)) continue;
        const stat = lstatSync(join(dir, file));
        if (!stat.isFile() || this.now() - stat.mtimeMs < SLOT_SETTLE_MS) continue;
        const rec = this.record(agent, path);
        const base = rec?.hash ?? null;
        if (rec && rec.pending !== null) continue;
        if (this.mirrorBlob(agent, path) === base || (this.workingBlob(path) ?? null) !== base) continue;
        ready.push(path);
      }
    }
    if (!ready.length) return result;
    const head = this.headBlobs();
    const ignored = this.ignored(ready);
    const clean = ready.filter((path) => !ignored.has(path) && (head.get(path) ?? null) === (this.record(agent, path)?.hash ?? null));
    if (clean.length) this.commitDirect(agent, clean, result);
    return result;
  }

  /** D3: outside changes reach an idle agent at once. Its own unsynced edits are not taken in. */
  outside(agent: string): SyncResult {
    const result: SyncResult = { committed: [], queued: [], reset: [], copiedOut: [], cleared: [] };
    const held = this.held(agent);
    this.unlockAll(agent, held);
    this.copyOut(agent, held, result);
    this.lockAll(agent);
    return result;
  }

  /** D5, D6: lock at once when a switch tightens to Read-only or Off; the rest waits for sync. */
  lockNow(agent: string): void { this.lockAll(agent); }

  /** P5 D3: Mainiak rejected an item, with an optional one-line reason. Its files return to the repo state at the agent's next sync. */
  reject(id: number, reason?: string): void {
    const r = this.db.prepare("UPDATE queue_items SET status = 'rejected', note = ? WHERE id = ? AND status = 'open'").run(reason?.trim() || null, id);
    if (!r.changes) throw new Error("That item is not open.");
  }

  /** P5 D1: approve the whole turn or chosen files. Approved files commit under the agent's name; the rest stay open (1.0.0). */
  approve(id: number, paths?: string[]): string[] {
    const item = this.items().find((i) => i.id === id);
    if (!item || item.status !== "open") throw new Error("That item is not open.");
    if (item.kind === "conflict") throw new Error("Conflicts are resolved on the conflict screen.");
    const picked = item.files.filter((f) => !paths || paths.includes(f.path));
    if (!picked.length) throw new Error("Choose at least one file.");
    const rest = item.files.filter((f) => !picked.includes(f));
    // P5 D4: a file whose repo version moved since the agent's base becomes a conflict instead of overwriting.
    const moved = picked.filter((f) => (this.workingBlob(f.path) ?? null) !== f.base);
    const chosen = picked.filter((f) => !moved.includes(f));
    if (moved.length) this.queue(item.agent, item.project, "conflict", "outside", moved.map((f) => ({ ...f, theirs: this.keepWorking(f.path) })));
    const ok: string[] = [];
    for (const f of chosen) {
      const dst = join(this.store.root, f.path);
      if (f.proposed) { mkdirSync(dirname(dst), { recursive: true }); writeFileSync(dst, this.store.blob(f.proposed)); }
      else if (existsSync(dst)) unlinkSync(dst);
      ok.push(f.path);
    }
    if (ok.length && this.store.commitPaths(ok, `${item.agent}: ${ok.length === 1 ? ok[0] : `${ok.length} files`}`, agentAuthor(item.agent))) this.onCommit?.(item.agent, ok);
    for (const f of chosen) {
      // A later open item on the same file keeps its pending version.
      const later = this.items(item.agent).filter((i) => i.id > id && i.status === "open").flatMap((i) => i.files).filter((x) => x.path === f.path).at(-1);
      this.setRecord(item.agent, f.path, f.proposed, later ? later.proposed ?? "" : null);
    }
    if (rest.length) {
      this.db.prepare("UPDATE queue_items SET files = ? WHERE id = ?").run(JSON.stringify(rest), id);
      this.db.prepare("INSERT INTO queue_items (agent, project, kind, reason, files, status, at) VALUES (?, ?, ?, ?, ?, 'approved', ?)")
        .run(item.agent, item.project, item.kind, item.reason, JSON.stringify(picked), this.now());
    } else this.db.prepare("UPDATE queue_items SET status = 'approved' WHERE id = ?").run(id);
    return ok;
  }

  /** The repo working version of a file, written as a git object so it can be shown later (null = absent). */
  private keepWorking(path: string): string | null {
    const p = join(this.store.root, path);
    return existsSync(p) ? this.store.gitInput(["hash-object", "-w", "--stdin"], readFileSync(p)).trim() : null;
  }

  /**
   * P5 D7, 1.0.0 items 1 and 2: the versions of a file in a request, and for a conflict the text cut into stretches both
   * sides agree on (merged by git) and spots only Mainiak can decide. The project's version is the one on disk now.
   */
  merge(id: number, path: string): MergeView {
    const item = this.items().find((i) => i.id === id);
    const file = item?.files.find((f) => f.path === path);
    if (!item || !file) throw new Error("No such file in that request.");
    const conflict = item.kind === "conflict";
    const now = conflict ? this.keepWorking(path) : null;
    const bytes = (b: string | null | undefined) => (b ? this.store.blob(b) : null);
    const raw = [bytes(file.base), bytes(file.proposed), bytes(now)];
    const binary = raw.some((r) => r?.subarray(0, 8000).includes(0));
    const [base, mine, theirs] = raw.map((r) => (r && !binary ? r.toString("utf8") : r ? "" : null));
    const view = { base, mine, theirs, binary, theirsBy: conflict && now ? this.writer(path, now) : null, theirsBlob: now };
    if (!conflict) return { ...view, chunks: [] };
    // One side deleted the file, or it is not text: the whole file is the one spot.
    if (binary || mine === null || theirs === null) return { ...view, chunks: [{ spot: true, base: base ?? "", mine: mine ?? "", theirs: theirs ?? "", whole: true }] };
    const tmp = mkdtempSync(join(tmpdir(), "tt-merge-"));
    try {
      const p = (n: string, t: string) => { const f = join(tmp, n); writeFileSync(f, t); return f; };
      const args = ["merge-file", "-p", "--diff3", `--marker-size=${MARKER}`, "-L", "a", "-L", "b", "-L", "c", p("mine", mine), p("base", base ?? ""), p("theirs", theirs)];
      let merged: string;
      try { merged = execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }); }
      catch (e) {
        const { status, stdout } = e as { status?: number | null; stdout?: string };
        if (!status || status > 127) throw new Error("git could not compare these versions.");
        merged = stdout ?? "";
      }
      return { ...view, chunks: chunksOf(merged) };
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  }

  /** One whole version of a conflict file, byte for byte (null = the file does not exist there). */
  version(id: number, path: string, which: "base" | "mine" | "theirs"): Buffer | null {
    const file = this.items().find((i) => i.id === id)?.files.find((f) => f.path === path);
    if (!file) throw new Error("No such file in that request.");
    const blob = which === "base" ? file.base : which === "mine" ? file.proposed : this.keepWorking(path);
    return blob ? this.store.blob(blob) : null;
  }

  /** Who wrote this version of a file: the author of the newest commit that holds it; null when it is not committed yet. */
  private writer(path: string, blob: string): string | null {
    for (const line of this.store.git(["--literal-pathspecs", "log", "-n", "30", "--format=%H%x09%an", "--", path]).split("\n").filter(Boolean)) {
      const [commit, author] = line.split("\t");
      try { if (this.store.git(["rev-parse", `${commit}:${path}`]).trim() === blob) return author; } catch { /* deleted in that commit */ }
    }
    return null;
  }

  /** P5 B4: a conflict file resolved on the conflict screen; the result commits under Mainiak's name (null = delete). */
  resolve(id: number, path: string, content: Buffer | null, seen?: string | null): void {
    const item = this.items().find((i) => i.id === id);
    if (!item || item.status !== "open" || item.kind !== "conflict") throw new Error("That conflict is not open.");
    const file = item.files.find((f) => f.path === path);
    if (!file) throw new Error("No such file in that conflict.");
    // 1.0.0 item 2: nothing half decided is saved, and an edit made while he was deciding is not overwritten.
    if (content && hasMarkers(content.toString("utf8"))) throw new Error("The text still holds conflict markers. Decide each spot first.");
    if (seen !== undefined && this.keepWorking(path) !== seen) throw new Error("The project's version changed while you were deciding. Open the conflict again to see it.");
    const dst = join(this.store.root, path);
    if (content) { mkdirSync(dirname(dst), { recursive: true }); writeFileSync(dst, content); }
    else if (existsSync(dst)) unlinkSync(dst);
    if (this.store.commitPaths([path], `Resolve conflict: ${path}`, MAINIAK_AUTHOR)) this.onCommit?.(item.agent, [path]);
    // The mirror takes the result at the next copy-out: record the agent's version as the synced one.
    this.setRecord(item.agent, path, this.mirrorBlob(item.agent, path), null);
    // The resolution supersedes the agent's open approval items for this file.
    for (const other of this.items(item.agent).filter((i) => i.id !== id && i.status === "open" && i.kind === "approval" && i.files.some((f) => f.path === path))) {
      const rest = other.files.filter((f) => f.path !== path);
      this.db.prepare("UPDATE queue_items SET files = ?, status = ? WHERE id = ?").run(JSON.stringify(rest.length ? rest : other.files), rest.length ? "open" : "approved", other.id);
    }
    const left = item.files.filter((f) => f.path !== path);
    this.db.prepare("UPDATE queue_items SET files = ?, status = ? WHERE id = ?").run(JSON.stringify(left.length ? left : item.files), left.length ? "open" : "approved", id);
  }

  items(agent?: string): QueueItem[] {
    const rows = (agent
      ? this.db.prepare("SELECT * FROM queue_items WHERE agent = ? ORDER BY id").all(agent)
      : this.db.prepare("SELECT * FROM queue_items ORDER BY id").all()) as Array<Record<string, unknown>>;
    return rows.map((r) => ({ id: r.id as number, agent: r.agent as string, project: r.project as string, kind: r.kind as QueueKind, reason: r.reason as QueueReason, files: JSON.parse(r.files as string) as QueueFile[], status: r.status as QueueItem["status"], at: r.at as number, note: (r.note as string | null) ?? null }));
  }

  // ── internals ──

  /** Every project, and the folder behind this agent's own standing panel (PRD D69), which no other agent receives. */
  private projects(agent: string): Project[] { return [...this.store.list(), standingProject(agent)]; }

  private held(agent: string): Map<string, Held> {
    const projects = this.projects(agent);
    const out = new Map<string, Held>();
    for (const [name, state] of this.switches.forAgent(agent)) {
      const project = projects.find((p) => p.name === name);
      if (project) out.set(name, { project, state });
    }
    const own = standingProject(agent);
    out.set(own.name, { project: own, state: "direct" });
    return out;
  }

  /** Files whose content differs from the record (the pending version, when one is queued). */
  private changes(agent: string, projects: Project[]): Array<{ path: string; base: string | null; current: string | null; pending: string | null }> {
    const recorded = new Map((this.db.prepare("SELECT path, hash, pending FROM mirror_files WHERE agent = ?").all(agent) as Array<{ path: string; hash: string | null; pending: string | null }>).map((r) => [r.path, r]));
    const seen = new Map<string, string>();
    for (const path of walk(this.dir(agent), SERVER_DIR)) {
      if (path === ACCESS_FILE || path === SERVER_DIR) continue;
      seen.set(path, blobId(readFileSync(join(this.dir(agent), path))));
    }
    const out: Array<{ path: string; base: string | null; current: string | null; pending: string | null }> = [];
    const candidates = new Set([...seen.keys(), ...recorded.keys()]);
    const fresh = [...candidates].filter((p) => !recorded.has(p) && seen.has(p));
    const ignored = this.ignored(fresh);
    for (const path of candidates) {
      if (ignored.has(path)) continue;
      const rec = recorded.get(path);
      const current = seen.get(path) ?? null;
      const known = rec ? (rec.pending !== null ? rec.pending : rec.hash) : null;
      // A deleted pending file is recorded with pending "" (see setRecord).
      const knownNorm = known === "" ? null : known;
      if (current === knownNorm) continue;
      if (!ownerOf(path, projects)) continue;
      out.push({ path, base: rec?.hash ?? null, current, pending: rec?.pending ?? null });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  /** D4: git's own ignore files decide, as the repo has them. Only new files are checked; tracked files always sync. */
  private ignored(paths: string[]): Set<string> {
    if (!paths.length) return new Set();
    try {
      const out = this.store.gitInput(["check-ignore", "-z", "--stdin"], paths.join("\0") + "\0");
      return new Set(out.split("\0").filter(Boolean));
    } catch { return new Set(); } // Exit 1: nothing ignored.
  }

  /** Direct (5.2): one commit under the agent's name. A file the repo changed meanwhile becomes a conflict (P5). */
  private commitDirect(agent: string, paths: string[], result: SyncResult): void {
    const head = this.headBlobs();
    const clean: string[] = [];
    const conflicts = new Map<string, QueueFile[]>();
    const projects = this.projects(agent);
    for (const path of paths) {
      const rec = this.record(agent, path);
      const base = rec?.hash ?? null;
      const repoNow = this.workingBlob(path) ?? null;
      const repoHead = head.get(path) ?? null;
      if (repoNow !== base || repoHead !== base) {
        const owner = ownerOf(path, projects)!.name;
        const list = conflicts.get(owner) ?? [];
        // The working version must exist as a git object, or merge() cannot show it until the next Obsidian commit.
        list.push({ path, base, proposed: this.mirrorBlob(agent, path), theirs: repoNow && this.keepWorking(path) });
        conflicts.set(owner, list);
        continue;
      }
      clean.push(path);
    }
    for (const [project, files] of conflicts) {
      result.queued.push(this.queue(agent, project, "conflict", "outside", files));
      for (const f of files) this.setRecord(agent, f.path, f.base, f.proposed ?? "");
    }
    if (!clean.length) return;
    for (const path of clean) this.copyIn(agent, path);
    const message = `${agent}: ${clean.length === 1 ? clean[0] : `${clean.length} files`}`;
    if (this.store.commitPaths(clean, message, agentAuthor(agent))) {
      for (const path of clean) this.setRecord(agent, path, this.mirrorBlob(agent, path), null);
      result.committed.push(...clean);
      this.onCommit?.(agent, clean);
    }
  }

  /** The agent's version of one file into the repo working tree (a delete when it is gone from the mirror). */
  private copyIn(agent: string, path: string): void {
    const src = join(this.dir(agent), path);
    const dst = join(this.store.root, path);
    if (existsSync(src)) { mkdirSync(dirname(dst), { recursive: true }); writeFileSync(dst, readFileSync(src)); }
    else if (existsSync(dst)) unlinkSync(dst);
  }

  /** Copies the repo's committed state out to the agent's held projects (not Off). Pending or changed files are kept. */
  private copyOut(agent: string, held: Map<string, Held>, result: SyncResult): void {
    const head = this.headBlobs();
    const projects = this.projects(agent);
    const restoreRejected = this.db.prepare("SELECT id, files, note FROM queue_items WHERE agent = ? AND status = 'rejected'").all(agent) as Array<{ id: number; files: string; note: string | null }>;
    for (const r of restoreRejected) {
      const files = JSON.parse(r.files) as QueueFile[];
      for (const f of files) this.restore(agent, f.path);
      this.db.prepare("UPDATE queue_items SET status = 'restored' WHERE id = ?").run(r.id);
      this.note(agent, `Rejected: your changes to ${files.map((f) => f.path).join(", ")} were not accepted; the files are back to the project's version.${r.note ? ` Reason: ${r.note}` : ""}`);
    }
    const wanted = new Set<string>();
    for (const [path, blob] of head) {
      const owner = ownerOf(path, projects);
      if (!owner) continue;
      const h = held.get(owner.name);
      if (!h || h.state === "off") continue;
      wanted.add(path);
      const rec = this.record(agent, path);
      if (rec?.hash === blob && rec.pending === null) continue;
      const mirrorNow = this.mirrorBlob(agent, path);
      if (rec && rec.pending !== null) {
        // D7: an outside change to a file with pending edits goes to the conflict screen.
        if (rec.hash !== blob) this.conflictOnce(agent, owner.name, { path, base: rec.hash, proposed: rec.pending || null, theirs: blob }, result);
        continue;
      }
      const recHash = rec?.hash ?? null;
      if (mirrorNow !== recHash && mirrorNow !== blob) {
        // Unsynced local edit meets an outside change (idle copy-out or a missed turn end).
        this.conflictOnce(agent, owner.name, { path, base: recHash, proposed: mirrorNow, theirs: blob }, result);
        continue;
      }
      this.writeFromRepo(agent, path, blob);
      result.copiedOut.push(path);
    }
    // Files gone from the repo leave the mirror if the agent did not change them.
    for (const rec of this.db.prepare("SELECT path, hash, pending FROM mirror_files WHERE agent = ?").all(agent) as Array<{ path: string; hash: string | null; pending: string | null }>) {
      if (wanted.has(rec.path) || rec.pending !== null) continue;
      const owner = ownerOf(rec.path, projects);
      const h = owner ? held.get(owner.name) : undefined;
      if (!h || h.state === "off") continue; // Not held or Off: cleared later as a whole.
      if (rec.hash === null) continue;
      if (this.mirrorBlob(agent, rec.path) === rec.hash) {
        rmSync(join(this.dir(agent), rec.path), { force: true });
        this.db.prepare("DELETE FROM mirror_files WHERE agent = ? AND path = ?").run(agent, rec.path);
        result.copiedOut.push(rec.path);
      }
    }
  }

  private conflictOnce(agent: string, project: string, file: QueueFile, result: SyncResult): void {
    const open = this.items(agent).some((i) => i.status === "open" && i.kind === "conflict" && i.files.some((f) => f.path === file.path && f.theirs === file.theirs));
    if (open) return;
    result.queued.push(this.queue(agent, project, "conflict", "outside", [file]));
  }

  private queue(agent: string, project: string, kind: QueueKind, reason: QueueReason, files: QueueFile[]): number {
    // Keep the agent's versions as git objects so P5 can show and apply them after the mirror moves on.
    for (const f of files) {
      const p = join(this.dir(agent), f.path);
      if (f.proposed && existsSync(p)) this.store.gitInput(["hash-object", "-w", "--stdin"], readFileSync(p));
    }
    const info = this.db.prepare("INSERT INTO queue_items (agent, project, kind, reason, files, status, at) VALUES (?, ?, ?, ?, ?, 'open', ?)")
      .run(agent, project, kind, reason, JSON.stringify(files), this.now());
    const item = this.items(agent).find((i) => i.id === Number(info.lastInsertRowid))!;
    this.onQueue?.(item);
    return item.id;
  }

  private restore(agent: string, path: string): void {
    const blob = this.headBlobs().get(path) ?? null;
    if (blob) this.writeFromRepo(agent, path, blob);
    else {
      rmSync(join(this.dir(agent), path), { force: true });
      this.db.prepare("DELETE FROM mirror_files WHERE agent = ? AND path = ?").run(agent, path);
    }
  }

  private writeFromRepo(agent: string, path: string, blob: string): void {
    const dst = join(this.dir(agent), path);
    mkdirSync(dirname(dst), { recursive: true });
    writeFileSync(dst, this.store.blob(blob));
    this.setRecord(agent, path, blob, null);
  }

  private clearProject(agent: string, project: Project, projects: Project[]): void {
    const rows = this.db.prepare("SELECT path FROM mirror_files WHERE agent = ?").all(agent) as Array<{ path: string }>;
    for (const r of rows) {
      if (ownerOf(r.path, projects)?.name !== project.name) continue;
      this.db.prepare("DELETE FROM mirror_files WHERE agent = ? AND path = ?").run(agent, r.path);
    }
    const dir = join(this.dir(agent), project.path);
    if (!existsSync(dir)) return;
    // Children the agent still holds stay; everything else of this project goes.
    const keep = projects.filter((p) => p.parent === project.name && this.switches.state(p.name, agent) && this.switches.state(p.name, agent) !== "off");
    this.lock.unlock(agent, project.path);
    if (!keep.length) { rmSync(dir, { recursive: true, force: true }); return; }
    for (const name of readdirSync(dir)) {
      if (keep.some((k) => k.path === join(project.path, name))) continue;
      rmSync(join(dir, name), { recursive: true, force: true });
    }
  }

  /** Projects with recorded files in the mirror. */
  /**
   * A project removed outside the app (its folder deleted in Obsidian) never appears in `held()` again, so its copy
   * would stay in the mirror for good (host result §3). Files the server copied out that no project owns now go,
   * with any folder left empty.
   */
  private clearVanished(agent: string, projects: Project[]): void {
    const root = this.dir(agent);
    for (const { path } of this.db.prepare("SELECT path FROM mirror_files WHERE agent = ?").all(agent) as Array<{ path: string }>) {
      if (ownerOf(path, projects)) continue;
      this.db.prepare("DELETE FROM mirror_files WHERE agent = ? AND path = ?").run(agent, path);
      const file = join(root, path);
      if (!file.startsWith(root + "/")) continue;
      rmSync(file, { force: true });
      for (let dir = dirname(file); dir.startsWith(root + "/"); dir = dirname(dir)) {
        if (!existsSync(dir) || readdirSync(dir).length) break;
        rmdirSync(dir);
      }
    }
  }

  private recordedProjects(agent: string, projects: Project[]): Project[] {
    const out = new Map<string, Project>();
    for (const r of this.db.prepare("SELECT path FROM mirror_files WHERE agent = ?").all(agent) as Array<{ path: string }>) {
      const o = ownerOf(r.path, projects);
      if (o) out.set(o.name, o);
    }
    return [...out.values()];
  }

  private unlockAll(agent: string, _held: Map<string, Held>): void {
    if (existsSync(this.dir(agent))) this.lock.unlockAll(agent);
  }

  /** D5: Read-only and Off project folders lose their write bits; others get them back. `_access.md` is always locked. */
  private lockAll(agent: string): void {
    const root = this.dir(agent);
    mkdirSync(root, { recursive: true });
    const projects = this.projects(agent);
    for (const [name, state] of this.switches.forAgent(agent)) {
      const p = projects.find((x) => x.name === name);
      if (!p || !LOCKED.has(state)) continue;
      const dir = join(root, p.path);
      if (!existsSync(dir)) continue;
      // Updates with a switch of their own keep it: skip them by folder name (they nest one level, P1 D5).
      const children = projects.filter((c) => c.parent === p.name).map((c) => c.path.split("/").at(-1) as string);
      this.lock.lock(agent, p.path, children);
    }
    this.writeAccess(agent);
  }

  /** D8: `_access.md` at the mirror root lists the agent's projects and states; read-only, rewritten at every sync. */
  writeAccess(agent: string): void {
    const root = this.dir(agent);
    mkdirSync(root, { recursive: true });
    const projects = this.projects(agent);
    const rows = [...this.switches.forAgent(agent)].filter(([, st]) => st !== "off").map(([name, st]) => {
      const p = projects.find((x) => x.name === name);
      return p ? `| ${p.path} | ${STATE_TEXT[st]} |` : null;
    }).filter((r): r is string => r !== null);
    const own = `${standingProject(agent).path}/${PANEL_DIR}/`;
    const text = [
      "# Project access",
      "",
      "Written by Tidal Terminal. Do not edit (this file is read-only).",
      "",
      rows.length ? "| Folder | Access |\n| --- | --- |\n" + rows.join("\n") : "No projects are shared with you.",
      "",
      `Your standing chat's panel: \`${own}\`, one Markdown file per slot. Nothing else in that folder is kept.`,
      "",
      ...(this.previews ? [
        `Page previews: \`${PREVIEW_DIR}/<project folder>/<page name>/\`, with the page's \`index.html\` directly in it. The project folder is as in the table above, and the page name is what the user sees. A preview needs no approval and is never committed.`,
        "",
        "Its place in the panel: a slot of `kind: preview` in the project's `panel/` folder, with one `- <page name>` line for each page it shows, or no lines for all of them. This replaces any advice not to make a slot for a preview. A page that no slot shows is not on the panel, so the user cannot see it: add the slot. A promoted project has no slots; its pages are listed after the spec.",
        "",
      ] : []),
      "Direct: your edits are committed at the end of your turn. Approval: your edits wait for review. Read-only: edits are not kept.",
      "",
    ].join("\n");
    const access = join(root, ACCESS_FILE);
    if (existsSync(access)) this.lock.unlock(agent, ACCESS_FILE);
    writeFileSync(access, text);
    this.lock.lock(agent, ACCESS_FILE);
  }

  /**
   * D8 notes channel: one JSON line per note in `.tidal/notes.jsonl` in the mirror. The agent-runner add-on reads and
   * truncates it at the next prompt and prefixes the notes; the folder is outside every project, so it never syncs in.
   */
  note(agent: string, text: string): void {
    const dir = join(this.dir(agent), SERVER_DIR);
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, NOTES_FILE), JSON.stringify({ at: this.now(), text }) + "\n");
    this.onNote?.(agent, text);
  }

  private record(agent: string, path: string): { hash: string | null; pending: string | null } | undefined {
    return this.db.prepare("SELECT hash, pending FROM mirror_files WHERE agent = ? AND path = ?").get(agent, path) as { hash: string | null; pending: string | null } | undefined;
  }

  /** `pending` = the agent version waiting in the queue ("" = a pending delete); null = nothing waiting. */
  private setRecord(agent: string, path: string, hash: string | null, pending: string | null): void {
    this.db.prepare("INSERT INTO mirror_files (agent, path, hash, pending) VALUES (?, ?, ?, ?) ON CONFLICT(agent, path) DO UPDATE SET hash = excluded.hash, pending = excluded.pending")
      .run(agent, path, hash, pending);
  }

  private mirrorBlob(agent: string, path: string): string | null {
    const p = join(this.dir(agent), path);
    return existsSync(p) && statSync(p).isFile() ? blobId(readFileSync(p)) : null;
  }

  private workingBlob(path: string): string | null {
    const p = join(this.store.root, path);
    return existsSync(p) && statSync(p).isFile() ? blobId(readFileSync(p)) : null;
  }

  private headBlobs(): Map<string, string> {
    return this.store.headBlobs();
  }
}

/** The deepest project whose folder holds `path` (updates win over their parent). A standing folder owns its slots, nothing else. */
/** 1.0.0 item 2: longer than any marker a file could hold by itself. */
const MARKER = 61;

/** Text both sides agree on (or that merged by itself), or a spot where they differ. `whole`: the file itself is the spot. */
export type Chunk = { spot: false; text: string } | { spot: true; base: string; mine: string; theirs: string; whole?: boolean };

/** A version is null where the file does not exist on that side. */
export interface MergeView { base: string | null; mine: string | null; theirs: string | null; binary: boolean; theirsBy: string | null; theirsBlob: string | null; chunks: Chunk[] }

/** Cuts git's merge output at its markers. */
export function chunksOf(merged: string): Chunk[] {
  const out: Chunk[] = [];
  let text = "", side: "text" | "mine" | "base" | "theirs" = "text";
  let spot = { base: "", mine: "", theirs: "" };
  const mark = (line: string, c: string) => line.startsWith(c.repeat(MARKER));
  for (const line of merged.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (side === "text" && mark(line, "<")) { if (text) out.push({ spot: false, text }); text = ""; spot = { base: "", mine: "", theirs: "" }; side = "mine"; }
    else if (side === "mine" && mark(line, "|")) side = "base";
    else if (side === "base" && mark(line, "=")) side = "theirs";
    else if (side === "theirs" && mark(line, ">")) { out.push({ spot: true, ...spot }); side = "text"; }
    else if (side === "text") text += line;
    else spot[side] += line;
  }
  if (text) out.push({ spot: false, text });
  return out;
}

/** Leftover markers of an undecided conflict: an opening, a middle and a closing line, in that order. */
export const hasMarkers = (text: string): boolean => /^<{7,} [^\n]*\n[\s\S]*?^={7,}\r?\n[\s\S]*?^>{7,} /m.test(text);

export function ownerOf(path: string, projects: Project[]): Project | undefined {
  let best: Project | undefined;
  for (const p of projects) {
    if (path.startsWith(`${p.path}/`) && (!best || p.path.length > best.path.length)) best = p;
  }
  return best && isStanding(best.name) && slotFile(best, path) === null ? undefined : best;
}

/** Files under `dir`, relative, "/"-separated. Symlinks are skipped, and so is the folder `skip` at the top. */
function walk(dir: string, skip?: string): string[] {
  const out: string[] = [];
  const visit = (d: string) => {
    let names: string[];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      if (n === skip && d === dir) continue;
      const p = join(d, n);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) visit(p);
      else if (st.isFile()) out.push(relative(dir, p).split(sep).join("/"));
    }
  };
  visit(dir);
  return out.sort();
}
