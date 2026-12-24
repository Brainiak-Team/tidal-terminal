import { createHash } from "node:crypto";
import { constants, copyFileSync, createReadStream, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { MAINIAK_AUTHOR } from "./mirrors.ts";
import { OBSIDIAN_AUTHOR, parseRecord, RECORD, type Project, type ProjectStore } from "./projects.ts";

/** Project files (0.5.0, PRD D37): what the Files tab lists and opens, Save to project, the `.txt` editor, history and restore (D59). */
export const ATTACHMENTS = "attachments", MAX_LISTED = 2000, MAX_SAVED = 50 * 1024 * 1024, MAX_TEXT = 1_000_000, MAX_VERSIONS = 200, MAX_DELETED = 200;

export type FileKind = "markdown" | "text" | "image" | "video" | "audio" | "pdf" | "other";
export interface ProjectFile { path: string; size: number; at: number; kind: FileKind }
export interface FileList { files: ProjectFile[]; /** More files exist than are listed. */ more: boolean }
/** One commit that changed a file. */
export interface FileVersion { commit: string; at: number; by: string; message: string; /** The commit deleted it. */ gone: boolean; /** The file holds this now. */ current: boolean }
export interface FileHistory { kind: FileKind; versions: FileVersion[]; /** Older ones exist than are listed. */ more: boolean }
/** `at` and `by` are empty for a deletion git has not recorded yet. */
export interface DeletedFile { path: string; kind: FileKind; at: number | null; by: string }
export interface DeletedList { files: DeletedFile[]; /** Older ones exist than are listed. */ more: boolean }
export class FileError extends Error {}
/** The file is not what the editor opened: 409, so the page can ask before saving over it. */
export class FileChanged extends FileError {}

/** The type comes from the name, decided here: a project file is never served as a page or a script. */
const TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime",
  mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", opus: "audio/ogg", wav: "audio/wav", flac: "audio/flac", pdf: "application/pdf",
};
const ext = (path: string) => extname(path).slice(1).toLowerCase();
export function kindOf(path: string): FileKind {
  const e = ext(path);
  if (e === "md") return "markdown";
  if (e === "txt") return "text";
  if (e === "pdf") return "pdf";
  return (TYPES[e]?.split("/")[0] as FileKind | undefined) ?? "other";
}

/** A file name safe to keep: no folders, no control characters, no leading dot or underscore (`_project.md` makes a project). */
export function safeName(name: string): string {
  const clean = name.normalize("NFC").replace(/[\u0000-\u001f\u007f<>:"|?*\\/#^[\]]/g, " ").replace(/\s+/g, " ").trim().replace(/^[._\s]+/, "").replace(/[.\s]+$/, "");
  const e = extname(clean).slice(0, 12);
  return (clean.slice(0, clean.length - extname(clean).length).slice(0, 80).trim() || "file") + e;
}

export class ProjectFiles {
  private readonly projects: ProjectStore;
  onWrite?: () => void;
  constructor(projects: ProjectStore) { this.projects = projects; }

  list(name: string): FileList {
    const p = this.project(name);
    const others = this.nested(p);
    const files: ProjectFile[] = [];
    let more = false;
    const walk = (rel: string) => {
      for (const d of readdirSync(join(this.projects.root, p.path, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (d.name.startsWith(".")) continue;
        const path = rel ? `${rel}/${d.name}` : d.name;
        if (d.isDirectory()) { if (!others.has(path) && d.name !== "node_modules") walk(path); continue; }
        if (!d.isFile()) continue; // links are not followed
        if (files.length >= MAX_LISTED) { more = true; return; }
        const st = lstatSync(join(this.projects.root, p.path, path), { throwIfNoEntry: false });
        if (st) files.push({ path, size: st.size, at: Math.round(st.mtimeMs), kind: kindOf(path) });
      }
    };
    walk("");
    return { files, more };
  }

  /** The full path of one listed file. Every step of it must be a real folder in this project, never a link. */
  resolve(name: string, path: unknown): string {
    const { full, there } = this.locate(name, path);
    if (!there) throw new FileError("no such file");
    return full;
  }

  /** Like `resolve`, for a file that may be deleted by now. What exists of the way to it must still be real folders. */
  private locate(name: string, path: unknown): { full: string; repo: string; path: string; there: boolean } {
    const p = this.project(name);
    return this.find(p, this.nested(p), path);
  }

  private find(p: Project, others: Set<string>, path: unknown): { full: string; repo: string; path: string; there: boolean } {
    const parts = typeof path === "string" ? path.split("/") : [];
    if (!parts.length || parts.some((s) => !s || s.startsWith(".") || s.includes("\\") || s.includes("\0"))) throw new FileError("no such file");
    let full = join(this.projects.root, p.path), there = true;
    parts.forEach((s, i) => {
      full = join(full, s);
      const st = there ? lstatSync(full, { throwIfNoEntry: false }) : undefined;
      if (others.has(parts.slice(0, i + 1).join("/")) || (st && (i === parts.length - 1 ? !st.isFile() : !st.isDirectory()))) throw new FileError("no such file");
      there = !!st;
    });
    return { full, repo: `${p.path}/${parts.join("/")}`, path: parts.join("/"), there };
  }

  /** The commits that changed one file, newest first. A deleted file keeps its history. */
  history(name: string, path: unknown): FileHistory {
    const f = this.locate(name, path);
    const now = f.there ? blobId(readFileSync(f.full)) : null;
    const versions: FileVersion[] = [];
    let current = false;
    if (this.projects.head()) {
      const out = this.projects.git(["--literal-pathspecs", "log", `--max-count=${MAX_VERSIONS + 1}`, "--no-renames", "--raw", "--no-abbrev", "--format=%x01%H%x1f%an%x1f%ct%x1f%s", "--", f.repo]);
      for (const entry of out.split("\x01").slice(1)) {
        const [head, ...raw] = entry.split("\n");
        const [commit, by, at, message] = head.split("\x1f");
        const m = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) ([A-Z])/m.exec(raw.join("\n"));
        if (!m) continue;
        const same: boolean = !current && m[2] !== "D" && m[1] === now;
        current ||= same;
        versions.push({ commit, by, at: Number(at) * 1000, message, gone: m[2] === "D", current: same });
      }
    }
    if (!versions.length && !f.there) throw new FileError("no such file");
    return { kind: kindOf(f.path), versions: versions.slice(0, MAX_VERSIONS), more: versions.length > MAX_VERSIONS };
  }

  /** Files git remembers that are gone from the project, last deleted first. A file moved unchanged within the project is not one. */
  deleted(name: string): DeletedList {
    const p = this.project(name), others = this.nested(p);
    const files: DeletedFile[] = [], seen = new Set<string>();
    if (!this.projects.head()) return { files, more: false };
    const add = (repo: string, at: number | null, by: string) => {
      const path = repo.slice(p.path.length + 1);
      if (seen.has(path)) return;
      seen.add(path);
      if (path.split("/").includes("node_modules")) return;
      try { if (!this.find(p, others, path).there) files.push({ path, kind: kindOf(path), at, by }); } catch { /* a hidden file, or an update's */ }
    };
    // A deletion waits a few minutes for its commit.
    for (const f of this.projects.git(["--literal-pathspecs", "ls-files", "-z", "--deleted", "--", p.path]).split("\0")) if (f) add(f, null, "");
    const out = this.projects.git(["--literal-pathspecs", "log", "-z", "-M100%", "--diff-filter=D", "--raw", "--no-abbrev", "--format=%x01%an%x1f%ct%x00", "--", p.path]).split("\0");
    let by = "", at = 0;
    for (let i = 0; i < out.length && files.length <= MAX_DELETED; i++) {
      const t = out[i].trim();
      if (t.startsWith("\x01")) { const [a, c] = t.slice(1).split("\x1f"); by = a; at = Number(c) * 1000; }
      else if (t.startsWith(":")) { const file = out[++i]; if (t.startsWith(":100")) add(file, at, by); } // links are left out
    }
    return { files: files.slice(0, MAX_DELETED), more: files.length > MAX_DELETED };
  }

  /** The file as it was after one commit. Only regular files: a link in an old commit is not followed or shown. */
  version(name: string, path: unknown, commit: unknown): Buffer {
    const f = this.locate(name, path);
    if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit)) throw new FileError("no such version");
    let entry = "";
    try { entry = this.projects.git(["--literal-pathspecs", "ls-tree", "-z", commit, "--", f.repo]); } catch { /* not a commit here */ }
    const m = /^100\d{3} blob ([0-9a-f]+)\t/.exec(entry);
    if (!m) throw new FileError("no such version");
    return this.projects.blob(m[1]);
  }

  /** Puts an old version back as a new commit; nothing in the history is rewritten (D59). */
  restore(name: string, path: unknown, commit: unknown): void {
    const f = this.locate(name, path);
    const old = this.version(name, path, commit);
    if (f.there && readFileSync(f.full).equals(old)) throw new FileError("the file already reads like that version");
    if (f.path === RECORD && !parseRecord(old.toString("utf8"))) throw new FileError("that version has no project record; the project would disappear");
    this.put(f, old, `Restore ${f.repo} to ${String(commit).slice(0, 7)}`);
  }

  /** Saves the plain-text editor. `base` is the text it opened with; if the file reads otherwise by now, nothing is written. */
  write(name: string, path: unknown, text: unknown, base: unknown): void {
    const f = this.locate(name, path);
    if (kindOf(f.path) !== "text") throw new FileError("only .txt files are edited here");
    if (typeof text !== "string" || typeof base !== "string") throw new FileError("what text?");
    if (Buffer.byteLength(text) > MAX_TEXT) throw new FileError("the text is too long to save here");
    if (!f.there) throw new FileError("the file is gone; its History can restore it");
    const bytes = readFileSync(f.full);
    let now: string;
    try { now = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { throw new FileError("the file is not UTF-8 text, so saving would damage it"); }
    const bom = now.startsWith("\uFEFF") ? "\uFEFF" : "";
    const lines = (s: string) => s.replace(/\r\n/g, "\n");
    if (lines(now.slice(bom.length)) !== lines(base)) throw new FileChanged("the file changed while you were editing");
    // The editor works with plain line feeds; a file written with CRLF keeps it.
    const next = bom + (now.includes("\r\n") ? lines(text).replace(/\n/g, "\r\n") : lines(text));
    if (next !== now) this.put(f, Buffer.from(next), `Edit: ${f.repo}`);
  }

  /** Writes and commits as Mainiak. What the file held uncommitted goes into the history first, so nothing is lost. */
  private put(f: { full: string; repo: string; there: boolean }, content: Buffer, message: string): void {
    if (f.there) this.projects.commitPaths([f.repo], `Obsidian edits: ${f.repo}`, OBSIDIAN_AUTHOR);
    const before = f.there ? readFileSync(f.full) : null;
    mkdirSync(dirname(f.full), { recursive: true });
    writeFileSync(f.full, content);
    try { this.projects.commitPaths([f.repo], message, MAINIAK_AUTHOR); } catch {
      if (before) writeFileSync(f.full, before); else rmSync(f.full); // ours, written a moment ago
      throw new FileError("git did not take the file; its type may be on the ignore list");
    }
    this.onWrite?.();
  }

  /** Copies a chat file to `attachments/`; a taken name gets a number. Returns its path in the project. */
  save(name: string, source: string, wanted: string): string {
    const p = this.project(name);
    if (statSync(source).size > MAX_SAVED) throw new FileError(`the file is over ${MAX_SAVED / 1024 / 1024} MB; projects are kept in git`);
    const dir = join(this.projects.root, p.path, ATTACHMENTS);
    const st = lstatSync(dir, { throwIfNoEntry: false });
    if (st && !st.isDirectory()) throw new FileError(`${ATTACHMENTS} is not a folder`);
    if (this.nested(p).has(ATTACHMENTS)) throw new FileError(`${ATTACHMENTS} is a project of its own`);
    mkdirSync(dir, { recursive: true });
    const safe = safeName(wanted), e = extname(safe), stem = safe.slice(0, safe.length - e.length);
    for (let n = 1; n < 1000; n++) {
      const file = n === 1 ? safe : `${stem} ${n}${e}`, to = join(dir, file);
      try { copyFileSync(source, to, constants.COPYFILE_EXCL); } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw err;
      }
      try { this.projects.commitPaths([`${p.path}/${ATTACHMENTS}/${file}`], `Save to project: ${file}`, MAINIAK_AUTHOR); } catch {
        rmSync(to); // ours, copied a moment ago
        throw new FileError(`git did not take "${file}"; its type may be on the ignore list`);
      }
      this.onWrite?.();
      return `${ATTACHMENTS}/${file}`;
    }
    throw new FileError("too many files with that name");
  }

  private project(name: string): Project {
    const p = this.projects.list().find((x) => x.name === name);
    if (!p) throw new FileError(`no project "${name}"`);
    return p;
  }

  /** Updates sit inside their parent's folder but are projects of their own. */
  private nested(p: Project): Set<string> {
    return new Set(this.projects.list().filter((x) => x.path.startsWith(`${p.path}/`)).map((x) => x.path.slice(p.path.length + 1)));
  }
}

/** Git's id for these bytes. */
const blobId = (b: Buffer): string => createHash("sha1").update(`blob ${b.length}\0`).update(b).digest("hex");

/** The type a project file is served as. Everything unknown is plain text, which runs nothing. */
export const typeOf = (path: string): string => TYPES[ext(path)] ?? "text/plain";

interface SendOptions { name: string; inline: boolean; cache: string }
/** Safe headers for a file. The sandbox stays off for PDFs only: the browser's viewer refuses to run in one. */
function fileHeaders(reply: FastifyReply, type: string, opts: SendOptions): void {
  const clean = opts.name.replace(/["\\\u0000-\u001f]/g, "") || "file";
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_");
  reply.header("content-type", type === "text/plain" ? "text/plain; charset=utf-8" : type).header("x-content-type-options", "nosniff").header("cache-control", opts.cache)
    .header("content-disposition", `${opts.inline ? "inline" : "attachment"}; filename="${ascii}"${ascii === clean ? "" : `; filename*=UTF-8''${encodeURIComponent(clean)}`}`);
  if (type !== "application/pdf" || !opts.inline) reply.header("content-security-policy", "sandbox");
}

/** One file from disk, with byte ranges. */
export function sendFile(req: FastifyRequest, reply: FastifyReply, path: string, type: string, opts: SendOptions): FastifyReply {
  const size = statSync(path).size;
  fileHeaders(reply, type, opts);
  reply.header("accept-ranges", "bytes");
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) return reply.code(416).header("content-range", `bytes */${size}`).send();
    reply.code(206).header("content-range", `bytes ${start}-${end}/${size}`).header("content-length", end - start + 1);
    return reply.send(createReadStream(path, { start, end }));
  }
  reply.header("content-length", size);
  return reply.send(createReadStream(path));
}

/** The Files tab and Save to project. `chatFile` brings a chat message's file to disk and gives its path. */
export function registerFileRoutes(app: FastifyInstance, files: ProjectFiles, chatFile: (identity: string, file: string) => Promise<string>, changed: () => void): void {
  const run = <T>(fn: () => T): T => {
    try { return fn(); } catch (err) {
      if (err instanceof FileError) throw Object.assign(new Error(err.message), { statusCode: err instanceof FileChanged ? 409 : 400 });
      throw err;
    }
  };
  type P = { Params: { project: string } };
  app.get<P>("/api/projects/:project/files", async (req) => run(() => files.list(req.params.project)));
  app.get<P>("/api/projects/:project/files/deleted", async (req) => run(() => files.deleted(req.params.project)));
  app.get<P & { Querystring: { path?: string } }>("/api/projects/:project/file", async (req, reply) => {
    const path = run(() => files.resolve(req.params.project, req.query.path));
    return sendFile(req, reply, path, typeOf(path), { name: basename(path), inline: true, cache: "private, no-cache" });
  });
  app.get<P & { Querystring: { path?: string } }>("/api/projects/:project/file/history", async (req) => run(() => files.history(req.params.project, req.query.path)));
  app.get<P & { Querystring: { path?: string; commit?: string } }>("/api/projects/:project/file/version", async (req, reply) => {
    const content = run(() => files.version(req.params.project, req.query.path, req.query.commit)), path = req.query.path!;
    fileHeaders(reply, typeOf(path), { name: basename(path), inline: true, cache: "private, no-cache" });
    return reply.send(content);
  });
  app.post<P & { Body: { path?: unknown; commit?: unknown } }>("/api/projects/:project/file/restore", async (req) => {
    run(() => files.restore(req.params.project, req.body?.path, req.body?.commit));
    changed();
    return { ok: true };
  });
  // The body holds the text twice, before and after.
  app.put<P & { Body: { path?: unknown; text?: unknown; base?: unknown } }>("/api/projects/:project/file", { bodyLimit: 8 * MAX_TEXT }, async (req) => {
    run(() => files.write(req.params.project, req.body?.path, req.body?.text, req.body?.base));
    changed();
    return { ok: true };
  });
  app.post<P & { Body: { identity?: unknown; file?: unknown; name?: unknown } }>("/api/projects/:project/attachments", async (req) => {
    const { identity, file, name } = req.body ?? {};
    if (typeof identity !== "string" || typeof file !== "string" || !file || typeof name !== "string") throw Object.assign(new Error("which file?"), { statusCode: 400 });
    run(() => files.list(req.params.project)); // the project exists, before anything is fetched
    const source = await chatFile(identity, file);
    const path = run(() => files.save(req.params.project, source, name));
    changed();
    return { path };
  });
}
