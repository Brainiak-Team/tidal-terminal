import { useCallback, useEffect, useState } from "react";

/**
 * Release 0 shell (D2): status, a raw chat and a send box, nothing more. It proves the server end to end and is
 * thrown away in release 1. No styling on purpose.
 */
interface IdentityStatus { id: string; profile: string; daemon: string; connected: boolean; restarts: number; lastError: string | null }
interface ChatSummary { id: string; name: string | null; live: boolean; lastMessageAt: number | null; pairing: string | null }
interface Message { id: string; chat: string; from: string; text: string; timestamp: number; delivery: string | null; nick: string | null }
type StreamMessage =
  | { type: "status"; identities: IdentityStatus[] }
  | { type: "chat"; identity: string; chat: string; messages: Message[] };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? res.statusText);
  return body as T;
}

export function App() {
  const [identities, setIdentities] = useState<IdentityStatus[]>([]);
  const [stream, setStream] = useState<"connecting" | "open" | "closed">("connecting");
  const [identity, setIdentity] = useState<string>("");
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [chat, setChat] = useState<string>("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let done = false;
    const open = () => {
      setStream("connecting");
      ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
      ws.onopen = () => setStream("open");
      ws.onclose = () => { setStream("closed"); if (!done) retry = setTimeout(open, 2000); };
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data) as StreamMessage;
        if (m.type === "status") setIdentities(m.identities);
        if (m.type === "chat") window.dispatchEvent(new CustomEvent("tidal-chat", { detail: m }));
      };
    };
    open();
    return () => { done = true; if (retry) clearTimeout(retry); ws?.close(); };
  }, []);

  useEffect(() => {
    if (!identity && identities.length) setIdentity(identities[0].id);
  }, [identities, identity]);

  const connected = identities.find((i) => i.id === identity)?.connected ?? false;
  useEffect(() => {
    if (!identity || !connected) return;
    api<{ chats: ChatSummary[] }>(`/api/identities/${identity}/chats`).then((r) => {
      setChats(r.chats);
      setChat((c) => c || r.chats[0]?.id || "");
    }, (e: Error) => setError(e.message));
  }, [identity, connected]);

  const load = useCallback(() => {
    if (!identity || !chat) { setMessages([]); return; }
    api<{ messages: Message[] }>(`/api/identities/${identity}/chats/${encodeURIComponent(chat)}/history`).then((r) => setMessages(r.messages), (e: Error) => setError(e.message));
  }, [identity, chat]);
  useEffect(load, [load, connected]);

  useEffect(() => {
    const on = (e: Event) => {
      const m = (e as CustomEvent<Extract<StreamMessage, { type: "chat" }>>).detail;
      if (m.identity === identity && m.chat === chat) setMessages(m.messages);
    };
    window.addEventListener("tidal-chat", on);
    return () => window.removeEventListener("tidal-chat", on);
  }, [identity, chat]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    try {
      await api(`/api/identities/${identity}/chats/${encodeURIComponent(chat)}/send`, { method: "POST", body: JSON.stringify({ text }) });
      setText("");
      setError(null);
    } catch (err) { setError((err as Error).message); }
  };

  return (
    <main>
      <h1>Tidal Terminal — release 0</h1>
      <section>
        <h2>Status</h2>
        <p>Stream: {stream}</p>
        <table>
          <thead><tr><th>Identity</th><th>Profile</th><th>Daemon</th><th>Connected</th><th>Restarts</th><th>Last error</th></tr></thead>
          <tbody>
            {identities.map((i) => (
              <tr key={i.id}><td>{i.id}</td><td>{i.profile}</td><td>{i.daemon}</td><td>{i.connected ? "yes" : "no"}</td><td>{i.restarts}</td><td>{i.lastError || "—"}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
      <section>
        <h2>Chat</h2>
        <label>Identity{" "}
          <select value={identity} onChange={(e) => { setIdentity(e.target.value); setChat(""); setChats([]); }}>
            {identities.map((i) => <option key={i.id} value={i.id}>{i.id}</option>)}
          </select>
        </label>{" "}
        <label>Chat{" "}
          <select value={chat} onChange={(e) => setChat(e.target.value)}>
            {chats.map((c) => <option key={c.id} value={c.id}>{c.name ?? c.id}{c.live ? " (live)" : ""}</option>)}
          </select>
        </label>
        <ol data-testid="messages">
          {messages.map((m) => (
            <li key={m.id}>
              <code>{new Date(m.timestamp).toLocaleTimeString()}</code> <b>{m.nick ?? m.from.slice(0, 8)}</b>: {m.text}
              {m.delivery ? <i> [{m.delivery}]</i> : null}
            </li>
          ))}
        </ol>
        <form onSubmit={send}>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Message" size={60} disabled={!chat} />{" "}
          <button type="submit" disabled={!chat || !text.trim()}>Send</button>
        </form>
        {error ? <p role="alert">Error: {error}</p> : null}
      </section>
    </main>
  );
}
