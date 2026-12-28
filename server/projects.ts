import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { STANDING_DIR } from "./panel-path.ts";

/**
 * Project store (0.4.0 P1). `Tidal Projects/` is its own git repo (PRD D38, D39); each project is a folder named by its
 * display name (P1 D4) holding `_project.md`, whose frontmatter is the record (P1 D1). Updates nest one level inside
 * their parent's folder (P1 D5). The server is the only git user; its own commits carry the author given here.
 */
export const RECORD = "_project.md";
export const SERVER_AUTHOR = { name: "Tidal Terminal", email: "tidal@localhost" };
export const OBSIDIAN_AUTHOR = { name: "Obsidian", email: "obsidian@localhost" };

export interface ProjectRecord {
  name: string;
  created: string;
  parent?: string;
  /** Registry pointer (P1 D2): where the project's documents live today, outside the repo. */
  pointer?: string;
}

export interface Project extends ProjectRecord {
  /** Folder path relative to the projects root, e.g. "Tidal Terminal" or "Tidal Terminal/0.4.0 Projects". */
  path: string;
}

export interface Flagged {
  path: string;
  reason: string;
}

export interface Author { name: string; email: string }

/** Names that are safe as a folder: no path characters, no leading dot, not empty, not the record itself. */
export function checkName(name: string): string | null {
  const n = name.trim();
  if (!n) return "a name is required";
  if (n.length > 120) return "the name is longer than 120 characters";
  if (/[/\\:*?"<>|\u0000-\u001f]/.test(n)) return "the name contains a path character (/ \\ : * ? \" < > |)";
  if (n.startsWith(".")) return "the name cannot start with a dot";
  if (n === RECORD || n.toLowerCase() === STANDING_DIR) return "the name is reserved";
  return null;
}

/** Reads `key: value` frontmatter; values may be quoted. Unknown keys are kept out of the record. */
export function parseRecord(text: string): ProjectRecord | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return null;
  const fields: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    let v = kv[2].trim();
    if (/^".*"$/.test(v)) { try { v = JSON.parse(v) as string; } catch { v = v.slice(1, -1); } }
    else if (/^'.*'$/.test(v)) v = v.slice(1, -1).replace(/''/g, "'");
    fields[kv[1]] = v;
  }
  if (!fields.name) return null;
  const record: ProjectRecord = { name: fields.name, created: fields.created ?? "" };
  if (fields.parent) record.parent = fields.parent;
  if (fields.pointer) record.pointer = fields.pointer;
  return record;
}

export function formatRecord(r: ProjectRecord, body = ""): string {
  const lines = ["---", `name: ${JSON.stringify(r.name)}`, `created: ${r.created}`];
  if (r.parent) lines.push(`parent: ${JSON.stringify(r.parent)}`);
  if (r.pointer) lines.push(`pointer: ${JSON.stringify(r.pointer)}`);
  lines.push("---", "");
  return lines.join("\n") + (body ? `${body.replace(/\s*$/, "")}\n` : "");
}

/** Root `.gitignore` seeded on init (P2 D4): OS and editor junk, temp files, build output. */
export const SEED_GITIGNORE = [
  ".DS_Store", "Thumbs.db", "desktop.ini", "*.swp", "*~", "*.tmp", ".obsidian/workspace*.json",
  "node_modules/", "dist/", "build/", "",
].join("\n");

export class ProjectStore {
  readonly root: string;
  private readonly now: () => Date;

  constructor(root: string, now: () => Date = () => new Date()) {
    this.root = root;
    this.now = now;
  }

  /** Creates the folder, `git init`, and the seeded `.gitignore` if they are missing. Safe to call on every start. */
  init(): void {
    mkdirSync(this.root, { recursive: true });
    if (!existsSync(join(this.root, ".git"))) this.git(["init", "-q"]);
    const ignore = join(this.root, ".gitignore");
    if (!existsSync(ignore)) {
      writeFileSync(ignore, SEED_GITIGNORE);
      this.commit(["--", ".gitignore"], "Seed ignore list", SERVER_AUTHOR);
    }
  }

  /** Every listed project (top level and updates) plus records that break the rules, which are not listed. */
  scan(): { projects: Project[]; flagged: Flagged[] } {
    const projects: Project[] = [];
    const flagged: Flagged[] = [];
    const tops = new Map<string, Project>();
    const children: Array<{ path: string; record: ProjectRecord; folderParent: string }> = [];
    for (const dir of this.folders("")) {
      if (dir === STANDING_DIR) continue;
      const record = this.readRecord(dir);
      if (!record) continue;
      if (record.parent) { flagged.push({ path: dir, reason: `a top-level folder names parent "${record.parent}"; updates sit inside their parent's folder` }); continue; }
      const p = { ...record, path: dir };
      tops.set(p.name, p);
      projects.push(p);
      for (const sub of this.folders(dir)) {
        const childRecord = this.readRecord(join(dir, sub));
        if (childRecord) children.push({ path: join(dir, sub), record: childRecord, folderParent: p.name });
        for (const deeper of this.folders(join(dir, sub))) {
          if (this.readRecord(join(dir, sub, deeper))) flagged.push({ path: join(dir, sub, deeper), reason: "updates nest one level only (P1 D5)" });
        }
      }
    }
    for (const c of children) {
      if (!c.record.parent) { flagged.push({ path: c.path, reason: "a project inside another project's folder needs parent:" }); continue; }
      if (!tops.has(c.record.parent)) { flagged.push({ path: c.path, reason: `parent "${c.record.parent}" is not a top-level project (P1 D5)` }); continue; }
      if (c.record.parent !== c.folderParent) { flagged.push({ path: c.path, reason: `parent "${c.record.parent}" does not match the folder it sits in ("${c.folderParent}")` }); continue; }
      projects.push({ ...c.record, path: c.path });
    }
    return { projects, flagged };
  }

  list(): Project[] { return this.scan().projects; }

  get(path: string): Project | undefined { return this.list().find((p) => p.path === path); }

  /** New project, or an update when `parent` names a top-level project. One commit. */
  create(name: string, opts: { parent?: string; body?: string; pointer?: string } = {}, author: Author = SERVER_AUTHOR): Project {
    const bad = checkName(name);
    if (bad) throw new ProjectError(bad);
    const clean = name.trim();
    const projects = this.list();
    let path = clean;
    if (opts.parent) {
      const parent = projects.find((p) => p.name === opts.parent && !p.parent);
      if (!parent) throw new ProjectError(`"${opts.parent}" is not a top-level project; updates nest one level only`);
      path = join(parent.path, clean);
    }
    if (projects.some((p) => p.name === clean)) throw new ProjectError(`a project named "${clean}" already exists`);
    if (existsSync(join(this.root, path))) throw new ProjectError(`a folder named "${clean}" already exists there`);
    const record: ProjectRecord = { name: clean, created: this.now().toISOString().slice(0, 10) };
    if (opts.parent) record.parent = opts.parent;
    if (opts.pointer) record.pointer = opts.pointer;
    mkdirSync(join(this.root, path), { recursive: true });
    writeFileSync(join(this.root, path, RECORD), formatRecord(record, opts.body));
    this.commit(["--", join(path, RECORD)], opts.parent ? `New update: ${clean} (${opts.parent})` : `New project: ${clean}`, author);
    return { ...record, path };
  }

  /** Renames the folder with `git mv` and the record's `name` in one commit (P1 D4). Updates' `parent:` follow a parent rename. */
  rename(path: string, to: string, author: Author = SERVER_AUTHOR): Project {
    const bad = checkName(to);
    if (bad) throw new ProjectError(bad);
    const clean = to.trim();
    const projects = this.list();
    const p = projects.find((x) => x.path === path);
    if (!p) throw new ProjectError(`no project at "${path}"`);
    if (clean === p.name) return p;
    if (projects.some((x) => x.name === clean)) throw new ProjectError(`a project named "${clean}" already exists`);
    const parentDir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    const newPath = parentDir ? join(parentDir, clean) : clean;
    if (existsSync(join(this.root, newPath))) throw new ProjectError(`a folder named "${clean}" already exists there`);
    this.git(["mv", path, newPath]);
    this.rewriteRecord(newPath, (r) => ({ ...r, name: clean }));
    const touched = [join(newPath, RECORD)];
    if (!p.parent) {
      for (const child of projects.filter((x) => x.parent === p.name)) {
        const childPath = join(newPath, child.path.slice(path.length + 1));
        this.rewriteRecord(childPath, (r) => ({ ...r, parent: clean }));
        touched.push(join(childPath, RECORD));
      }
    }
    this.git(["add", "--", ...touched]);
    this.commitStaged(`Rename: ${p.name} → ${clean}`, author);
    return { ...p, name: clean, path: newPath };
  }

  /** Deletes a project folder (and any updates inside it) in one commit (0.4.0 P3 D4). */
  remove(path: string, message: string, author: Author = SERVER_AUTHOR): void {
    if (!this.get(path)) throw new ProjectError(`no project at "${path}"`);
    if (this.git(["ls-files", "--", path]).trim()) this.git(["rm", "-r", "-q", "--", path]);
    rmSync(join(this.root, path), { recursive: true, force: true });
    if (!this.commitStaged(message, author)) throw new ProjectError(`nothing to delete at "${path}"`);
  }

  /** Commits everything outstanding (tracked changes and new files the ignore list allows). Returns whether a commit was made. */
  commitAll(message: string, author: Author): boolean {
    this.git(["add", "-A"]);
    return this.commitStaged(message, author);
  }

  /** Paths with uncommitted changes, from `git status`. */
  dirty(): string[] {
    const out = this.git(["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    return out.split("\0").filter(Boolean).map((l) => l.slice(3));
  }

  /** Commits only these paths (changes and deletions). Returns whether a commit was made. */
  commitPaths(paths: string[], message: string, author: Author): boolean {
    this.git(["--literal-pathspecs", "add", "-A", "--", ...paths]); // a name like "[draft].md" is a file, not a pattern
    return this.commitStaged(message, author);
  }

  /** Every file in HEAD with its blob id (empty before the first commit). */
  headBlobs(): Map<string, string> {
    const out = new Map<string, string>();
    if (!this.head()) return out;
    for (const entry of this.git(["ls-tree", "-r", "-z", "HEAD"]).split("\0")) {
      const m = /^\d+ blob ([0-9a-f]+)\t(.*)$/s.exec(entry);
      if (m) out.set(m[2], m[1]);
    }
    return out;
  }

  /** A blob's bytes. */
  blob(id: string): Buffer {
    return execFileSync("git", ["-C", this.root, "cat-file", "blob", id], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 });
  }

  /** Runs git with input on stdin. */
  gitInput(args: string[], input: string | Buffer): string {
    return execFileSync("git", ["-C", this.root, "-c", "core.quotepath=off", ...args], { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  }

  head(): string | null {
    try { return this.git(["rev-parse", "HEAD"]).trim(); } catch { return null; }
  }

  git(args: string[]): string {
    return execFileSync("git", ["-C", this.root, "-c", "core.quotepath=off", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 });
  }

  private commit(pathspec: string[], message: string, author: Author): void {
    this.git(["add", ...pathspec]);
    this.commitStaged(message, author);
  }

  private commitStaged(message: string, author: Author): boolean {
    const staged = this.git(["diff", "--cached", "--name-only"]).trim();
    if (!staged) return false;
    const id = `${author.name} <${author.email}>`;
    this.git(["-c", `user.name=${author.name}`, "-c", `user.email=${author.email}`, "commit", "-q", "--no-verify", "--author", id, "-m", message]);
    return true;
  }

  private rewriteRecord(path: string, change: (r: ProjectRecord) => ProjectRecord): void {
    const file = join(this.root, path, RECORD);
    const text = readFileSync(file, "utf8");
    const record = parseRecord(text);
    if (!record) throw new ProjectError(`unreadable record at "${path}"`);
    const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
    writeFileSync(file, formatRecord(change(record), body));
  }

  private readRecord(path: string): ProjectRecord | null {
    const file = join(this.root, path, RECORD);
    if (!existsSync(file)) return null;
    return parseRecord(readFileSync(file, "utf8"));
  }

  private folders(path: string): string[] {
    const dir = join(this.root, path);
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((n) => !n.startsWith(".") && statSync(join(dir, n)).isDirectory()).sort();
  }
}

export class ProjectError extends Error {}
