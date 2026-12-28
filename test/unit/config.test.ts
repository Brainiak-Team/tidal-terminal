import { describe, expect, it } from "vitest";
import { resolveConfig, type Config } from "../../server/config.ts";

const load = (raw: object) => resolveConfig({ allowedLogin: "me@example.com", ...raw } as Partial<Config>, "/base");
const address = "https://tidal.example.ts.net";
const previews = { port: 8741, address: "https://tidal.example.ts.net:8741" };

describe("1.0.0 settings", () => {
  it("are off when absent", () => {
    const c = load({});
    expect([c.address, c.transcription, c.previews]).toEqual([null, { url: null, tokenFile: null }, { port: null, address: null }]);
  });
  it("are read, with the token's file found from the config file", () => {
    const c = load({ address: address + "/", transcription: { url: "http://127.0.0.1:9000/transcribe", tokenFile: "token" }, previews });
    expect(c.address).toBe(address);
    expect(c.transcription.tokenFile).toBe("/base/token");
    expect(c.previews).toEqual(previews);
  });
  it.each([
    ["half a transcription", { transcription: { url: "http://127.0.0.1:9000/transcribe" } }],
    ["a transcription address that is none", { transcription: { url: "whisper", tokenFile: "token" } }],
    ["half a preview", { address, previews: { port: 8741 } }],
    ["previews on Tidal's own address", { address, previews: { port: 8741, address } }],
    ["previews on Tidal's own port", { address, previews: { ...previews, port: 8740 } }],
    ["previews without Tidal's own address", { previews }],
    ["an address with a path", { address: address + "/chats" }],
  ])("refuse %s", (_name, raw) => { expect(() => load(raw)).toThrow(/^config: /); });
});
