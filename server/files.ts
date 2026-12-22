import { constants, copyFileSync, createReadStream, lstatSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { MAINIAK_AUTHOR } from "./mirrors.ts";
import type { Project, ProjectStore } from "./projects.ts";

/** Project files (0.5.0 part 3, PRD D37): what the Files tab lists and opens, and Save to project. */
export const ATTACHMENTS = "attachments", MAX_LISTED = 2000, MAX_SAVED = 50 * 1024 * 1024;

export type FileKind = "markdown" | "text" | "image" | "video" | "audio" | "pdf" | "other";
export interface ProjectFile { path: string; size: number; at: number; kind: FileKind }
export interface FileList { files: ProjectFile[]; /** More files exist than are listed. */ more: boolean }
export class FileError extends Error {}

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
    const p = this.project(name);
    const parts = typeof path === "string" ? path.split("/") : [];
    if (!parts.length || parts.some((s) => !s || s.startsWith(".") || s.includes("\\") || s.includes("\0"))) throw new FileError("no such file");
    const others = this.nested(p);
    let at = join(this.projects.root, p.path);
    parts.forEach((s, i) => {
      at = join(at, s);
      const st = lstatSync(at, { throwIfNoEntry: false });
      if (!st || others.has(parts.slice(0, i + 1).join("/")) || (i === parts.length - 1 ? !st.isFile() : !st.isDirectory())) throw new FileError("no such file");
    });
    return at;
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

/** The type a project file is served as. Everything unknown is plain text, which runs nothing. */
export const typeOf = (path: string): string => TYPES[ext(path)] ?? "text/plain";

/** One file with safe headers and byte ranges. The sandbox stays off for PDFs only: the browser's viewer refuses to run in one. */
export function sendFile(req: FastifyRequest, reply: FastifyReply, path: string, type: string, opts: { name: string; inline: boolean; cache: string }): FastifyReply {
  const size = statSync(path).size;
  const clean = opts.name.replace(/["\\\u0000-\u001f]/g, "") || "file";
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_");
  reply.header("content-type", type === "text/plain" ? "text/plain; charset=utf-8" : type).header("x-content-type-options", "nosniff").header("accept-ranges", "bytes").header("cache-control", opts.cache)
    .header("content-disposition", `${opts.inline ? "inline" : "attachment"}; filename="${ascii}"${ascii === clean ? "" : `; filename*=UTF-8''${encodeURIComponent(clean)}`}`);
  if (type !== "application/pdf" || !opts.inline) reply.header("content-security-policy", "sandbox");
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
      if (err instanceof FileError) throw Object.assign(new Error(err.message), { statusCode: 400 });
      throw err;
    }
  };
  type P = { Params: { project: string } };
  app.get<P>("/api/projects/:project/files", async (req) => run(() => files.list(req.params.project)));
  app.get<P & { Querystring: { path?: string } }>("/api/projects/:project/file", async (req, reply) => {
    const path = run(() => files.resolve(req.params.project, req.query.path));
    return sendFile(req, reply, path, typeOf(path), { name: basename(path), inline: true, cache: "private, no-cache" });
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
