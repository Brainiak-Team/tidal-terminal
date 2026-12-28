import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../../server/app.ts";
import { CommitOnSend } from "../../server/commit-on-send.ts";
import { resolveConfig } from "../../server/config.ts";
import type { Bridge } from "../../server/ghostly/bridge.ts";
import { EventEmitter } from "node:events";
import { Metrics } from "../../server/metrics.ts";
import { openDb } from "../../server/state.ts";
import { behindText } from "../../web/src/lib/behind.ts";
import { tempHome } from "./helpers.ts";

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

describe("commit on send (1.0.0 item 4)", () => {
  const make = (commit: (p: string[]) => string[]) => {
    const log: string[] = [];
    const c = new CommitOnSend({
      projectsOf: (chat) => (chat === "p" ? ["TT"] : chat === "s" ? ["TT", "Hub"] : []),
      commit: (p) => { log.push(`commit ${p}`); return commit(p); },
      copyOut: async (f) => { log.push(`out ${f}`); },
      behind: () => ({}),
      onChange: () => { log.push("notice"); },
    });
    return { c, log };
  };

  it("commits the chat's projects, then copies out; nothing outstanding, nothing copied; other chats untouched", async () => {
    let files = ["TT/a.md"];
    const { c, log } = make(() => files);
    await c.before("p");
    files = [];
    await c.before("s");
    await c.before("elsewhere");
    expect(log).toEqual(["commit TT", "out TT/a.md", "commit TT,Hub"]);
  });

  it("never throws; the notice stays until a commit goes through", async () => {
    let broken = true;
    const { c, log } = make(() => { if (broken) throw new Error("index.lock"); return []; });
    await c.before("p");
    expect(c.view().projects).toEqual(["TT"]);
    broken = false;
    await c.before("p");
    expect([c.view().projects, log.filter((l) => l === "notice").length]).toEqual([[], 2]);
  });

  it("runs before the message leaves, for text, retries, buttons and files, on the work identity only", async () => {
    const t = tempHome("a");
    const log: string[] = [];
    const id = (name: string) => ({
      id: name,
      send: async () => { log.push(`${name} send`); return { messageId: "1" }; },
      retry: async () => { log.push(`${name} retry`); return {}; },
      press: async () => { log.push(`${name} press`); return {}; },
      sendFile: async () => { log.push(`${name} file`); return { messageId: "2" }; },
      history: async () => [],
    });
    const ids: Record<string, ReturnType<typeof id>> = { work: id("work"), home: id("home") };
    const bridge = Object.assign(new EventEmitter(), { get: (n: string) => ids[n], status: () => [] }) as unknown as Bridge;
    const config = resolveConfig({ allowedLogin: "me@x", dataDir: t.home, ghostly: { bin: "x", home: t.home, identities: [{ id: "work", profile: "a" }, { id: "home", profile: "b" }] }, standing: { identity: "work", agents: [] } }, t.home);
    const db = openDb(":memory:");
    const commitOnSend = { before: async (chat: string) => { log.push(`commit ${chat}`); }, view: () => ({ agents: {}, projects: [] }) } as unknown as CommitOnSend;
    const app = await buildApp({ config, db, bridge, metrics: new Metrics(db), commitOnSend });
    cleanups.push(t.done, () => app.close());
    const post = (who: string, path: string, payload: unknown, type = "application/json") => app.inject({ method: "POST", url: `/api/identities/${who}/chats/c/${path}`, headers: { "tailscale-user-login": "me@x", "content-type": type }, payload: payload as string });
    await post("work", "send", { text: "hi" });
    await post("work", "messages/9/retry", {});
    await post("work", "press", { message: "m", button: "b" });
    await post("work", "files?name=a.txt", "bytes", "text/plain");
    await post("home", "send", { text: "hi" });
    expect(log).toEqual(["commit c", "work send", "commit c", "work retry", "commit c", "work press", "commit c", "work file", "home send"]);
  });

  it("the chat's line names what is behind", () => {
    expect(behindText(null, "r", ["TT"])).toBeNull();
    expect(behindText({ agents: {}, projects: ["Hub"] }, "r", ["TT"])).toBeNull();
    expect(behindText({ agents: { r: "failed" }, projects: ["TT"] }, "r", ["TT"])).toMatch(/edits in TT could not be saved/);
    expect(behindText({ agents: { r: "failed" }, projects: [] }, "r", ["TT"])).toMatch(/did not go through/);
    expect(behindText({ agents: { r: "working" }, projects: [] }, "r", [])).toMatch(/when this turn ends/);
  });
});
