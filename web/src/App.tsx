import { useCallback, useEffect, useMemo, useState } from "react";
import { Circuitry } from "./components/Circuitry.tsx";
import { ChatView } from "./components/ChatView.tsx";
import { Panel } from "./components/Panel.tsx";
import { Drawer } from "./components/Drawer.tsx";
import { Glyph } from "./components/Glyph.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { Approvals } from "./components/Approvals.tsx";
import { SettingsPanel } from "./components/Settings.tsx";
import { Strip } from "./components/Strip.tsx";
import { api, openStream, type AgentView, type ChatMessage, type HeaderProject, type Message, type SidebarData, type ApprovalItem } from "./lib/api.ts";
import { standingName } from "../../server/panel-path.ts";
import { newPending, prune, withPending, type PendingSend } from "./lib/delivery.ts";
import { statusLabel } from "./lib/glyphs.ts";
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
  // D1: texts sent from here that history does not hold yet, per chat.
  const [pending, setPending] = useState<Record<string, PendingSend[]>>({});
  const [loading, setLoading] = useState(false);
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [side, setSide] = useState(true);
  // 0.5.0: the project panel, beside the chat on a laptop and a right drawer on a phone.
  const [panel, setPanel] = useState(() => innerWidth >= 1180); // narrower, it starts hidden so the chat keeps its room
  const [panelDrawer, setPanelDrawer] = useState(false);
  const [panelRev, setPanelRev] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 0.4.0 P2 B6: project headers (null = projects off on this server).
  const [projects, setProjects] = useState<{ projects: HeaderProject[]; agents: string[] } | null>(null);
  // 0.4.0 P3: the sidebar's chats, order and archive (null = no project chats on this server).
  const [sidebar, setSidebar] = useState<SidebarData | null>(null);
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [approvalsOpen, setApprovalsOpen] = useState<string | null>(null); // the project filter; "" = all projects
  const loadProjects = useCallback(() => {
    api.projects().then(setProjects, () => setProjects(null));
    api.approvals().then((r) => setApprovals(r.items), () => setApprovals([]));
    api.sidebar().then(setSidebar, () => setSidebar(null));
  }, []);
  useEffect(loadProjects, [loadProjects]);

  useEffect(() => openStream((m) => {
    if (m.type === "agents") { setIdentity(m.identity); setAgents(m.agents); }
    if (m.type === "projects") { loadProjects(); setPanelRev((n) => n + 1); }
    if (m.type === "chat") setChats((c) => ({ ...c, [`${m.identity}/${m.chat}`]: m.messages }));
  }, setLive), [loadProjects]);

  // First time: the first agent in his strip; after that, the last standing chat (§7).
  // A project chat ("pc:<id>") shows with its owner's card and the project chat's id (P3 D1).
  const projectChat = current?.startsWith("pc:") ? sidebar?.chats.find((c) => c.id === current.slice(3)) ?? null : null;
  const owner = projectChat ? agents.find((a) => a.id === projectChat.owner) : undefined;
  const agent = projectChat && owner ? { ...owner, chat: projectChat.id, unread: false } : agents.find((a) => a.id === current) ?? agents[0] ?? null;
  useEffect(() => {
    if (projectChat && (sidebar?.seen[projectChat.id] ?? 0) < projectChat.lastMessageAt) api.chatSeen(projectChat.id, projectChat.lastMessageAt).then(setSidebar, () => {});
  }, [projectChat?.id, projectChat?.lastMessageAt]);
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
  }, [identity, agent?.chat, live, agent?.state === "down"]);

  // P1 D9 unread: the open standing chat, while the page is visible, is seen; so is anything arriving in it.
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const on = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  useEffect(() => {
    if (!projectChat && agent?.unread && visible && live) api.seen(agent.id).catch(() => { /* next change retries */ });
  }, [agent?.id, agent?.unread, visible, live]);

  // History now holding a pending send replaces it; the daemon's delivery governs from there (D1).
  useEffect(() => {
    setPending((all) => {
      let changed = false;
      const out: Record<string, PendingSend[]> = {};
      for (const [k, list] of Object.entries(all)) {
        const kept = prune(list, chats[k] ?? []);
        if (kept !== list) changed = true;
        if (kept.length) out[k] = kept; else if (list.length) changed = true;
      }
      return changed ? out : all;
    });
  }, [chats]);

  const patchPending = (k: string, localId: string, patch: Partial<PendingSend>) =>
    setPending((all) => ({ ...all, [k]: (all[k] ?? []).map((p) => (p.localId === localId ? { ...p, ...patch } : p)) }));

  const post = async (k: string, id: string, chat: string, p: PendingSend) => {
    try {
      const r = await api.send(id, chat, p.text);
      patchPending(k, p.localId, { messageId: r.messageId, state: r.delivery ?? "sent" });
    } catch (e) {
      patchPending(k, p.localId, { state: "failed" });
      setError((e as Error).message);
    }
  };

  const send = (text: string) => {
    if (!identity || !agent || !key) return;
    const p = newPending(text, chats[key] ?? []);
    setPending((all) => ({ ...all, [key]: [...(all[key] ?? []), p] }));
    void post(key, identity, agent.chat, p);
  };

  // D6: a failed message. With a daemon id, the daemon sends it again; a POST that never reached it is posted again.
  const retry = async (m: ChatMessage) => {
    if (!identity || !key) return;
    const local = (pending[key] ?? []).find((p) => p.localId === m.id);
    if (local && !local.messageId) {
      patchPending(key, local.localId, { state: "sending" });
      void post(key, identity, m.chat || agent!.chat, local);
      return;
    }
    const messageId = local?.messageId ?? m.id;
    if (local) patchPending(key, local.localId, { state: "sending" });
    try { await api.retry(identity, m.chat || agent!.chat, messageId); } catch (e) {
      if (local) patchPending(key, local.localId, { state: "failed" });
      setError((e as Error).message);
    }
  };

  const shown = useMemo(() => (key ? withPending(chats[key] ?? [], pending[key] ?? []) : []), [key, chats, pending]);

  const select = useCallback((id: string) => {
    setCurrent(id);
    localStorage.setItem(LAST, id);
    setDrawer(false);
    setPanelDrawer(false);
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

  // A project chat shows its project's panel; a standing chat shows the agent's own (PRD D69), where projects are on.
  const panelProps = projectChat ? { project: projectChat.project } : agent && projects ? { project: standingName(agent.id), agent, projects: projects.projects } : null;
  const closeDrawer = useCallback(() => setDrawer(false), []);
  const closePanel = useCallback(() => setPanelDrawer(false), []);
  const compact = layout === "compact";
  const settingsButton = <button className="link" onClick={() => setSettingsOpen(true)}>Settings</button>;
  const conflicts = approvals.filter((i) => i.kind === "conflict").length;
  const approvalsButton = <button className="link" data-testid="approvals-open" onClick={() => setApprovalsOpen("")}>Approvals{approvals.length > 0 && <span className={`badge${conflicts ? " warn" : ""}`} data-testid="approvals-badge">{approvals.length}</span>}</button>;
  const foot = <>{settingsButton}{approvalsButton}<span className="mono muted">{live ? "live" : "reconnecting"}</span></>;
  const sideProps = {
    agents, current: projectChat ? current : agent?.id ?? null, onSelect: select, projects: projects?.projects ?? [], allAgents: projects?.agents ?? [],
    data: sidebar, onData: setSidebar, onProjects: (p: HeaderProject[]) => setProjects((x) => (x ? { ...x, projects: p } : x)), onError: setError, foot, approvals, onApprovals: (p: string) => setApprovalsOpen(p),
  };

  return (
    <div className={`app ${layout}${side || compact ? "" : " noside"}${panelProps && panel && !compact ? " haspanel" : ""}`}>
      {!compact && <Circuitry watch={`${agent?.id}/${side}/${agents.length}`} />}
      {!compact && <Strip agents={agents} current={agent?.id ?? null} onSelect={select} onReorder={reorder} />}
      {!compact && side && <Sidebar {...sideProps} />}
      {agent && identity ? (
        <ChatView
          agent={agent} identity={identity} messages={shown} loading={loading}
          compact={compact} touch={touch} sideOpen={side} returnSends={settings.returnSends} onSend={send} onRetry={(m) => void retry(m)}
          onMenu={() => setDrawer(true)} onToggleSide={() => setSide((s) => !s)}
          onPanel={panelProps ? () => (compact ? setPanelDrawer(true) : setPanel((p) => !p)) : undefined} panelOpen={compact ? panelDrawer : panel}
          onAgents={() => setDrawer(true)} onChat={closeDrawer} onPress={press}
          project={projectChat ? { id: projectChat.id, name: projectChat.name, project: projectChat.project, frozen: projectChat.frozen, archived: projectChat.archived } : undefined}
        />
      ) : (
        <section className="chat"><div className="empty label">{live ? "no standing chats configured" : "connecting"}</div></section>
      )}
      {panelProps && panel && !compact && <Panel {...panelProps} rev={panelRev} compact={false} onError={setError} onClose={closePanel} />}
      {panelProps && compact && <Drawer right label="Panel" open={panelDrawer} onClose={closePanel}><Panel {...panelProps} rev={panelRev} compact onError={setError} onClose={closePanel} /></Drawer>}
      {compact && (
        <Drawer open={drawer} onClose={closeDrawer}>
          <div className="dtop">
            <span className="label">Agents</span>
            <button className="ib" onClick={closeDrawer} aria-label="Close" data-testid="drawer-close"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg></button>
          </div>
          <Strip agents={agents} current={agent?.id ?? null} onSelect={select} variant="grid" />
          {projects ? <Sidebar {...sideProps} standing={false} /> : <div className="foot">{foot}</div>}
        </Drawer>
      )}
      {(error || !live) && <div className={`toast${error ? " err" : ""}`} role="status" onClick={() => setError(null)}>{error ?? "reconnecting"}</div>}
      {approvalsOpen !== null && <><div className="scrim top" onClick={() => setApprovalsOpen(null)} /><Approvals key={approvalsOpen} items={approvals} project={approvalsOpen} onItems={setApprovals} onClose={() => setApprovalsOpen(null)} onError={setError} /></>}
      {settingsOpen && <><div className="scrim top" onClick={() => setSettingsOpen(false)} /><SettingsPanel settings={settings} touch={touch} onChange={setSettings} onClose={() => setSettingsOpen(false)} /></>}
    </div>
  );
}
