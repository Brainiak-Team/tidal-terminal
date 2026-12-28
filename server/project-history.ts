import type { FastifyInstance } from "fastify";
import { RECORD, SERVER_AUTHOR, OBSIDIAN_AUTHOR, type ProjectStore } from "./projects.ts";
import { MAINIAK_AUTHOR } from "./mirrors.ts";

/** 1.0.0 item 26: who changed what in a project, and when. It only reads. */
export const PAGE = 40, MAX_WALKED = 5000;
/** The most of one file the page compares, in bytes. */
const MAX_COMPARED = 1_000_000;

export type Who = "you" | "obsidian" | "tidal" | "agent";
export interface ChangedFile { /** Where it is in the repository: what `change` is asked for. */ repo: string; path: string; from: string | null; kind: "added" | "changed" | "deleted" | "moved" }
export interface ProjectChange { commit: string; at: number; who: Who; by: string; message: string; files: ChangedFile[] }
export interface ProjectLog { changes: ProjectChange[]; more: boolean; /** Edits exist that git has not recorded yet. */ waiting: boolean }
export interface FileChangeView { before: string | null; after: string | null; /** Not text, or too long to compare. */ binary: boolean }
export class HistoryError extends Error {}

interface Raw { status: string; from: string; to: string; blobs: [string, string] }
const NONE = /^0+$/;

/** `--raw -z` entries: ":mode mode sha sha X\0path\0", with a second path after a move. */
function parseRaw(parts: string[]): Raw[] {
  const out: Raw[] = [];
  for (let i = 0; i < parts.length; i++) {
    const m = /^:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])/.exec(parts[i].trim());
    if (!m) continue;
    const from = parts[++i], to = m[5] === "R" ? parts[++i] : from;
    if ([m[1], m[2]].some((x) => !NONE.test(x) && !x.startsWith("100"))) continue; // links
    out.push({ status: m[5], from, to, blobs: [m[3], m[4]] });
  }
  return out;
}

const RAW = ["-z", "--raw", "-M", "--no-abbrev"];

export class ProjectHistory {
  private readonly projects: ProjectStore;
  constructor(projects: ProjectStore) { this.projects = projects; }

  /** Newest first. Follows the project's folder back through renames; its updates have histories of their own. */
  log(name: string, skip = 0): ProjectLog {
    const p = this.project(name);
    const changes: ProjectChange[] = [];
    if (!this.projects.head()) return { changes, more: false, waiting: false };
    let dir = p.path;
    const others = new Set(this.projects.list().filter((x) => x.path.startsWith(`${dir}/`)).map((x) => x.path.slice(dir.length + 1)));
    const out = this.projects.git(["log", `--max-count=${MAX_WALKED}`, ...RAW, "--format=%x01%H%x1f%an%x1f%ct%x1f%s"]);
    for (const entry of out.split("\x01").slice(1)) {
      if (changes.length > skip + PAGE) break;
      const [head, ...parts] = entry.split("\0");
      const [commit, by, at, message] = head.split("\x1f");
      const raw = parseRaw(parts);
      const inside = (path: string) => (path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : null);
      // An update deleted since still has its record in this commit.
      for (const r of raw) for (const x of [inside(r.from), inside(r.to)]) if (x?.endsWith(`/${RECORD}`)) others.add(x.slice(0, -RECORD.length - 1));
      const mine = (x: string | null): x is string => x !== null && !x.split("/").some((s) => s.startsWith(".") || s === "node_modules") && ![...others].some((o) => x.startsWith(`${o}/`));
      // The project's own folder was renamed here: everything older lives under the old name.
      const moved = raw.find((r) => r.status === "R" && r.to === `${dir}/${RECORD}` && r.from.endsWith(`/${RECORD}`));
      const old = moved ? moved.from.slice(0, -RECORD.length - 1) : null;
      const files: ChangedFile[] = [];
      for (const r of raw) {
        const to = inside(r.to), from = old !== null && r.from.startsWith(`${old}/`) ? r.from.slice(old.length + 1) : inside(r.from);
        if (r.status === "R") {
          if (from === to && r.blobs[0] === r.blobs[1]) continue; // only its folder has a new name
          if (mine(to) && mine(from)) files.push({ repo: r.to, path: to, from: from === to ? null : from, kind: from === to ? "changed" : "moved" });
          else if (mine(to)) files.push({ repo: r.to, path: to, from: null, kind: "added" });
          else if (mine(from)) files.push({ repo: r.from, path: from, from: null, kind: "deleted" });
        } else if (mine(to)) files.push({ repo: r.to, path: to, from: null, kind: r.status === "A" ? "added" : r.status === "D" ? "deleted" : "changed" });
      }
      if (files.length) changes.push({ commit, at: Number(at) * 1000, who: by === MAINIAK_AUTHOR.name ? "you" : by === OBSIDIAN_AUTHOR.name ? "obsidian" : by === SERVER_AUTHOR.name ? "tidal" : "agent", by, message, files });
      if (old !== null) dir = old;
    }
    const waiting = this.projects.git(["--literal-pathspecs", "status", "--porcelain", "-z", "--", p.path]).split("\0").some((l) => {
      const x = l.slice(3 + p.path.length + 1);
      return x !== "" && ![...others].some((o) => x.startsWith(`${o}/`));
    });
    return { changes: changes.slice(skip, skip + PAGE), more: changes.length > skip + PAGE, waiting };
  }

  /** One file before and after one commit. */
  change(name: string, commit: unknown, path: unknown): FileChangeView {
    this.project(name);
    if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit) || typeof path !== "string") throw new HistoryError("no such change");
    let raw: Raw[] = [];
    try { raw = parseRaw(this.projects.git(["diff-tree", "-r", "--root", "--no-commit-id", ...RAW, commit]).split("\0")); } catch { /* not a commit here */ }
    const r = raw.find((x) => x.to === path) ?? raw.find((x) => x.from === path);
    if (!r) throw new HistoryError("no such change");
    // Seen from a file that moved out to another project, it was deleted.
    const both = r.blobs.map((b, i) => (NONE.test(b) || (r.to !== path && i === 1) ? null : this.projects.blob(b)));
    if (both.some((b) => b && (b.length > MAX_COMPARED || b.subarray(0, 8000).includes(0)))) return { before: null, after: null, binary: true };
    const [before, after] = both.map((b) => b?.toString("utf8").replace(/\r\n/g, "\n") ?? null);
    return { before, after, binary: false };
  }

  private project(name: string) {
    const p = this.projects.list().find((x) => x.name === name);
    if (!p) throw new HistoryError(`no project "${name}"`);
    return p;
  }
}

export function registerHistoryRoutes(app: FastifyInstance, history: ProjectHistory): void {
  const run = <T>(fn: () => T): T => {
    try { return fn(); } catch (err) { throw err instanceof HistoryError ? Object.assign(new Error(err.message), { statusCode: 400 }) : err; }
  };
  app.get<{ Params: { project: string }; Querystring: { skip?: string } }>("/api/projects/:project/history", async (req) => run(() => history.log(req.params.project, Math.max(0, Math.floor(Number(req.query.skip)) || 0))));
  app.get<{ Params: { project: string }; Querystring: { commit?: string; path?: string } }>("/api/projects/:project/history/change", async (req) => run(() => history.change(req.params.project, req.query.commit, req.query.path)));
}
