import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./state.ts";

/**
 * Metrics logger (D55): every hop logs an event; a weekly note compares channels on the core set: tokens per
 * exchange, reliability, usage and reply latency. Logging starts in release 0 for the baseline. Per-channel token
 * attribution is a Phase 0 check, so `tokens` stays empty until part B wires a source for it.
 */
export type MetricKind =
  | "in"          // a message reached Mainiak's side (agent → Mainiak)
  | "out"         // Mainiak sent a message (Mainiak → agent)
  | "delivered"   // an out message was confirmed delivered
  | "failed"      // an out message failed
  | "daemon-down" // an identity's daemon exited unexpectedly
  | "daemon-up"   // an identity's daemon is running again
  | "usage";      // a plan-usage reading (detail: JSON)

export interface MetricEvent {
  at?: number;
  channel: string;      // "tidal" | "slack" | …
  identity: string;
  kind: MetricKind;
  exchange?: string | null; // the chat: an exchange is one out and the in that answers it, in one chat
  tokens?: number | null;
  ok?: boolean;
  detail?: string | null;
  /** Milliseconds (D9): on "out", the daemon's send call; on "delivered", the time since the send. */
  ms?: number | null;
}

export class Metrics {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }

  log(e: MetricEvent): void {
    this.db.prepare("INSERT INTO metric_events (at, channel, identity, kind, exchange, tokens, ok, detail, ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(e.at ?? Date.now(), e.channel, e.identity, e.kind, e.exchange ?? null, e.tokens ?? null, e.ok === false ? 0 : 1, e.detail ?? null, e.ms ?? null);
  }

  events(from: number, to: number): Required<MetricEvent>[] {
    return (this.db.prepare("SELECT at, channel, identity, kind, exchange, tokens, ok, detail, ms FROM metric_events WHERE at >= ? AND at < ? ORDER BY at, id").all(from, to) as Array<Omit<Required<MetricEvent>, "ok"> & { ok: number }>)
      .map((r) => ({ ...r, ok: r.ok === 1 }));
  }

  summary(from: number, to: number): ChannelSummary[] {
    return summarise(this.events(from, to));
  }

  /** Writes the weekly note for the seven days ending at `to`. Returns the file written. */
  writeWeeklyNote(dir: string, to = Date.now()): string {
    const from = to - 7 * 24 * 3600 * 1000;
    const rows = this.summary(from, to);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `Tidal metrics — week to ${new Date(to).toISOString().slice(0, 10)}.md`);
    writeFileSync(file, renderNote(rows, from, to));
    return file;
  }
}

export interface ChannelSummary {
  channel: string;
  exchanges: number;
  tokensPerExchange: number | null;
  sent: number;
  delivered: number;
  failed: number;
  reliability: number | null;
  daemonDowns: number;
  medianReplyMs: number | null;
  p90ReplyMs: number | null;
  lastUsage: string | null;
}

function quantile(sorted: number[], q: number): number | null {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

/** Pairs each out with the first in after it in the same chat: one exchange, its latency the gap between them. */
export function summarise(events: Required<MetricEvent>[]): ChannelSummary[] {
  const channels = new Map<string, Required<MetricEvent>[]>();
  for (const e of events) (channels.get(e.channel) ?? channels.set(e.channel, []).get(e.channel)!).push(e);
  const out: ChannelSummary[] = [];
  for (const [channel, list] of [...channels].sort(([a], [b]) => a.localeCompare(b))) {
    const waiting = new Map<string, Required<MetricEvent>>();
    const latencies: number[] = [];
    let tokens = 0, tokenExchanges = 0;
    for (const e of list) {
      const key = `${e.identity}\u0000${e.exchange ?? ""}`;
      if (e.kind === "out" && !waiting.has(key)) waiting.set(key, e);
      if (e.kind === "in" && waiting.has(key)) {
        const sent = waiting.get(key)!;
        waiting.delete(key);
        latencies.push(e.at - sent.at);
        if (sent.tokens !== null || e.tokens !== null) { tokens += (sent.tokens ?? 0) + (e.tokens ?? 0); tokenExchanges++; }
      }
    }
    latencies.sort((a, b) => a - b);
    const sent = list.filter((e) => e.kind === "out").length;
    const delivered = list.filter((e) => e.kind === "delivered").length;
    const failed = list.filter((e) => e.kind === "failed").length;
    const usage = list.filter((e) => e.kind === "usage").pop();
    out.push({
      channel,
      exchanges: latencies.length,
      tokensPerExchange: tokenExchanges ? Math.round(tokens / tokenExchanges) : null,
      sent, delivered, failed,
      reliability: delivered + failed ? delivered / (delivered + failed) : null,
      daemonDowns: list.filter((e) => e.kind === "daemon-down").length,
      medianReplyMs: quantile(latencies, 0.5),
      p90ReplyMs: quantile(latencies, 0.9),
      lastUsage: usage?.detail ?? null,
    });
  }
  return out;
}

const dash = "—";
const secs = (ms: number | null) => (ms === null ? dash : `${(ms / 1000).toFixed(1)} s`);

export function renderNote(rows: ChannelSummary[], from: number, to: number): string {
  const day = (t: number) => new Date(t).toISOString().slice(0, 10);
  const lines = [
    "---",
    "type: metrics",
    "project: Tidal Terminal",
    `period: ${day(from)} to ${day(to)}`,
    "---",
    "",
    `# Tidal metrics, ${day(from)} to ${day(to)}`,
    "",
    "Core set (D55). Tokens stay empty until per-channel attribution is wired (Phase 0 check).",
    "",
    "| Channel | Exchanges | Tokens / exchange | Reliability | Reply latency (median · p90) | Daemon drops | Usage (last reading) |",
    "|---|---|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.channel} | ${r.exchanges} | ${r.tokensPerExchange ?? dash} | ${r.reliability === null ? dash : `${(r.reliability * 100).toFixed(1)}% (${r.delivered}/${r.delivered + r.failed})`} | ${secs(r.medianReplyMs)} · ${secs(r.p90ReplyMs)} | ${r.daemonDowns} | ${r.lastUsage ?? dash} |`),
  ];
  if (!rows.length) lines.push("| (no events) | | | | | | |");
  lines.push("", "_Written by the Tidal server._", "");
  return lines.join("\n");
}
