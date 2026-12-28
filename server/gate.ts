import type { IncomingHttpHeaders } from "node:http";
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

/**
 * 1.0.0 item 24: whether some other page made this request. The login header vouches for Mainiak's browser, not for the
 * page in it, so a preview page (or any site he has open) would pass the gate without this. A browser names the page in
 * `Origin` on every stream and every request that changes something, and says `Sec-Fetch-Site` on the rest. Following a
 * link to Tidal still works: that shows Tidal itself, and tells the page it came from nothing.
 */
export function foreign(req: { method?: string; url?: string; headers: IncomingHttpHeaders }, address: string | null): boolean {
  const { origin, host } = req.headers, site = req.headers["sec-fetch-site"];
  if (origin !== undefined) {
    if (address) return origin !== address;
    return !host || (origin !== `http://${host}` && origin !== `https://${host}`);
  }
  if (site !== "same-site" && site !== "cross-site") return false;
  const link = req.method === "GET" && req.headers["sec-fetch-mode"] === "navigate" && req.headers["sec-fetch-dest"] === "document";
  return !link || /^\/+(api|ws)\b/i.test(decoded(req.url ?? ""));
}
const decoded = (url: string): string => { try { return decodeURIComponent(url.split("?")[0]!); } catch { return "/api"; } };

/** `own`: refuse other pages' requests too; `address` is where Tidal itself is opened (null = the request's own host). */
export function installGate(app: FastifyInstance, opts: { allowedLogin: string; trustedProxies: string[]; db: Db; own?: { address: string | null } }): void {
  const log = opts.db.prepare("INSERT INTO gate_log (at, peer, login, path, reason) VALUES (?, ?, ?, ?, ?)");
  app.addHook("onRequest", async (req: FastifyRequest, reply) => {
    const verdict = judge(req.socket.remoteAddress, req.headers[LOGIN_HEADER], opts.allowedLogin, opts.trustedProxies);
    const reason = !verdict.ok ? verdict.reason : opts.own && foreign(req.raw, opts.own.address) ? "other-page" : null;
    if (!reason) return;
    const login = req.headers[LOGIN_HEADER];
    log.run(Date.now(), req.socket.remoteAddress ?? null, typeof login === "string" ? login.slice(0, 200) : null, req.url.slice(0, 200), reason);
    req.log.warn({ reason, peer: req.socket.remoteAddress }, "gate refused");
    if (req.headers.upgrade) {
      // A refused stream upgrade: answer on the raw socket and close it, or the half-open upgrade holds shutdown.
      reply.hijack();
      req.socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    return reply.code(403).send({ error: "forbidden" });
  });
}
