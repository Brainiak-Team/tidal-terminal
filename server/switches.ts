import { EventEmitter } from "node:events";
import type { Db } from "./state.ts";

/**
 * Project header switches (0.4.0 P2 D9–D14; PRD D29, Step 11). One switch per agent per project, four states. The
 * server database is the only record (D9) and the interface its only writer. Projects are keyed by name: names are
 * unique across top-level projects and updates (P1 D4), and `renameProject` follows a rename.
 *
 * Rows: a top-level project holds a row per agent added to it. In an update (child) an agent inherited from the parent
 * has no row while it follows the parent; "set here" writes a row (never Off). An agent added only to the child also
 * has a row ("added here"). Off in the parent overrides "set here" in its children while it lasts. Removing an agent from a parent removes its rows in every child (D14).
 */

export type SwitchState = "direct" | "approval" | "readonly" | "off";
export const STATES: readonly SwitchState[] = ["direct", "approval", "readonly", "off"];
/** Strictness order: a flip to a higher rank tightens (D6). Removal ranks as Off. */
const RANK: Record<SwitchState, number> = { direct: 0, approval: 1, readonly: 2, off: 3 };
export const DEFAULT_STATE: SwitchState = "approval";

/** "own": top-level row. "from parent": inherited, following. "set here": inherited, own state. "added here": child only. */
export type SwitchSource = "own" | "from parent" | "set here" | "added here";

export interface Switch {
  agent: string;
  state: SwitchState;
  source: SwitchSource;
}

/** What the store needs to know about projects: names and the one-level parent link (P1 D5). */
export interface ProjectRef { name: string; parent?: string }

export class SwitchError extends Error {}

export function isState(v: unknown): v is SwitchState {
  return typeof v === "string" && (STATES as readonly string[]).includes(v);
}

export function tightens(from: SwitchState | null, to: SwitchState | null): boolean {
  return RANK[to ?? "off"] > RANK[from ?? "off"];
}

export class SwitchStore extends EventEmitter {
  private readonly db: Db;
  private readonly projects: () => ProjectRef[];
  private readonly now: () => number;

  constructor(db: Db, projects: () => ProjectRef[], now: () => number = Date.now) {
    super();
    this.db = db;
    this.projects = projects;
    this.now = now;
  }

  /** The header row of one project, in the order agents were added (inherited first in an update). */
  list(project: string): Switch[] {
    const p = this.project(project);
    const own = this.rows(project);
    if (!p.parent) return own.map((r) => ({ agent: r.agent, state: r.state, source: "own" }));
    const parentRows = this.rows(p.parent);
    const inherited = new Set(parentRows.map((r) => r.agent));
    const out: Switch[] = parentRows.map((r) => {
      const here = own.find((o) => o.agent === r.agent);
      // Off in the parent holds in every child; a state set here is kept and returns when the parent is back on.
      return here && r.state !== "off" ? { agent: r.agent, state: here.state, source: "set here" } : { agent: r.agent, state: r.state, source: "from parent" };
    });
    for (const r of own) if (!inherited.has(r.agent)) out.push({ agent: r.agent, state: r.state, source: "added here" });
    return out;
  }

  /** The agent's state in a project, or null when it is not in the header. */
  state(project: string, agent: string): SwitchState | null {
    return this.list(project).find((s) => s.agent === agent)?.state ?? null;
  }

  /** Every project the agent is in, with its effective state (Off included), keyed by project name. */
  forAgent(agent: string): Map<string, SwitchState> {
    const out = new Map<string, SwitchState>();
    for (const p of this.projects()) {
      const s = this.state(p.name, agent);
      if (s) out.set(p.name, s);
    }
    return out;
  }

  /** "+" (D12, PRD D29): adds the agent at Approval. Re-adding after removal also starts at Approval (D14). */
  add(project: string, agent: string): void {
    const p = this.project(project);
    if (this.list(project).some((s) => s.agent === agent)) throw new SwitchError(`${agent} is already in ${project}`);
    this.flip(agent, [project, ...this.children(p)], () => this.write(project, agent, DEFAULT_STATE));
  }

  /** Sets a state (D10: never Off for an inherited agent in an update; that agent then shows "set here"). */
  set(project: string, agent: string, state: SwitchState): void {
    if (!isState(state)) throw new SwitchError(`unknown state "${String(state)}"`);
    const p = this.project(project);
    const current = this.list(project).find((s) => s.agent === agent);
    if (!current) throw new SwitchError(`${agent} is not in ${project}`);
    if (p.parent && (current.source === "from parent" || current.source === "set here") && state === "off") {
      throw new SwitchError(`an agent inherited from ${p.parent} cannot be Off in an update; change it in ${p.parent}`);
    }
    this.flip(agent, [project, ...this.children(p)], () => this.write(project, agent, state));
  }

  /** "Revert to parent permission" (D10): an inherited agent set here follows the parent again. */
  revert(project: string, agent: string): void {
    const p = this.project(project);
    const current = this.list(project).find((s) => s.agent === agent);
    if (!p.parent || current?.source !== "set here") throw new SwitchError(`${agent} is not set here in ${project}`);
    this.flip(agent, [project], () => this.delete(project, agent));
  }

  /** Removal (D14): Off plus leaving the header; from a parent, also from every child, including "set here". */
  remove(project: string, agent: string): void {
    const p = this.project(project);
    const current = this.list(project).find((s) => s.agent === agent);
    if (!current) throw new SwitchError(`${agent} is not in ${project}`);
    if (current.source === "from parent" || current.source === "set here") {
      throw new SwitchError(`${agent} comes from ${p.parent} and cannot be removed here (PRD Step 11)`);
    }
    const children = this.children(p);
    this.flip(agent, [project, ...children], () => {
      this.delete(project, agent);
      for (const c of children) this.delete(c, agent);
    });
  }

  /** Projects whose tightening flip (D6) sync has not handled yet, for one agent. */
  tightened(agent: string): string[] {
    return (this.db.prepare("SELECT project FROM switch_marks WHERE agent = ? ORDER BY project").all(agent) as Array<{ project: string }>).map((r) => r.project);
  }

  /** Sync handled the edits made before a tightening flip. */
  clearTightened(agent: string, project: string): void {
    this.db.prepare("DELETE FROM switch_marks WHERE agent = ? AND project = ?").run(agent, project);
  }

  /** A project was renamed (P1 D4): its rows, its updates' parent link and pending marks follow. */
  renameProject(from: string, to: string): void {
    this.db.transaction(() => {
      this.db.prepare("UPDATE switches SET project = ? WHERE project = ?").run(to, from);
      this.db.prepare("UPDATE switch_marks SET project = ? WHERE project = ?").run(to, from);
    })();
    this.emit("change", { project: to, agents: [] });
  }

  /**
   * Runs a write and records tightening per affected project (the project and, for a parent, its children, whose
   * effective state may follow). Emits "change" with the agent and the projects whose state moved.
   */
  private flip(agent: string, projects: string[], write: () => void): void {
    const before = new Map(projects.map((n) => [n, this.state(n, agent)]));
    const moved: string[] = [];
    this.db.transaction(() => {
      write();
      for (const n of projects) {
        const after = this.state(n, agent);
        const was = before.get(n) ?? null;
        if (after === was) continue;
        moved.push(n);
        // Not in the header before = nothing in the mirror to protect; only flips away from a held state tighten.
        if (was && tightens(was, after)) {
          this.db.prepare("INSERT INTO switch_marks (agent, project, at) VALUES (?, ?, ?) ON CONFLICT(agent, project) DO NOTHING").run(agent, n, this.now());
        }
      }
    })();
    if (moved.length) this.emit("change", { agent, projects: moved });
  }

  private write(project: string, agent: string, state: SwitchState): void {
    this.db.prepare("INSERT INTO switches (project, agent, state, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(project, agent) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at")
      .run(project, agent, state, this.now());
  }

  private delete(project: string, agent: string): void {
    this.db.prepare("DELETE FROM switches WHERE project = ? AND agent = ?").run(project, agent);
  }

  private rows(project: string): Array<{ agent: string; state: SwitchState }> {
    return this.db.prepare("SELECT agent, state FROM switches WHERE project = ? ORDER BY rowid").all(project) as Array<{ agent: string; state: SwitchState }>;
  }

  private project(name: string): ProjectRef {
    const p = this.projects().find((x) => x.name === name);
    if (!p) throw new SwitchError(`no project named "${name}"`);
    return p;
  }

  private children(p: ProjectRef): string[] {
    return p.parent ? [] : this.projects().filter((x) => x.parent === p.name).map((x) => x.name);
  }
}
