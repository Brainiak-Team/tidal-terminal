import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chmodLock, lockLine, parseLockReply, socketLock } from "../../server/mirror-lock.ts";

describe("mirror lock (P2 D5)", () => {
  it("builds one tab-separated request line and refuses names that would break it", () => {
    expect(lockLine(["lock", "alleniak", "Boss Budget — v2", "Update A"])).toBe("lock\talleniak\tBoss Budget — v2\tUpdate A\n");
    expect(() => lockLine(["lock", "alleniak", "a\tb"])).toThrow(/unusable name/);
    expect(() => lockLine(["lock", "alleniak", "a\nb"])).toThrow(/unusable name/);
    expect(() => lockLine(["lock", "alleniak", ""])).toThrow(/unusable name/);
  });

  it("reads the service's answer; anything but ok throws", () => {
    expect(parseLockReply("ok\tlocked 3 items\n", "lock\ta\tb\n")).toBe("locked 3 items");
    expect(() => parseLockReply("error\tbad name: '..'\n", "lock\ta\t..\n")).toThrow(/lock a \.\.: bad name/);
    expect(() => parseLockReply("", "lock\ta\tb\n")).toThrow(/no answer/);
  });

  it("chmod lock (dev only): locks a folder except the skipped update, and a single file", () => {
    const root = mkdtempSync(join(tmpdir(), "ml-"));
    try {
      const p = join(root, "alleniak", "P");
      mkdirSync(join(p, "A"), { recursive: true });
      mkdirSync(join(p, "B"), { recursive: true });
      writeFileSync(join(p, "x.md"), "x");
      writeFileSync(join(p, "A", "a.md"), "a");
      writeFileSync(join(p, "B", "b.md"), "b");
      writeFileSync(join(root, "alleniak", "_access.md"), "r");
      const lock = chmodLock(root);
      lock.lock("alleniak", "P", ["B"]);
      lock.lock("alleniak", "_access.md");
      expect(statSync(join(p, "x.md")).mode & 0o222).toBe(0);
      expect(statSync(join(p, "A", "a.md")).mode & 0o222).toBe(0);
      expect(statSync(join(p, "B", "b.md")).mode & 0o222).not.toBe(0);
      expect(statSync(join(root, "alleniak", "_access.md")).mode & 0o222).toBe(0);
      lock.unlockAll("alleniak");
      expect(statSync(join(p, "A", "a.md")).mode & 0o200).not.toBe(0);
      expect(statSync(join(root, "alleniak", "_access.md")).mode & 0o200).not.toBe(0);
    } finally {
      chmodLock(root).unlockAll("alleniak");
      rmSync(root, { recursive: true, force: true });
    }
  });

  describe("socket lock against a stand-in service", () => {
    let dir: string;
    let sock: string;
    let log: string;
    let server: ChildProcess;
    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), "mls-"));
      sock = join(dir, "lock.sock");
      log = join(dir, "requests.log");
      // A separate process: socketLock blocks this one while it waits for the answer.
      const code = `
        const net = require("node:net"), fs = require("node:fs");
        net.createServer((c) => {
          let buf = "";
          c.on("data", (d) => {
            buf += d;
            if (!buf.includes("\\n")) return;
            const line = buf.split("\\n")[0];
            fs.appendFileSync(process.argv[2], line + "\\n");
            const [action] = line.split("\\t");
            c.end(action === "refuse" || line.includes("..") ? "error\\tbad name\\n" : "ok\\t" + action + "ed 1 items\\n");
          });
        }).listen(process.argv[1]);`;
      server = spawn(process.execPath, ["-e", code, sock, log], { stdio: "ignore" });
      for (let i = 0; i < 100 && !existsSync(sock); i++) await new Promise((r) => setTimeout(r, 20));
    });
    afterAll(() => {
      server.kill();
      rmSync(dir, { recursive: true, force: true });
    });

    it("sends lock, unlock and unlock-all as the host's helper expects them", () => {
      const lock = socketLock(sock);
      expect(lock.kind).toBe("immutable");
      lock.lock("alleniak", "Boss Budget/Update A", ["Draft"]);
      lock.unlock("alleniak", "_access.md");
      lock.unlockAll("alleniak");
      expect(readFileSync(log, "utf8")).toBe(
        "lock\talleniak\tBoss Budget/Update A\tDraft\nunlock\talleniak\t_access.md\nunlock-all\talleniak\n",
      );
    });

    it("throws when the service refuses, so a lock that did not happen is never silent", () => {
      expect(() => socketLock(sock).lock("alleniak", "..")).toThrow(/mirror lock: lock alleniak \.\.: bad name/);
    });

    it("throws when the service is not there", () => {
      expect(() => socketLock(join(dir, "missing.sock")).unlockAll("alleniak")).toThrow(/mirror lock: unlock-all alleniak/);
    });
  });
});
