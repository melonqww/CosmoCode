import { CloseIcon } from "../ui/CloseIcon";
import { t } from "../../i18n";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { DisclosureIcon } from "../ui/Icons";
let changeQueue: Promise<unknown> = Promise.resolve();
function changeInvoke<T>(command: string, args: Record<string, unknown>): Promise<T> {
  const next = changeQueue.catch(() => {}).then(() => invoke<T>(command, args));
  changeQueue = next;
  return next;
}
export type FileChange = {
  path: string;
  label: string;
  status: "created" | "modified" | "deleted" | "restored";
  added: number;
  removed: number;
  directory: boolean;
  binary?: boolean;
  large?: boolean;
};
export type ChangeSet = { files: FileChange[]; warning?: string | null };
type Diff = {
  truncated?: boolean;
  path: string;
  added: number;
  removed: number;
  binary?: boolean;
  large?: boolean;
  directory?: boolean;
  lines: {
    kind: "same" | "added" | "removed";
    text: string;
    oldLine: number | null;
    newLine: number | null;
  }[];
};
function UndoIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M7 4 3 8l4 4M3.5 8H12a4.5 4.5 0 0 1 0 9h-2" />
    </svg>
  );
}
const statuses = { created: "Создан", modified: "Изменён", deleted: "Удалён", restored: "Отменено" };
export function FileChangesSummary({
  requestId,
  revision,
  disabled,
  onOpen,
  onAvailable,
}: {
  requestId: string;
  revision: number;
  disabled: boolean;
  onAvailable?: (available: boolean) => void;
  onOpen: (requestId: string, path?: string) => void;
}) {
  const [changes, setChanges] = useState<ChangeSet | null>(null);
  const [error, setError] = useState("");
  const available = useRef(onAvailable);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    setExpanded(false);
  }, [requestId]);
  useEffect(() => {
    available.current = onAvailable;
  }, [onAvailable]);
  useEffect(() => {
    if (disabled) return;
    let alive = true;
    void changeInvoke<ChangeSet>("list_file_changes", { requestId }).then(
      (value) => {
        if (alive) {
          setChanges(value);
          setError("");
          available.current?.(value.files.length > 0);
        }
      },
      (reason) => {
        if (alive) setError(String(reason));
      },
    );
    return () => {
      alive = false;
    };
  }, [requestId, revision, disabled]);
  if (disabled) return null;
  if (error)
    return (
      <div className="file-changes-error" role="status">
        {t("Не удалось загрузить изменения:")}
        {error}
        <button onClick={() => onOpen(requestId)}>{t("Открыть изменения")}</button>
      </div>
    );
  if (!changes?.files.length) return null;
  const files = changes.files.filter((file) => !file.directory);
  const folders = changes.files.filter((file) => file.directory);
  const items = [...files, ...folders];
  const visibleItems = expanded ? items : items.slice(0, 4);
  const added = files.reduce((sum, file) => sum + file.added, 0),
    removed = files.reduce((sum, file) => sum + file.removed, 0);
  return (
    <section className="file-changes-summary" aria-label={t("Изменения этой задачи")}>
      <header>
        <div>
          <strong>{t("Изменения задачи")}</strong>
          <span>
            {files.length} {t(" файлов")}
            {folders.length ? t(" · {{value0}} папок", { value0: folders.length }) : ""}{" "}
            <span className="diff-added">+{added}</span> <span className="diff-removed">−{removed}</span>
          </span>
        </div>
        <button onClick={() => onOpen(requestId)}>
          {t("Посмотреть изменения")}
          <DisclosureIcon direction="right" />
        </button>
      </header>
      {changes.warning && <p className="changes-warning">{changes.warning}</p>}
      <div id={`file-changes-list-${requestId}`} className="file-changes-list">
        {visibleItems.map((file) => (
          <div className="file-change-row" key={file.path}>
            <button className="file-change-name" onClick={() => onOpen(requestId, file.path)}>
              <span>{file.directory ? "▸" : "{}"}</span>
              <span>{file.label}</span>
            </button>
            <span className={`file-change-status ${file.status}`}>{t(statuses[file.status])}</span>
            {!file.directory && !file.binary && !file.large && (
              <span className="file-change-counts">
                <span className="diff-added">+{file.added}</span>{" "}
                <span className="diff-removed">−{file.removed}</span>
              </span>
            )}
            <button
              className="file-change-undo"
              disabled={file.status === "restored"}
              onClick={() => onOpen(requestId, file.path)}
              data-tooltip={t("Просмотреть и отменить изменения файла")}
              aria-label={t("Просмотреть и отменить {{value0}}", { value0: file.label })}
            >
              <UndoIcon />
            </button>
          </div>
        ))}
      </div>
      {items.length > 4 && (
        <div className="file-changes-expand">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={`file-changes-list-${requestId}`}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? t("Свернуть список") : t("Раскрыть все ({{value0}})", { value0: items.length })}
            <DisclosureIcon className={expanded ? "expanded" : ""} />
          </button>
        </div>
      )}
    </section>
  );
}
export function FileChangesPanel({
  requestId,
  initialPath,
  revision,
  disabled,
  onClose,
  onRestored,
}: {
  requestId: string;
  initialPath?: string;
  revision: number;
  disabled: boolean;
  onClose: () => void;
  onRestored: (label: string, path: string) => void;
}) {
  const [changes, setChanges] = useState<ChangeSet | null>(null);
  const [selected, setSelected] = useState(initialPath ?? "");
  const [diff, setDiff] = useState<Diff | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    setSelected(initialPath ?? "");
    setConfirm(false);
  }, [requestId, initialPath]);
  useEffect(() => {
    if (disabled) return;
    let alive = true;
    setError("");
    setChanges(null);
    setDiff(null);
    setConfirm(false);
    void changeInvoke<ChangeSet>("list_file_changes", { requestId }).then(
      (value) => {
        if (alive) {
          setChanges(value);
          setSelected((current) =>
            current && value.files.some((file) => file.path === current)
              ? current
              : (value.files.find((file) => !file.directory)?.path ?? value.files[0]?.path ?? ""),
          );
        }
      },
      (reason) => {
        if (alive) setError(String(reason));
      },
    );
    return () => {
      alive = false;
    };
  }, [requestId, revision, refresh, disabled]);
  useEffect(() => {
    let alive = true;
    setDiff(null);
    setConfirm(false);
    if (!selected || disabled) return;
    void changeInvoke<Diff>("file_change_diff", { requestId, path: selected }).then(
      (value) => {
        if (alive) setDiff(value);
      },
      (reason) => {
        if (alive) setError(String(reason));
      },
    );
    return () => {
      alive = false;
    };
  }, [requestId, selected, revision, refresh, disabled]);
  const file = changes?.files.find((item) => item.path === selected);
  async function restore() {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      await changeInvoke("restore_file_change", { requestId, path: file.path });
      setConfirm(false);
      setRefresh((value) => value + 1);
      onRestored(file.label, file.path);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <aside className="file-changes-panel" aria-label={t("Просмотр изменений файлов")}>
      <header className="changes-panel-header">
        <div>
          <strong>{t("Изменения")}</strong>
          <small>{t("До и после")}</small>
        </div>
        <button
          className="panel-close"
          onClick={onClose}
          aria-label={t("Закрыть просмотр изменений")}
          data-tooltip={t("Закрыть изменения")}
        >
          <CloseIcon size={15} />
        </button>
      </header>
      {disabled ? (
        <p className="changes-warning">
          {t("Дождитесь ответа или остановите работу, чтобы посмотреть и отменить изменения.")}
        </p>
      ) : (
        <>
          {error && (
            <div className="file-changes-error" role="alert">
              {error}
              <button onClick={() => setRefresh((value) => value + 1)}>{t("Повторить")}</button>
            </div>
          )}
          {changes?.warning && <p className="changes-warning">{changes.warning}</p>}
          <nav className="changes-file-list" aria-label={t("Изменённые файлы")}>
            {changes?.files.map((item) => (
              <button
                disabled={busy}
                key={item.path}
                aria-current={selected === item.path ? "true" : undefined}
                onClick={() => {
                  setSelected(item.path);
                  setError("");
                }}
              >
                <span>{item.label}</span>
                <small>{t(statuses[item.status])}</small>
              </button>
            ))}
          </nav>
          {changes && !changes.files.length && (
            <p className="changes-warning">{t("В этой задаче нет сохранённых изменений.")}</p>
          )}
          {file && (
            <div className="changes-selected">
              <strong>{file.label}</strong>
              <span>
                {t(statuses[file.status])} · <span className="diff-added">+{file.added}</span>{" "}
                <span className="diff-removed">−{file.removed}</span>
              </span>
              <button
                disabled={busy || file.status === "restored"}
                onClick={() => setConfirm((value) => !value)}
              >
                <UndoIcon /> {t(" Отменить изменения файла")}
              </button>
            </div>
          )}
          {confirm && file && (
            <div className="change-restore-confirm" role="group" aria-label={t("Подтверждение отката")}>
              <p>
                {file.status === "created"
                  ? t("Созданный файл будет удалён.")
                  : file.status === "deleted"
                    ? t("Удалённый файл будет восстановлен.")
                    : t("Вернуть состояние до начала этой задачи?")}{" "}
                {t(" Остальные файлы останутся как есть.")}
              </p>
              <div>
                <button disabled={busy} onClick={() => setConfirm(false)}>
                  {t("Отмена")}
                </button>
                <button disabled={busy} onClick={() => void restore()}>
                  {busy ? t("Восстановление…") : t("Отменить изменения")}
                </button>
              </div>
            </div>
          )}
          {selected && !diff && !error && (
            <p className="changes-warning" role="status">
              {t("Загружаем изменения…")}
            </p>
          )}
          {diff && (diff.binary || diff.large || diff.directory) ? (
            <p className="changes-warning">
              {diff.directory
                ? t(
                    "Файлы папки можно восстановить по одному. Чтобы убрать созданную папку, сначала отмените изменения её содержимого.",
                  )
                : diff.binary
                  ? t("Изменения этого формата нельзя показать построчно. Вы можете вернуть исходный файл.")
                  : t("Файл слишком большой для просмотра изменений. Вы можете вернуть исходную версию.")}
            </p>
          ) : (
            diff && (
              <div
                className="change-diff"
                tabIndex={0}
                aria-label={t("Изменения: красным удалённые строки, зелёным добавленные")}
              >
                {diff.truncated && (
                  <p className="changes-warning">
                    {t("Показаны первые 12 000 строк. Исходную версию можно восстановить целиком.")}
                  </p>
                )}
                {diff.lines.length ? (
                  diff.lines.map((line, index) => (
                    <div key={index} className={`change-diff-line ${line.kind}`}>
                      <span className="diff-line-number">{line.oldLine ?? ""}</span>
                      <span className="diff-line-number">{line.newLine ?? ""}</span>
                      <span className="diff-line-sign">
                        {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}
                      </span>
                      <code>{line.text || " "}</code>
                    </div>
                  ))
                ) : (
                  <p className="changes-warning">{t("Нет текстовых изменений.")}</p>
                )}
              </div>
            )
          )}
        </>
      )}
    </aside>
  );
}
