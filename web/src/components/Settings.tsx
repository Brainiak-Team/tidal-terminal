import { Window } from "./Window.tsx";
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
      {touch && (
        <label className="switch-row">
          <span>Return sends<small>With a keyboard attached: Return sends, Shift+Return adds a line</small></span>
          <input type="checkbox" role="switch" className="tog" checked={settings.returnSends} onChange={(e) => onChange({ returnSends: e.target.checked })} data-testid="return-sends" />
        </label>
      )}
    </Window>
  );
}
