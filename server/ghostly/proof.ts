import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The daemon socket's proofs (WISP 1100 § Local control API; `@ghostlytools/cli` daemonProof.ts, MIT). The daemon
 * writes a fresh secret in its owner-only profile folder at every start. Its first line on a connection is a
 * greeting proved with that secret; the client writes nothing until it checks out, then sends `daemon.hello` with a
 * nonce and sends nothing else until the answer proves the same over the nonce.
 */
export const HELLO = "daemon.hello";
export const GREETING_WINDOW_MS = 10_000;

export interface Greeting { pid: number; at: number; proof: string }

export function proof(secret: Buffer, role: "daemon" | "client" | "greeting", nonce: string): string {
  return createHmac("sha256", secret).update(`ghostly-${role}:${nonce}`).digest("hex");
}

export function newNonce(): string {
  return randomBytes(16).toString("hex");
}

/** The profile daemon's secret, or null when it is missing or not this user's alone. */
export function readDaemonSecret(profileDir: string): Buffer | null {
  const file = join(profileDir, "daemon.secret");
  try {
    const info = lstatSync(file);
    if (!info.isFile()) return null;
    if ((process.getuid && info.uid !== process.getuid()) || (info.mode & 0o077) !== 0) return null;
    const text = readFileSync(file, "utf8").trim();
    return /^[0-9a-f]{64}$/.test(text) ? Buffer.from(text, "hex") : null;
  } catch { return null; }
}

function equalHex(a: string, b: string): boolean {
  return a.length === b.length && timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/** Whether the first line read is the daemon's greeting: proved, fresh, and from the process holding the profile lock. */
export function provesGreeting(secret: Buffer, profileDir: string, message: unknown, now = Date.now()): boolean {
  const given = (message as { greeting?: Partial<Greeting> } | null)?.greeting;
  if (!given || !Number.isSafeInteger(given.pid) || (given.pid as number) <= 0 || !Number.isSafeInteger(given.at)) return false;
  if (typeof given.proof !== "string" || !/^[0-9a-f]{64}$/.test(given.proof)) return false;
  const { pid, at } = given as Greeting;
  if (Math.abs(now - at) > GREETING_WINDOW_MS) return false;
  if (!equalHex(given.proof, proof(secret, "greeting", `${pid}:${at}`))) return false;
  try {
    if (readFileSync(join(profileDir, "daemon.lock"), "utf8").trim() !== String(pid)) return false;
    process.kill(pid, 0);
    return true;
  } catch { return false; }
}

export function provesDaemon(secret: Buffer, nonce: string, answer: unknown): boolean {
  const given = (answer as { proof?: unknown } | null)?.proof;
  if (typeof given !== "string" || !/^[0-9a-f]{64}$/.test(given)) return false;
  return equalHex(given, proof(secret, "daemon", nonce));
}
