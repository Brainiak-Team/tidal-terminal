import type { FastifyInstance } from "fastify";
import type { ProjectStore } from "./projects.ts";
import type { MountSetup, MountState } from "./setup.ts";
import type { StatusSource } from "./standing.ts";
import { isState, SwitchError, type Switch, type SwitchStore } from "./switches.ts";

/** What the header routes need (0.4.0 P2 B6). `setup` is absent when mirrors are off: "+" then only records the switch. */
export interface SwitchDeps {
  store: ProjectStore;
  switches: SwitchStore;
  setup?: MountSetup;
  /** Chats an agent owns in a project, for the Off/remove confirmation (D11). P3 supplies chats; until then none. */
  ownedChats?: (project: string, agent: string) => string[];
}

export interface HeaderSwitch extends Switch { mount: MountState; working: boolean }
export interface HeaderProject { name: string; path: string; parent: string | null; switches: HeaderSwitch[] }

/** D11 frozen-chat flag for P3: an agent's chats in a project freeze while it is Off there or out of the header. */
export function chatsFrozen(switches: SwitchStore, project: string, agent: string): boolean {
  const s = switches.state(project, agent);
  return s === null || s === "off";
}

export function registerSwitchRoutes(app: FastifyInstance, deps: SwitchDeps, status: StatusSource, agents: () => string[], changed: () => void): void {
  const { store, switches, setup } = deps;
  const owned = deps.ownedChats ?? (() => []);
  switches.on("change", changed);
  setup?.on("change", changed);

  const view = (): HeaderProject[] => store.list().map((p) => ({
    name: p.name,
    path: p.path,
    parent: p.parent ?? null,
    switches: switches.list(p.name).map((s) => ({ ...s, mount: setup?.state(s.agent) ?? "ready", working: status.working(s.agent) })),
  }));
  const fail = (err: unknown) => {
    if (err instanceof SwitchError) return Object.assign(new Error(err.message), { statusCode: 400 });
    return err;
  };
  const run = async <T>(fn: () => T | Promise<T>) => {
    try { await fn(); return { projects: view() }; } catch (err) { throw fail(err); }
  };

  app.get("/api/projects", async () => ({ projects: view(), agents: agents() }));

  /** What a confirmation must name before Off or remove (D11, D14): owned chats and, for removal, child projects left. */
  app.get<{ Params: { project: string; agent: string } }>("/api/projects/:project/switches/:agent/impact", async (req) => {
    const { project, agent } = req.params;
    const children = store.list().filter((c) => c.parent === project && switches.state(c.name, agent) !== null).map((c) => c.name);
    return { chats: [project, ...children].flatMap((p) => owned(p, agent)), children };
  });

  /** "+" (D12, D13). Pressed again on an agent still setting up: 409 with the restart choice. */
  app.post<{ Params: { project: string }; Body: { agent?: unknown } }>("/api/projects/:project/switches", async (req, reply) => {
    const agent = String(req.body?.agent ?? "");
    if (!agents().includes(agent)) return reply.code(400).send({ error: `unknown agent "${agent}"` });
    if (setup?.settingUp(agent) && switches.state(req.params.project, agent) !== null) {
      await setup.ensure(agent); // moves on if NanoClaw approved meanwhile, restarts if idle
      if (!setup.settingUp(agent)) return { projects: view() };
      return reply.code(409).send({ error: `${agent} is setting up`, choice: setup.state(agent) === "restart" ? "restart" : "waiting" });
    }
    return run(async () => {
      if (switches.state(req.params.project, agent) === null) switches.add(req.params.project, agent);
      await setup?.ensure(agent);
    });
  });

  app.put<{ Params: { project: string; agent: string }; Body: { state?: unknown } }>("/api/projects/:project/switches/:agent", async (req, reply) => {
    if (!isState(req.body?.state)) return reply.code(400).send({ error: "state must be direct, approval, readonly or off" });
    const state = req.body.state;
    return run(() => switches.set(req.params.project, req.params.agent, state));
  });

  app.post<{ Params: { project: string; agent: string } }>("/api/projects/:project/switches/:agent/revert", async (req) => run(() => switches.revert(req.params.project, req.params.agent)));

  app.delete<{ Params: { project: string; agent: string } }>("/api/projects/:project/switches/:agent", async (req) => run(() => switches.remove(req.params.project, req.params.agent)));

  /** "Restart now" (D13). */
  app.post<{ Params: { agent: string } }>("/api/agents/:agent/restart-now", async (req, reply) => {
    if (!setup) return reply.code(404).send({ error: "mirrors are off" });
    return run(() => setup.restartNow(req.params.agent).catch((e: Error) => { throw new SwitchError(e.message); }));
  });
}
