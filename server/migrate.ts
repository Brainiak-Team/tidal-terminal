import type { ProjectStore } from "./projects.ts";
import type { Settings } from "./state.ts";

/** 0.4.0 P1 D2, D17: the Tidal Terminal pointer record, created once. A deleted record stays deleted. */
export const POINTER_FLAG = "migration.p1.pointer";
export const TIDAL_POINTER = { name: "Tidal Terminal", pointer: "agents/shared/Tidal Terminal/" };

export function migrateP1(store: ProjectStore, settings: Settings): "created" | "exists" | "done-before" {
  if (settings.get<boolean>(POINTER_FLAG)) return "done-before";
  let result: "created" | "exists" = "exists";
  if (!store.list().some((p) => p.name === TIDAL_POINTER.name)) {
    store.create(TIDAL_POINTER.name, {
      pointer: TIDAL_POINTER.pointer,
      body: "# Tidal Terminal\n\nDocuments live in `agents/shared/Tidal Terminal/` until they move here as a hand step after 0.4.0 deploys and mirrors are proven (P1 D2).\n",
    });
    result = "created";
  }
  settings.set(POINTER_FLAG, true);
  return result;
}
