import { Window } from "./Window.tsx";
import { CORNER_RULES, type CornerRule } from "../lib/corner.ts";
import { play } from "../lib/sounds.ts";
import type { DeviceSettings } from "../lib/settings.ts";

/** This device only: theme and reduced motion (release 1), and on touch screens "Return sends" (D8). */
export function SettingsPanel({ settings, touch, onChange, onClose }: { settings: DeviceSettings; touch: boolean; onChange: (s: Partial<DeviceSettings>) => void; onClose: () => void }) {
  return (
    <Window title="Settings" className="settings" testId="settings" onClose={onClose} actions={<button className="done primary" onClick={onClose}>Done</button>}>
      <p className="muted">These apply to this device only.</p>
      <fieldset>
        <legend>Theme</legend>
        <div className="seg">
          {(["dark", "light"] as const).map((t) => (
            <button key={t} aria-pressed={settings.theme === t} className={settings.theme === t ? "on" : ""} onClick={() => onChange({ theme: t })}>{t === "dark" ? "Dark console" : "Light"}</button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Motion</legend>
        <div className="seg">
          {(["system", "reduce", "full"] as const).map((m) => (
            <button key={m} aria-pressed={settings.motion === m} className={settings.motion === m ? "on" : ""} onClick={() => onChange({ motion: m })}>{m === "system" ? "System" : m === "reduce" ? "Reduced" : "Full"}</button>
          ))}
        </div>
      </fieldset>
      {/* 1.0.0 item 15 */}
      <label className="switch-row">
        <span>Sound when I send</span>
        <input type="checkbox" role="switch" className="tog" checked={settings.soundSend} onChange={(e) => { onChange({ soundSend: e.target.checked }); if (e.target.checked) play("send"); }} data-testid="sound-send" />
      </label>
      <label className="switch-row">
        <span>Sound when a reply arrives<small>From any chat, while Tidal is open. In the background too, where the device allows it</small></span>
        <input type="checkbox" role="switch" className="tog" checked={settings.soundReply} onChange={(e) => { onChange({ soundReply: e.target.checked }); if (e.target.checked) play("reply"); }} data-testid="sound-reply" />
      </label>
      {touch && (
        <label className="switch-row">
          <span>Return sends<small>With a keyboard attached: Return sends, Shift+Return adds a line</small></span>
          <input type="checkbox" role="switch" className="tog" checked={settings.returnSends} onChange={(e) => onChange({ returnSends: e.target.checked })} data-testid="return-sends" />
        </label>
      )}
      {/* Item 27: here only until one rule is chosen. */}
      {touch && (
        <fieldset data-testid="corner-rules">
          <legend>Corner while a voice note records (experiment)</legend>
          <select value={settings.corner} aria-label="Corner rule" onChange={(e) => onChange({ corner: e.target.value as CornerRule })}>
            {CORNER_RULES.map((r) => <option key={r.id} value={r.id}>{r.id} · {r.name}</option>)}
          </select>
          <p className="muted">{CORNER_RULES.find((r) => r.id === settings.corner)?.says} Swipe down discards the voice note only while the box is empty.</p>
        </fieldset>
      )}
    </Window>
  );
}
