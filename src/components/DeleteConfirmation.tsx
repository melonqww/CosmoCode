import { CloseIcon } from "./ui/CloseIcon";
import { t } from "../i18n";
import { useEffect, useRef } from "react";
export function DeleteConfirmation({
  kind,
  name,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  kind: "chat" | "project" | "model" | "folder";
  name: string;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return (
    <div
      className="modal-backdrop delete-confirm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div
        ref={ref}
        className="rename-modal delete-confirm-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-confirm-title"
        aria-describedby="delete-confirm-description"
        aria-busy={busy}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            if (!busy) onCancel();
          }
          if (event.key === "Tab") {
            const controls = [...ref.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
            const index = controls.indexOf(document.activeElement as HTMLButtonElement);
            if (!controls.length) {
              event.preventDefault();
              return;
            }
            if (event.shiftKey && index <= 0) {
              event.preventDefault();
              controls[controls.length - 1]?.focus();
            } else if (!event.shiftKey && (index === controls.length - 1 || index < 0)) {
              event.preventDefault();
              controls[0]?.focus();
            }
          }
        }}
      >
        <div className="modal-title-row">
          <h2 id="delete-confirm-title">
            {kind === "chat"
              ? t("Удалить чат?")
              : kind === "model"
                ? t("Удалить модель?")
                : kind === "folder"
                  ? t("Удалить папку?")
                  : t("Удалить проект?")}
          </h2>
          <button
            type="button"
            className="modal-close"
            disabled={busy}
            onClick={onCancel}
            aria-label={t("Закрыть")}
          >
            <CloseIcon size={15} />
          </button>
        </div>
        <p id="delete-confirm-description" className="delete-chat-description">
          {kind === "chat"
            ? t("Удалить чат «{{name}}» и все его сообщения? Активная задача будет остановлена.", { name })
            : kind === "model"
              ? t("Удалить модель «{{name}}» с компьютера? Чаты сохранятся. Модель можно скачать снова.", {
                  name,
                })
              : kind === "folder"
                ? t(
                    "Папка «{{name}}» будет удалена. Её чаты и вложенные папки переместятся на уровень выше. Файлы на компьютере сохранятся.",
                    { name },
                  )
                : t(
                    "Проект «{{name}}» и все его чаты будут удалены. Активные задачи остановятся. Файлы на компьютере сохранятся.",
                    { name },
                  )}
          {(kind==="chat"||kind==="project")&&<><br/>{t("Its temporary Test environments will also be removed.")}</>}
        </p>
        {error && (
          <p role="alert" className="delete-confirm-error">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="cancel-button" disabled={busy} onClick={onCancel}>
            {t("Отмена")}
          </button>
          <button type="button" className="archive-confirm-delete" disabled={busy} onClick={onConfirm}>
            {busy ? t("Удаляем…") : t("Удалить")}
          </button>
        </div>
      </div>
    </div>
  );
}
