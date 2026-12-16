import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** One Ghostly identity the server keeps online: a profile in a Ghostly home folder. */
export interface IdentityConfig {
  /** Tidal's own name for it ("alleniak", "mainiak-work", "test-a"). */
  id: string;
  /** The Ghostly profile name inside `home`. */
  profile: string;
}

export interface Config {
  /** Address the server listens on. Tailscale Serve proxies to it, so it stays on loopback (D5). */
  host: string;
  port: number;
  /** The one tailnet login allowed in (D6), as Serve passes it in `Tailscale-User-Login`. */
  allowedLogin: string;
  /** Peer addresses trusted to set the identity headers: Serve's local proxy only. */
  trustedProxies: string[];
  /** SQLite state and logs live here, outside the vault. */
  dataDir: string;
  ghostly: {
    /** Path to the `ghostly` command. */
    bin: string;
    /** `GHOSTLY_HOME` for every daemon the server runs. */
    home: string;
    identities: IdentityConfig[];
  };
  metrics: {
    /** Where the weekly note is written (D55). Part A: a test folder, never the vault. */
    noteDir: string;
  };
}

export const defaults: Omit<Config, "allowedLogin"> = {
  host: "127.0.0.1",
  port: 8740,
  trustedProxies: ["127.0.0.1", "::1", "::ffff:127.0.0.1"],
  dataDir: "data",
  ghostly: { bin: "ghostly", home: "data/ghostly", identities: [] },
  metrics: { noteDir: "data/notes" },
};

/** Reads the config file (`TIDAL_CONFIG`, else `tidal.config.json`) over the defaults. Relative paths resolve from the file. */
export function loadConfig(path = process.env.TIDAL_CONFIG ?? "tidal.config.json"): Config {
  const file = resolve(path);
  const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<Config>;
  return resolveConfig(raw, resolve(file, ".."));
}

export function resolveConfig(raw: Partial<Config>, base: string): Config {
  if (!raw.allowedLogin) throw new Error("config: allowedLogin is required");
  const ghostly = { ...defaults.ghostly, ...raw.ghostly };
  const config: Config = {
    ...defaults,
    ...raw,
    allowedLogin: raw.allowedLogin,
    ghostly,
    metrics: { ...defaults.metrics, ...raw.metrics },
  };
  config.dataDir = resolve(base, config.dataDir);
  config.ghostly.home = resolve(base, config.ghostly.home);
  config.metrics.noteDir = resolve(base, config.metrics.noteDir);
  if (config.ghostly.bin.includes("/")) config.ghostly.bin = resolve(base, config.ghostly.bin);
  const ids = new Set<string>();
  for (const identity of config.ghostly.identities) {
    if (!/^[a-z0-9-]{1,40}$/.test(identity.id)) throw new Error(`config: identity id "${identity.id}" must be lowercase letters, digits, dashes`);
    if (ids.has(identity.id)) throw new Error(`config: identity id "${identity.id}" appears twice`);
    ids.add(identity.id);
  }
  return config;
}
