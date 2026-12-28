import { createHmac, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath, type FileHandle } from "node:fs/promises";
import { extname, join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { installGate } from "./gate.ts";
import { PREVIEW_DIR } from "./mirrors.ts";
import type { ProjectStore } from "./projects.ts";
import type { Db } from "./state.ts";
import type { SwitchStore } from "./switches.ts";

/**
 * 1.0.0 item 24: page previews. An agent copies a finished page into its previews folder, and Tidal serves it from an
 * address of its own, so the page's code cannot reach the chats (the gate refuses other pages' requests to Tidal).
 * The folder is outside every project: nothing in it is committed or waits for approval.
 *
 * All pages share that address, so a page's own address also starts with a key that only Tidal can work out. A page's
 * code can ask for any address it knows, but it cannot know another page's. The key stays the same across builds and
 * restarts. What pages save in the browser is still shared between them.
 */
export interface PageView { agent: string; page: string; url: string; builtAt: number }
export interface PreviewList { on: boolean; pages: PageView[] }

const INDEX = "index.html";
/** Where the pages are in an agent's folder. The agent can write here too, so these steps are checked for links as well. */
const AT = PREVIEW_DIR.split("/");
/** Enough for any finished page; past it, the newest time seen so far is used. */
const MAX_ENTRIES = 5000;
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  json: "application/json", map: "application/json", webmanifest: "application/manifest+json", wasm: "application/wasm", xml: "application/xml", txt: "text/plain; charset=utf-8", md: "text/plain; charset=utf-8", csv: "text/csv; charset=utf-8",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", ico: "image/x-icon",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", wav: "audio/wav", pdf: "application/pdf",
};

export class Previews {
  /** Set while the previews' own server listens; without it there is nothing to show. */
  up = false;
  private o: { address: string; secret: string; dir: (agent: string) => string; agents: () => string[]; store: ProjectStore; switches: SwitchStore };
  /** `dir`: the agent's own folder, which holds its project copies. `secret`: what the pages' keys are made from. */
  constructor(o: { address: string; secret: string; dir: (agent: string) => string; agents: () => string[]; store: ProjectStore; switches: SwitchStore }) { this.o = o; }

  /** A project's pages, newest first: each folder with an `index.html` in `<project folder>/`, for every agent on the project. */
  async list(name: string): Promise<PreviewList> {
    if (!this.up) return { on: false, pages: [] };
    const all = this.o.store.list(), project = all.find((p) => p.name === name), pages: PageView[] = [];
    if (!project) return { on: true, pages };
    const nested = new Set(all.map((p) => p.path)); // an update's folder sits inside its parent's; it is not a page
    const on = new Set(this.o.switches.list(name).filter((s) => s.state !== "off").map((s) => s.agent));
    for (const agent of this.o.agents().filter((a) => on.has(a))) {
      const root = this.o.dir(agent), dir = await plain(root, [...AT, ...project.path.split("/")]);
      if (!dir) continue;
      for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (!e.isDirectory() || e.name.startsWith(".") || nested.has(`${project.path}/${e.name}`)) continue;
        if (!(await lstat(join(dir, e.name, INDEX)).catch(() => null))?.isFile()) continue;
        const at = [agent, ...project.path.split("/"), e.name], path = [this.key(at), ...at.map(encodeURIComponent)].join("/");
        pages.push({ agent, page: e.name, url: `${this.o.address}/${path}/`, builtAt: await arrived(join(dir, e.name)) });
      }
    }
    return { on: true, pages: pages.sort((a, b) => b.builtAt - a.builtAt) };
  }

  /** The key of the page in this folder: agent, project folder, page name. */
  private key(page: string[]): string { return createHmac("sha256", this.o.secret).update(JSON.stringify(page)).digest("base64url"); }

  /** Whether `key` belongs to a page that holds this path. */
  opens(key: string, path: string[]): boolean {
    const given = Buffer.from(key);
    return path.some((_, i) => { const own = Buffer.from(this.key(path.slice(0, i + 1))); return own.length === given.length && timingSafeEqual(own, given); });
  }

  /** Opens one file for serving, "folder" for a folder, or null. The caller closes the handle. */
  async file(agent: string, parts: string[]): Promise<{ handle: FileHandle; size: number; type: string } | "folder" | null> {
    if (!this.o.agents().includes(agent) || !parts.length || parts.some((p) => !p || p.startsWith(".") || /[\\/\0]/.test(p))) return null;
    const root = this.o.dir(agent), path = await plain(root, [...AT, ...parts]);
    if (!path) return null;
    // The agent can change its folder at any moment, so the checks are made again on the file that is open.
    // O_NONBLOCK: opening a pipe would otherwise wait for ever.
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
    if (!handle) return null;
    try {
      const st = await handle.stat(), now = await lstat(path);
      const same = st.ino === now.ino && st.dev === now.dev && (await realpath(path)) === join(await realpath(root), ...AT, ...parts);
      if (same && st.isFile()) return { handle, size: st.size, type: TYPES[extname(path).slice(1).toLowerCase()] ?? "application/octet-stream" };
      await handle.close();
      return same && st.isDirectory() ? "folder" : null;
    } catch { await handle.close().catch(() => {}); return null; }
  }
}

/** The path under `root`, when nothing on the way is a symbolic link. */
async function plain(root: string, parts: string[]): Promise<string | null> {
  let path = root;
  for (const part of parts) {
    path = join(path, part);
    const st = await lstat(path).catch(() => null);
    if (!st || st.isSymbolicLink()) return null;
  }
  return path;
}

/** When the newest change to a copy arrived. `ctime`, since a copy can carry its files' own (older) `mtime` with it. */
async function arrived(dir: string): Promise<number> {
  let newest = 0, seen = 0;
  const visit = async (path: string): Promise<void> => {
    const st = await lstat(path).catch(() => null);
    if (!st || st.isSymbolicLink() || ++seen > MAX_ENTRIES) return;
    newest = Math.max(newest, st.ctimeMs);
    if (st.isDirectory()) for (const name of await readdir(path).catch(() => [])) await visit(join(path, name));
  };
  await visit(dir);
  return Math.floor(newest);
}

/** The previews' own server: files only, behind the same login, each page behind its key, framed by nothing outside this address. */
export function buildPreviews(previews: Previews, opts: { allowedLogin: string; trustedProxies: string[]; db: Db }): FastifyInstance {
  const app = Fastify({ logger: false });
  installGate(app, opts);
  app.get("/*", async (req, reply) => {
    reply.header("content-security-policy", "frame-ancestors 'self'").header("x-content-type-options", "nosniff").header("referrer-policy", "no-referrer").header("cache-control", "private, no-cache");
    const none = () => reply.code(404).type("text/plain; charset=utf-8").send("No such page.");
    const [raw = "", query] = req.raw.url!.split(/\?(.*)/s);
    let parts: string[];
    try { parts = raw.split("/").slice(1).map(decodeURIComponent); } catch { return none(); }
    const folder = parts.at(-1) === "";
    if (folder) parts[parts.length - 1] = INDEX;
    const [key = "", ...page] = parts, [agent = "", ...path] = page;
    if (!previews.opens(key, page)) return none();
    const file = await previews.file(agent, path);
    // Relative links on the page need the slash.
    if (file === "folder" && !folder) return reply.redirect(`/${parts.map(encodeURIComponent).join("/")}/${query ? `?${query}` : ""}`);
    if (!file || file === "folder") return none();
    const { handle, size, type } = file;
    reply.type(type).header("accept-ranges", "bytes");
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
    let start = 0, end = size - 1;
    if (range && (range[1] || range[2])) {
      start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      if (range[1] && range[2]) end = Math.min(Number(range[2]), end);
      if (start > end) { await handle.close(); return reply.code(416).header("content-range", `bytes */${size}`).send(); }
      reply.code(206).header("content-range", `bytes ${start}-${end}/${size}`);
    }
    reply.header("content-length", Math.max(0, end - start + 1));
    if (!size) { await handle.close(); return reply.send(""); }
    return reply.send(handle.createReadStream({ start, end }));
  });
  return app;
}
