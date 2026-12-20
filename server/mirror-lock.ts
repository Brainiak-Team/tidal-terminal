import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Mirror locks (0.4.0 P2 D5). A Read-only or Off project must be impossible for the agent to write, and the agent's
 * container runs as the same user as this server. A chmod lock is therefore no lock: the owner of a file can always
 * chmod it back. On the host the lock is the filesystem's immutable flag, which an owner cannot clear, set by the
 * host's lock service (`tidal-mirror-lock`, host brief P2 step 2; host result P2) through its socket.
 *
 * Paths are relative to the agent's mirror: `Project`, `Project/Update` or `_access.md`. A folder lock covers
 * everything inside it except the immediate subfolders named in `skip` (updates with a switch of their own).
 * Every call is synchronous, like the sync it serves, and throws on failure: a lock that silently did not happen is
 * the failure D5 exists to prevent.
 */
export interface MirrorLock {
  readonly kind: "immutable" | "chmod";
  lock(agent: string, path: string, skip?: readonly string[]): void;
  unlock(agent: string, path: string): void;
  /** Everything in the agent's mirror, before a sync writes into it. */
  unlockAll(agent: string): void;
}

export const DEFAULT_LOCK_SOCKET = "/run/tidal-mirror-lock.sock";

/** One request line for the lock service: tab-separated fields. Tabs and line breaks cannot be in a field. */
export function lockLine(fields: readonly string[]): string {
  for (const f of fields) {
    // eslint-disable-next-line no-control-regex
    if (!f || /[\x00-\x1f\x7f]/.test(f)) throw new Error(`mirror lock: unusable name ${JSON.stringify(f)}`);
  }
  return fields.join("\t") + "\n";
}

/** The service answers `ok<TAB>…` or `error<TAB><reason>`. */
export function parseLockReply(reply: string, request: string): string {
  const line = reply.split("\n")[0] ?? "";
  if (line.startsWith("ok\t")) return line.slice(3);
  const why = line.startsWith("error\t") ? line.slice(6) : line || "no answer";
  throw new Error(`mirror lock: ${request.trim().replace(/\t/g, " ")}: ${why}`);
}

// A short-lived client: the sync is synchronous, and a socket round trip is not. The child does the I/O.
const CLIENT = `
const s = require("node:net").createConnection(process.argv[1]);
let input = "", out = "";
process.stdin.on("data", (d) => (input += d)).on("end", () => s.end(input));
s.on("data", (d) => (out += d));
s.on("end", () => process.stdout.write(out));
s.on("error", (e) => { process.stdout.write("error\\t" + e.message + "\\n"); process.exit(0); });
`;

/** The host's lock service: the immutable flag. */
export function socketLock(socket: string = DEFAULT_LOCK_SOCKET, timeoutMs = 30_000): MirrorLock {
  const ask = (fields: readonly string[]): string => {
    const request = lockLine(fields);
    let reply: string;
    try {
      reply = execFileSync(process.execPath, ["-e", CLIENT, socket], { input: request, encoding: "utf8", timeout: timeoutMs });
    } catch (err) {
      throw new Error(`mirror lock: ${request.trim().replace(/\t/g, " ")}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return parseLockReply(reply, request);
  };
  return {
    kind: "immutable",
    lock(agent, path, skip = []) { ask(["lock", agent, path, ...skip]); },
    unlock(agent, path) { ask(["unlock", agent, path]); },
    unlockAll(agent) { ask(["unlock-all", agent]); },
  };
}

/**
 * Write bits only (files 0444, folders 0555). For tests and development without the host's lock service: the agent
 * can undo it with chmod, so the host never runs on it (config `mirrors.lockSocket: null` chooses it explicitly).
 */
export function chmodLock(root: string): MirrorLock {
  return {
    kind: "chmod",
    lock(agent, path, skip = []) {
      const target = join(root, agent, path);
      if (!existsSync(target)) return;
      if (lstatSync(target).isFile()) { chmodSync(target, 0o444); return; }
      lockTree(target, new Set(skip.map((s) => join(target, s))));
    },
    unlock(agent, path) {
      const target = join(root, agent, path);
      if (!existsSync(target)) return;
      if (lstatSync(target).isFile()) chmodSync(target, 0o644);
      else unlockTree(target);
    },
    unlockAll(agent) {
      const dir = join(root, agent);
      if (existsSync(dir)) unlockTree(dir);
    },
  };
}

function unlockTree(dir: string): void {
  try { chmodSync(dir, 0o755); } catch { return; }
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) unlockTree(p);
    else chmodSync(p, 0o644);
  }
}

function lockTree(dir: string, skip: Set<string>): void {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (skip.has(p)) continue;
    const st = lstatSync(p);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) lockTree(p, new Set());
    else chmodSync(p, 0o444);
  }
  chmodSync(dir, 0o555);
}
