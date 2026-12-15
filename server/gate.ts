import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Db } from "./state.ts";

/**
 * Access gate (D5, D6). Tailscale Serve terminates HTTPS on the tailnet and proxies to this server on loopback,
 * adding `Tailscale-User-Login` for the tailnet identity that made the request. The server accepts only
 * Mainiak's login, and only from Serve's proxy address, so the header cannot be forged by anything else
 * that reaches the port.
 */
export const LOGIN_HEADER = "tailscale-user-login";

export type GateVerdict = { ok: true; login: string } | { ok: false; reason: "untrusted-peer" | "no-identity" | "wrong-identity" };

export function judge(peer: string | undefined, login: string | string[] | undefined, allowedLogin: string, trustedProxies: string[]): GateVerdict {
  if (!peer || !trustedProxies.includes(peer)) return { ok: false, reason: "untrusted-peer" };
  if (typeof login !== "string" || login.trim() === "") return { ok: false, reason: "no-identity" };
  if (login.trim().toLowerCase() !== allowedLogin.trim().toLowerCase()) return { ok: false, reason: "wrong-identity" };
  return { ok: true, login: login.trim() };
}

export function installGate(app: FastifyInstance, opts: { allowedLogin: string; trustedProxies: string[]; db: Db }): void {
  const log = opts.db.prepare("INSERT INTO gate_log (at, peer, login, path, reason) VALUES (?, ?, ?, ?, ?)");
  app.addHook("onRequest", async (req: FastifyRequest, reply) => {
    const verdict = judge(req.socket.remoteAddress, req.headers[LOGIN_HEADER], opts.allowedLogin, opts.trustedProxies);
    if (verdict.ok) return;
    const login = req.headers[LOGIN_HEADER];
    log.run(Date.now(), req.socket.remoteAddress ?? null, typeof login === "string" ? login.slice(0, 200) : null, req.url.slice(0, 200), verdict.reason);
    req.log.warn({ reason: verdict.reason, peer: req.socket.remoteAddress }, "gate refused");
    if (req.headers.upgrade) {
      // A refused stream upgrade: answer on the raw socket and close it, or the half-open upgrade holds shutdown.
      reply.hijack();
      req.socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    return reply.code(403).send({ error: "forbidden" });
  });
}
