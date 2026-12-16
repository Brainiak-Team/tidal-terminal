import { Agent, createServer, request, type Server } from "node:http";
import { connect } from "node:net";

/**
 * A stand-in for Tailscale Serve: listens on loopback, adds the login header, forwards HTTP and WebSocket upgrades
 * to the Tidal server. Lets a plain headless browser through the gate for the T7 screenshot.
 */
export function serveProxy(target: number, login: string): Promise<{ server: Server; port: number }> {
  const agent = new Agent();
  const server = createServer((req, res) => {
    const up = request({ host: "127.0.0.1", port: target, path: req.url, method: req.method, headers: { ...req.headers, "tailscale-user-login": login }, agent }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on("error", () => { res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  server.on("upgrade", (req, socket, head) => {
    const up = connect(target, "127.0.0.1", () => {
      const headers = { ...req.headers, "tailscale-user-login": login };
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`);
      up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on("error", () => socket.destroy());
    socket.on("error", () => up.destroy());
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as { port: number }).port })));
}
