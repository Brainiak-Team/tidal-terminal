import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AgentConfig } from "./config.ts";
import { findSessions, SessionReader, type Exchange } from "./sessions.ts";
import { findGroupTranscripts, readTranscripts, type Tokens } from "./tokens.ts";

/**
 * NanoClaw side of the weekly note (0.4.0 P1 D7, D10, D11, D16): every exchange on every channel NanoClaw serves,
 * from the session databases, with tokens from the agent's transcripts. Read-only throughout.
 */

export interface AgentExchange extends Exchange { agent: string; tokens: Tokens | null }

export interface NanoRow {
  channel: string;
  agent: string;
  exchanges: number;
  replied: number;
  medianReplyMs: number | null;
  p90ReplyMs: number | null;
  /** Mean over exchanges with token figures (D7); null when none has them. */
  tokensPerExchange: number | null;
  cacheReadPerExchange: number | null;
}

/** D11: messages per day, by channel and agent. */
export interface UsageRow { day: string; channel: string; agent: string; messages: number }

/** Exchanges of every configured agent arriving in [from, to), with tokens where a transcript is found. */
export function collectExchanges(agents: readonly AgentConfig[], sessionsDir: string, transcriptsDir: string | null, from: number, to: number, onError?: (err: unknown) => void): AgentExchange[] {
  const reader = new SessionReader(sessionsDir);
  const since = new Date(from).toISOString();
  const until = new Date(to).toISOString();
  const out: AgentExchange[] = [];
  for (const agent of agents) {
    if (!agent.group) continue;
    const base = join(sessionsDir, agent.group);
    if (!existsSync(base)) continue;
    for (const rel of findSessions(base)) {
      const path = rel ? `${agent.group}/${rel}` : agent.group;
      try {
        const ex = reader.exchanges(path, since).filter((e) => e.at < until);
        if (!ex.length) continue;
        let tokens = new Map<number, Tokens>();
        const id = transcriptsDir ? reader.transcriptId(path) : null;
        if (id && transcriptsDir) tokens = readTranscripts(findGroupTranscripts(transcriptsDir, agent.group, id));
        for (const e of ex) out.push({ ...e, agent: agent.id, tokens: tokens.get(e.seq) ?? null });
      } catch (err) { onError?.(err); }
    }
  }
  return out;
}

function quantile(sorted: number[], q: number): number | null {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : null;
}

const channelOf = (e: Exchange) => e.channel ?? "(none)";

export function summariseExchanges(list: AgentExchange[]): NanoRow[] {
  const groups = new Map<string, AgentExchange[]>();
  for (const e of list) {
    const k = `${channelOf(e)}\u0000${e.agent}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(e);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([k, ex]) => {
    const [channel, agent] = k.split("\u0000");
    const lat = ex.filter((e) => e.repliedAt).map((e) => Date.parse(e.repliedAt!) - Date.parse(e.at)).sort((a, b) => a - b);
    const tok = ex.filter((e) => e.tokens);
    return {
      channel, agent, exchanges: ex.length, replied: lat.length,
      medianReplyMs: quantile(lat, 0.5), p90ReplyMs: quantile(lat, 0.9),
      tokensPerExchange: tok.length ? Math.round(tok.reduce((s, e) => s + e.tokens!.total, 0) / tok.length) : null,
      cacheReadPerExchange: tok.length ? Math.round(tok.reduce((s, e) => s + e.tokens!.cacheRead, 0) / tok.length) : null,
    };
  });
}

export function usageByDay(list: AgentExchange[]): UsageRow[] {
  const m = new Map<string, number>();
  for (const e of list) {
    const k = `${e.at.slice(0, 10)}\u0000${channelOf(e)}\u0000${e.agent}`;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m].sort(([a], [b]) => a.localeCompare(b)).map(([k, messages]) => {
    const [day, channel, agent] = k.split("\u0000");
    return { day, channel, agent, messages };
  });
}

const dash = "—";
const secs = (ms: number | null) => (ms === null ? dash : `${(ms / 1000).toFixed(1)} s`);
const num = (n: number | null) => (n === null ? dash : n.toLocaleString("en-US"));

/** Markdown section for the weekly note. */
export function renderNanoSection(rows: NanoRow[], usage: UsageRow[]): string[] {
  const lines = [
    "## NanoClaw, every channel",
    "",
    "From NanoClaw's session databases, all identities (D10). Tokens per exchange: fresh input + cache writes + cache reads + output over every turn the exchange triggered; cache reads also on their own (D7). Exchanges without a transcript show no tokens (D16).",
    "",
    "| Channel | Agent | Exchanges | Replied | Tokens / exchange | Cache reads / exchange | Reply latency (median · p90) |",
    "|---|---|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.channel} | ${r.agent} | ${r.exchanges} | ${r.replied} | ${num(r.tokensPerExchange)} | ${num(r.cacheReadPerExchange)} | ${secs(r.medianReplyMs)} · ${secs(r.p90ReplyMs)} |`),
  ];
  if (!rows.length) lines.push("| (no exchanges) | | | | | | |");
  lines.push("", "### Usage: messages per day (D11)", "", "| Day | Channel | Agent | Messages |", "|---|---|---|---|",
    ...usage.map((u) => `| ${u.day} | ${u.channel} | ${u.agent} | ${u.messages} |`));
  if (!usage.length) lines.push("| (none) | | | |");
  lines.push("");
  return lines;
}

/** The whole section for a period, ready for `Metrics.writeWeeklyNote`. */
export function nanoSection(agents: readonly AgentConfig[], sessionsDir: string, transcriptsDir: string | null, onError?: (err: unknown) => void) {
  return (from: number, to: number): string[] => {
    const ex = collectExchanges(agents, sessionsDir, transcriptsDir, from, to, onError);
    return renderNanoSection(summariseExchanges(ex), usageByDay(ex));
  };
}
