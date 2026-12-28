import type { Mark } from "./marks.ts";

/**
 * Voice notes waiting for the server (0.5.1): a take is written to this device before it is sent and removed only
 * once the server has it, so a failed send, a chat switch or a closed page never loses it.
 */
export interface HeldNote { id: string; identity: string; chat: string; name: string; note: Blob }

const STORE = "notes";

function open(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "id" });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("storage is unavailable"));
  });
}

async function run<T>(name: string, mode: IDBTransactionMode, act: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open(name);
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const r = act(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(r.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("storage failed"));
    });
  } finally { db.close(); }
}

export const outbox = {
  put: (n: HeldNote) => run("tidal.outbox", "readwrite", (s) => s.put(n)).then(() => {}),
  remove: (id: string) => run("tidal.outbox", "readwrite", (s) => s.delete(id)).then(() => {}),
  all: () => run<HeldNote[]>("tidal.outbox", "readonly", (s) => s.getAll()),
};

/** 1.0.0 item 21: a recording not sent yet, one per chat; `id` is "<identity>/<chat>". */
export interface DraftNote { id: string; note: Blob; ms: number; /** Where in the conversation it began and ended (item 27). */ place?: Place }
export interface Place { t: number; from: Mark | null; /** Set once he stopped speaking: paused, held or left. */ to?: Mark | null }

// One at a time and in order: a chat opened again right after it was left waits for the note still being written.
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(act: () => Promise<T>): Promise<T> {
  const next = queue.then(act, act);
  queue = next.catch(() => {});
  return next;
}

export const draftNotes = {
  /** `make` may take a moment (a recorder closing its file); null keeps nothing new. */
  put: (make: () => Promise<DraftNote | null>) => inTurn(async () => { const n = await make(); if (n) await run("tidal.drafts", "readwrite", (s) => s.put(n)); }),
  remove: (id: string) => inTurn(async () => { await run("tidal.drafts", "readwrite", (s) => s.delete(id)); }),
  get: (id: string) => inTurn(() => run<DraftNote | undefined>("tidal.drafts", "readonly", (s) => s.get(id))),
};

const TEXTS = "tidal.drafts";
function texts(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(TEXTS) ?? "{}") as Record<string, string>; } catch { return {}; }
}
/** Text not sent yet, per chat, on this device. */
export const draftText = {
  get: (id: string): string => texts()[id] ?? "",
  set(id: string, text: string): void {
    const all = texts();
    if (text) all[id] = text; else delete all[id];
    try { localStorage.setItem(TEXTS, JSON.stringify(all)); } catch { /* storage is full or off: the text stays in the box */ }
  },
};
