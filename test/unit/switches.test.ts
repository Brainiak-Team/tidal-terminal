import { describe, expect, it } from "vitest";
import { openDb } from "../../server/state.ts";
import { SwitchError, SwitchStore, type ProjectRef } from "../../server/switches.ts";

function store(projects: ProjectRef[] = [{ name: "TT" }, { name: "U", parent: "TT" }, { name: "Other" }]) {
  const db = openDb(":memory:");
  const s = new SwitchStore(db, () => projects);
  const events: unknown[] = [];
  s.on("change", (e) => events.push(e));
  return { s, db, events };
}

describe("switch store (0.4.0 P2 B1)", () => {
  it("adds at Approval; parent-on means child-on, shown from parent (5.1)", () => {
    const { s, events } = store();
    s.add("TT", "regalis");
    expect(s.list("TT")).toEqual([{ agent: "regalis", state: "approval", source: "own" }]);
    expect(s.list("U")).toEqual([{ agent: "regalis", state: "approval", source: "from parent" }]);
    expect(() => s.add("TT", "regalis")).toThrow(SwitchError);
    expect(() => s.add("U", "regalis")).toThrow(SwitchError);
    expect(events).toEqual([{ agent: "regalis", projects: ["TT", "U"] }]);
    expect(s.tightened("regalis")).toEqual([]);
  });

  it("T9: child follows parent; set here stops following; revert restores; never Off in a child; inherited cannot be removed", () => {
    const { s } = store();
    s.add("TT", "alleniak");
    s.set("TT", "alleniak", "direct");
    expect(s.state("U", "alleniak")).toBe("direct");
    s.set("U", "alleniak", "readonly");
    expect(s.list("U")[0]).toEqual({ agent: "alleniak", state: "readonly", source: "set here" });
    s.set("TT", "alleniak", "approval");
    expect(s.state("U", "alleniak")).toBe("readonly");
    s.revert("U", "alleniak");
    expect(s.list("U")[0]).toEqual({ agent: "alleniak", state: "approval", source: "from parent" });
    expect(() => s.revert("U", "alleniak")).toThrow(SwitchError);
    expect(() => s.set("U", "alleniak", "off")).toThrow(/cannot be Off/);
    expect(() => s.remove("U", "alleniak")).toThrow(/cannot be removed/);
    // Child-only agents: added here, any state, removable here.
    s.add("U", "crispatus");
    expect(s.list("U")[1]).toEqual({ agent: "crispatus", state: "approval", source: "added here" });
    expect(s.list("TT").map((x) => x.agent)).toEqual(["alleniak"]);
    s.set("U", "crispatus", "off");
    s.remove("U", "crispatus");
    expect(s.state("U", "crispatus")).toBeNull();
  });

  it("parent Off holds in every child, set here returns when the parent is back on", () => {
    const { s } = store();
    s.add("TT", "picta");
    s.set("U", "picta", "direct");
    s.set("TT", "picta", "off");
    expect(s.list("U")[0]).toEqual({ agent: "picta", state: "off", source: "from parent" });
    expect(s.tightened("picta")).toEqual(["TT", "U"]);
    s.set("TT", "picta", "approval");
    expect(s.list("U")[0]).toEqual({ agent: "picta", state: "direct", source: "set here" });
  });

  it("T8 (store): tightening flips are marked until sync clears them; loosening is not", () => {
    const { s } = store();
    s.add("Other", "regalis");
    s.set("Other", "regalis", "direct");
    expect(s.tightened("regalis")).toEqual([]);
    s.set("Other", "regalis", "readonly");
    expect(s.tightened("regalis")).toEqual(["Other"]);
    s.clearTightened("regalis", "Other");
    s.set("Other", "regalis", "approval");
    expect(s.tightened("regalis")).toEqual([]);
  });

  it("T10 (store): remove from a parent leaves every child, set here included; re-add starts at Approval", () => {
    const { s } = store();
    s.add("TT", "lignorum");
    s.set("TT", "lignorum", "direct");
    s.set("U", "lignorum", "readonly");
    s.remove("TT", "lignorum");
    expect(s.list("TT")).toEqual([]);
    expect(s.list("U")).toEqual([]);
    expect(s.tightened("lignorum")).toEqual(["TT", "U"]);
    s.add("TT", "lignorum");
    expect(s.state("TT", "lignorum")).toBe("approval");
    expect(s.state("U", "lignorum")).toBe("approval");
    expect(s.forAgent("lignorum")).toEqual(new Map([["TT", "approval"], ["U", "approval"]]));
  });

  it("follows a project rename and rejects unknown states and projects", () => {
    const projects: ProjectRef[] = [{ name: "TT" }];
    const { s } = store(projects);
    s.add("TT", "regalis");
    projects[0] = { name: "Tidal" };
    s.renameProject("TT", "Tidal");
    expect(s.state("Tidal", "regalis")).toBe("approval");
    expect(() => s.set("Tidal", "regalis", "loud" as never)).toThrow(SwitchError);
    expect(() => s.add("Nope", "regalis")).toThrow(/no project/);
  });
});
