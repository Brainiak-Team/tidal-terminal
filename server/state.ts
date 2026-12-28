import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Interface state (D63): strip order, switch states, allowlists, settings, drafts. Part A holds settings only;
 * later releases add their tables as new migrations. The metrics log shares the file.
 */
const migrations: string[] = [
  `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);`,
  `CREATE TABLE metric_events (
     id INTEGER PRIMARY KEY,
     at INTEGER NOT NULL,
     channel TEXT NOT NULL,
     identity TEXT NOT NULL,
     kind TEXT NOT NULL,
     exchange TEXT,
     tokens INTEGER,
     ok INTEGER NOT NULL DEFAULT 1,
     detail TEXT
   );
   CREATE INDEX metric_events_at ON metric_events(at);`,
  `CREATE TABLE gate_log (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, peer TEXT, login TEXT, path TEXT, reason TEXT NOT NULL);`,
  // Release 2 (D9): send timings. On "out", the daemon's chat.send call; on "delivered", the time since the send.
  `ALTER TABLE metric_events ADD COLUMN ms INTEGER;`,
  // 0.3.1 (Q2): where an "out" was sent from, "page" or "other".
  `ALTER TABLE metric_events ADD COLUMN source TEXT;`,
  // 0.4.0 P2 D9: switch states live here only. A row is an agent's own state in a project; an inherited agent in an
  // update has no row while it follows the parent (D10). `tightened` marks a tightening flip not yet handled by sync (D6).
  `CREATE TABLE switches (
     project TEXT NOT NULL,
     agent TEXT NOT NULL,
     state TEXT NOT NULL CHECK (state IN ('direct', 'approval', 'readonly', 'off')),
     updated_at INTEGER NOT NULL,
     PRIMARY KEY (project, agent)
   );
   CREATE TABLE switch_marks (agent TEXT NOT NULL, project TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (agent, project));`,
  // 0.4.0 P2 D2: what the server last wrote to each mirror (git blob ids; hash null = not in the repo). `pending` holds
  // the agent version waiting in the queue ("" = a pending delete). Queue items are routed here for P5 (D7, D6).
  `CREATE TABLE mirror_files (agent TEXT NOT NULL, path TEXT NOT NULL, hash TEXT, pending TEXT, PRIMARY KEY (agent, path));
   CREATE TABLE queue_items (
     id INTEGER PRIMARY KEY,
     agent TEXT NOT NULL,
     project TEXT NOT NULL,
     kind TEXT NOT NULL,
     reason TEXT NOT NULL,
     files TEXT NOT NULL,
     status TEXT NOT NULL,
     at INTEGER NOT NULL
   );`,
  // 0.4.0 P2 D12–D13: per-agent mirror mount setup.
  `CREATE TABLE agent_mounts (agent TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('requested', 'restart', 'ready')), at INTEGER NOT NULL);`,
  // 0.4.0 P3 D1–D4: project chats (id = the work identity's Ghostly chat; agent_chat = the owner's side), the sidebar
  // drag order (D3), and archived projects with the switch states to restore (D4).
  `CREATE TABLE project_chats (
     id TEXT PRIMARY KEY,
     project TEXT NOT NULL,
     owner TEXT NOT NULL,
     name TEXT NOT NULL,
     agent_chat TEXT NOT NULL,
     archived INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL
   );
   CREATE TABLE sidebar_order (project TEXT PRIMARY KEY, pos INTEGER NOT NULL);
   CREATE TABLE archived_projects (project TEXT PRIMARY KEY, switches TEXT NOT NULL, at INTEGER NOT NULL);`,
  // 10 · 0.4.0 P4: guest channels, guest calls, and how far each watched chat has been read. P3 6B: seen per chat.
  `CREATE TABLE guest_channels (
     project TEXT NOT NULL, agent TEXT NOT NULL, chat TEXT NOT NULL, agent_chat TEXT NOT NULL,
     last_activity INTEGER NOT NULL, cleared INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (project, agent)
   );
   CREATE TABLE guest_calls (
     id INTEGER PRIMARY KEY AUTOINCREMENT, chat TEXT NOT NULL, project TEXT NOT NULL, message TEXT NOT NULL, guest TEXT NOT NULL,
     by_owner INTEGER NOT NULL, state TEXT NOT NULL, text TEXT NOT NULL, reply TEXT, reply_message TEXT, linked INTEGER,
     queued_behind TEXT, created_at INTEGER NOT NULL
   );
   CREATE TABLE guest_seen (chat TEXT PRIMARY KEY, last INTEGER NOT NULL);
   CREATE TABLE chat_seen (chat TEXT PRIMARY KEY, at INTEGER NOT NULL);`,
  // 0.4.0 P5 (6A, assumed under the bypass directive): the P2 queue carries the reject reason.
  `ALTER TABLE queue_items ADD COLUMN note TEXT;`,
  // 0.5.0 part 1: what Mainiak decides about a panel (slot count, featured, locked) and its changed marks. Content is files.
  `CREATE TABLE panel_slots (
     project TEXT NOT NULL, file TEXT NOT NULL, featured INTEGER NOT NULL DEFAULT 0, locked INTEGER NOT NULL DEFAULT 0,
     updated_at INTEGER NOT NULL, updated_by TEXT, changed_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (project, file));
   CREATE TABLE panel_settings (project TEXT PRIMARY KEY, slots INTEGER NOT NULL DEFAULT 5, seen_at INTEGER NOT NULL DEFAULT 0, quiet INTEGER NOT NULL DEFAULT 0);`,
  // 0.5.0 part 2: promotion to the Fabrication panel. Mainiak only, so it lives here and not in an agent-writable file.
  `ALTER TABLE panel_settings ADD COLUMN category TEXT;`,
  // 1.0.0: a top-level project's main chat stays the same one for as long as the project exists.
  `ALTER TABLE project_chats ADD COLUMN main INTEGER NOT NULL DEFAULT 0;`,
];

export type Db = Database.Database;

/** The schema version a fresh or migrated database ends at. */
export const SCHEMA_VERSION = migrations.length;

export function openDb(file: string): Db {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  const version = db.pragma("user_version", { simple: true }) as number;
  for (let v = version; v < migrations.length; v++) {
    db.transaction(() => {
      db.exec(migrations[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}

export class Settings {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }

  get<T>(key: string): T | undefined {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : undefined;
  }

  set(key: string, value: unknown): void {
    this.db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(key, JSON.stringify(value), Date.now());
  }
}
