import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import "./LibraryArchives.css";
export type LibraryArchive = { id: string; name: string; fileIds: string[] };
export function ArchiveIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 4h16v4H4zM6 8v12h12V8M10 12h4" />
    </svg>
  );
}
export function LibraryArchiveView({
  archive,
  files,
  busy,
  onDownload,
  renderFile,
}: {
  archive: LibraryArchive;
  files: { id: string }[];
  busy: boolean;
  onDownload: () => void;
  renderFile: (id: string) => ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="library-archive">
      <details>
        <summary>
          <ArchiveIcon />
          <span>{archive.name}.zip</span>
          <small>{files.length}</small>
          <svg className="library-archive-chevron" viewBox="0 0 20 20" aria-hidden="true">
            <path d="m7 5 5 5-5 5" />
          </svg>
        </summary>
        <div className="library-archive-content">{files.map((file) => renderFile(file.id))}</div>
      </details>
      <button
        className="library-archive-download"
        disabled={busy || !files.length}
        aria-label={t("Скачать архив")}
        data-tooltip={t("Скачать архив")}
        onClick={onDownload}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4" />
        </svg>
      </button>
    </div>
  );
}
export function LibraryArchiveEditor({
  archives,
  files,
  busy,
  onChange,
}: {
  archives: LibraryArchive[];
  files: { id: string; name: string }[];
  busy: boolean;
  onChange: (archives: LibraryArchive[]) => void;
}) {
  const { t } = useTranslation();
  function update(id: string, patch: Partial<LibraryArchive>) {
    onChange(archives.map((archive) => (archive.id === id ? { ...archive, ...patch } : archive)));
  }
  return (
    <div className="library-archive-editor">
      {archives.map((archive) => (
        <details className="library-archive-edit" open key={archive.id}>
          <summary>
            <ArchiveIcon />
            <span>{archive.name || t("Архив")}</span>
            <small>{archive.fileIds.filter((id) => files.some((file) => file.id === id)).length}</small>
          </summary>
          <label className="library-archive-name">
            {t("Имя архива")}
            <input
              disabled={busy}
              maxLength={100}
              value={archive.name}
              onChange={(event) => update(archive.id, { name: event.target.value })}
            />
            <small>.zip</small>
          </label>
          <div className="library-archive-select">
            <button
              disabled={busy || !files.length}
              onClick={() => update(archive.id, { fileIds: files.map((file) => file.id) })}
            >
              {t("Выбрать все")}
            </button>
            <button
              disabled={busy || !archive.fileIds.length}
              onClick={() => update(archive.id, { fileIds: [] })}
            >
              {t("Очистить")}
            </button>
          </div>
          <div className="library-archive-files">
            {files.length ? (
              files.map((file) => (
                <label key={file.id}>
                  <input
                    disabled={busy}
                    type="checkbox"
                    checked={archive.fileIds.includes(file.id)}
                    onChange={(event) =>
                      update(archive.id, {
                        fileIds: event.target.checked
                          ? [...archive.fileIds, file.id]
                          : archive.fileIds.filter((id) => id !== file.id),
                      })
                    }
                  />
                  <span>{file.name}</span>
                </label>
              ))
            ) : (
              <p>{t("Сначала добавьте файлы в запись.")}</p>
            )}
          </div>
          <button
            className="library-remove-archive"
            disabled={busy}
            onClick={() => onChange(archives.filter((item) => item.id !== archive.id))}
          >
            {t("Убрать архив")}
          </button>
        </details>
      ))}
      <button
        className="library-add-to-group"
        disabled={busy}
        onClick={() => onChange([...archives, { id: crypto.randomUUID(), name: t("Архив"), fileIds: [] }])}
      >
        <ArchiveIcon />
        {t("Создать архив")}
      </button>
    </div>
  );
}
