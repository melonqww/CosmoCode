import { t } from "../i18n";
import { useEffect, useRef } from "react";
import { toolLabels, type ToolApproval } from "../lib/agentTools";
export function ToolApprovalDialog({
  request,
  onReply,
}: {
  request: ToolApproval;
  onReply: (approved: boolean) => void;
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
    <div className="modal-backdrop">
      <div
        ref={ref}
        className="rename-modal tool-approval"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tool-approval-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onReply(false);
          }
          if (event.key === "Tab") {
            const buttons = [...ref.current!.querySelectorAll<HTMLButtonElement>("button")];
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            if (event.shiftKey && index <= 0) {
              event.preventDefault();
              buttons[buttons.length - 1]?.focus();
            } else if (!event.shiftKey && index === buttons.length - 1) {
              event.preventDefault();
              buttons[0]?.focus();
            }
          }
        }}
      >
        {request.chatTitle && (
          <div className="approval-chat-title">
            {t("Чат:")} {request.chatTitle}
          </div>
        )}
        <h2 id="tool-approval-title">{t(request.name==="security_audit"?"Security audit":request.name==="security_audit_evidence"?"Model analysis":toolLabels[request.name] ?? request.name)}</h2>
        <p>
          {request.name==="security_audit"?t("Read-only defensive review of your own applications and sites."):
            request.name==="security_audit_evidence"?t("Model analysis requires separate permission for API disclosure."):
            request.name === "delete_path"
            ? t("Будет удалён указанный файл или папка. Проверьте точный путь перед подтверждением.")
            : request.name === "run_command"
              ? t(
                  "Команда может изменять файлы и обращаться за пределы папки проекта. Проверьте её перед запуском.",
                )
              : t("Модель запрашивает разрешение на действие.")}
        </p>
        <div className="permission-reason">
          <strong>{t(request.reason ?? "Разрешение на действие")}</strong>
          {request.paths?.length ? (
            <ul>
              {request.paths.map((path) => (
                <li key={path}>
                  <code>{path}</code>
                  {request.outsidePaths?.includes(path) && <span>{t("Вне проекта")}</span>}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <pre>{request.preview ?? JSON.stringify(request.args, null, 2)}</pre>
        <div className="modal-actions">
          <button type="button" onClick={() => onReply(false)}>
            {t("Отказать")}
          </button>
          <button type="button" onClick={() => onReply(true)}>
            {t("Разрешить")}
          </button>
        </div>
      </div>
    </div>
  );
}
