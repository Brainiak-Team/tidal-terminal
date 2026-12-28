import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { api, type Command } from "../lib/api.ts";
import { matching, typedCommand } from "../lib/commands.ts";
import { enterSends } from "../lib/delivery.ts";
import { clock, IDLE, step, VOICE_LIMIT_MS, voiceHold, type Effect, type Gesture, type Voice } from "../lib/gesture.ts";
import { draftText } from "../lib/outbox.ts";
import type { Mark } from "../lib/marks.ts";
import { canTranscribe, joined } from "../lib/transcribe.ts";
import { useVoice } from "../lib/voice.ts";
import { SendSwitcher } from "./SendSwitcher.tsx";

/**
 * The composer: text, attachments from a file picker (D7), voice notes (D5, D10). On touch screens sending is the
 * corner send-switcher (D48); on a laptop Enter sends and a hold-to-record button takes voice notes, sent by
 * dragging up from it (or Enter) and discarded by dragging down (or Escape).
 */
export function Composer({ identity, chat, label, touch, returnSends, sending, onSend, onVoice, onAgents, onChat, tags, newest, onBegan }: {
  identity: string; chat: string; label: string; touch: boolean;
  /** D8: on touch, Return sends only with this on. */
  returnSends: boolean;
  /** A text of mine is still sending (D3): the glow pulses. */
  sending: boolean;
  /** Hands the text to the chat as a pending send (D1); the chat posts it. */
  onSend: (text: string) => void;
  /** Hands a finished voice note to the chat, which keeps it until the server has it (0.5.1). */
  onVoice: (note: Blob, name: string) => void;
  onAgents: () => void; onChat: () => void;
  /** 0.4.0 P4 5.2: agents a tag may name here (switched on for the project). */
  tags?: string[];
  /** Item 27: the newest message as a mark, and word of when a note began (null: none in hand). */
  newest: () => Mark | null; onBegan: (t: number | null) => void;
}) {
  // 1.0.0 item 21: what is not sent yet stays with its chat on this device, text and recording.
  const draft = `${identity}/${chat}`;
  const [text, write] = useState(() => draftText.get(draft));
  const box = useRef(text);
  const setText = (t: string) => { box.current = t; write(t); draftText.set(draft, t); };
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const voice = useVoice(draft, onVoice, newest, (t) => setText(joined(box.current, t)));
  // Item 22: a swipe left does nothing while this Tidal has no transcription.
  const [transcribes, setTranscribes] = useState(false);
  useEffect(() => { let on = true; void canTranscribe().then((y) => { if (on) setTranscribes(y); }); return () => { on = false; }; }, []);
  const busyNote = voice.transcribing !== null;
  const recording = voice.voice.mode !== "off";
  useEffect(() => { onBegan(voice.began); return () => onBegan(null); }, [voice.began]);
  // 0.4.2: the tag list works from the keyboard (arrows, Enter or Tab, Escape) and each whole row picks.
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const typing = /(^|\s)@([\w-]*)$/.exec(text);
  const suggest = typing && tags && text !== dismissed ? tags.filter((t) => t.toLowerCase().startsWith(typing[2].toLowerCase())) : [];
  const current = Math.min(active, Math.max(0, suggest.length - 1));
  const pick = (t: string) => { setText(text.replace(/@[\w-]*$/, `@${t} `)); setActive(0); input.current?.focus(); };

  // Item 10: the `/` menu, loaded again each time it opens. It shares the tag list's keys; the two never show together.
  const [commands, setCommands] = useState<Command[]>([]);
  const typed = typedCommand(text), slash = typed !== null;
  useEffect(() => {
    if (!slash) return;
    let on = true;
    api.commands(identity, chat).then((r) => { if (on) setCommands(r.commands); }, () => { /* no list, no menu */ });
    return () => { on = false; };
  }, [slash, identity, chat]);
  const menu = slash && text !== dismissed ? matching(commands, typed) : [];
  const chosen = Math.min(active, Math.max(0, menu.length - 1));
  const choose = (c: Command) => { setText(`/${c.name} `); setActive(0); input.current?.focus(); };
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector(".on")?.scrollIntoView({ block: "nearest" }); }, [chosen, menu.length]);

  // D1: the box clears at once; the chat shows the message as pending and follows its delivery.
  const sendText = () => {
    const body = text.trim();
    if (!body) return;
    setError(null);
    setText("");
    onSend(body);
  };

  const attach = async (files: FileList | null) => {
    if (!files?.length) return;
    setError(null);
    try {
      for (const f of Array.from(files)) {
        setBusy(`sending ${f.name}`);
        await api.upload(identity, chat, f, f.name);
      }
    } catch (e) { setError((e as Error).message); } finally {
      setBusy(null);
      if (picker.current) picker.current.value = "";
    }
  };

  const act = (effect: Exclude<Effect, null | "radial">) => {
    if (effect === "send") sendText();
    if (effect === "agents") onAgents();
    if (effect === "chat") { onChat(); input.current?.focus(); }
    if (effect === "voice-start") voice.start();
    if (effect === "voice-pause") voice.pause();
    if (effect === "voice-send") voice.send();
    if (effect === "voice-discard") voice.discard();
    if (effect === "voice-transcribe" && transcribes) voice.transcribe();
  };

  const key = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const rows = suggest.length || menu.length;
    if (rows && !e.nativeEvent.isComposing) {
      const at = suggest.length ? current : chosen;
      const move = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      if (move) { e.preventDefault(); setActive((at + move + rows) % rows); return; }
      // A command typed in full needs no picking: Enter sends it.
      const whole = !suggest.length && e.key === "Enter" && menu[at].name.toLowerCase() === typed;
      if (!whole && ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab")) { e.preventDefault(); if (suggest.length) pick(suggest[at]); else choose(menu[at]); return; }
      if (e.key === "Escape") { e.preventDefault(); setDismissed(text); return; }
    }
    if (!enterSends({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing }, touch, returnSends)) return;
    e.preventDefault();
    sendText();
  };

  const status = voice.error ?? error ?? busy ?? (busyNote ? `transcribing ${clock(voice.transcribing! * 1000)}` : null);
  return (
    <div className={`composer${touch ? " touch" : ""}`}>
      {status && <div className={`cstatus${voice.error || error ? " err" : ""}`} role="status">{status}</div>}
      {suggest.length > 0 && (
        <div className="tag-suggest" data-testid="tag-suggest" role="listbox" aria-label="Tag an agent">
          {suggest.map((t, i) => (
            <button key={t} role="option" aria-selected={i === current} className={i === current ? "on" : undefined}
              onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setActive(i)} onClick={() => pick(t)}>@{t}</button>
          ))}
        </div>
      )}
      {menu.length > 0 && (
        <div ref={list} className="tag-suggest commands" data-testid="commands" role="listbox" aria-label="Commands">
          {menu.map((c, i) => (
            <button key={c.name} role="option" aria-selected={i === chosen} className={i === chosen ? "on" : undefined}
              onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setActive(i)} onClick={() => choose(c)}>
              <b>/{c.name}</b>{c.hint && <i>{c.hint}</i>}{c.description && <span>{c.description}</span>}
            </button>
          ))}
        </div>
      )}
      <div className={`compose${recording ? ` talk ${voice.voice.mode}${busyNote ? " busy" : ""}` : ""}`}>
        {/* Item 8: the box fills as the limit nears; the fill and its pulse stand still while paused (item 25). */}
        {recording && <div className="talk-fill" aria-hidden="true" data-testid="talk-fill" style={{ "--p": Math.min(1, voice.elapsed / VOICE_LIMIT_MS) } as CSSProperties}><i /></div>}
        <button className="ib attach" onClick={() => picker.current?.click()} aria-label="Attach files" title="Attach files">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>
        </button>
        <input ref={picker} type="file" multiple hidden onChange={(e) => void attach(e.target.files)} data-testid="file-input" />
        <textarea ref={input} rows={1} value={text} placeholder={touch && recording ? (voice.voice.mode === "recording" ? "Message" : voice.voice.mode === "paused" ? "Paused" : busyNote ? "Transcribing" : "Held") : `Message ${label}`} aria-label={`Message ${label}`}
          onChange={(e) => { setText(e.target.value); setActive(0); }} onKeyDown={key} />
        {(!touch || recording) && <RecordButton touch={touch} mode={voice.voice.mode} transcribes={transcribes} busy={busyNote} elapsed={voice.elapsed} onEffect={act} />}
        {!touch && <button className="primary send" onClick={sendText} disabled={!text.trim()}>Send</button>}
      </div>
      {touch && <SendSwitcher sending={sending} mode={voice.voice.mode} transcribes={transcribes} text={!!text.trim()} onEffect={act} />}
    </div>
  );
}

/** The recording pill, on the phone only while a note records (item 27). Laptop voice (§7): hold to record; stays on after release; drag up to send, down to discard, left to turn it into text (item 22); Enter, Escape and the left arrow too. A click pauses and goes on (1.0.0 item 25). */
function RecordButton({ touch, mode, transcribes, busy, elapsed, onEffect }: {
  touch: boolean; mode: Voice["mode"]; transcribes: boolean; busy: boolean; elapsed: number; onEffect: (e: Exclude<Effect, null | "radial">) => void;
}) {
  const recording = mode !== "off";
  const g = useRef<Gesture>(IDLE);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const [hint, setHint] = useState(false);
  const feed = (type: "down" | "move" | "up" | "tick" | "cancel", x: number, y: number) => {
    const [next, out] = step(g.current, { type, x, y, t: performance.now() }, recording);
    g.current = next;
    if (next.phase === "idle" && timer.current) { clearInterval(timer.current); timer.current = null; }
    // The machine's hold (it opens the radial on the glow) is what starts a note on this button.
    if (out === "radial") { g.current = voiceHold(x, y, performance.now()); onEffect("voice-start"); }
    else if (out === "pulse") { setHint(true); setTimeout(() => setHint(false), 1600); }
    else if (out === "voice-send" || out === "voice-discard" || out === "voice-pause" || out === "voice-transcribe") onEffect(out);
  };
  const down = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    feed("down", e.clientX, e.clientY);
    const { clientX: x, clientY: y } = e;
    timer.current = setInterval(() => feed("tick", x, y), 40);
  };
  const key = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!recording) return;
    if (e.key === "Enter") { e.preventDefault(); onEffect("voice-send"); }
    if (e.key === "Escape") { e.preventDefault(); onEffect("voice-discard"); }
    if (e.key === "ArrowLeft") { e.preventDefault(); onEffect("voice-transcribe"); }
  };
  const left = transcribes ? ", left to transcribe" : "";
  return (
    <button
      className={`rec-btn${recording ? ` rec ${mode}` : ""}`}
      data-testid="record"
      aria-label={recording ? "Voice note: click to pause or go on, drag up or Enter to send, drag down or Escape to discard" + (transcribes ? ", drag left or Left arrow to transcribe" : "") : "Hold to record a voice note"}
      title={recording ? mode === "held" ? `Drag up to send, down to discard${left}` : `Click to ${mode === "paused" ? "go on" : "pause"}, drag up to send, down to discard${left}` : "Hold to record"}
      onPointerDown={down}
      onPointerMove={(e) => feed("move", e.clientX, e.clientY)}
      onPointerUp={(e) => feed("up", e.clientX, e.clientY)}
      onPointerCancel={(e) => feed("cancel", e.clientX, e.clientY)}
      onKeyDown={key}
      onMouseDown={(e) => { if (touch) e.preventDefault(); /* the keyboard stays as it is */ }}
      onContextMenu={(e) => { if (touch) e.preventDefault(); }}
      onClick={(e) => { if (e.detail === 0) onEffect(recording ? "voice-pause" : "voice-start"); }}
    >
      {recording
        ? <span className="rec-time mono" role="timer"><i className="rec-dot" aria-hidden="true" />{clock(elapsed)}{!touch && <>{busy ? " · transcribing" : mode !== "recording" && ` · ${mode}`} <span className="arrows" aria-hidden="true">{transcribes && !busy ? "←" : ""}↑↓</span></>}</span>
        : <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="1.5" width="5" height="9" rx="2.5" /><path d="M3 8a5 5 0 0 0 10 0M8 13v2" /></svg>}
      {hint && <span className="hint">hold to record</span>}
    </button>
  );
}
