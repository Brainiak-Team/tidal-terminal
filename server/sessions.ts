import Database from "better-sqlite3";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * NanoClaw session reader (0.4.0 P1 D8, D10, D12). Reads each session's `inbound.db`, `outbound.db` and `.heartbeat`
 * from the outside, read-only. Every table and column name NanoClaw owns sits in this file; check it at each NanoClaw
 * upgrade. Queries name their columns: message content is never read, and nothing here touches credentials.
 */

export const INBOUND = "inbound.db";
export const OUTBOUND = "outbound.db";
export const HEARTBEAT = ".heartbeat";
/** P1 D12: a heartbeat this recent counts as working. */
export const HEARTBEAT_TAIL_MS = 20_000;
/** D9: retrying shows as blockage from the second failed try. */
export const RETRY_BLOCKAGE_TRIES = 2;

/** What one session's files say right now. */
export interface SessionSnapshot {
  /** Session folder relative to the sessions root. */
  path: string;
  /** Inbound messages claimed by the agent and not finished (`processing_ack.status = 'processing'`). */
  claimed: number;
  /** Inbound messages that wake the agent, due now, not yet claimed. Scheduled tasks count once due. */
  due: number;
  /** Due messages that failed at least `RETRY_BLOCKAGE_TRIES` times and wait for another try. */
  retrying: number;
  /** The tool in flight (`container_state.current_tool`), if any. */
  tool: string | null;
  /** Last touch of `.heartbeat` (every model event in a turn), epoch ms. */
  heartbeat: number | null;
  /** Last successful delivery of any reply, epoch ms. A delivery after the last heartbeat means the turn has ended. */
  lastDelivered: number | null;
  /** Outbound messages whose delivery failed, newer than the last good delivery. */
  undelivered: number;
}

/** One exchange for metrics (D10): a waking inbound message and the first reply to it. */
export interface Exchange {
  session: string;
  id: string;
  /** Inbound order within the session; transcripts name messages by it (D16). */
  seq: number;
  channel: string | null;
  kind: string;
  /** Arrival, ISO. */
  at: string;
  /** Delivery of the first reply, ISO; null when nothing was delivered for it. */
  repliedAt: string | null;
}

/** Folders under `root` (up to `depth` levels) that hold both session databases, relative to `root`, sorted. */
export function findSessions(root: string, depth = 4): string[] {
  const out: string[] = [];
  const walk = (dir: string, left: number) => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    if (names.includes(INBOUND) && names.includes(OUTBOUND)) out.push(relative(root, dir).split(sep).join("/"));
    if (!left) return;
    for (const n of names) {
      if (n.startsWith(".") || n === "node_modules") continue;
      const p = join(dir, n);
      try { if (statSync(p).isDirectory()) walk(p, left - 1); } catch { /* vanished */ }
    }
  };
  walk(root, depth);
  return out.sort();
}

/** Opens a NanoClaw database read-only (D8): writes fail. */
export function open(file: string): Database.Database {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  db.pragma("query_only = ON");
  return db;
}

function tableExists(db: Database.Database, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

export class SessionReader {
  readonly root: string;

  constructor(root: string) { this.root = root; }

  sessions(): string[] { return existsSync(this.root) ? findSessions(this.root) : []; }

  /** The live state of one session (P1 D12). `now` is epoch ms. */
  snapshot(path: string, now = Date.now()): SessionSnapshot {
    const dir = join(this.root, path);
    const snap: SessionSnapshot = { path, claimed: 0, due: 0, retrying: 0, tool: null, heartbeat: null, lastDelivered: null, undelivered: 0 };
    try { snap.heartbeat = statSync(join(dir, HEARTBEAT)).mtimeMs; } catch { /* no heartbeat yet */ }

    const out = open(join(dir, OUTBOUND));
    let acks: Map<string, string>;
    try {
      acks = new Map((out.prepare("SELECT message_id, status FROM processing_ack").all() as Array<{ message_id: string; status: string }>)
        .map((r) => [r.message_id, r.status]));
      if (tableExists(out, "container_state")) {
        const row = out.prepare("SELECT current_tool FROM container_state WHERE id = 1").get() as { current_tool: string | null } | undefined;
        snap.tool = row?.current_tool ?? null;
      }
    } finally { out.close(); }
    for (const status of acks.values()) if (status === "processing") snap.claimed++;

    const inb = open(join(dir, INBOUND));
    try {
      const pending = inb.prepare(
        "SELECT id, process_after, tries FROM messages_in WHERE status = 'pending' AND \"trigger\" = 1 AND kind != 'system'",
      ).all() as Array<{ id: string; process_after: string | null; tries: number | null }>;
      for (const m of pending) {
        if (acks.has(m.id)) continue;
        if (m.process_after && Date.parse(m.process_after) > now) continue;
        snap.due++;
        if ((m.tries ?? 0) >= RETRY_BLOCKAGE_TRIES) snap.retrying++;
      }
      if (tableExists(inb, "delivered")) {
        const lastGood = inb.prepare("SELECT MAX(delivered_at) AS t FROM delivered WHERE status = 'delivered'").get() as { t: string | null };
        const failed = inb.prepare("SELECT COUNT(*) AS n FROM delivered WHERE status = 'failed' AND (? IS NULL OR delivered_at > ?)")
          .get(lastGood.t, lastGood.t) as { n: number };
        snap.undelivered = failed.n;
        if (lastGood.t) { const t = Date.parse(lastGood.t); if (!Number.isNaN(t)) snap.lastDelivered = t; }
      }
    } finally { inb.close(); }
    return snap;
  }

  /** Waking inbound messages since `since` (ISO) and their first delivered reply, for metrics (D10). */
  exchanges(path: string, since: string): Exchange[] {
    const dir = join(this.root, path);
    const inb = open(join(dir, INBOUND));
    let rows: Array<{ id: string; seq: number; kind: string; channel_type: string | null; timestamp: string }>;
    let delivered: Map<string, string>;
    try {
      rows = inb.prepare(
        "SELECT id, seq, kind, channel_type, timestamp FROM messages_in WHERE \"trigger\" = 1 AND kind != 'system' AND timestamp >= ? ORDER BY seq",
      ).all(since) as typeof rows;
      delivered = new Map((inb.prepare("SELECT message_out_id, delivered_at FROM delivered WHERE status = 'delivered'").all() as Array<{ message_out_id: string; delivered_at: string }>)
        .map((r) => [r.message_out_id, r.delivered_at]));
    } finally { inb.close(); }
    const out = open(join(dir, OUTBOUND));
    const first = new Map<string, string>();
    try {
      const replies = out.prepare("SELECT id, in_reply_to FROM messages_out WHERE in_reply_to IS NOT NULL ORDER BY seq").all() as Array<{ id: string; in_reply_to: string }>;
      for (const r of replies) {
        const at = delivered.get(r.id);
        if (!at) continue;
        const was = first.get(r.in_reply_to);
        if (!was || at < was) first.set(r.in_reply_to, at);
      }
    } finally { out.close(); }
    return rows.map((r) => ({ session: path, id: r.id, seq: r.seq, channel: r.channel_type, kind: r.kind, at: r.timestamp, repliedAt: first.get(r.id) ?? null }));
  }

  /** The Claude SDK session behind this NanoClaw session (`session_state`, key `continuation:claude`), or null. */
  transcriptId(path: string): string | null {
    const out = open(join(this.root, path, OUTBOUND));
    try {
      if (!tableExists(out, "session_state")) return null;
      const row = out.prepare("SELECT value FROM session_state WHERE key = 'continuation:claude'").get() as { value: string | null } | undefined;
      return row?.value ?? null;
    } finally { out.close(); }
  }

  /** Table layout found, for the first host run's log (P1 technical notes). */
  layout(path: string): Record<string, string[]> {
    const result: Record<string, string[]> = {};
    for (const file of [INBOUND, OUTBOUND]) {
      const db = open(join(this.root, path, file));
      try {
        for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>) {
          result[`${file}:${name}`] = (db.prepare(`SELECT name FROM pragma_table_info(?)`).all(name) as Array<{ name: string }>).map((c) => c.name);
        }
      } finally { db.close(); }
    }
    return result;
  }
}

/**
 * P1 D12: working = claimed, or due and unclaimed, or a tool in flight, or a heartbeat within the tail.
 * The tail ends early once a reply is delivered after the last heartbeat: the turn is over, so the light
 * goes out with the reply instead of ~20 s later. A mid-turn send is followed by more heartbeats and stays lit.
 */
export function isWorking(s: SessionSnapshot, now = Date.now(), tailMs = HEARTBEAT_TAIL_MS): boolean {
  const tail = s.heartbeat !== null && now - s.heartbeat <= tailMs && (s.lastDelivered === null || s.heartbeat > s.lastDelivered);
  return s.claimed > 0 || s.due > 0 || s.tool !== null || tail;
}
