import { useEffect, useState } from "react";
import { t } from "../i18n";
import {
  bindingFromEvent,
  DEFAULT_HOTKEYS,
  formatHotkey,
  HOTKEY_META,
  resolveHotkeys,
  type HotkeyAction,
  type HotkeyMap,
} from "../lib/hotkeys";
import "./HotkeySettings.css";

type HotkeySettingsProps = {
  hotkeys?: HotkeyMap;
  onChange: (next: HotkeyMap | undefined) => void;
};

export function HotkeySettings({ hotkeys, onChange }: HotkeySettingsProps) {
  const [recording, setRecording] = useState<HotkeyAction | null>(null);
  const resolved = resolveHotkeys(hotkeys);
  const hasCustom = !!hotkeys && Object.keys(hotkeys).length > 0;

  useEffect(() => {
    if (!recording) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecording(null);
        return;
      }
      const binding = bindingFromEvent(event);
      if (!binding) return;
      onChange({ ...(hotkeys ?? {}), [recording]: binding });
      setRecording(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recording, hotkeys, onChange]);

  return (
    <section className="hotkey-settings" aria-label={t("Горячие клавиши")}>
      <div className="hotkey-settings-head">
        <div>
          <h2>{t("Горячие клавиши")}</h2>
          <p>
            {t("Нажмите на сочетание, чтобы переназначить. Требуется Ctrl, Alt или функциональная клавиша.")}
          </p>
        </div>
        {hasCustom && (
          <button
            type="button"
            className="hotkey-reset-all"
            onClick={() => {
              setRecording(null);
              onChange(undefined);
            }}
          >
            {t("Сбросить")}
          </button>
        )}
      </div>
      <div className="hotkey-list">
        {HOTKEY_META.map((item) => {
          const isRecording = recording === item.action;
          const current = resolved[item.action] ?? DEFAULT_HOTKEYS[item.action];
          return (
            <div className="hotkey-row" key={item.action}>
              <div className="hotkey-info">
                <strong>{t(item.label)}</strong>
                <small>{t(item.description)}</small>
              </div>
              <button
                type="button"
                className={`hotkey-trigger${isRecording ? " recording" : ""}`}
                aria-pressed={isRecording}
                onClick={() => setRecording(isRecording ? null : item.action)}
              >
                {isRecording ? t("Нажмите клавиши…") : formatHotkey(current)}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
