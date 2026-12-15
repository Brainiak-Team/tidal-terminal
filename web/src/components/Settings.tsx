import type { DeviceSettings } from "../lib/settings.ts";

/** The settings release 1 needs (§2): theme and reduced motion, for this device only. */
export function SettingsPanel({ settings, onChange, onClose }: { settings: DeviceSettings; onChange: (s: Partial<DeviceSettings>) => void; onClose: () => void }) {
  return (
    <div className="settings" role="dialog" aria-label="Settings">
      <div className="label">This device</div>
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
      <button className="done" onClick={onClose}>Done</button>
    </div>
  );
}
