import { useCallback, useEffect, useState } from "react";
import { Circuitry } from "./components/Circuitry.tsx";
import { ChatView } from "./components/ChatView.tsx";
import { Drawer } from "./components/Drawer.tsx";
import { Glyph } from "./components/Glyph.tsx";
import { SettingsPanel } from "./components/Settings.tsx";
import { Strip } from "./components/Strip.tsx";
import { api, openStream, type AgentView, type Message } from "./lib/api.ts";
import { LIGHT_LABEL } from "./lib/glyphs.ts";
import { useDeviceSettings, useLayout } from "./lib/settings.ts";

const LAST = "tidal.agent";

/**
 * Release 1 (§7): the agent strip and a standing chat with every agent. Laptop and tablet landscape: strip, sidebar
 * of standing chats, chat. Phone and tablet portrait: the chat full screen, agents in a button-opened drawer.
 */
export function App() {
  const [settings, setSettings] = useDeviceSettings();
  const { layout, touch } = useLayout();
  const [identity, setIdentity] = useState<string | null>(null);
  const [agents, setAgents] = useState<AgentView[]>([]);
  const [current, setCurrent] = useState<string | null>(() => localStorage.getItem(LAST));
  const [chats, setChats] = useState<Record<string, Message[]>>({});
  const [loading, setLoading] = useState(false);
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [side, setSide] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => openStream((m) => {
    if (m.type === "agents") { setIdentity(m.identity); setAgents(m.agents); }
    if (m.type === "chat") setChats((c) => ({ ...c, [`${m.identity}/${m.chat}`]: m.messages }));
  }, setLive), []);

  // First time: the first agent in his strip; after that, the last standing chat (§7).
  const agent = agents.find((a) => a.id === current) ?? agents[0] ?? null;
  const key = identity && agent ? `${identity}/${agent.chat}` : null;

  useEffect(() => {
    if (!identity || !agent || !live) return;
    let gone = false;
    setLoading(true);
    api.history(identity, agent.chat).then(
      (r) => { if (!gone) setChats((c) => ({ ...c, [`${identity}/${agent.chat}`]: r.messages })); },
      (e: Error) => { if (!gone) setError(e.message); },
    ).finally(() => { if (!gone) setLoading(false); });
    return () => { gone = true; };
  }, [identity, agent?.chat, live, agent?.light === "down"]);

  const select = useCallback((id: string) => {
    setCurrent(id);
    localStorage.setItem(LAST, id);
    setDrawer(false);
    setError(null);
  }, []);

  const reorder = (order: string[]) => {
    setAgents((list) => order.map((id) => list.find((a) => a.id === id)!).filter(Boolean));
    api.setOrder(order).catch((e: Error) => setError(e.message));
  };

  const press = async (m: Message, button: string) => {
    if (!identity) return;
    try { await api.press(identity, m.chat, m.id, button); } catch (e) { setError((e as Error).message); }
  };

  const closeDrawer = useCallback(() => setDrawer(false), []);
  const compact = layout === "compact";
  const settingsButton = <button className="link" onClick={() => setSettingsOpen(true)}>Settings</button>;

  return (
    <div className={`app ${layout}${side || compact ? "" : " noside"}`}>
      {!compact && <Circuitry watch={`${agent?.id}/${side}/${agents.length}`} />}
      {!compact && <Strip agents={agents} current={agent?.id ?? null} onSelect={select} onReorder={reorder} />}
      {!compact && side && (
        <aside className="side">
          <div className="top"><span className="label">Standing chats</span></div>
          <div className="tree">
            {agents.map((a) => (
              <button key={a.id} className={`c${a.id === agent?.id ? " on" : ""}`} onClick={() => select(a.id)}>
                <span className="nm"><Glyph code={a.glyph} light={a.light} size="sm" /># {a.id}</span>
                <span>{LIGHT_LABEL[a.light]}</span>
              </button>
            ))}
          </div>
          <div className="foot">{settingsButton}<span className="mono muted">{live ? "live" : "reconnecting"}</span></div>
        </aside>
      )}
      {agent && identity ? (
        <ChatView
          agent={agent} identity={identity} messages={(key && chats[key]) || []} loading={loading}
          compact={compact} touch={touch} sideOpen={side}
          onMenu={() => setDrawer(true)} onToggleSide={() => setSide((s) => !s)}
          onAgents={() => setDrawer(true)} onChat={closeDrawer} onPress={press}
        />
      ) : (
        <section className="chat"><div className="empty label">{live ? "no standing chats configured" : "connecting"}</div></section>
      )}
      {compact && (
        <Drawer open={drawer} onClose={closeDrawer}>
          <div className="dtop">
            <span className="label">Agents</span>
            <button className="ib" onClick={closeDrawer} aria-label="Close" data-testid="drawer-close"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg></button>
          </div>
          <Strip agents={agents} current={agent?.id ?? null} onSelect={select} variant="grid" />
          <div className="foot">{settingsButton}<span className="mono muted">{live ? "live" : "reconnecting"}</span></div>
        </Drawer>
      )}
      {(error || !live) && <div className={`toast${error ? " err" : ""}`} role="status" onClick={() => setError(null)}>{error ?? "reconnecting"}</div>}
      {settingsOpen && <><div className="scrim top" onClick={() => setSettingsOpen(false)} /><SettingsPanel settings={settings} onChange={setSettings} onClose={() => setSettingsOpen(false)} /></>}
    </div>
  );
}
