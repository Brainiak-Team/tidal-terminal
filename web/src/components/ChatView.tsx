import { useLayoutEffect, useMemo, useRef } from "react";
import type { AgentView, Message } from "../lib/api.ts";
import { LIGHT_LABEL } from "../lib/glyphs.ts";
import { Composer } from "./Composer.tsx";
import { Glyph } from "./Glyph.tsx";
import { MessageView } from "./Message.tsx";

/**
 * A standing chat (D17, D24). Header: the agent card only, glyph, light and state (D2). Messages live from the
 * stream; cards answered here or anywhere show the chosen button (D4).
 */
export function ChatView({ agent, identity, messages, loading, compact, touch, sideOpen, onMenu, onToggleSide, onAgents, onChat, onPress }: {
  agent: AgentView; identity: string; messages: Message[]; loading: boolean; compact: boolean; touch: boolean; sideOpen: boolean;
  onMenu: () => void; onToggleSide: () => void; onAgents: () => void; onChat: () => void; onPress: (m: Message, button: string) => Promise<void>;
}) {
  const list = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const chosen = useMemo(() => {
    const out = new Map<string, string>();
    for (const m of messages) {
      if (m.card?.chosen) out.set(m.id, m.card.chosen);
      if (m.press) out.set(m.press.messageId, m.press.button);
    }
    return out;
  }, [messages]);

  // Follow new messages while the reader is at the bottom; leave them be while they scroll back.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);
  useLayoutEffect(() => { stick.current = true; }, [agent.id]);

  const label = `# ${agent.id}`;
  return (
    <section className="chat" aria-label={`Standing chat with ${agent.id}`}>
      <header className="bar">
        {compact
          ? <button className="ib" onClick={onMenu} aria-label="Agents" data-testid="menu"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4h12M2 8h12M2 12h12" /></svg></button>
          : <button className="ib side-toggle" onClick={onToggleSide} aria-label={sideOpen ? "Hide sidebar" : "Show sidebar"} title={sideOpen ? "Hide sidebar" : "Show sidebar"}>
              <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2" /><path d="M6 2.5v11" /></svg>
            </button>}
        <Glyph code={agent.glyph} light={agent.light} />
        <div className="ttl">
          <b>{label}</b>
          <small>standing chat · {LIGHT_LABEL[agent.light]}</small>
        </div>
      </header>
      <div className="msgs" ref={list} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        {loading && !messages.length && <div className="empty label">loading</div>}
        {!loading && !messages.length && <div className="empty label">no messages yet</div>}
        {messages.map((m) => (
          <MessageView key={m.id} message={m} identity={identity} agent={agent.id} chosen={chosen.get(m.id) ?? null} onPress={onPress} />
        ))}
      </div>
      <Composer key={agent.id} identity={identity} chat={agent.chat} label={label} touch={touch} onAgents={onAgents} onChat={onChat} />
    </section>
  );
}
