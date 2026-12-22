import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../../i18n";
import { useTransferActivity } from "../../lib/transferActivity";
import {
  useLibraryModels,
  startLibraryDownload,
  cancelLibraryDownload,
  pauseLibraryDownload,
  usePendingLibraryDownloads,
  libraryDownloadJobActive,
  resumeLibraryDownload,
  discardLibraryDownload,
  type RepositoryFiles,
} from "../../lib/modelLibrary";
export function ModelFolderButton({
  kind,
  id,
}: {
  kind: "library" | "ollama" | "speech" | "skill" | "mcp";
  id: string;
}) {
  const [error, setError] = useState("");
  const label = t(
    kind === "skill"
      ? "Открыть папку скилла"
      : kind === "mcp"
        ? "Открыть папку MCP"
        : "Открыть папку модели",
  );
  return (
    <>
      <button
        type="button"
        className="model-folder-button"
        data-tooltip={label}
        aria-label={label}
        onClick={() => {
          void invoke("open_model_folder", { kind, id })
            .then(() => setError(""))
            .catch((reason) => setError(t(String(reason))));
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 7V5h6l2 2h10v13H3V7Z" />
        </svg>
      </button>
      {error && <small role="alert">{error}</small>}
    </>
  );
}
export function RepositoryDownloadAction({ repo }: { repo: string }) {
  const models = useLibraryModels(),
    installed = models.find((model) => model.repo === repo),
    records = useTransferActivity(),
    active = records.find(
      (record) => record.kind === "library" && record.name === repo && record.status === "running",
    );
  const [open, setOpen] = useState(false);
  const [actionError, setActionError] = useState("");
  const pending = usePendingLibraryDownloads().find((item) => item.repo === repo && !libraryDownloadJobActive(item.id));
  const act = (operation: Promise<unknown>) => { setActionError(""); void operation.catch((reason) => setActionError(String(reason))); };
  return (
    <>
      {active ? (
        <div className="repository-active">
          <span>
            {active.totalBytes
              ? Math.round((active.downloadedBytes / active.totalBytes) * 100) + "%"
              : t("Подготовка…")}
          </span>
          <button
            type="button" className="catalog-secondary" disabled={active.downloadedBytes === 0}
            data-tooltip={t("Приостановить и сохранить прогресс")}
            onClick={() => act(pauseLibraryDownload(active.id))}
          >{t("Пауза")}</button>
          <button
            type="button"
            className="catalog-secondary"
            onClick={() => act(cancelLibraryDownload(active.id))}
          >
            {t("Отменить загрузку")}
          </button>
        </div>
      ) : pending ? (
        <div className="repository-active">
          <span>{t("Приостановлено")}</span>
          <button type="button" className="catalog-secondary" onClick={() => act(resumeLibraryDownload(pending))}>{t("Продолжить")}</button>
          <button type="button" className="catalog-secondary" onClick={() => act(discardLibraryDownload(pending.id))}>{t("Отменить загрузку")}</button>
        </div>
      ) : installed ? (
        <>
          <ModelFolderButton kind="library" id={installed.id} />
          <span className="catalog-installed">{t("Скачано")}</span>
        </>
      ) : (
        <button type="button" className="catalog-primary" onClick={() => setOpen(true)}>
          {t("Скачать файлы")}
        </button>
      )}
      {actionError && <small role="alert">{actionError}</small>}
      {open && <RepositoryDownloadDialog repo={repo} onClose={() => setOpen(false)} />}
    </>
  );
}
function RepositoryDownloadDialog({ repo, onClose }: { repo: string; onClose: () => void }) {
  const [source, setSource] = useState<RepositoryFiles | null>(null),
    [selected, setSelected] = useState<string[]>([]),
    [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    root.current?.querySelector<HTMLButtonElement>("button")?.focus();
    let alive = true;
    void invoke<RepositoryFiles>("model_repository_files", { repo })
      .then((value) => {
        if (!alive) return;
        setSource(value);
        const safeWeights = value.files.filter(
          (file) => file.path.endsWith(".safetensors") && !/\.(fp16|fp32|bf16)\./i.test(file.path),
        );
        setSelected(
          value.files
            .filter(
              (file) =>
                /\.(json|txt|model|tiktoken)$/i.test(file.path) ||
                safeWeights.some((weight) => weight.path === file.path),
            )
            .map((file) => file.path),
        );
      })
      .catch((reason) => {
        if (alive) setError(String(reason));
      });
    return () => {
      alive = false;
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [repo]);
  const total =
    source?.files.filter((file) => selected.includes(file.path)).reduce((sum, file) => sum + file.bytes, 0) ??
    0;
  return createPortal(
    <div
      className="downloads-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={root}
        className="downloads-dialog repository-download-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("Скачать файлы модели")}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
          if (event.key === "Tab") {
            const nodes = [
              ...root.current!.querySelectorAll<HTMLElement>("button:not(:disabled),input:not(:disabled)"),
            ];
            const first = nodes[0],
              last = nodes[nodes.length - 1];
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <header className="downloads-dialog-heading">
          <div>
            <h2>{t("Скачать файлы модели")}</h2>
            <p>{repo}</p>
          </div>
          <button type="button" className="downloads-close" aria-label={t("Закрыть")} onClick={onClose}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
        <div className="downloads-body">
          <p>{t("Файлы сохранятся на компьютере. Поддержка запуска зависит от подключённого движка.")}</p>
          {error && <p role="alert">{error}</p>}
          {!source && !error && <p role="status">{t("Получаем список файлов…")}</p>}
          {source && (
            <>
              <div className="repository-file-actions">
                <button type="button" onClick={() => setSelected(source.files.map((file) => file.path))}>
                  {t("Выбрать всё")}
                </button>
                <button type="button" onClick={() => setSelected([])}>
                  {t("Снять выбор")}
                </button>
              </div>
              {selected.length > 500 && (
                <p role="alert">{t("За одну загрузку можно выбрать до 500 файлов.")}</p>
              )}
              <div className="repository-file-list">
                {source.files.map((file) => (
                  <label key={file.path}>
                    <input
                      type="checkbox"
                      checked={selected.includes(file.path)}
                      onChange={() =>
                        setSelected((current) =>
                          current.includes(file.path)
                            ? current.filter((path) => path !== file.path)
                            : [...current, file.path],
                        )
                      }
                    />
                    <span>{file.path}</span>
                    <small>
                      {(file.bytes / 1024 ** 2).toLocaleString(undefined, { maximumFractionDigits: 1 })}{" "}
                      {t("МБ")}
                    </small>
                  </label>
                ))}
              </div>
            </>
          )}
        </div>
        <footer className="downloads-dialog-footer">
          <span>
            {selected.length} {t("файлов")} · {(total / 1024 ** 3).toFixed(2)} {t("ГБ")}
          </span>
          <button
            type="button"
            disabled={!source || !selected.length || selected.length > 500}
            onClick={() => {
              if (source) {
                void startLibraryDownload(source, selected);
                onClose();
              }
            }}
          >
            {t("Скачать")}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
