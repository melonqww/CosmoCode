import { useEffect, useId, useRef, useState } from "react";
import { t } from "../i18n";
import {
  completionSoundVolume,
  defaultCompletionSound,
  importCompletionSound,
  listCompletionSounds,
  playCompletionSound,
  removeCompletionSound,
  stopCompletionSound,
  updateCompletionSound,
  type CompletionSoundPreference,
  type CustomCompletionSound,
} from "../lib/completionSounds";
import { CompletionSoundPicker, SoundGear } from "./CompletionSoundPicker";
import "./CompletionSoundSettings.css";
export function CompletionSoundSettings({
  value = defaultCompletionSound,
  onChange,
}: {
  value?: CompletionSoundPreference;
  onChange: (value: CompletionSoundPreference) => void;
}) {
  const volumeId = useId(),
    volume = completionSoundVolume(value.volume);
  const [custom, setCustom] = useState<CustomCompletionSound[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [editing, setEditing] = useState<string | null>(null),
    [name, setName] = useState(""),
    [replacement, setReplacement] = useState<File | null>(null);
  const input = useRef<HTMLInputElement>(null),
    replaceInput = useRef<HTMLInputElement>(null),
    nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true;
    void listCompletionSounds()
      .then((items) => {
        if (active) setCustom(items);
      })
      .catch(() => {
        if (active) setError(t("Не удалось загрузить звуки."));
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (editing) nameInput.current?.focus();
  }, [editing]);
  const presets = [
    { id: "soft", name: t("Мягкий сигнал") },
    { id: "click", name: t("Короткий щелчок") },
    { id: "notes", name: t("Две ноты") },
  ];
  const sounds = [...presets, ...custom.map((sound) => ({ ...sound, custom: true }))],
    missing = !sounds.some((s) => s.id === value.id),
    selectedCustom = custom.some((s) => s.id === value.id);
  function edit(id: string) {
    const sound = custom.find((s) => s.id === id);
    if (!sound) return;
    setEditing(id);
    setName(Array.from(sound.name).slice(0, 75).join(""));
    setReplacement(null);
    setError("");
  }
  async function upload(file: File) {
    setBusy(true);
    setError("");
    try {
      const sound = await importCompletionSound(file);
      setCustom((items) => [...items, sound]);
      onChange({ ...value, enabled: true, id: sound.id, volume });
      await playCompletionSound(sound.id, true, volume);
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!editing) return;
    setBusy(true);
    setError("");
    try {
      await removeCompletionSound(editing);
      setCustom((items) => items.filter((s) => s.id !== editing));
      if (value.id === editing) onChange({ ...value, id: "soft" });
      setEditing(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!editing) return;
    setBusy(true);
    setError("");
    try {
      const sound = await updateCompletionSound(editing, name, replacement ?? undefined);
      setCustom((items) => items.map((s) => (s.id === sound.id ? sound : s)));
      setEditing(null);
      setReplacement(null);
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="completion-sounds">
      <div className="setting-row">
        <div>
          <h2>{t("Звуки")}</h2>
          <p>{t("Сигнал завершения чата.")}</p>
        </div>
        <button
          type="button"
          className={"toggle " + (value.enabled ? "on" : "")}
          role="switch"
          aria-label={t("Звук завершения чата")}
          aria-checked={value.enabled}
          onClick={() => {
            onChange({ ...value, enabled: !value.enabled });
            if (value.enabled) void stopCompletionSound().catch(() => {});
          }}
        >
          <span />
        </button>
      </div>
      <div className="completion-sound-controls">
        <CompletionSoundPicker
          sounds={sounds}
          value={value.id}
          disabled={busy}
          onChange={(id) => {
            onChange({ ...value, id });
            setError("");
          }}
          onEdit={edit}
        />
        <button
          type="button"
          className="sound-icon"
          disabled={busy || missing}
          aria-label={t("Прослушать звук")}
          data-tooltip={t("Прослушать звук")}
          onClick={() => {
            setError("");
            void playCompletionSound(value.id, true, volume).catch((e) => setError(String(e)));
          }}
        >
          <svg
            viewBox="0 0 24 24"
            width="17"
            height="17"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden="true"
          >
            <path d="m9 5 10 7-10 7z" />
          </svg>
        </button>
        {selectedCustom && (
          <button
            type="button"
            className="sound-icon"
            disabled={busy}
            aria-label={t("Настроить звук")}
            data-tooltip={t("Настроить звук")}
            onClick={() => edit(value.id)}
          >
            <SoundGear />
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? t("Загрузка…") : t("Загрузить свой")}
        </button>
        <input
          ref={input}
          type="file"
          hidden
          accept=".wav,.mp3,.ogg,.m4a"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) void upload(file);
          }}
        />
      </div>
      <div className="completion-sound-volume">
        <label htmlFor={volumeId}>{t("Громкость")}</label>
        <input
          id={volumeId}
          type="range"
          min={0}
          max={200}
          step={1}
          value={volume}
          disabled={busy}
          aria-valuetext={`${volume}%`}
          onChange={(event) => {
            const next = completionSoundVolume(Number(event.target.value));
            onChange({ ...value, volume: next });
            if (next === 0) void stopCompletionSound().catch(() => {});
          }}
        />
        <output htmlFor={volumeId}>{volume}%</output>
      </div>{" "}
      {editing && (
        <div className="completion-sound-editor" role="group" aria-label={t("Настроить звук")}>
          <label htmlFor="completion-sound-name">
            {t("Название звука")}
            <span>{Array.from(name).length}/75</span>
          </label>
          <input
            ref={nameInput}
            id="completion-sound-name"
            value={name}
            disabled={busy}
            onChange={(e) => setName(Array.from(e.target.value).slice(0, 75).join(""))}
            onKeyDown={(e) => {
              if (e.key === "Escape" && !busy) setEditing(null);
            }}
          />
          <div className="sound-replace-row">
            <button type="button" disabled={busy} onClick={() => replaceInput.current?.click()}>
              {t("Заменить аудиофайл")}
            </button>
            <span title={replacement?.name}>{replacement?.name ?? t("Текущий аудиофайл сохранится")}</span>
            <input
              ref={replaceInput}
              type="file"
              hidden
              accept=".wav,.mp3,.ogg,.m4a"
              onChange={(e) => {
                setReplacement(e.currentTarget.files?.[0] ?? null);
                e.currentTarget.value = "";
              }}
            />
          </div>
          <div className="sound-editor-actions">
            <button type="button" className="sound-remove" disabled={busy} onClick={() => void remove()}>
              {t("Удалить")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setEditing(null);
                setReplacement(null);
                setError("");
              }}
            >
              {t("Отмена")}
            </button>
            <button
              type="button"
              className="sound-save"
              disabled={busy || !name.trim()}
              onClick={() => void save()}
            >
              {t("Сохранить")}
            </button>
          </div>
        </div>
      )}
      <p className="completion-sound-hint">{t("WAV, MP3, OGG или M4A, до 5 МБ и 5 секунд.")}</p>
      {error && (
        <p className="completion-sound-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
