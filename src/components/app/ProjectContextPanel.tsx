import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CloseIcon } from "../ui/CloseIcon";
import { FolderIcon } from "./AppIcons";
import { t } from "../../i18n";
import {
  getPersistentMemory,
  MEMORY_CHANGED_EVENT,
  openPersistentMemoryFile,
  openPersistentMemoryFolder,
  resolveProjectMemoryTarget,
  savePersistentMemory,
  type PersistentMemoryState,
} from "../../lib/persistentMemory";
import type { Project } from "../../types/workspace";
import "../MemorySettings.css";

export function ProjectContextPanel({
  project,
  projectMemoryEnabled,
  onClose,
}: {
  project: Project;
  projectMemoryEnabled: boolean;
  onClose: () => void;
}) {
  useTranslation();
  const target = resolveProjectMemoryTarget(project);
  const [state, setState] = useState<PersistentMemoryState | null>(null);
  const [draft, setDraft] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedHint, setSavedHint] = useState(false);

  const reload = useCallback(async () => {
    if (!target.projectKey) return;
    try {
      const next = await getPersistentMemory(target.projectKey, target.projectName);
      setState(next);
      setDraft(next.projectContent);
      setDirty(false);
      setError("");
    } catch (reason) {
      setError(String(reason));
    }
  }, [target.projectKey, target.projectName]);

  useEffect(() => {
    void reload();
    const handler = () => void reload();
    window.addEventListener(MEMORY_CHANGED_EVENT, handler);
    return () => window.removeEventListener(MEMORY_CHANGED_EVENT, handler);
  }, [reload]);

  async function handleSave() {
    if (!target.projectKey) return;
    setBusy(true);
    setError("");
    setSavedHint(false);
    try {
      const next = await savePersistentMemory("project", draft, target.projectKey, target.projectName);
      setState(next);
      setDraft(next.projectContent);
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
    if (!target.projectKey) return;
    setError("");
    try {
      await openPersistentMemoryFile("project", target.projectKey, target.projectName);
      await reload();
    } catch (reason) {
      setError(String(reason));
    }
  }

  async function handleOpenFolder() {
    setError("");
    try {
      await openPersistentMemoryFolder("project");
    } catch (reason) {
      setError(String(reason));
    }
  }

  return (
    <aside className="project-files-panel">
      <header className="project-files-header">
        <button
          type="button"
          className="project-folder-title"
          data-tooltip={t("Открыть файл контекста проекта")}
          onClick={() => void handleOpenFile()}
        >
          <span>
            <FolderIcon />
          </span>
          <div>
            <strong>{project.name}</strong>
            <small>{t("Контекст проекта")}</small>
          </div>
        </button>
        <div className="project-files-actions">
          <button
            type="button"
            className="panel-close"
            onClick={onClose}
            data-tooltip={t("Скрыть панель проекта")}
            aria-label={t("Скрыть панель проекта")}
          >
            <CloseIcon size={15} />
          </button>
        </div>
      </header>

      <div className="project-context-body">
        {!projectMemoryEnabled && (
          <div className="project-context-disabled">
            {t("Память для проектов выключена в настройках. Включите её, чтобы модель использовала этот контекст.")}
          </div>
        )}

        <div className="project-context-path-box">
          <span>{t("Файл контекста (в данных CosmoCode)")}</span>
          <code>{state?.projectPath || "projects/...md"}</code>
        </div>

        <div className="project-context-actions">
          <button type="button" onClick={() => void handleOpenFile()}>
            {t("Открыть файл")}
          </button>
          <button type="button" onClick={() => void handleOpenFolder()}>
            {t("Открыть папку")}
          </button>
        </div>

        <textarea
          className="memory-editor project-context-editor"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setDirty(true);
            setSavedHint(false);
          }}
          placeholder={t(
            "Здесь хранится краткий контекст проекта: стек, архитектура, правила и важные решения. Модель может обновлять его сама или вы можете редактировать вручную.",
          )}
          aria-label={t("Содержимое контекста проекта")}
        />

        <div className="memory-editor-footer">
          <span className="memory-counter">
            {draft.trim().length} / {state?.projectLimit ?? 4800} {t("симв.")}
            {savedHint ? ` · ${t("Сохранено")}` : ""}
          </span>
          <div className="project-context-actions">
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
      </div>
    </aside>
  );
}
