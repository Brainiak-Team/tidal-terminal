import { useLayoutEffect, useMemo, useRef } from "react";
import type { AgentView, ChatMessage, Message } from "../lib/api.ts";
import { latestPulse, seenBy } from "../lib/delivery.ts";
import { statusLabel } from "../lib/glyphs.ts";
import { Composer } from "./Composer.tsx";
import { Glyph } from "./Glyph.tsx";
import { MessageView } from "./Message.tsx";
import { SendPulse } from "./SendPulse.tsx";

/**
 * A standing chat (D17, D24). Header: the agent card only, glyph, light and state (D2). Messages live from the
 * stream; cards answered here or anywhere show the chosen button (D4).
 */
export function ChatView({ agent, identity, messages, loading, compact, touch, sideOpen, returnSends, onMenu, onToggleSide, onAgents, onChat, onPress, onSend, onRetry, project }: {
  agent: AgentView; identity: string; messages: ChatMessage[]; loading: boolean; compact: boolean; touch: boolean; sideOpen: boolean;
  /** 0.4.0 P3: a project chat. Frozen (owner Off or out, D11) and archived chats (D2) are readable, with no composer. */
  project?: { name: string; project: string; frozen: boolean; archived: boolean };
  returnSends: boolean;
  onMenu: () => void; onToggleSide: () => void; onAgents: () => void; onChat: () => void; onPress: (m: Message, button: string) => Promise<void>;
  onSend: (text: string) => void; onRetry: (m: ChatMessage) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const section = useRef<HTMLElement>(null);
  const stick = useRef(true);
  const { pulse, id: pulseId } = latestPulse(messages);
  const isSeen = useMemo(() => seenBy(agent.id), [agent.id]);

  // D11: on touch the composer floats over the list; the list keeps room for it so the last message clears the pill.
  useLayoutEffect(() => {
    const el = section.current, composer = el?.querySelector<HTMLElement>(".composer.touch");
    if (!el || !composer || typeof ResizeObserver === "undefined") return;
    const room = () => {
      const bottom = el.getBoundingClientRect().bottom;
      const tops = [composer, ...composer.querySelectorAll<HTMLElement>(".compose,.sw")].map((x) => x.getBoundingClientRect().top);
      el.style.setProperty("--composer-h", `${Math.ceil(bottom - Math.min(...tops))}px`);
      // The room changed under the list: a list that followed the newest message keeps following it.
      if (stick.current && list.current) list.current.scrollTop = list.current.scrollHeight;
    };
    const ro = new ResizeObserver(room);
    room();
    ro.observe(composer);
    return () => ro.disconnect();
  }, [touch, agent.id]);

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
    <section ref={section} className="chat" aria-label={project ? `Project chat ${project.name}` : `Standing chat with ${agent.id}`}>
      <header className="bar">
        {compact
          ? <button className="ib" onClick={onMenu} aria-label="Agents" data-testid="menu"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4h12M2 8h12M2 12h12" /></svg></button>
          : <button className="ib side-toggle" onClick={onToggleSide} aria-label={sideOpen ? "Hide sidebar" : "Show sidebar"} title={sideOpen ? "Hide sidebar" : "Show sidebar"}>
              <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2" /><path d="M6 2.5v11" /></svg>
            </button>}
        <Glyph code={agent.glyph} light={agent.light} state={agent.state} />
        <div className="ttl">
          <b>{project ? project.name : label}</b>
          <small>{project ? `${project.project} · ${agent.id} · ${project.archived ? "archived" : project.frozen ? "frozen" : statusLabel(agent)}` : `standing chat · ${statusLabel(agent)}`}</small>
        </div>
      </header>
      <SendPulse pulse={pulse} id={pulseId} />
      {!touch && <div className="glow" aria-hidden="true" data-testid="glow" />}
      <div className="msgs" ref={list} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        {loading && !messages.length && <div className="empty label">loading</div>}
        {!loading && !messages.length && <div className="empty label">no messages yet</div>}
        {messages.map((m) => (
          <MessageView key={m.id} message={m} identity={identity} agent={agent.id} glyph={agent.glyph} isSeen={isSeen} chosen={chosen.get(m.id) ?? null} onPress={onPress} onRetry={onRetry} />
        ))}
      </div>
      {project && (project.archived || project.frozen)
        ? <div className="frozen-note muted" data-testid="chat-frozen">{project.archived ? "Archived: readable, no new messages. Unarchive from the sidebar." : `Frozen: ${agent.id} is Off or out of ${project.project}. Readable until switched back on.`}</div>
        : <Composer key={`${agent.id}/${agent.chat}`} identity={identity} chat={agent.chat} label={label} touch={touch} returnSends={returnSends} sending={pulse === "sending"} onSend={onSend} onAgents={onAgents} onChat={onChat} />}
    </section>
  );
}
