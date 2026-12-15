import { describe, expect, it } from "vitest";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { proof, provesDaemon, provesGreeting, readDaemonSecret } from "../../server/ghostly/proof.ts";
import { tempHome } from "./helpers.ts";

describe("daemon proofs", () => {
  const secret = Buffer.alloc(32, 7);

  it("reads only an owner-only 64-hex secret", () => {
    const t = tempHome("p");
    const dir = join(t.home, "profiles", "p");
    try {
      expect(readDaemonSecret(dir)).toBeNull();
      writeFileSync(join(dir, "daemon.secret"), secret.toString("hex"), { mode: 0o600 });
      expect(readDaemonSecret(dir)?.equals(secret)).toBe(true);
      chmodSync(join(dir, "daemon.secret"), 0o644);
      expect(readDaemonSecret(dir)).toBeNull();
    } finally { t.done(); }
  });

  it("accepts a fresh greeting from the lock holder and nothing else", () => {
    const t = tempHome("p");
    const dir = join(t.home, "profiles", "p");
    try {
      const pid = process.pid;
      const at = Date.now();
      const greeting = { greeting: { pid, at, proof: proof(secret, "greeting", `${pid}:${at}`) } };
      expect(provesGreeting(secret, dir, greeting)).toBe(false); // no lock yet
      writeFileSync(join(dir, "daemon.lock"), String(pid));
      expect(provesGreeting(secret, dir, greeting)).toBe(true);
      expect(provesGreeting(secret, dir, greeting, at + 60_000)).toBe(false); // stale
      expect(provesGreeting(Buffer.alloc(32, 8), dir, greeting)).toBe(false); // other secret
      expect(provesGreeting(secret, dir, { greeting: { ...greeting.greeting, pid: 1 } })).toBe(false);
      expect(provesGreeting(secret, dir, null)).toBe(false);
    } finally { t.done(); }
  });

  it("checks the hello answer over the nonce", () => {
    expect(provesDaemon(secret, "abc", { proof: proof(secret, "daemon", "abc") })).toBe(true);
    expect(provesDaemon(secret, "abc", { proof: proof(secret, "client", "abc") })).toBe(false);
    expect(provesDaemon(secret, "abc", { proof: "zz" })).toBe(false);
  });
});
