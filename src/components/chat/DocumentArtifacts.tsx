import { CloseIcon } from "../ui/CloseIcon";
import { useTranslation } from "react-i18next";
import { t } from "../../i18n";
import { memo, useEffect, useState, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import type { AgentEvent, DocumentArtifact } from "../../lib/chatLifecycle";
import { AssistantText } from "./AssistantText";
function sizeLabel(bytes: number) {
  return bytes < 1024 * 1024
    ? t("{{value0}} КБ", { value0: Math.max(1, Math.round(bytes / 1024)) })
    : t("{{value0}} МБ", { value0: (bytes / 1024 / 1024).toFixed(1) });
}
export const DocumentArtifacts = memo(function DocumentArtifacts({
  events,
  onPreview,
  onNote,
  onNoteMenu,
}: {
  events?: AgentEvent[];
  onPreview: (id: string) => void;
  onNote?: (artifact: DocumentArtifact) => void;
  onNoteMenu?: (event: MouseEvent, artifact: DocumentArtifact) => void;
}) {
  useTranslation();
  const artifacts = [
    ...new Map(
      (events ?? []).flatMap((event) =>
        event.artifact ? [[event.artifact.id, event.artifact] as const] : [],
      ),
    ).values(),
  ];
  return artifacts.length ? (
    <section className="document-artifacts" aria-label={t("Созданные документы")}>
      {artifacts.map((artifact) => (
        <DocumentCard
          key={artifact.id}
          artifact={artifact}
          onPreview={onPreview}
          onNote={onNote}
          onNoteMenu={onNoteMenu}
        />
      ))}
    </section>
  ) : null;
});
function DocumentCard({
  artifact,
  onPreview,
  onNote,
  onNoteMenu,
}: {
  artifact: DocumentArtifact;
  onPreview: (id: string) => void;
  onNote?: (artifact: DocumentArtifact) => void;
  onNoteMenu?: (event: MouseEvent, artifact: DocumentArtifact) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  async function action(kind: "save" | "open") {
    if (busy) return;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      if (kind === "open") await invoke("open_document", { id: artifact.id });
      else {
        const destination = await save({
          defaultPath: artifact.name,
          title: t("Сохранить документ"),
          filters: [{ name: artifact.format.toUpperCase(), extensions: [artifact.format] }],
        });
        if (destination) {
          await invoke("export_document", { id: artifact.id, destination });
          setSaved(true);
        }
      }
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="document-card" onContextMenu={(event) => onNoteMenu?.(event, artifact)}>
      <div className="document-card-header">
        <span className="document-format">{artifact.format.toUpperCase()}</span>
        <div>
          <strong>{artifact.name}</strong>
          <small>
            {sizeLabel(artifact.size)} · {artifact.sourceId ? t("Новая версия") : t("Готов")}
          </small>
        </div>
      </div>
      <div className="document-card-actions">
        <button onClick={() => onPreview(artifact.id)}>{t("Содержимое")}</button>
        <button disabled={busy} onClick={() => void action("open")}>
          {t("Открыть")}
        </button>
        <button disabled={busy} onClick={() => void action("save")}>
          {busy ? t("Подождите…") : t("Сохранить как…")}
        </button>
        {onNote && <button onClick={() => onNote(artifact)}>{t("В заметки")}</button>}
      </div>
      {saved && <small role="status">{t("Копия сохранена")}</small>}
      {error && (
        <p className="document-error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}
export function DocumentPreviewPanel({
  id,
  onClose,
  onProject,
}: {
  id: string;
  onClose: () => void;
  onProject?: () => void;
}) {
  const [document, setDocument] = useState<DocumentArtifact & { content: string; title: string }>();
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    setDocument(undefined);
    setError("");
    void invoke<DocumentArtifact & { content: string; title: string }>("document_details", { id }).then(
      (value) => {
        if (alive) setDocument(value);
      },
      (reason) => {
        if (alive) setError(String(reason));
      },
    );
    return () => {
      alive = false;
    };
  }, [id]);
  return (
    <aside className="document-preview-panel">
      <header>
        <div>
          <strong>{document?.name ?? t("Документ")}</strong>
          <small>{t("Текст документа · откройте файл, чтобы увидеть оформление")}</small>
        </div>
        <button aria-label={t("Закрыть просмотр документа")} onClick={onClose}>
          <CloseIcon size={15} />
        </button>
      </header>
      {onProject && (
        <button className="document-back-project" onClick={onProject}>
          {t("К файлам проекта")}
        </button>
      )}
      <div className="document-preview-body">
        {error ? (
          <p role="alert">{error}</p>
        ) : document ? (
          <AssistantText text={document.content} />
        ) : (
          <p role="status">{t("Открываем документ…")}</p>
        )}
      </div>
    </aside>
  );
}
