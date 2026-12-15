import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import { existsSync } from "node:fs";
import type { WebSocket } from "ws";
import type { Config } from "./config.ts";
import { installGate } from "./gate.ts";
import type { Bridge, IdentityStatus, Message } from "./ghostly/bridge.ts";
import type { GhostlyEvent } from "./ghostly/client.ts";
import type { Metrics } from "./metrics.ts";
import type { Db } from "./state.ts";

export const VERSION = "0.1.0";
/** Every interface message is logged under this channel; Slack's numbers come from elsewhere (D55). */
export const CHANNEL = "tidal";

export interface AppDeps {
  config: Config;
  db: Db;
  bridge: Bridge;
  metrics: Metrics;
  /** Built browser shell (D2); served when present. */
  webDir?: string;
  logger?: boolean;
}

/** Server messages on the browser stream. */
export type StreamMessage =
  | { type: "status"; identities: IdentityStatus[] }
  | { type: "chat"; identity: string; chat: string; messages: Message[] };

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, db, bridge, metrics } = deps;
  const app = Fastify({ logger: deps.logger ?? false, bodyLimit: 256 * 1024 });
  installGate(app, { allowedLogin: config.allowedLogin, trustedProxies: config.trustedProxies, db });
  await app.register(fastifyWebsocket);

  const clients = new Set<WebSocket>();
  const broadcast = (message: StreamMessage) => {
    const text = JSON.stringify(message);
    for (const ws of clients) if (ws.readyState === ws.OPEN) ws.send(text);
  };

  // A burst of events for one chat (sent, then delivered) becomes one history fetch.
  const pending = new Map<string, NodeJS.Timeout>();
  const refresh = (identity: string, chat: string) => {
    const key = `${identity}\u0000${chat}`;
    if (pending.has(key)) return;
    pending.set(key, setTimeout(async () => {
      pending.delete(key);
      try {
        broadcast({ type: "chat", identity, chat, messages: await bridge.get(identity).history(chat) });
      } catch (error) {
        app.log.warn({ identity, chat, err: (error as Error).message }, "history refresh failed");
      }
    }, 150));
  };

  const onChat = (identity: string, chat: string) => refresh(identity, chat);
  const onStatus = () => broadcast({ type: "status", identities: bridge.status() });
  const wasDown = new Set<string>();
  const onIdentityStatus = (identity: string, status: IdentityStatus) => {
    if (status.daemon === "restarting" && !wasDown.has(identity)) { wasDown.add(identity); metrics.log({ channel: CHANNEL, identity, kind: "daemon-down", detail: status.lastError }); }
    if (status.daemon === "running" && wasDown.has(identity)) { wasDown.delete(identity); metrics.log({ channel: CHANNEL, identity, kind: "daemon-up" }); }
  };
  const onEvent = (identity: string, event: GhostlyEvent) => {
    if (event.type === "message.received" && event.chat) metrics.log({ channel: CHANNEL, identity, kind: "in", exchange: event.chat, at: event.at });
    if (event.type === "message.delivery" && event.chat) {
      if (event.delivery === "delivered") metrics.log({ channel: CHANNEL, identity, kind: "delivered", exchange: event.chat, at: event.at });
      if (event.delivery === "failed") metrics.log({ channel: CHANNEL, identity, kind: "failed", exchange: event.chat, at: event.at, ok: false, detail: typeof event.error === "string" ? event.error : null });
    }
  };
  bridge.on("chat", onChat);
  bridge.on("status", onStatus);
  bridge.on("status", onIdentityStatus);
  bridge.on("event", onEvent);
  app.addHook("onClose", async () => {
    bridge.off("chat", onChat);
    bridge.off("status", onStatus);
    bridge.off("status", onIdentityStatus);
    bridge.off("event", onEvent);
    for (const t of pending.values()) clearTimeout(t);
    for (const ws of clients) ws.close();
  });

  app.get("/api/health", async () => ({ ok: true, version: VERSION }));
  app.get("/api/status", async () => ({ identities: bridge.status() }));

  app.get<{ Params: { id: string } }>("/api/identities/:id/chats", async (req) => ({ chats: await bridge.get(req.params.id).chats() }));

  app.get<{ Params: { id: string; chat: string }; Querystring: { limit?: string } }>("/api/identities/:id/chats/:chat/history", async (req) => {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 50) || 50));
    return { messages: await bridge.get(req.params.id).history(req.params.chat, limit) };
  });

  app.post<{ Params: { id: string; chat: string }; Body: { text?: unknown } }>("/api/identities/:id/chats/:chat/send", async (req, reply) => {
    const text = req.body?.text;
    if (typeof text !== "string" || !text.trim()) return reply.code(400).send({ error: "text is required" });
    const identity = bridge.get(req.params.id);
    const result = await identity.send(req.params.chat, text);
    metrics.log({ channel: CHANNEL, identity: identity.id, kind: "out", exchange: req.params.chat });
    refresh(identity.id, req.params.chat);
    return result;
  });

  app.get("/ws", { websocket: true }, (socket) => {
    clients.add(socket);
    socket.on("close", () => clients.delete(socket));
    socket.send(JSON.stringify({ type: "status", identities: bridge.status() } satisfies StreamMessage));
  });

  if (deps.webDir && existsSync(deps.webDir)) {
    await app.register(fastifyStatic, { root: deps.webDir, prefix: "/" });
  }

  app.setErrorHandler((error, req, reply) => {
    const { statusCode, message } = error as { statusCode?: number; message?: string };
    req.log.warn({ err: message }, "request failed");
    reply.code(statusCode ?? 502).send({ error: message ?? "request failed" });
  });

  return app;
}
