import { CloseIcon } from "./ui/CloseIcon";
import { useEffect, useRef } from "react";
import { t } from "../i18n";
export function EditMessageDialog({
  text,
  originalText,
  onChange,
  onCancel,
  onSave,
}: {
  text: string;
  originalText: string;
  onChange: (value: string) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    const input = ref.current?.querySelector("textarea");
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={ref}
        className="rename-modal edit-message-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-message-title"
        aria-describedby="edit-message-description"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
          if (event.key === "Tab") {
            const controls = [
              ...ref.current!.querySelectorAll<HTMLElement>("button:not(:disabled),textarea"),
            ];
            const index = controls.indexOf(document.activeElement as HTMLElement);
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
          <h2 id="edit-message-title">{t("Изменить последний запрос")}</h2>
          <button type="button" className="modal-close" onClick={onCancel} aria-label={t("Закрыть")}>
            <CloseIcon size={15} />
          </button>
        </div>
        <p id="edit-message-description">
          {t("Ответ, файлы и ссылки сохранятся. Помощник продолжит с новым запросом.")}
        </p>
        <textarea
          aria-label={t("Исправленный запрос")}
          value={text}
          onChange={(event) => onChange(event.target.value)}
        />
        <div className="modal-actions">
          <button type="button" onClick={onCancel}>
            {t("Отмена")}
          </button>
          <button
            type="button"
            className="create-button"
            disabled={!text.trim() || text.trim() === originalText.trim()}
            onClick={onSave}
          >
            {t("Сохранить и продолжить")}
          </button>
        </div>
      </div>
    </div>
  );
}
