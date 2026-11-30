import { useId } from "react";
import { useTranslation } from "react-i18next";
import "./RecordDeleteDialog.css";
export function RecordDeleteDialog({
  title,
  message,
  name,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  title: string;
  message: string;
  name?: string;
  busy: boolean;
  error?: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div
      className="modal-backdrop"
      onMouseDown={() => {
        if (!busy) onCancel();
      }}
    >
      <form
        className="modal notes-dialog record-delete-dialog"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) onConfirm();
        }}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={id}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !busy) {
            event.stopPropagation();
            onCancel();
          }
          if (event.key === "Tab") {
            const buttons = [
              ...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
            ];
            const first = buttons[0],
              last = buttons[buttons.length - 1];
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
        <h2 id={id}>{title}</h2>
        <p>
          {name && (
            <>
              {name}
              <br />
            </>
          )}
          {message}
        </p>
        {error && (
          <p className="notes-error" role="alert">
            {error}
          </p>
        )}
        <div className="notes-dialog-actions">
          <button type="button" autoFocus disabled={busy} onClick={onCancel}>
            {t("Отмена")}
          </button>
          <button type="submit" className="danger-action" disabled={busy}>
            {t(busy ? "Подождите…" : "Удалить")}
          </button>
        </div>
      </form>
    </div>
  );
}
