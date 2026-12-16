import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const FAKE_BIN = resolve(import.meta.dirname, "../fixtures/fake-ghostly.mjs");

/** A throwaway Ghostly home with the named profiles, removed by `done()`. Short path: Unix sockets cap at ~100 bytes. */
export function tempHome(...profiles: string[]): { home: string; done: () => void } {
  const home = mkdtempSync(join(tmpdir(), "tt-"));
  for (const p of profiles) mkdirSync(join(home, "profiles", p), { recursive: true, mode: 0o700 });
  return { home, done: () => rmSync(home, { recursive: true, force: true }) };
}

export async function until<T>(check: () => T | Promise<T>, timeoutMs = 10_000, what = "condition"): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
