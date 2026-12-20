import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { openDb, SCHEMA_VERSION, Settings } from "../../server/state.ts";
import { tempHome } from "./helpers.ts";

describe("state", () => {
  it("migrates once and keeps settings across reopen", () => {
    const t = tempHome();
    try {
      const file = join(t.home, "data", "tidal.db");
      let db = openDb(file);
      new Settings(db).set("ghostly.cursor.a", 41);
      new Settings(db).set("ghostly.cursor.a", 42);
      expect(db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
      db.close();
      db = openDb(file);
      expect(new Settings(db).get<number>("ghostly.cursor.a")).toBe(42);
      expect(new Settings(db).get("missing")).toBeUndefined();
      expect(db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
      db.close();
    } finally { t.done(); }
  });
});
