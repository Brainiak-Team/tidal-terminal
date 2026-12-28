import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentConfig } from "./config.ts";

/**
 * 1.0.0 item 10: the commands an agent takes in chat, from the list its own side keeps: NanoClaw writes one into each
 * session's folder, and kaempferi's Ghostly plugin one into its Hermes home. Read only. No list, no menu.
 */
export const COMMANDS_FILE = ".commands.json";
export const HERMES_COMMANDS = join("plugin-data", "ghostly", "commands.json");
const MAX_BYTES = 1024 * 1024, MAX_COMMANDS = 1000;

/** `owner`: only Mainiak's own chats may use it. */
export interface Command { name: string; description: string; hint: string; aliases: string[]; owner: boolean }

const NAME = /^[A-Za-z0-9][\w:.-]{0,79}$/;
const line = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** One list, or null when it is absent or not in the agreed format (version 1). Agents can write these files, so each entry is checked. */
export function readCommands(file: string): { at: number; commands: Command[] } | null {
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    const list = JSON.parse(readFileSync(file, "utf8")) as { version?: unknown; updatedAt?: unknown; commands?: unknown };
    const at = Date.parse(String(list?.updatedAt));
    if (list?.version !== 1 || !Number.isFinite(at) || !Array.isArray(list.commands)) return null;
    const seen = new Set<string>(), commands: Command[] = [];
    for (const c of list.commands.slice(0, MAX_COMMANDS) as Array<Record<string, unknown> | null>) {
      if (typeof c?.name !== "string" || !NAME.test(c.name) || seen.has(c.name)) continue;
      seen.add(c.name);
      commands.push({
        name: c.name, description: line(c.description, 300), hint: line(c.hint, 120),
        aliases: Array.isArray(c.aliases) ? c.aliases.filter((a): a is string => typeof a === "string" && NAME.test(a)) : [],
        owner: c.owner !== false, // unmarked counts as the owner's, the safer reading
      });
    }
    return { at, commands: commands.sort((a, b) => a.name.localeCompare(b.name)) };
  } catch { return null; }
}

/** The agent's newest list, whichever session wrote it: a new chat has no session yet, and all of them share one setup. */
export function commandsOf(agent: AgentConfig, sessionsDir: string | null): Command[] {
  if (agent.hermes) return readCommands(join(agent.hermes, HERMES_COMMANDS))?.commands ?? [];
  if (!agent.group || !sessionsDir) return [];
  const root = join(sessionsDir, agent.group);
  let names: string[];
  try { names = readdirSync(root); } catch { return []; }
  let newest: ReturnType<typeof readCommands> = null;
  for (const name of names) {
    const list = readCommands(join(root, name, COMMANDS_FILE));
    if (list && (!newest || list.at > newest.at)) newest = list;
  }
  return newest?.commands ?? [];
}
