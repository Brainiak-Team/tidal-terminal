import type { FastifyInstance } from "fastify";
import { PanelError, type PanelStore, type PanelView } from "./panel.ts";

/** 0.5.0: the project panel. Every action answers with the fresh panel. */
export function registerPanelRoutes(app: FastifyInstance, panel: PanelStore, changed: () => void): void {
  panel.on("change", changed);
  const act = (project: string, fn?: () => void): PanelView => {
    try { fn?.(); return panel.view(project); } catch (err) {
      if (err instanceof PanelError) throw Object.assign(new Error(err.message), { statusCode: 400 });
      throw err;
    }
  };
  type P = { Params: { project: string } };
  type S = { Params: { project: string; file: string } };
  const slot = "/api/projects/:project/panel/slots/:file";

  app.get<P>("/api/projects/:project/panel", async (req) => act(req.params.project));
  app.put<P & { Body: { slots?: unknown } }>("/api/projects/:project/panel", async (req) => act(req.params.project, () => panel.setLimit(req.params.project, req.body?.slots)));
  // Part 2: the Fabrication panel.
  app.post<P & { Body: { category?: unknown; slots?: unknown } }>("/api/projects/:project/promote", async (req) => act(req.params.project, () => panel.promote(req.params.project, req.body?.category, req.body?.slots)));
  app.delete<P>("/api/projects/:project/promote", async (req) => act(req.params.project, () => panel.demote(req.params.project)));
  app.post<P & { Body: { line?: unknown; text?: unknown; done?: unknown } }>("/api/projects/:project/spec/tick", async (req) => act(req.params.project, () => panel.tickSpec(req.params.project, req.body?.line, req.body?.text, req.body?.done)));
  app.put<S & { Body: { title?: unknown; featured?: unknown; locked?: unknown } }>(slot, async (req) => act(req.params.project, () => {
    const { title, featured, locked } = req.body ?? {};
    if (typeof title === "string") panel.retitle(req.params.project, req.params.file, title);
    panel.setFlags(req.params.project, req.params.file, { featured, locked });
  }));
  app.post<S & { Body: { index?: unknown; text?: unknown; done?: unknown } }>(`${slot}/tick`, async (req) => act(req.params.project, () => panel.tick(req.params.project, req.params.file, req.body?.index, req.body?.text, req.body?.done)));
  app.delete<S>(slot, async (req) => act(req.params.project, () => panel.clear(req.params.project, req.params.file)));
}
