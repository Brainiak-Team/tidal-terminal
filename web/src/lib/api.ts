import type { StreamMessage } from "../../../server/app.ts";
import type { IdentityStatus, Message, MessageFile, Reaction } from "../../../server/ghostly/bridge.ts";
import type { AgentView } from "../../../server/standing.ts";

export type { AgentView, IdentityStatus, Message, MessageFile, Reaction, StreamMessage };
/** A message as the chat shows it: from history, or `local`, a send history does not hold yet (D1). */
export type ChatMessage = Message & { local?: boolean };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? body.message ?? res.statusText);
  return body as T;
}
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const chatPath = (identity: string, chat: string) => `/api/identities/${encodeURIComponent(identity)}/chats/${encodeURIComponent(chat)}`;

export const api = {
  agents: () => call<{ identity: string | null; agents: AgentView[] }>("/api/agents"),
  setOrder: (order: string[]) => call<{ order: string[] }>("/api/strip", json("PUT", { order })),
  seen: (agent: string) => call<{ ok: true }>(`/api/agents/${encodeURIComponent(agent)}/seen`, { method: "POST" }),
  history: (identity: string, chat: string) => call<{ messages: Message[] }>(`${chatPath(identity, chat)}/history?limit=200`),
  send: (identity: string, chat: string, text: string) => call<{ chat: string; messageId: string; delivery: string | null }>(`${chatPath(identity, chat)}/send`, json("POST", { text })),
  /** Sends a failed message of mine again under the same id (D6). */
  retry: (identity: string, chat: string, message: string) => call<{ chat: string; messageId: string }>(`${chatPath(identity, chat)}/messages/${encodeURIComponent(message)}/retry`, json("POST", {})),
  press: (identity: string, chat: string, message: string, button: string) => call<unknown>(`${chatPath(identity, chat)}/press`, json("POST", { message, button })),
  /** The raw bytes as the body; the name and the voice flag ride in the query (D5, D7). */
  upload: (identity: string, chat: string, file: Blob, name: string, voice = false) =>
    call<unknown>(`${chatPath(identity, chat)}/files?name=${encodeURIComponent(name)}${voice ? "&voice=1" : ""}`, {
      method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: file,
    }),
};

export function fileUrl(identity: string, file: MessageFile): string {
  return `/api/identities/${encodeURIComponent(identity)}/files/${encodeURIComponent(file.id)}?mime=${encodeURIComponent(file.mime)}&name=${encodeURIComponent(file.name)}`;
}

/** The browser stream: reconnects after a drop, and hands every message to `on`. Returns a stop function. */
export function openStream(on: (m: StreamMessage) => void, onState: (open: boolean) => void): () => void {
  let ws: WebSocket | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let done = false;
  const open = () => {
    ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    ws.onopen = () => onState(true);
    ws.onclose = () => { onState(false); if (!done) retry = setTimeout(open, 2000); };
    ws.onmessage = (e) => on(JSON.parse(e.data) as StreamMessage);
  };
  open();
  return () => { done = true; if (retry) clearTimeout(retry); ws?.close(); };
}
