import { useRef, useState, type ReactNode } from "react";
import { api, type AgentView, type HeaderProject, type SidebarChat, type SidebarData, type ApprovalItem } from "../lib/api.ts";
import { Glyph } from "./Glyph.tsx";
import { AlertTriangle } from "./AlertTriangle.tsx";
import { ProjectHeader } from "./ProjectHeader.tsx";
import { Window } from "./Window.tsx";
import { mainChat } from "../lib/main-chat.ts";
import { Promote } from "./Promote.tsx";
import { History } from "./History.tsx";


type Dialog =
  | { kind: "new-chat"; project: string }
  | { kind: "start-chat"; project: string }
  | { kind: "new-project" }
  | { kind: "rename-project"; project: string }
  | { kind: "delete-project"; project: string; updates: string[]; chats: string[] }
  | { kind: "rename-chat"; chat: SidebarChat }
  | { kind: "delete-chat"; chat: SidebarChat; /** A project's main chat, which goes by the project's name. */ main?: boolean }
  | { kind: "switches"; project: string }
  | { kind: "promote"; project: string }
  | { kind: "undo-promotion"; project: string }
  | { kind: "history"; project: string };

/** What an action answers with. A new project also names its first chat, which then opens (1.0.0 item 18). */
type Result = SidebarData | { projects: HeaderProject[]; chat?: string; sidebar?: SidebarData };

/**
 * 0.4.0 P3 sidebar (mockup 1): projects in Mainiak's drag order (D3). A project row opens its
 * first chat and the arrow beside it folds; inside, its other chats by latest message, then its updates with theirs. Unread dots and the waiting mark roll up on a folded
 * row (D7). ⚙ opens the project's switch header (P2 D25 = A); the footer panel is retired.
 * 1.0.0 item 17: standing chats open from the agent strip; `list` names an agent whose chats show here instead.
 */
export function Sidebar({ agents, current, onSelect, projects, allAgents, data, onData, onProjects, onError, foot, list = null, onList, approvals = [], onApprovals }: {
  agents: AgentView[]; current: string | null; onSelect: (id: string) => void;
  projects: HeaderProject[]; allAgents: string[]; data: SidebarData | null; onData: (d: SidebarData) => void;
  onProjects: (p: HeaderProject[]) => void; onError: (m: string) => void; foot: ReactNode; /** The agent whose chats show instead of the projects (held in the strip). */ list?: string | null; onList: (agent: string | null) => void; approvals?: ApprovalItem[]; onApprovals?: (project: string) => void;
}) {
  const [folded, setFolded] = useState<Record<string, boolean>>(() => { try { return JSON.parse(localStorage.getItem("tidal.folded") ?? "{}"); } catch { return {}; } });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  // 0.5.1: opening a chat takes seconds. The dialog closes at once, a row says so, and a failure shows as an error.
  const [making, setMaking] = useState<Array<{ key: number; project: string | null; name: string }>>([]);
  const make = (project: string | null, name: string, fn: () => Promise<Result>) => {
    const key = Date.now();
    setMaking((m) => [...m, { key, project, name }]);
    void run(fn).finally(() => setMaking((m) => m.filter((x) => x.key !== key)));
  };
  const makingRows = (project: string | null) => making.filter((m) => m.project === project).map((m) => <div key={m.key} className="making muted" role="status" data-testid="making">{m.name} · creating…</div>);
  // Archive and unarchive show at once and fall back if the server refuses.
  const [flips, setFlips] = useState<Record<string, boolean>>({});
  const flip = (key: string, archived: boolean, fn: () => Promise<SidebarData>) => {
    setFlips((f) => ({ ...f, [key]: archived }));
    void run(fn).finally(() => setFlips(({ [key]: _done, ...rest }) => rest));
  };
  // P3 6B: seen is kept on the server, the same on every device.
  const seen = data?.seen ?? {};
  const run = async (fn: () => Promise<Result>) => {
    try {
      const r = await fn();
      if ("order" in r) onData(r);
      else {
        onProjects(r.projects);
        if (r.sidebar) onData(r.sidebar);
        if (r.chat) onSelect(`pc:${r.chat}`);
      }
      return true;
    } catch (e) { onError((e as Error).message); return false; }
  };
  const fold = (p: string) => setFolded((f) => { const n = { ...f, [p]: !f[p] }; localStorage.setItem("tidal.folded", JSON.stringify(n)); return n; });
  const agentOf = (id: string) => agents.find((a) => a.id === id);

  const chatsOf = (p: string, archived = false) => (data?.chats ?? []).filter((c) => c.project === p && (flips[`c:${c.id}`] ?? c.archived) === archived).sort((a, b) => b.lastMessageAt - a.lastMessageAt);
  const unread = (c: SidebarChat) => c.id !== current?.slice(3) && c.lastMessageAt > (seen[c.id] ?? c.createdAt);
  const waiting = (c: SidebarChat) => agentOf(c.owner)?.light === "waiting";
  const updatesOf = (p: string) => projects.filter((x) => x.parent === p);
  const family = (p: string) => [p, ...updatesOf(p).map((u) => u.name)];
  const rollup = (p: string) => {
    const all = family(p).flatMap((n) => chatsOf(n));
    return { unread: all.some(unread), waiting: all.some(waiting) };
  };
  const archived = new Set((data?.archivedProjects ?? []).filter((p) => flips[`p:${p}`] !== false));
  for (const [k, v] of Object.entries(flips)) if (v && k.startsWith("p:")) archived.add(k.slice(2));
  const back = (data?.archivedProjects ?? []).filter((p) => flips[`p:${p}`] === false && !data?.order.includes(p));
  const order = (data ? [...data.order, ...back] : projects.filter((p) => !p.parent).map((p) => p.name)).filter((n) => !archived.has(n));

  const drop = (target: string) => {
    if (!dragging || dragging === target) return;
    const next = order.filter((n) => n !== dragging);
    next.splice(next.indexOf(target), 0, dragging);
    setDragging(null);
    void run(() => api.setSidebarOrder(next));
  };
  // Touch has no reliable HTML5 drag (Android long-press opens the browser menu): Move up / Move down in the ⋯ menu.
  const move = (p: string, by: -1 | 1) => {
    const i = order.indexOf(p);
    const j = i + by;
    if (i < 0 || j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    void run(() => api.setSidebarOrder(next));
  };

  const chatRow = (c: SidebarChat, name = c.name, under = c.owner, main = false) => (
    <div key={c.id} className={`c pc${current === `pc:${c.id}` ? " on" : ""}${c.frozen ? " frozen" : ""}`} data-testid={`chat-${c.name}`}>
      <button className="nm" onClick={() => onSelect(`pc:${c.id}`)}>
        {unread(c) && <i className="dot" aria-label="unread" />}{waiting(c) && <i className="wait" aria-label="waiting">…</i>}
        <span className="pc-name">{name}</span><small>{under}{c.frozen ? " · frozen" : ""}</small>
      </button>
      <Menu items={c.archived
        ? [["Unarchive", () => flip(`c:${c.id}`, false, () => api.chatAction(c.id, "unarchive"))], ["Delete…", () => setDialog({ kind: "delete-chat", chat: c })]]
        : [...(main ? [] : [["Rename…", () => setDialog({ kind: "rename-chat", chat: c })] as [string, () => void]]), ["Archive", () => flip(`c:${c.id}`, true, () => api.chatAction(c.id, "archive"))], ["Delete…", () => setDialog({ kind: "delete-chat", chat: c, main })]]} />
    </div>
  );

  const failedIn = (p: string) => projects.find((x) => x.name === p)?.switches.some((s) => s.mount === "failed" && s.state !== "off") ?? false;
  const projectRow = (p: string, update = false, isArchived = false) => {
    const r = rollup(p);
    const open = !folded[p];
    const profile = projects.find((x) => x.name === p)?.profile;
    // 1.0.0 item 18: an update has one chat, so its row is that chat. One that already had several still folds.
    const all = update ? [...chatsOf(p), ...chatsOf(p, true)] : [];
    const only = all.length === 1 && chatsOf(p).length === 1 ? all[0] : null;
    const bare = update && all.length === 0;
    const flat = !!only || bare;
    // A top-level project's row is its main chat; the arrow opens and closes the rest.
    const main = only ?? (update ? null : mainChat(p, chatsOf(p), projects));
    const others = chatsOf(p).filter((c) => update || c !== main);
    const inside = others.length > 0 || chatsOf(p, true).length > 0 || (!update && updatesOf(p).length > 0) || making.some((m) => m.project === p);
    const startChat = () => setDialog({ kind: "start-chat", project: p });
    const openRow = () => (main ? onSelect(`pc:${main.id}`) : !update && isArchived ? fold(p) : !isArchived && !making.some((m) => m.project === p) && startChat());
    const chatItems: Array<[string, () => void]> = !update && main ? [["New chat…", () => setDialog({ kind: "new-chat", project: p })]] : !update || (bare && !isArchived) ? [["Start its chat…", startChat]] : [];
    return (
      <div key={p} className={`proj${update ? " upd" : ""}`} draggable={!update && !isArchived} onDragStart={(e) => { e.dataTransfer?.setData("text/plain", p); setDragging(p); }} onDragEnd={() => setDragging(null)}
        onContextMenu={(e) => e.preventDefault()}
        onDragOver={(e) => { if (!update && dragging) e.preventDefault(); }} onDrop={() => drop(p)} data-testid={`project-${p}`}>
        <div className={`c prow${main ? ` pc${current === `pc:${main.id}` ? " on" : ""}${main.frozen ? " frozen" : ""}` : ""}`}>
          {!flat && (inside ? <button className="caret" onClick={() => fold(p)} aria-expanded={open} aria-label={`${open ? "Close" : "Open"} ${p}`} data-testid={`fold-${p}`}><svg viewBox="0 0 16 16" aria-hidden="true"><path d={open ? "M3 5.5l5 5 5-5" : "M5.5 3l5 5-5 5"} /></svg></button> : <span className="caret" />)}
          <button className="nm" onClick={flat || !update ? openRow : () => fold(p)}>
            {((main && unread(main)) || (!flat && !open && r.unread)) && <i className="dot" aria-label="unread" />}{((main && waiting(main)) || (!flat && !open && r.waiting)) && <i className="wait" aria-label="waiting">…</i>}
            <span className="pc-name">{p}</span>{profile && <span className="tag" title={profile}>{profile.split(" ")[0]}</span>}{(flat || !update) && <small>{main ? `${main.owner}${main.frozen ? " · frozen" : ""}` : "no chat"}</small>}
          </button>
          {!isArchived && <button className="ib gear" title="Agents and access" aria-label={`Switches for ${p}`} onClick={() => setDialog({ kind: "switches", project: p })} data-testid={`gear-${p}`}>⚙{failedIn(p) ? <i className="gear-alert" role="img" aria-label="an agent failed to connect" data-testid={`gear-alert-${p}`}><AlertTriangle size={12} /></i> : approvals.some((i) => i.project === p) && <i className="gear-dot" aria-label="approvals waiting" data-testid={`gear-dot-${p}`} />}</button>}
          <Menu items={isArchived
            ? [["Unarchive", () => flip(`p:${p}`, false, () => api.projectAction(p, "unarchive"))], ["History", () => setDialog({ kind: "history", project: p })], ["Delete…", () => void askDelete(p)]]
            : [...chatItems, ["History", () => setDialog({ kind: "history", project: p })], ["Rename…", () => setDialog({ kind: "rename-project", project: p })],
               profile ? ["Undo promotion…", () => setDialog({ kind: "undo-promotion", project: p })] : ["Promote…", () => setDialog({ kind: "promote", project: p })],
               ...(main ? [["Archive chat", () => flip(`c:${main.id}`, true, () => api.chatAction(main.id, "archive"))], ["Delete chat…", () => setDialog({ kind: "delete-chat", chat: main, main: !update })]] as Array<[string, () => void]> : []),
               ...(update ? [] : [
                 ...(order.indexOf(p) > 0 ? [["Move up", () => move(p, -1)] as [string, () => void]] : []),
                 ...(order.indexOf(p) >= 0 && order.indexOf(p) < order.length - 1 ? [["Move down", () => move(p, 1)] as [string, () => void]] : []),
                 ["Archive", () => flip(`p:${p}`, true, () => api.projectAction(p, "archive"))] as [string, () => void]]), ["Delete…", () => void askDelete(p)]]} />
        </div>
        {flat ? <div className="kids">{makingRows(p)}</div> : open && <div className="kids">
          {makingRows(p)}
          {others.map((c) => chatRow(c))}
          {!update && updatesOf(p).map((u) => projectRow(u.name, true, isArchived))}
          {chatsOf(p, true).length > 0 && <details className="arch"><summary className="muted">Archived chats ({chatsOf(p, true).length})</summary>{chatsOf(p, true).map((c) => chatRow(c))}</details>}
        </div>}
      </div>
    );
  };

  const dialogs = dialog && <SidebarDialog onError={onError} dialog={dialog} projects={projects} allAgents={allAgents} onClose={() => setDialog(null)} run={run} make={make} onProjects={onProjects} approvals={approvals} onApprovals={onApprovals && ((p: string) => { setDialog(null); onApprovals(p); })} />;

  const askDelete = async (p: string) => {
    try { setDialog({ kind: "delete-project", project: p, ...(await api.deleteImpact(p)) }); } catch (e) { onError((e as Error).message); }
  };

  // Item 17: one agent's chats, its standing chat first, then its project chats by latest message.
  const listed = list ? agentOf(list) : undefined;
  if (listed) {
    const own = (data?.chats ?? []).filter((c) => c.owner === listed.id && !(flips[`c:${c.id}`] ?? c.archived) && !archived.has(c.project) && !archived.has(projects.find((p) => p.name === c.project)?.parent ?? "")).sort((a, b) => b.lastMessageAt - a.lastMessageAt);
    return (
      <aside className="side" data-testid="agent-chats">
        <div className="top list-top">
          <button className="ib" aria-label="Back to projects" title="Back to projects" onClick={() => onList(null)} data-testid="list-back"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3L5 8l5 5" /></svg></button>
          <Glyph code={listed.glyph} light={listed.light} state={listed.state} unread={false} size="sm" /><b>{listed.id}</b>
        </div>
        <div className="tree">
          <div className={`c pc${current === listed.id ? " on" : ""}`}><button className="nm" onClick={() => onSelect(listed.id)} data-testid="list-standing">
            {listed.unread && <i className="dot" aria-label="unread" />}<span className="pc-name">Standing chat</span>
          </button></div>
          {own.map((c) => {
            const parent = projects.find((p) => p.name === c.project)?.parent;
            if (mainChat(c.project, chatsOf(c.project), projects) === c) return chatRow(c, c.project, "", true);
            // An update's one chat goes by the update's name (item 18).
            return parent && data?.chats.filter((x) => x.project === c.project).length === 1 ? chatRow(c, c.project, parent) : chatRow(c, c.name, c.project);
          })}
          {own.length === 0 && <p className="muted none">No project chats.</p>}
        </div>
        <div className="foot">{foot}</div>
        {dialogs}
      </aside>
    );
  }

  return (
    <aside className="side">
      <div className="tree">
        <div className="top sub"><span className="label">Projects</span><button className="ib" aria-label="New project" title="New project" onClick={() => setDialog({ kind: "new-project" })} data-testid="new-project">+</button></div>
        {order.map((p) => projectRow(p))}
        {makingRows(null)}
        {archived.size > 0 && <>
          <button className="link muted" onClick={() => setShowArchived((s) => !s)}>Archived projects ({archived.size})</button>
          {showArchived && [...archived].map((p) => projectRow(p, false, true))}
        </>}
      </div>
      <div className="foot">{foot}</div>
      {dialogs}
    </aside>
  );
}

function Menu({ items }: { items: Array<[string, () => void]> }) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // 0.4.2: near the bottom of the screen the list opens upward instead of running off it.
  const toggle = () => {
    const r = button.current?.getBoundingClientRect();
    if (r) setUp(window.innerHeight - r.bottom < items.length * 46 + 16 && r.top > window.innerHeight - r.bottom);
    setOpen((o) => !o);
  };
  return (
    <span className="menu">
      <button ref={button} className="ib" aria-label="More" onClick={toggle}>⋯</button>
      {open && <span className={`menu-list${up ? " up" : ""}`} onMouseLeave={() => setOpen(false)} data-testid="menu-list">
        {items.map(([label, fn]) => <button key={label} onClick={() => { setOpen(false); fn(); }}>{label}</button>)}
      </span>}
    </span>
  );
}

/** D2, D4, D8 dialogs: new chat (named here), new project, renames, typed deletes, and the switch header (D25 = A). */
function SidebarDialog({ dialog: d, projects, allAgents, onClose, run, make, onProjects, approvals, onApprovals, onError }: {
  onError: (e: string) => void; dialog: Dialog; projects: HeaderProject[]; allAgents: string[]; onClose: () => void;
  run: (fn: () => Promise<Result>) => Promise<boolean>;
  make: (project: string | null, name: string, fn: () => Promise<Result>) => void; onProjects: (p: HeaderProject[]) => void; approvals: ApprovalItem[]; onApprovals?: (project: string) => void;
}) {
  const header = "project" in d ? projects.find((p) => p.name === d.project) : undefined;
  const owners = header?.switches.filter((s) => s.state !== "off").map((s) => s.agent) ?? [];
  const [text, setText] = useState(d.kind === "rename-project" ? d.project : d.kind === "rename-chat" ? d.chat.name : "");
  const [owner, setOwner] = useState(owners[0] ?? "");
  const [parent, setParent] = useState("");
  // One request at a time: opening and wiring a chat can take seconds, and a second press made a second chat.
  const [busy, setBusy] = useState(false);
  const go = async (fn: () => Promise<Result>) => {
    if (busy) return;
    setBusy(true);
    try { if (await run(fn)) onClose(); } finally { setBusy(false); }
  };
  const start = (project: string | null, fn: () => Promise<Result>, name = text.trim()) => { make(project, name, fn); onClose(); };
  // 1.0.0 item 18: who can have a new project's first chat. In an update: its parent's agents first; one Off there cannot.
  const above = projects.find((p) => p.name === parent)?.switches ?? [];
  const firsts = [...above.filter((s) => s.state !== "off").map((s) => s.agent), ...allAgents.filter((a) => !above.some((s) => s.agent === a))];
  const first = firsts.includes(owner) ? owner : firsts[0] ?? "";
  const confirmName = d.kind !== "delete-chat" ? "" : d.main ? "Main chat" : d.chat.name;
  let body: ReactNode;
  const title = d.kind === "switches" ? d.project : d.kind === "new-chat" ? "New chat" : d.kind === "start-chat" ? `Start the chat of ${d.project}` : d.kind === "undo-promotion" ? `Undo the promotion of ${d.project}?` : d.kind === "new-project" ? "New project" : d.kind === "rename-project" ? "Rename project" : d.kind === "rename-chat" ? "Rename chat" : d.kind === "delete-project" ? `Delete ${d.project}?` : d.kind === "delete-chat" ? (d.main ? `Delete the main chat of ${d.chat.project}?` : `Delete "${d.chat.name}"?`) : "";
  let action: [string, () => void, boolean] | null = null;
  switch (d.kind) {
    case "switches":
      body = header ? <ProjectHeader project={header} parentName={header.parent} agents={allAgents} onProjects={onProjects} approvals={approvals} onApprovals={onApprovals} /> : <p className="muted">No such project.</p>;
      break;
    case "new-chat":
      body = owners.length
        ? <><label>Chat name<input autoFocus value={text} maxLength={80} onChange={(e) => setText(e.target.value)} data-testid="chat-name" /></label>
            <label>Agent<select value={owner} onChange={(e) => setOwner(e.target.value)}>{owners.map((a) => <option key={a}>{a}</option>)}</select></label>
            <p className="muted">The agent gets a short note: the chat, the project, its access and who else is on.</p></>
        : <p className="muted">No agent is switched on for {d.project}. Use ⚙ to add one first.</p>;
      if (owners.length) action = ["Create", () => start(d.project, () => api.newChat(d.project, owner, text)), !text.trim()];
      break;
    case "start-chat":
      body = owners.length
        ? <label>Agent<select value={owner} onChange={(e) => setOwner(e.target.value)} data-testid="chat-agent">{owners.map((a) => <option key={a}>{a}</option>)}</select></label>
        : <p className="muted">No agent is switched on for {d.project}. Use ⚙ to add one first.</p>;
      if (owners.length) action = ["Start", () => start(d.project, () => api.newChat(d.project, owner, header?.parent ? d.project.slice(0, 80) : "Main"), d.project), false];
      break;
    case "undo-promotion":
      body = <><p>The standard panel comes back with the slots it had, and everything written since. The spec stays in the project as spec.md, no longer shown as the panel.</p>
        <p className="muted">Promoting again later continues from that spec.</p></>;
      action = ["Undo promotion", () => void go(async () => { await api.undoPromotion(d.project); return api.projects(); }), false];
      break;
    case "new-project":
      body = <><label>Name<input autoFocus value={text} onChange={(e) => setText(e.target.value)} data-testid="project-name" /></label>
        <label>Inside<select value={parent} onChange={(e) => setParent(e.target.value)}><option value="">Top level (a project)</option>{projects.filter((p) => !p.parent).map((p) => <option key={p.name} value={p.name}>{p.name} (an update)</option>)}</select></label>
        <label>Agent<select value={first} onChange={(e) => setOwner(e.target.value)} data-testid="project-agent">{firsts.map((a) => <option key={a}>{a}</option>)}</select></label>
        <p className="muted">{parent ? "Its one chat opens with this agent." : "Its first chat opens with this agent."} Others join with ⚙.</p></>;
      action = ["Create", () => start(parent || null, () => api.newProject(text, parent || null, first)), !text.trim() || !first];
      break;
    case "rename-project":
      body = <label>New name for {d.project}<input autoFocus value={text} onChange={(e) => setText(e.target.value)} /></label>;
      action = ["Rename", () => void go(() => api.renameProject(d.project, text)), !text.trim() || text === d.project];
      break;
    case "rename-chat":
      body = <label>New name<input autoFocus value={text} maxLength={80} onChange={(e) => setText(e.target.value)} /></label>;
      action = ["Rename", () => void go(() => api.renameChat(d.chat.id, text)), !text.trim()];
      break;
    case "delete-project":
      body = <><p>The folder leaves the repo in one commit{d.updates.length ? `, with its updates: ${d.updates.join(", ")}` : ""}.{d.chats.length ? ` Chats deleted for good: ${d.chats.map((c) => `"${c}"`).join(", ")}.` : ""} Git history keeps the files.</p>
        <label>Type {d.project} to confirm<input autoFocus value={text} onChange={(e) => setText(e.target.value)} data-testid="confirm-text" /></label></>;
      action = ["Delete", () => void go(() => api.deleteProject(d.project, text)), text !== d.project];
      break;
    case "delete-chat":
      body = <><p>The chat and its history are gone for good, on both sides.{d.main ? " The project stays." : ""}</p>
        <label>Type {confirmName} to confirm<input autoFocus value={text} onChange={(e) => setText(e.target.value)} data-testid="confirm-text" /></label></>;
      action = ["Delete", () => void go(() => api.deleteChat(d.chat.id, d.chat.name)), text !== confirmName];
      break;
  }
  if (d.kind === "history") return <History project={d.project} onClose={onClose} />;
  if (d.kind === "promote") return <Promote project={d.project} header={header} onClose={onClose} onError={onError} />;
  const ready = action && !action[2] && !busy ? action[1] : null;
  return (
    <Window title={title} wide={d.kind === "switches"} className="projects-panel" testId="project-dialog" kind={d.kind} onClose={onClose} actions={<>
      <button onClick={onClose} data-testid="dialog-close">{action ? "Cancel" : "Done"}</button>
      {action && <button className={action[0] === "Delete" ? "danger" : "primary"} disabled={!ready} onClick={action[1]} data-testid="dialog-go">{busy ? "Working…" : action[0]}</button>}
    </>}>
      <div className="win-form" onKeyDown={(e) => { if (e.key === "Enter" && ready && action?.[0] !== "Delete" && (e.target as HTMLElement).tagName === "INPUT") { e.preventDefault(); ready(); } }}>{body}</div>
    </Window>
  );
}
