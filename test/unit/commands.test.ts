import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../../server/app.ts";
import { COMMANDS_FILE, commandsOf, HERMES_COMMANDS, readCommands, type Command } from "../../server/commands.ts";
import { resolveConfig, type AgentConfig } from "../../server/config.ts";
import { Bridge } from "../../server/ghostly/bridge.ts";
import { Metrics } from "../../server/metrics.ts";
import { openDb } from "../../server/state.ts";
import type { SwitchDeps } from "../../server/switch-api.ts";
import { matching, typedCommand } from "../../web/src/lib/commands.ts";
import { tempHome } from "./helpers.ts";

const cleanups: Array<() => unknown> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });
const home = () => { const t = tempHome(); cleanups.push(t.done); return t.home; };
const entry = (name: string, owner: unknown = false, extra: object = {}) => ({ name, description: `Does ${name}`, hint: "", aliases: [], owner, ...extra });
const list = (file: string, commands: unknown, updatedAt = "2026-12-28T00:00:00Z", version = 1) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ version, updatedAt, commands }));
  return file;
};
const names = (c: readonly Command[] | undefined) => c?.map((x) => x.name);

describe("command lists (1.0.0 item 10)", () => {
  it("reads the agreed format, checks each entry, and takes nothing else", () => {
    const dir = home(), file = join(dir, "l.json");
    list(file, [entry("run", true, { hint: "[x]\n[y]", aliases: ["go", "bad alias", 3] }), entry("clear", null), entry("batch"), entry("batch"), entry("two words"), entry("/slash"), null, { name: 4 }]);
    expect(readCommands(file)?.commands).toEqual([
      { name: "batch", description: "Does batch", hint: "", aliases: [], owner: false },
      { name: "clear", description: "Does clear", hint: "", aliases: [], owner: true },
      { name: "run", description: "Does run", hint: "[x] [y]", aliases: ["go"], owner: true },
    ]);
    expect(readCommands(join(dir, "absent.json"))).toBeNull();
    expect(readCommands(list(join(dir, "v2.json"), [entry("a")], undefined, 2))).toBeNull();
    expect(readCommands(list(join(dir, "none.json"), "no"))).toBeNull();
    writeFileSync(join(dir, "half.json"), '{"version":1,');
    expect(readCommands(join(dir, "half.json"))).toBeNull();
    symlinkSync(file, join(dir, "link.json"));
    expect(readCommands(join(dir, "link.json"))).toBeNull();
  });

  it("the newest session's list counts, by its own time; Hermes keeps one list; no list means no commands", () => {
    const dir = home(), agent = { id: "al", glyph: "al", chat: "c1", group: "g1" } satisfies AgentConfig;
    expect(commandsOf(agent, null)).toEqual([]);
    expect(commandsOf(agent, dir)).toEqual([]);
    mkdirSync(join(dir, "g1", "s0"), { recursive: true });
    const old = list(join(dir, "g1", "s1", COMMANDS_FILE), [entry("old")], "2026-12-27T00:00:00Z");
    list(join(dir, "g1", "s2", COMMANDS_FILE), [entry("new")], "2026-12-28T00:00:00Z");
    utimesSync(old, new Date(), new Date(Date.now() + 60_000));
    expect(names(commandsOf(agent, dir))).toEqual(["new"]);
    const ka = { id: "ka", glyph: "ka", chat: "c2", hermes: join(dir, "hermes") } satisfies AgentConfig;
    expect(commandsOf(ka, dir)).toEqual([]);
    list(join(dir, "hermes", HERMES_COMMANDS), [entry("approve", true)]);
    expect(names(commandsOf(ka, dir))).toEqual(["approve"]);
  });

  it("each chat offers its own agent's commands, and a guest chat not the owner's", async () => {
    const dir = home(), LOGIN = "m@example.com";
    list(join(dir, "s", "g1", "s1", COMMANDS_FILE), [entry("clear", true), entry("simplify")]);
    list(join(dir, "s", "g2", "s1", COMMANDS_FILE), [entry("other")]);
    const config = resolveConfig({
      allowedLogin: LOGIN, ghostly: { bin: "x", home: dir, identities: [{ id: "work", profile: "w" }, { id: "main", profile: "m" }] }, sessions: { dir: join(dir, "s"), transcripts: null },
      standing: { identity: "work", agents: [{ id: "al", glyph: "al", chat: "c1", group: "g1" }, { id: "pi", glyph: "pi", chat: "c2", group: "g2" }] },
    }, dir);
    const db = openDb(":memory:");
    const on = () => {};
    const switches = { chats: { on, list: () => [{ id: "p1", owner: "al", agentChat: "a1" }] }, guests: { on, channels: () => [{ chat: "g9", agent: "al" }] }, store: {}, switches: { on } } as unknown as SwitchDeps;
    const app = await buildApp({ config, db, bridge: new Bridge(), metrics: new Metrics(db), switches });
    cleanups.push(() => app.close());
    const of = async (identity: string, chat: string) => names((await app.inject({ url: `/api/identities/${identity}/chats/${chat}/commands`, headers: { "tailscale-user-login": LOGIN } })).json().commands);
    expect(await of("work", "c1")).toEqual(["clear", "simplify"]);
    expect(await of("work", "p1")).toEqual(["clear", "simplify"]);
    expect(await of("work", "g9")).toEqual(["simplify"]);
    expect(await of("work", "c2")).toEqual(["other"]);
    expect(await of("work", "nowhere")).toEqual([]);
    expect(await of("main", "c1")).toEqual([]);
  });

  it("the menu opens on a slash that begins the message, and finds by name, other name, then part of the name", () => {
    expect(["/", "/Re", "/a:b", "/re ", " /re", "x /re", "/a/b", ""].map(typedCommand)).toEqual(["", "re", "a:b", null, null, null, null, null]);
    const all = [entry("code-review"), entry("rename", true, { aliases: ["title"] }), entry("review"), entry("title-case")] as Command[];
    expect(names(matching(all, "re"))).toEqual(["rename", "review", "code-review"]);
    expect(names(matching(all, "title"))).toEqual(["title-case", "rename"]);
    expect(matching(all, "")).toHaveLength(4);
    expect(matching(all, "zz")).toEqual([]);
  });
});
