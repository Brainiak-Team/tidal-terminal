import { EventEmitter } from "node:events";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MAINIAK_AUTHOR } from "./mirrors.ts";
import { isStanding, PANEL_DIR, slotFile, standingProject, validSlotFile } from "./panel-path.ts";
import { RECORD, type Project, type ProjectStore } from "./projects.ts";
import { BUILDS, carriedSection, isCategory, LEAD, newSpec, parseSpec, SPEC_FILE, specLabel, tickSpec, type Category, type SpecDoc } from "./spec-doc.ts";
import type { Db } from "./state.ts";

/**
 * Panel (0.5.0). Each slot is one markdown file in the project's `panel/` folder: frontmatter `title` and `kind`, then a
 * body in that kind's set design. The server translates the file into data the page draws. What only Mainiak decides
 * (slot count, featured, locked) lives in the database, out of the agents' reach.
 */

export const KINDS = ["list", "checklist", "note", "fields", "links", "meter", "lights", "timeline", "compare", "preview"] as const;
export type SlotKind = (typeof KINDS)[number];
export const DEFAULT_SLOTS = 5, MAX_SLOTS = 50, MAX_FEATURED = 5, NUDGE_AFTER = 10;
const MAX_FILE = 16_000, MAX_ITEMS = 12, MAX_TEXT = 200, MAX_NOTE = 1200, MAX_SPEC = 2_000_000;

export type LightState = "done" | "half" | "blocked" | "none";
export type SlotBody =
  | { kind: "list"; items: string[] }
  | { kind: "checklist"; items: Array<{ text: string; done: boolean }> }
  | { kind: "note"; text: string }
  | { kind: "fields"; rows: Array<{ label: string; value: string }> }
  | { kind: "links"; links: Array<{ text: string; url: string }> }
  | { kind: "meter"; value: number; target: number | null; unit: string; change: string | null }
  | { kind: "lights"; lights: Array<{ name: string; state: LightState }> }
  | { kind: "timeline"; points: Array<{ date: string; label: string }> }
  | { kind: "compare"; criteria: string[]; rows: Array<{ option: string; scores: number[]; best: boolean }> }
  /** 1.0.0: the finished pages it names, or every page of the project when it names none. */
  | { kind: "preview"; pages: string[] };

export type ParsedSlot = { ok: true; title: string; body: SlotBody } | { ok: false; title: string; error: string };

export interface SlotView {
  file: string;
  title: string;
  body: SlotBody | null;
  error: string | null;
  featured: boolean;
  locked: boolean;
  /** Changed by an agent since Mainiak last wrote in one of the project's chats (D75). */
  changed: boolean;
  updatedAt: number;
  updatedBy: string | null;
}

export interface PanelView {
  project: string;
  purpose: string | null;
  limit: number;
  maxSlots: number;
  maxFeatured: number;
  slots: SlotView[];
  /** Slot files past the limit: kept, not drawn. */
  over: string[];
  writing: { agent: string; at: number } | null;
  /** Set once the project is promoted: the spec dashboard replaces the slots. */
  fabrication: { label: string; lead: string; source: string | null; doc: SpecDoc | null } | null;
}

export class PanelError extends Error {}

const LIGHTS: Record<string, LightState> = {
  done: "done", "in progress": "half", blocked: "blocked", "not started": "none",
};

class Bad extends Error {}

/** One slot file to drawable data. Anything outside the set design is refused with a reason an agent can act on. */
export function parseSlot(text: string, file = "slot.md"): ParsedSlot {
  const fallback = file.replace(/\.md$/i, "");
  let title = fallback;
  try {
    if (text.length > MAX_FILE) throw new Bad("the file is too long");
    const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
    if (!m) throw new Bad("it must start with frontmatter holding title and kind");
    const head = new Map<string, string>();
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^(\w+):\s*(.*)$/.exec(line);
      if (kv) head.set(kv[1].toLowerCase(), unquote(kv[2].trim()));
    }
    title = head.get("title") || fallback;
    const bad = checkTitle(title);
    if (bad) { title = title.slice(0, 40); throw new Bad(bad); }
    const kind = (head.get("kind") ?? "").toLowerCase() as SlotKind;
    if (!KINDS.includes(kind)) throw new Bad(`kind must be one of: ${KINDS.join(", ")}`);
    return { ok: true, title, body: parseBody(kind, text.slice(m[0].length).replace(/\r\n?/g, "\n")) };
  } catch (err) {
    if (err instanceof Bad) return { ok: false, title, error: err.message };
    throw err;
  }
}

export function checkTitle(title: string): string | null {
  const t = title.trim();
  if (!t) return "a title is required";
  if (t.split(/\s+/).length > 3) return "the title is longer than three words";
  if (t.length > 40) return "the title is longer than 40 characters";
  if (/[\u0000-\u001f]/.test(t)) return "the title holds a control character";
  return null;
}

function unquote(v: string): string {
  if (/^".*"$/.test(v)) { try { return String(JSON.parse(v)); } catch { return v.slice(1, -1); } }
  return /^'.*'$/.test(v) ? v.slice(1, -1).replace(/''/g, "'") : v;
}

/** The body as `- item` lines; blank lines pass, anything else is refused. */
function items(body: string, max = MAX_ITEMS): string[] {
  const out: string[] = [];
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    const m = /^\s*[-*]\s+(.*\S)\s*$/.exec(line);
    if (!m) throw new Bad(`every line must start with "- " (found "${line.trim().slice(0, 40)}")`);
    if (m[1].length > MAX_TEXT) throw new Bad(`an item is longer than ${MAX_TEXT} characters`);
    out.push(m[1]);
  }
  if (out.length > max) throw new Bad(`it holds ${out.length} items; the most is ${max}`);
  return out;
}

/** `Label: value`. The label ends at the first colon followed by a space. */
function pair(item: string): [string, string] {
  const m = /^(.+?):\s+(.+)$/.exec(item);
  if (!m) throw new Bad(`"${item.slice(0, 40)}" must read "Label: value"`);
  return [m[1].replace(/^\*\*|\*\*$/g, "").trim(), m[2].trim()];
}

function number(v: string, name: string): number {
  const n = Number(v.replace(/,/g, ""));
  if (!v || !Number.isFinite(n)) throw new Bad(`${name} must be a number`);
  return n;
}

export function realDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().startsWith(v);
}

function parseBody(kind: SlotKind, body: string): SlotBody {
  switch (kind) {
    case "list": return { kind, items: items(body) };
    case "checklist": return { kind, items: items(body, 20).map((t) => {
      const m = /^\[([ xX])\]\s+(.+)$/.exec(t);
      if (!m) throw new Bad(`"${t.slice(0, 40)}" must read "- [ ] item" or "- [x] item"`);
      return { text: m[2], done: m[1] !== " " };
    }) };
    case "note": {
      const text = body.trim();
      if (text.length > MAX_NOTE) throw new Bad(`the note is longer than ${MAX_NOTE} characters`);
      return { kind, text };
    }
    case "fields": return { kind, rows: items(body).map((t) => { const [label, value] = pair(t); return { label, value }; }) };
    case "links": return { kind, links: items(body).map((t) => {
      const m = /^\[([^\]]+)\]\((\S+)\)$/.exec(t);
      if (!m || !/^https?:\/\/[^\s<>"']+$/i.test(m[2])) throw new Bad(`"${t.slice(0, 40)}" must read "[text](https://…)"`);
      return { text: m[1], url: m[2] };
    }) };
    case "meter": {
      const f = new Map(items(body, 4).map((t) => { const [k, v] = pair(t); return [k.toLowerCase(), v] as const; }));
      for (const k of f.keys()) if (!["value", "target", "unit", "change"].includes(k)) throw new Bad(`a meter takes value, target, unit and change, not "${k}"`);
      const target = f.has("target") ? number(f.get("target")!, "target") : null;
      if (target !== null && target <= 0) throw new Bad("target must be above zero");
      const unit = f.get("unit") ?? "";
      if (unit.length > 12) throw new Bad("unit is longer than 12 characters");
      return { kind, value: number(f.get("value") ?? "", "value"), target, unit, change: f.get("change") ?? null };
    }
    case "lights": return { kind, lights: items(body).map((t) => {
      const [name, v] = pair(t);
      const state = LIGHTS[v.toLowerCase()];
      if (!state) throw new Bad(`"${name}" must be done, in progress, blocked or not started`);
      return { name, state };
    }) };
    case "timeline": {
      const points = items(body).map((t) => {
        const [date, label] = pair(t);
        if (!realDate(date)) throw new Bad(`"${date}" is not a date (use YYYY-MM-DD)`);
        return { date, label };
      });
      return { kind, points: points.sort((a, b) => a.date.localeCompare(b.date)) };
    }
    case "compare": return compare(body);
    case "preview": return { kind, pages: items(body) };
  }
}

function compare(body: string): SlotBody {
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  const lines = body.split("\n").filter((l) => l.trim());
  if (!lines.length) return { kind: "compare", criteria: [], rows: [] };
  if (lines.length < 3 || !lines.every((l) => l.trim().startsWith("|")) || !cells(lines[1]).every((c) => /^:?-+:?$/.test(c))) throw new Bad("a compare slot is one markdown table, options as rows and criteria as columns");
  const criteria = cells(lines[0]).slice(1);
  if (!criteria.length || criteria.length > 5) throw new Bad("a compare slot takes one to five criteria");
  if (lines.length > 8) throw new Bad("a compare slot takes up to six options");
  const rows = lines.slice(2).map((l) => {
    const [option, ...rest] = cells(l);
    if (!option || rest.length !== criteria.length) throw new Bad(`the row "${option}" needs ${criteria.length} scores`);
    return { option, scores: rest.map((c) => { if (!/^[1-3]$/.test(c)) throw new Bad(`"${option}" has a score that is not 1, 2 or 3`); return Number(c); }), best: false };
  });
  // The strongest row is worked out here, never claimed by the agent. A tie highlights nothing.
  const sum = (r: { scores: number[] }) => r.scores.reduce((a, b) => a + b, 0);
  const top = Math.max(...rows.map(sum));
  const winners = rows.filter((r) => sum(r) === top);
  if (rows.length > 1 && winners.length === 1) winners[0].best = true;
  return { kind: "compare", criteria, rows };
}

interface Setting { slots: number; seen_at: number; quiet: number; category: Category | null }
interface Row { file: string; featured: number; locked: number; updated_at: number; updated_by: string | null; changed_at: number }

/** Events: "change". `onWrite` fires after Mainiak changes a slot file, so the mirrors take it out to idle agents. */
export class PanelStore extends EventEmitter {
  private readonly db: Db;
  private readonly projects: ProjectStore;
  private readonly now: () => number;
  onWrite?: () => void;
  onNote?: (agent: string, text: string) => void;
  /** Agents with a standing chat, each with a panel of its own (PRD D69). */
  standing: () => string[] = () => [];

  constructor(db: Db, projects: ProjectStore, now: () => number = Date.now) {
    super();
    this.db = db;
    this.projects = projects;
    this.now = now;
  }

  view(name: string): PanelView {
    const p = this.project(name);
    const s = this.settings(name);
    if (s.category) return this.fabrication(p, s.category);
    const files = this.files(p);
    const rows = this.reconcile(p, files);
    const drawn = rows.slice(0, s.slots);
    const slots = drawn.map((r): SlotView => {
      const parsed = this.read(p, r.file);
      return {
        file: r.file, title: parsed.title, body: parsed.ok ? parsed.body : null, error: parsed.ok ? null : parsed.error,
        featured: !!r.featured, locked: !!r.locked, changed: r.changed_at > s.seen_at, updatedAt: r.updated_at, updatedBy: r.updated_by,
      };
    });
    const last = this.db.prepare("SELECT updated_by AS agent, changed_at AS at FROM panel_slots WHERE project = ? AND changed_at > 0 ORDER BY changed_at DESC LIMIT 1").get(name) as { agent: string; at: number } | undefined;
    return { project: name, purpose: this.purpose(p), limit: s.slots, maxSlots: MAX_SLOTS, maxFeatured: MAX_FEATURED, slots, over: rows.slice(s.slots).map((r) => r.file), writing: last ?? null, fabrication: null };
  }

  /** A new project starts clean, whatever an earlier one of that name left behind (its folder may have been deleted by hand). */
  forget(name: string): void {
    this.db.prepare("DELETE FROM panel_slots WHERE project = ?").run(name);
    this.db.prepare("DELETE FROM panel_settings WHERE project = ?").run(name);
  }

  /** What a project was promoted to; null while it keeps the standard panel. */
  category(name: string): Category | null { return this.settings(name).category; }

  private fabrication(p: Project, category: Category): PanelView {
    const text = this.spec(p);
    const doc = text === null ? null : parseSpec(text);
    return { project: p.name, purpose: this.purpose(p), limit: 0, maxSlots: 0, maxFeatured: 0, slots: [], over: [], writing: null, fabrication: { label: specLabel(category), lead: LEAD, source: text, doc } };
  }

  /** The spec's text; null when it is missing, a link, or too long to draw. */
  private spec(p: Project): string | null {
    const path = join(this.projects.root, p.path, SPEC_FILE);
    if (!existsSync(path)) return null;
    const st = lstatSync(path);
    return st.isFile() && st.size <= MAX_SPEC ? readFileSync(path, "utf8") : null;
  }

  /**
   * Standard panel to Fabrication panel (PRD Step 15); `demote` undoes it. The ticked slots go into `spec.md`; every slot file then
   * leaves the folder and stays in git. An existing spec keeps its text and gains the carried section at its end.
   */
  promote(name: string, category: unknown, carry: unknown): void {
    const p = this.project(name);
    if (isStanding(name)) throw new PanelError("a standing chat cannot be promoted");
    if (this.category(name)) throw new PanelError(`"${name}" is already promoted`);
    if (!isCategory(category)) throw new PanelError(`the category must be one of: ${BUILDS.New.join(", ")} (new build), or ${BUILDS.Existing.join(", ")} (existing build)`);
    const files = this.files(p);
    if (!Array.isArray(carry) || !carry.every((f) => typeof f === "string" && files.includes(f))) throw new PanelError("the slots changed; look again");
    const path = join(this.projects.root, p.path, SPEC_FILE);
    const old = this.spec(p);
    if (old === null && existsSync(path)) throw new PanelError(`${SPEC_FILE} exists but cannot be read as a document`);
    const carried = carriedSection(this.reconcile(p, files).filter((r) => carry.includes(r.file)).map((r) => {
      const parsed = this.read(p, r.file);
      return { title: parsed.title, kind: parsed.ok ? parsed.body.kind : "", body: this.text(p, r.file).replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "") };
    }));
    const spec = old === null ? newSpec(name, category as Category, new Date(this.now()).toISOString().slice(0, 10), carried) : carried ? `${old.trimEnd()}\n\n${carried}` : old;
    const paths = files.map((f) => `${p.path}/${PANEL_DIR}/${f}`);
    const own = [...paths, ...(old === null ? [] : [`${p.path}/${SPEC_FILE}`])];
    if (own.length) this.projects.commitPaths(own, `Before promotion: ${name}`, MAINIAK_AUTHOR); // whatever was uncommitted is in git first
    writeFileSync(path, spec);
    for (const f of files) unlinkSync(join(this.dir(p), f));
    this.projects.commitPaths([...paths, `${p.path}/${SPEC_FILE}`], `Promote ${name}: ${specLabel(category as Category)}`, MAINIAK_AUTHOR);
    // The slots' rows stay: their order, featured marks and locks return with `demote` (1.0.0 item 19).
    this.db.prepare("INSERT INTO panel_settings (project, category) VALUES (?, ?) ON CONFLICT(project) DO UPDATE SET category = excluded.category").run(name, category);
    this.onWrite?.();
    this.emit("change");
  }

  /**
   * 1.0.0 item 19: undoes a promotion. The slot files come back as they were just before it; one written since under
   * the same name is kept. `spec.md` stays, and promoting again continues from it.
   */
  demote(name: string): void {
    const p = this.project(name);
    if (!this.category(name)) throw new PanelError(`"${name}" is not promoted`);
    const back: string[] = [];
    if (!this.nested(p)) {
      const dir = this.dir(p);
      if (existsSync(dir) && !lstatSync(dir).isDirectory()) throw new PanelError(`${PANEL_DIR} is not a folder`);
      for (const [file, blob] of this.beforePromotion(p)) {
        if (existsSync(join(dir, file))) continue;
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, file), blob);
        back.push(`${p.path}/${PANEL_DIR}/${file}`);
      }
    }
    if (back.length) this.projects.commitPaths(back, `Undo promotion: ${name}`, MAINIAK_AUTHOR);
    this.db.prepare("UPDATE panel_settings SET category = NULL, quiet = 0 WHERE project = ?").run(name);
    this.onWrite?.();
    this.emit("change");
  }

  /** The slot files the last promotion took out, from git. The spec is followed back through renames of the project. */
  private beforePromotion(p: Project): Array<[string, Buffer]> {
    let old = "";
    const log = this.projects.git(["log", "--follow", "-z", "--name-only", "--format=%x01%H%x1f%an%x1f%s", "--", `${p.path}/${SPEC_FILE}`]);
    const hit = log.split("\x01").slice(1).map((e) => {
      const [head, ...paths] = e.split("\0");
      const [commit, by, subject] = head.split("\x1f");
      return { commit, by, subject, path: paths.map((x) => x.trim()).find(Boolean) ?? "" };
    }).find((c) => c.by === MAINIAK_AUTHOR.name && /^Promote .+: /.test(c.subject));
    if (!hit) return [];
    old = hit.path.slice(0, -SPEC_FILE.length) + `${PANEL_DIR}/`;
    const gone = this.projects.git(["diff-tree", "-r", "--no-renames", "--no-commit-id", "--diff-filter=D", "--raw", "--no-abbrev", "-z", hit.commit]).split("\0");
    const out: Array<[string, Buffer]> = [];
    for (let i = 0; i + 1 < gone.length; i += 2) {
      const blob = /^:100\d+ \d+ ([0-9a-f]+) /.exec(gone[i])?.[1], path = gone[i + 1];
      if (blob && path.startsWith(old) && validSlotFile(path.slice(old.length))) out.push([path.slice(old.length), this.projects.blob(blob)]);
    }
    return out;
  }

  /** Ticks a box anywhere in the spec. */
  tickSpec(name: string, line: unknown, text: unknown, done: unknown): void {
    const p = this.project(name);
    const raw = this.category(name) ? this.spec(p) : null;
    const out = raw !== null && typeof line === "number" && typeof text === "string" && typeof done === "boolean" ? tickSpec(raw, line, text, done) : null;
    if (out === null) throw new PanelError("the spec changed; look again");
    writeFileSync(join(this.projects.root, p.path, SPEC_FILE), out);
    this.projects.commitPaths([`${p.path}/${SPEC_FILE}`], `Spec: tick in ${name}`, MAINIAK_AUTHOR);
    this.onWrite?.();
    this.emit("change");
  }

  setLimit(name: string, slots: unknown): void {
    this.project(name);
    if (typeof slots !== "number" || !Number.isInteger(slots) || slots < 1 || slots > MAX_SLOTS) throw new PanelError(`a panel takes 1 to ${MAX_SLOTS} slots`);
    this.db.prepare("INSERT INTO panel_settings (project, slots) VALUES (?, ?) ON CONFLICT(project) DO UPDATE SET slots = excluded.slots").run(name, slots);
    this.emit("change");
  }

  setFlags(name: string, file: string, flags: { featured?: unknown; locked?: unknown }): void {
    const p = this.slot(name, file);
    this.reconcile(p, this.files(p));
    if (typeof flags.featured === "boolean") {
      const others = this.db.prepare("SELECT COUNT(*) AS n FROM panel_slots WHERE project = ? AND featured = 1 AND file != ?").get(name, file) as { n: number };
      if (flags.featured && others.n >= MAX_FEATURED) throw new PanelError(`up to ${MAX_FEATURED} slots can be featured`);
      this.db.prepare("UPDATE panel_slots SET featured = ? WHERE project = ? AND file = ?").run(Number(flags.featured), name, file);
    }
    if (typeof flags.locked === "boolean") this.db.prepare("UPDATE panel_slots SET locked = ? WHERE project = ? AND file = ?").run(Number(flags.locked), name, file);
    this.emit("change");
  }

  retitle(name: string, file: string, title: string): void {
    const p = this.slot(name, file);
    const bad = checkTitle(title);
    if (bad) throw new PanelError(bad);
    const text = this.text(p, file);
    const m = /^(\uFEFF?---\r?\n)([\s\S]*?)(\r?\n---)/.exec(text);
    if (!m) throw new PanelError("this slot's file has no frontmatter to rename");
    const line = `title: ${JSON.stringify(title.trim())}`;
    const head = /^title:.*$/im.test(m[2]) ? m[2].replace(/^title:.*$/im, () => line) : `${line}\n${m[2]}`;
    this.write(p, file, m[1] + head + text.slice(m[1].length + m[2].length), `Panel: rename ${file}`);
  }

  /** Ticks one checklist item. `text` must still match, so a list that moved under his finger is never mis-ticked. */
  tick(name: string, file: string, index: unknown, text: unknown, done: unknown): void {
    const p = this.slot(name, file);
    const raw = this.text(p, file);
    const parsed = parseSlot(raw, file);
    if (!parsed.ok || parsed.body.kind !== "checklist") throw new PanelError("this slot is not a checklist");
    const item = typeof index === "number" ? parsed.body.items[index] : undefined;
    if (!item || item.text !== text || typeof done !== "boolean") throw new PanelError("the checklist changed; look again");
    let n = -1;
    const out = raw.replace(/^(\s*[-*]\s+\[)([ xX])(\]\s+)/gm, (all, a: string, _b: string, c: string) => (++n === index ? `${a}${done ? "x" : " "}${c}` : all));
    this.write(p, file, out, `Panel: tick in ${file}`);
  }

  /** Clear: the file leaves the folder; git keeps it. */
  clear(name: string, file: string): void {
    const p = this.slot(name, file);
    const path = `${p.path}/${PANEL_DIR}/${file}`;
    this.projects.commitPaths([path], `Panel: keep ${file}`, MAINIAK_AUTHOR); // an uncommitted file is kept in git before it goes
    unlinkSync(join(this.dir(p), file));
    this.projects.commitPaths([path], `Panel: clear ${file}`, MAINIAK_AUTHOR);
    this.db.prepare("DELETE FROM panel_slots WHERE project = ? AND file = ?").run(name, file);
    this.onWrite?.();
    this.emit("change");
  }

  isLocked(project: string, file: string): boolean {
    return !this.category(project) && !!this.db.prepare("SELECT 1 FROM panel_slots WHERE project = ? AND file = ? AND locked = 1").get(project, file);
  }

  /** An agent's commit: marks its slots changed, restarts the reminder count, and says plainly what will not draw. */
  agentCommit(agent: string, files: string[]): void {
    let any = false;
    for (const p of this.all()) {
      if (files.some((f) => f.startsWith(`${p.path}/`))) any = true; // the spec, and the Files tab
      const mine = files.map((f) => slotFile(p, f)).filter((f): f is string => f !== null);
      if (!mine.length || this.nested(p)) continue;
      if (this.category(p.name)) {
        this.onNote?.(agent, `${p.name} was promoted: ${SPEC_FILE} is its panel now, and files in ${PANEL_DIR}/ are not drawn.`);
        continue;
      }
      any = true;
      const at = this.now();
      const rows = this.reconcile(p, this.files(p));
      const limit = this.settings(p.name).slots;
      for (const file of mine) {
        const i = rows.findIndex((r) => r.file === file);
        if (i < 0) continue; // cleared
        this.db.prepare("UPDATE panel_slots SET updated_at = ?, updated_by = ?, changed_at = ? WHERE project = ? AND file = ?").run(at, agent, at, p.name, file);
        const parsed = this.read(p, file);
        if (!parsed.ok) this.onNote?.(agent, `Panel slot ${p.path}/${PANEL_DIR}/${file} cannot be drawn: ${parsed.error}.`);
        else if (i >= limit) this.onNote?.(agent, `Panel slot ${p.path}/${PANEL_DIR}/${file} is not shown: the panel has ${limit} slots and they are all in use. Reuse or remove one.`);
      }
      this.db.prepare("INSERT INTO panel_settings (project, quiet) VALUES (?, 0) ON CONFLICT(project) DO UPDATE SET quiet = 0").run(p.name);
    }
    if (any) this.emit("change");
  }

  /** Mainiak wrote in one of the project's chats: changed dots clear (D75); after ten quiet messages the agent is reminded. */
  mainiakWrote(name: string, agent: string, canWrite: boolean): void {
    if (!this.all().some((p) => p.name === name)) return;
    this.db.prepare("INSERT INTO panel_settings (project, seen_at, quiet) VALUES (?, ?, 1) ON CONFLICT(project) DO UPDATE SET seen_at = excluded.seen_at, quiet = quiet + 1").run(name, this.now());
    if (canWrite && !this.category(name) && this.settings(name).quiet >= NUDGE_AFTER) {
      this.db.prepare("UPDATE panel_settings SET quiet = 0 WHERE project = ?").run(name);
      this.onNote?.(agent, `${isStanding(name) ? "Your standing chat's panel" : `The ${name} panel`} has not changed in ${NUDGE_AFTER} messages. If this conversation changed something a slot shows, update that slot; otherwise carry on.`);
    }
    this.emit("change");
  }

  private all(): Project[] { return [...this.projects.list(), ...this.standing().map(standingProject)]; }

  private project(name: string): Project {
    const p = this.all().find((x) => x.name === name);
    if (!p) throw new PanelError(`no project named "${name}"`);
    return p;
  }

  private slot(name: string, file: string): Project {
    const p = this.project(name);
    if (!validSlotFile(file) || !this.files(p).includes(file)) throw new PanelError("that slot is gone");
    return p;
  }

  private settings(name: string): Setting {
    return (this.db.prepare("SELECT slots, seen_at, quiet, category FROM panel_settings WHERE project = ?").get(name) as Setting | undefined) ?? { slots: DEFAULT_SLOTS, seen_at: 0, quiet: 0, category: null };
  }

  private dir(p: Project): string { return join(this.projects.root, p.path, PANEL_DIR); }

  /** An update may itself be named `panel`: the folder is then that project's, and nothing in it is a slot of its parent. */
  private nested(p: Project): boolean { return this.projects.list().some((x) => x.path === `${p.path}/${PANEL_DIR}`); }

  /** Slot files on disk. A linked folder or file is not a slot: nothing outside the project is ever read. */
  private files(p: Project): string[] {
    const dir = this.dir(p);
    if (this.nested(p)) return [];
    if (!existsSync(dir) || !lstatSync(dir).isDirectory()) return [];
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && validSlotFile(e.name)).map((e) => e.name).sort();
  }

  /** Rows follow the folder: new files join at the end, vanished ones leave. Featured ones come first, so the limit never hides one. */
  private reconcile(p: Project, files: string[]): Row[] {
    const get = () => this.db.prepare("SELECT * FROM panel_slots WHERE project = ? ORDER BY featured DESC, rowid").all(p.name) as Row[];
    const rows = get();
    const known = new Set(rows.map((r) => r.file)), present = new Set(files);
    const gone = rows.filter((r) => !present.has(r.file)), fresh = files.filter((f) => !known.has(f));
    if (!gone.length && !fresh.length) return rows;
    this.db.transaction(() => {
      for (const r of gone) this.db.prepare("DELETE FROM panel_slots WHERE project = ? AND file = ?").run(p.name, r.file);
      for (const f of fresh) this.db.prepare("INSERT INTO panel_slots (project, file, updated_at) VALUES (?, ?, ?)").run(p.name, f, Math.round(lstatSync(join(this.dir(p), f)).mtimeMs));
    })();
    return get();
  }

  private text(p: Project, file: string): string { return readFileSync(join(this.dir(p), file), "utf8"); }

  private read(p: Project, file: string): ParsedSlot {
    if (lstatSync(join(this.dir(p), file)).size > MAX_FILE * 4) return { ok: false, title: file.replace(/\.md$/i, ""), error: "the file is too long" };
    return parseSlot(this.text(p, file), file);
  }

  private purpose(p: Project): string | null {
    const record = join(this.projects.root, p.path, RECORD);
    if (!existsSync(record)) return null;
    const body = readFileSync(record, "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---/, "");
    return body.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith("#"))?.slice(0, 160) ?? null;
  }

  private write(p: Project, file: string, text: string, message: string): void {
    const path = join(this.dir(p), file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    this.projects.commitPaths([`${p.path}/${PANEL_DIR}/${file}`], message, MAINIAK_AUTHOR);
    this.db.prepare("UPDATE panel_slots SET updated_at = ?, updated_by = NULL WHERE project = ? AND file = ?").run(this.now(), p.name, file);
    this.onWrite?.();
    this.emit("change");
  }
}
