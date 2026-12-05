import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { t } from "../i18n";
import {
  getPersistentMemory,
  MEMORY_CHANGED_EVENT,
  openPersistentMemoryFile,
  openPersistentMemoryFolder,
  savePersistentMemory,
  type PersistentMemoryState,
} from "../lib/persistentMemory";
import type { Settings } from "../types/workspace";
import "./MemorySettings.css";

export function MemorySettings({
  settings,
  patchSettings,
}: {
  settings: Settings;
  patchSettings: (patch: Partial<Settings>) => void;
}) {
  useTranslation();
  const userEnabled = settings.userMemoryEnabled !== false;
  const projectEnabled = settings.projectMemoryEnabled !== false;
  const [state, setState] = useState<PersistentMemoryState | null>(null);
  const [draft, setDraft] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedHint, setSavedHint] = useState(false);

  const reload = useCallback(async () => {
    try {
      const next = await getPersistentMemory();
      setState(next);
      setDraft(next.userContent);
      setDirty(false);
      setError("");
    } catch (reason) {
      setError(String(reason));
    }
  }, []);

  useEffect(() => {
    void reload();
    const handler = () => void reload();
    window.addEventListener(MEMORY_CHANGED_EVENT, handler);
    return () => window.removeEventListener(MEMORY_CHANGED_EVENT, handler);
  }, [reload]);

  async function handleSave() {
    setBusy(true);
    setError("");
    setSavedHint(false);
    try {
      const next = await savePersistentMemory("user", draft);
      setState(next);
      setDraft(next.userContent);
      setDirty(false);
      setSavedHint(true);
      setTimeout(() => setSavedHint(false), 1800);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenFile() {
    setError("");
    try {
      await openPersistentMemoryFile("user");
      await reload();
    } catch (reason) {
      setError(String(reason));
    }
  }

  async function handleOpenFolder() {
    setError("");
    try {
      await openPersistentMemoryFolder("user");
    } catch (reason) {
      setError(String(reason));
    }
  }

  return (
    <div className="memory-settings-group">
      <section className="setting-row">
        <div>
          <h2>{t("Память для всех чатов")}</h2>
          <p>
            {t(
              "Общий компактный MD-файл о вас, вашем стиле и целях. Используется во всех чатах и со всеми моделями.",
            )}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-label={t("Память для всех чатов")}
          aria-checked={userEnabled}
          className={"toggle " + (userEnabled ? "on" : "")}
          onClick={() => patchSettings({ userMemoryEnabled: !userEnabled })}
        >
          <span />
        </button>
      </section>

      <section className="memory-file-card">
        <div className="memory-file-head">
          <div className="memory-file-meta">
            <strong>{t("Файл общей памяти")}</strong>
            <span className="memory-file-path">{state?.userPath || "user-memory.md"}</span>
          </div>
          <div className="memory-file-actions">
            <button type="button" onClick={() => void handleOpenFile()}>
              {t("Открыть файл")}
            </button>
            <button type="button" onClick={() => void handleOpenFolder()}>
              {t("Открыть папку")}
            </button>
          </div>
        </div>
        <textarea
          className="memory-editor"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setDirty(true);
            setSavedHint(false);
          }}
          placeholder={t(
            "Модель сама будет добавлять сюда важные факты о вас и ваших предпочтениях, либо вы можете записать их вручную.",
          )}
          aria-label={t("Содержимое общей памяти")}
        />
        <div className="memory-editor-footer">
          <span className="memory-counter">
            {draft.trim().length} / {state?.userLimit ?? 3200} {t("симв.")}
            {savedHint ? ` · ${t("Сохранено")}` : ""}
          </span>
          <div className="memory-file-actions">
            {draft.trim().length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setDraft("");
                  setDirty(true);
                }}
              >
                {t("Очистить")}
              </button>
            )}
            <button
              type="button"
              className="primary"
              disabled={!dirty || busy}
              onClick={() => void handleSave()}
            >
              {t("Сохранить")}
            </button>
          </div>
        </div>
        {error && <div className="memory-error">{error}</div>}
      </section>

      <section className="setting-row">
        <div>
          <h2>{t("Память для проектов")}</h2>
          <p>
            {t(
              "Отдельный MD-файл контекста для каждого проекта в данных CosmoCode. Открывается во вкладке «Контекст проекта» справа.",
            )}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-label={t("Память для проектов")}
          aria-checked={projectEnabled}
          className={"toggle " + (projectEnabled ? "on" : "")}
          onClick={() => patchSettings({ projectMemoryEnabled: !projectEnabled })}
        >
          <span />
        </button>
      </section>
    </div>
  );
}
