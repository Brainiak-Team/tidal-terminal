import { describe, expect, it } from "vitest";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { migrateP1, POINTER_FLAG } from "../../server/migrate.ts";
import { ProjectStore } from "../../server/projects.ts";
import { openDb, Settings } from "../../server/state.ts";
import { tempHome } from "./helpers.ts";

describe("P1 migration (D2, D17)", () => {
  it("creates the Tidal Terminal pointer record once; a deleted record stays deleted", () => {
    const t = tempHome();
    try {
      const store = new ProjectStore(join(t.home, "Tidal Projects"));
      store.init();
      const settings = new Settings(openDb(join(t.home, "tidal.db")));
      expect(migrateP1(store, settings)).toBe("created");
      expect(store.list()).toMatchObject([{ name: "Tidal Terminal", pointer: "agents/shared/Tidal Terminal/", path: "Tidal Terminal" }]);
      expect(readFileSync(join(store.root, "Tidal Terminal", "_project.md"), "utf8")).toContain("hand step");
      expect(store.dirty()).toEqual([]);
      expect(settings.get(POINTER_FLAG)).toBe(true);
      rmSync(join(store.root, "Tidal Terminal"), { recursive: true });
      expect(migrateP1(store, settings)).toBe("done-before");
      expect(store.list()).toEqual([]);
    } finally { t.done(); }
  });

  it("an existing Tidal Terminal record is left as it is", () => {
    const t = tempHome();
    try {
      const store = new ProjectStore(join(t.home, "P"));
      store.init();
      store.create("Tidal Terminal");
      expect(migrateP1(store, new Settings(openDb(join(t.home, "tidal.db"))))).toBe("exists");
      expect(store.list()[0].pointer).toBeUndefined();
    } finally { t.done(); }
  });
});
