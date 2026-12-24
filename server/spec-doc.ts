/**
 * Spec dashboard (0.5.0 part 2, PRD D32, D33). `spec.md` stays plain markdown. This finds the known patterns in it: the
 * details table, the `## Roadmap` checklist, the sections and the decision table. The page draws them; the file never changes
 * for the dashboard's sake. Line numbers count from 0 in the whole file.
 */

export const SPEC_FILE = "spec.md";

/** What a project is promoted to, and the document that goes with it (PRD Step 15). */
export const BUILDS = {
  New: ["Prototype", "Tool", "Platform"],
  Existing: ["Patch", "Refinement", "Feature", "Extensive Build"],
} as const;
/** Two separate gradients: a build is new, or changes something that exists. Never shown as one list. */
export type Build = keyof typeof BUILDS;
export type Category = (typeof BUILDS)[Build][number];
const isNew = (c: unknown): boolean => (BUILDS.New as readonly unknown[]).includes(c);
export const isCategory = (c: unknown): c is Category => isNew(c) || (BUILDS.Existing as readonly unknown[]).includes(c);
export const LEAD = "alleniak";
export const specLabel = (c: Category): string => `${isNew(c) ? "PRD" : "Spec"} · ${c}`;

export interface RoadStep { text: string; done: boolean; current: boolean }
export interface SpecSection { number: string; title: string; from: number; to: number; meta: string }
export interface Decision { id: string; text: string; source: string; anchor: string | null; date: string }
export interface SpecDoc {
  version: string | null;
  status: Array<{ label: string; value: string }>;
  /** Null: missing or malformed, drawn as one "no roadmap" segment. */
  roadmap: RoadStep[] | null;
  sections: SpecSection[];
  /** Newest first. */
  decisions: Decision[];
}

const CHECK = /^([\s>]*[-*]\s+\[)([ xX])(\]\s+)(.*?)\s*$/;

/** Splits a table row; `\|` is a character, not a border. */
export function cells(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}

/** Lines inside code fences, which are never headings, tables or boxes. `open` is the fence still open at the end. */
function fences(lines: string[]): { code: boolean[]; open: string | null } {
  let open: string | null = null;
  const code = lines.map((l) => {
    const m = /^[\s>]*(```+|~~~+)(.*)$/.exec(l.trimEnd());
    if (!m) return open !== null;
    if (open === null) open = m[1];
    else if (m[1].startsWith(open) && !m[2]) open = null; // the same character, at least as long, nothing after it
    return true;
  });
  return { code, open };
}
const fenced = (lines: string[]): boolean[] => fences(lines).code;

export function parseSpec(text: string): SpecDoc {
  const lines = text.split(/\r?\n/);
  let start = 0;
  let version: string | null = null;
  if (/^\uFEFF?---\s*$/.test(lines[0])) {
    const end = lines.findIndex((l, i) => i > 0 && /^---\s*$/.test(l));
    if (end > 0) {
      start = end + 1;
      for (const l of lines.slice(1, end)) { const m = /^version:\s*["']?([^"']+?)["']?\s*$/.exec(l); if (m) version = m[1]; }
    }
  }
  const code = fenced(lines);
  const heads: number[] = [];
  for (let i = start; i < lines.length; i++) if (!code[i] && /^##\s+\S/.test(lines[i])) heads.push(i);

  const status: SpecDoc["status"] = [];
  for (let i = start; i < (heads[0] ?? lines.length); i++) {
    const m = /^>?\s*(\|.*)$/.exec(lines[i]);
    if (!m || code[i]) continue;
    const [k, v] = cells(m[1]);
    const label = /^\*\*(.+)\*\*$/.exec(k ?? "")?.[1];
    if (label && v) status.push({ label, value: v });
  }
  version ??= status.find((s) => /^version$/i.test(s.label))?.value ?? null;

  let roadmap: RoadStep[] | null = null;
  const decisions: Decision[] = [];
  const sections = heads.map((from, h): SpecSection => {
    const to = heads[h + 1] ?? lines.length;
    const m = /^##\s+(?:(\d+(?:\.\d+)*)\s*[·.):–-]*\s+)?(.*?)\s*#*\s*$/.exec(lines[from])!;
    const title = m[2];
    const body = lines.slice(from + 1, to).filter((_, i) => !code[from + 1 + i]);
    const boxes = body.map((l) => CHECK.exec(l)).filter((b) => b !== null);
    let count = "";
    if (/^roadmap$/i.test(title) && !roadmap) {
      const steps = body.map((l) => (/^\S/.test(l) ? CHECK.exec(l) : null)).filter((b) => b !== null && !!b[4]).map((b) => ({ text: b![4], done: b![2] !== " ", current: false }));
      const next = steps.find((s) => !s.done);
      if (next) next.current = true;
      if (steps.length) roadmap = steps;
    }
    if (/^(cross-part )?decisions?\b/i.test(title)) {
      const rows = body.filter((l) => /^\s*\|\s*\**D\d+/.test(l)).map((l) => {
        const [id, what = "", source = "", date = ""] = cells(l);
        const link = /\[\[(?:[^\]|#]*)#\^([\w-]+)(?:\|([^\]]+))?\]\]/.exec(source);
        return { id: id.replace(/\*/g, ""), text: what, source: link?.[2] ?? source, anchor: link?.[1] ?? null, date };
      });
      decisions.push(...rows);
      if (rows.length) count = String(rows.length);
    }
    const empty = !lines.slice(from + 1, to).some((l) => l.trim() && !/^\s*(---+|\^[\w-]+)\s*$/.test(l));
    return { number: m[1] ?? "", title, from, to, meta: empty ? "empty" : count || (boxes.length ? `${boxes.filter((b) => b[2] !== " ").length} / ${boxes.length}` : "") };
  });
  decisions.sort((a, b) => Number(b.id.slice(1).match(/^\d+/)) - Number(a.id.slice(1).match(/^\d+/)));
  return { version, status, roadmap, sections, decisions };
}

/** Sets one box. `text` must still match, so a spec that moved under his finger is never mis-ticked. Null: it moved. */
export function tickSpec(text: string, line: number, item: string, done: boolean): string | null {
  const lines = text.split("\n");
  const m = lines[line] === undefined || fenced(lines)[line] ? null : CHECK.exec(lines[line]);
  if (!m || m[4] !== item) return null;
  const cr = lines[line].endsWith("\r") ? "\r" : "";
  lines[line] = `${m[1]}${done ? "x" : " "}${m[3]}${m[4]}${cr}`;
  return lines.join("\n");
}

export interface Carried { title: string; kind: string; body: string }

/** "Carried from panel" (D73): the ticked slots as plain markdown, for the lead to fold in during intake. */
export function carriedSection(slots: Carried[]): string {
  if (!slots.length) return "";
  const parts = slots.map((s) => {
    const lines = s.body.split(/\r?\n/);
    const { code, open } = fences(lines);
    const body = lines.map((l, i) => (code[i] ? l : l.replace(/^#{1,6}\s+/, "#### "))).join("\n").trim();
    return `### ${s.title}\n\n${body || "*(empty)*"}${open ? `\n${open}` : ""}`; // a fence left open would swallow what follows
  });
  return `## Carried from panel\n\n${parts.join("\n\n")}\n`;
}

const SIMPLE_PRD = ["Overview & Objectives", "### Objectives", "Problem Statement", "Technical Scope", "### In Scope", "### Out of Scope", "Designs", "Open Questions & Risks", "Success Metrics"];
/** The headings of the approved templates, in their order. A platform also gets the roadmap its strip is drawn from. */
const SECTIONS: Record<Category, string[]> = {
  Prototype: SIMPLE_PRD,
  Tool: SIMPLE_PRD,
  Platform: ["Overview & Objectives", "### Objectives", "Problem Statement", "Technical Scope", "### In Scope", "### Out of Scope", "Technical Details", "Project Phases", "Roadmap", "Detailed Steps", "Designs", "Open Questions & Risks", "Success Metrics"],
  Patch: ["What's broken", "The fix", "What it touches", "Questions", "Tests", "Seal", "Mainiak's notes"],
  Refinement: ["Summary", "Scope", "Current state", "Map", "Questions", "Decisions", "What changes", "Design", "Technical", "Tests", "Seal", "Mainiak's notes"],
  Feature: ["Summary", "Scope", "Current state", "Map", "Questions", "Decisions", "How it behaves", "Design", "Technical", "Tests", "Seal", "Mainiak's notes"],
  "Extensive Build": ["Summary", "Scope", "Current state", "Map", "Parts", "Cross-part questions", "Cross-part decisions", "Release readiness", "Seal", "Mainiak's notes"],
};

/** A new spec or PRD: details table, the category's empty sections, and what the panel carried. */
export function newSpec(name: string, category: Category, date: string, carried: string): string {
  const row = (k: string, v: string) => `> | **${k}** | ${v} |`;
  return [
    "---", `type: ${isNew(category) ? "prd" : "spec"}`, `title: ${JSON.stringify(name)}`, `category: ${category}`, "version: 0.1.0", "status: draft", `created: ${date}`, "---", "",
    `# ${name}`, "",
    "> [!abstract] Details", "> | | |", "> |---|---|", row("Category", category), row("Status", "Draft"), row("Phase", "**Intake** → Survey → Mapping → Interrogation → Design → Seal"), row("Questions", "0 open · 0 answered"), row("Branch", "none"), row("Lead", LEAD), "",
    ...(carried ? [carried] : []),
    ...SECTIONS[category].flatMap((s, i) => [s.startsWith("#") ? s : isNew(category) ? `## ${s}` : `## ${i + 1} · ${s}`, ""]),
  ].join("\n");
}
