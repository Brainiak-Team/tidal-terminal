import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** One Ghostly identity the server keeps online: a profile in a Ghostly home folder. */
export interface IdentityConfig {
  /** Tidal's own name for it ("alleniak", "mainiak-work", "test-a"). */
  id: string;
  /** The Ghostly profile name inside `home`. */
  profile: string;
  /** Reachable by NanoClaw over the relay socket (D17, spec Q8). Set per profile as each cutover wave lands. */
  relay?: boolean;
}

/** An agent with a standing chat (D17, D24): reached from Mainiak's work identity in one chat (D8). */
export interface AgentConfig {
  /** Short name, as the strip shows it ("alleniak"). */
  id: string;
  /** Placeholder glyph code from the design set (D68): pa, al, re, pi, li, cr, ka. */
  glyph: string;
  /** The standing chat: a chat id of the work identity. */
  chat: string;
  /** The agent's own identity when Tidal runs its daemon (after cutover); its daemon down means the light is down. */
  identity?: string;
  /** 0.4.0 P1 D13: the agent's NanoClaw agent group id; its sessions sit under `<sessions.dir>/<group>/`. */
  group?: string;
  /** 0.5.2: the agent runs in Hermes instead of NanoClaw: its Hermes home folder, read for its light. Chat only: no projects, panel or mirror. */
  hermes?: string;
}

/** The agents that run in NanoClaw: the ones with projects, panels, mirrors and guest channels. */
export const nanoAgents = (agents: readonly AgentConfig[]): AgentConfig[] => agents.filter((a) => !a.hermes);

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
  /** Standing chats (release 1): the identity Mainiak speaks as, and the agents in the strip. */
  standing: { identity: string | null; agents: AgentConfig[] };
  /** Test stand-ins (a settable working light). Never on in a real install. */
  dev: boolean;
  /** The relay socket for NanoClaw (spec Q8). Default: `<dataDir>/relay.sock`. */
  relay: { socket: string };
  metrics: {
    /** Where the weekly note is written (D55). Part A: a test folder, never the vault. */
    noteDir: string;
  };
  /** 0.4.0 P1: `Tidal Projects/`, its own git repo in the vault (PRD D39). Unset = projects off. */
  projects: { dir: string | null };
  /** 0.4.0 P2 D1–D2: where agents' project mirrors live (one folder per agent, mounted at `/workspace/extra/projects`). Unset = mirrors off. */
  mirrors: {
    dir: string | null;
    /** P2 D5: the host's lock service (immutable flag). Null = chmod locks, which the agent can undo: tests and dev only. */
    lockSocket: string | null;
  };
  /** 0.4.0 P3 D1: NanoClaw wiring for project chats. Argument lists with {group} {identity} {chat} {name}; confirmed on the host (host brief §5 step 1). Null = project chats cannot be created. */
  chats: { bin: string; wire: string[] | null; unwire: string[] | null; clear: string[] | null };
  /** 0.4.0 P4 5.5: messages sent with Provide context. */
  guests: { contextLength: number };
  /** 0.4.0 P1 D8: NanoClaw's sessions folder, read-only. Unset = relay inference only. */
  sessions: {
    dir: string | null;
    /** 0.4.0 P1 D16: where agent groups' Claude transcripts sit (the `.claude` mounts), read-only. Unset = no tokens. */
    transcripts: string | null;
  };
  /** 1.0.0: the address Mainiak opens Tidal at ("https://…"). Requests made by any other page are refused. Null = the request's own host. */
  address: string | null;
  /** 1.0.0: the service that turns voice notes into text. The token stays in a file of its own, never in this one. Null = off. */
  transcription: { url: string | null; tokenFile: string | null };
  /** 1.0.0: page previews: the second local port, and the separate address Tailscale Serve gives it. Null = off. */
  previews: { port: number | null; address: string | null };
}

/** An address as a browser names it in `Origin`: scheme, host and port, nothing after. */
function origin(name: string, value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`config: ${name} must be an address such as https://name:8741`); }
  if (!/^https?:$/.test(url.protocol) || url.pathname !== "/" || url.search || url.hash || url.username) throw new Error(`config: ${name} must be an address with nothing after the host`);
  return url.origin;
}

export const defaults: Omit<Config, "allowedLogin"> = {
  host: "127.0.0.1",
  port: 8740,
  trustedProxies: ["127.0.0.1", "::1", "::ffff:127.0.0.1"],
  dataDir: "data",
  ghostly: { bin: "ghostly", home: "data/ghostly", identities: [] },
  standing: { identity: null, agents: [] },
  dev: false,
  metrics: { noteDir: "data/notes" },
  relay: { socket: "" },
  projects: { dir: null },
  mirrors: { dir: null, lockSocket: "/run/tidal-mirror-lock.sock" },
  chats: { bin: "ncl", wire: null, unwire: null, clear: null },
  guests: { contextLength: 20 },
  sessions: { dir: null, transcripts: null },
  address: null,
  transcription: { url: null, tokenFile: null },
  previews: { port: null, address: null },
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
    standing: { ...defaults.standing, ...raw.standing },
    metrics: { ...defaults.metrics, ...raw.metrics },
    relay: { ...defaults.relay, ...raw.relay },
    projects: { ...defaults.projects, ...raw.projects },
    mirrors: { ...defaults.mirrors, ...raw.mirrors },
    chats: { ...defaults.chats, ...raw.chats },
    guests: { ...defaults.guests, ...raw.guests },
    sessions: { ...defaults.sessions, ...raw.sessions },
    transcription: { ...defaults.transcription, ...raw.transcription },
    previews: { ...defaults.previews, ...raw.previews },
  };
  if (config.address) config.address = origin("address", config.address);
  const { transcription, previews } = config;
  if (!transcription.url !== !transcription.tokenFile) throw new Error("config: transcription needs both url and tokenFile");
  if (transcription.url && !/^https?:$/.test(URL.parse(transcription.url)?.protocol ?? "")) throw new Error("config: transcription.url must be an http address");
  if (transcription.tokenFile) transcription.tokenFile = resolve(base, transcription.tokenFile);
  if (!previews.port !== !previews.address) throw new Error("config: previews needs both port and address");
  if (previews.address) {
    if (!Number.isInteger(previews.port) || previews.port! < 1 || previews.port! > 65535 || previews.port === config.port) throw new Error("config: previews.port must be a port of its own");
    previews.address = origin("previews.address", previews.address);
    // On Tidal's own address a page's code could reach the chats.
    if (!config.address || previews.address === config.address) throw new Error("config: previews need Tidal's own address, and a different one for themselves");
  }
  if (config.projects.dir) config.projects.dir = resolve(base, config.projects.dir);
  if (config.mirrors.dir) config.mirrors.dir = resolve(base, config.mirrors.dir);
  if (config.mirrors.lockSocket) config.mirrors.lockSocket = resolve(base, config.mirrors.lockSocket);
  if (config.sessions.dir) config.sessions.dir = resolve(base, config.sessions.dir);
  if (config.sessions.transcripts) config.sessions.transcripts = resolve(base, config.sessions.transcripts);
  config.dataDir = resolve(base, config.dataDir);
  config.relay.socket = config.relay.socket ? resolve(base, config.relay.socket) : resolve(config.dataDir, "relay.sock");
  config.ghostly.home = resolve(base, config.ghostly.home);
  config.metrics.noteDir = resolve(base, config.metrics.noteDir);
  if (config.ghostly.bin.includes("/")) config.ghostly.bin = resolve(base, config.ghostly.bin);
  const ids = new Set<string>();
  for (const identity of config.ghostly.identities) {
    if (!/^[a-z0-9-]{1,40}$/.test(identity.id)) throw new Error(`config: identity id "${identity.id}" must be lowercase letters, digits, dashes`);
    if (ids.has(identity.id)) throw new Error(`config: identity id "${identity.id}" appears twice`);
    ids.add(identity.id);
  }
  const { standing } = config;
  if (standing.identity && !ids.has(standing.identity)) throw new Error(`config: standing.identity "${standing.identity}" is not one of ghostly.identities`);
  const agents = new Set<string>();
  for (const agent of standing.agents) {
    if (!/^[a-z0-9-]{1,40}$/.test(agent.id)) throw new Error(`config: agent id "${agent.id}" must be lowercase letters, digits, dashes`);
    if (agents.has(agent.id)) throw new Error(`config: agent "${agent.id}" appears twice`);
    if (!agent.chat) throw new Error(`config: agent "${agent.id}" needs its standing chat`);
    if (agent.group !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(agent.group)) throw new Error(`config: agent "${agent.id}" group "${agent.group}" must be a NanoClaw agent group id`);
    if (agent.identity && !ids.has(agent.identity)) throw new Error(`config: agent "${agent.id}" names identity "${agent.identity}", which is not one of ghostly.identities`);
    if (agent.hermes !== undefined) {
      if (!agent.hermes || typeof agent.hermes !== "string") throw new Error(`config: agent "${agent.id}" hermes must be a folder`);
      if (agent.group !== undefined) throw new Error(`config: agent "${agent.id}" runs in NanoClaw (group) or in Hermes (hermes), not both`);
      agent.hermes = resolve(base, agent.hermes);
    }
    agents.add(agent.id);
  }
  if (standing.agents.length && !standing.identity) throw new Error("config: standing.agents need standing.identity");
  return config;
}
