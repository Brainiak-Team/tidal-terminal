import Database from "better-sqlite3";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Fixture NanoClaw session (layout surveyed from a live session, Dec 19 2026). Writable here; the server only ever
 * opens these read-only.
 */
export function makeSession(root: string, path: string) {
  const dir = join(root, path);
  mkdirSync(dir, { recursive: true });
  const inb = new Database(join(dir, "inbound.db"));
  inb.exec(`
    CREATE TABLE messages_in (id TEXT PRIMARY KEY, seq INTEGER UNIQUE, kind TEXT NOT NULL, timestamp TEXT NOT NULL,
      status TEXT DEFAULT 'pending', process_after TEXT, recurrence TEXT, series_id TEXT, tries INTEGER DEFAULT 0,
      trigger INTEGER NOT NULL DEFAULT 1, platform_id TEXT, channel_type TEXT, thread_id TEXT, content TEXT NOT NULL,
      source_session_id TEXT, on_wake INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE delivered (message_out_id TEXT PRIMARY KEY, platform_message_id TEXT, status TEXT NOT NULL DEFAULT 'delivered', delivered_at TEXT NOT NULL);
  `);
  const out = new Database(join(dir, "outbound.db"));
  out.exec(`
    CREATE TABLE messages_out (id TEXT PRIMARY KEY, seq INTEGER UNIQUE, in_reply_to TEXT, timestamp TEXT NOT NULL,
      deliver_after TEXT, recurrence TEXT, kind TEXT NOT NULL, platform_id TEXT, channel_type TEXT, thread_id TEXT, content TEXT NOT NULL);
    CREATE TABLE processing_ack (message_id TEXT PRIMARY KEY, status TEXT NOT NULL, status_changed TEXT NOT NULL);
    CREATE TABLE session_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE container_state (id INTEGER PRIMARY KEY CHECK (id = 1), current_tool TEXT, tool_declared_timeout_ms INTEGER, tool_started_at TEXT, updated_at TEXT NOT NULL);
  `);
  let seq = 0;
  return {
    dir,
    inbound(id: string, o: { kind?: string; at?: string; status?: string; after?: string; tries?: number; trigger?: 0 | 1; channel?: string; platform?: string } = {}) {
      inb.prepare("INSERT INTO messages_in (id, seq, kind, timestamp, status, process_after, tries, trigger, channel_type, platform_id, content) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        .run(id, ++seq, o.kind ?? "chat-sdk", o.at ?? "2026-12-19T15:00:00.000Z", o.status ?? "pending", o.after ?? null, o.tries ?? 0, o.trigger ?? 1, o.channel ?? "slack", o.platform ?? null, "{}");
    },
    ack(id: string, status: string) {
      out.prepare("INSERT OR REPLACE INTO processing_ack VALUES (?,?,?)").run(id, status, "2026-12-19T15:00:01.000Z");
    },
    reply(id: string, to: string | null, delivered: { at: string; status?: string; message?: string } | null, platform: string | null = null) {
      out.prepare("INSERT INTO messages_out (id, seq, in_reply_to, timestamp, kind, platform_id, content) VALUES (?,?,?,?,?,?,?)").run(id, ++seq, to, "2026-12-19T15:00:02.000Z", "chat", platform, "{}");
      if (delivered) inb.prepare("INSERT INTO delivered (message_out_id, platform_message_id, status, delivered_at) VALUES (?,?,?,?)").run(id, delivered.message ?? null, delivered.status ?? "delivered", delivered.at);
    },
    tool(name: string | null) {
      out.prepare("INSERT OR REPLACE INTO container_state (id, current_tool, updated_at) VALUES (1, ?, ?)").run(name, "2026-12-19T15:00:00.000Z");
    },
    continuation(id: string) {
      out.prepare("INSERT OR REPLACE INTO session_state VALUES ('continuation:claude', ?, ?)").run(id, "2026-12-19T15:00:00.000Z");
    },
    heartbeat(atMs: number) {
      const f = join(dir, ".heartbeat");
      writeFileSync(f, "");
      utimesSync(f, atMs / 1000, atMs / 1000);
    },
    close() { inb.close(); out.close(); },
  };
}
