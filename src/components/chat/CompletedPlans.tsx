import { memo, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { locale } from "../../i18n";
import { completedExecutionPlans, type ExecutionPlan, type ExecutionStepStatus } from "../../lib/executionPlans";
import "./CompletedPlans.css";
const statuses: Record<ExecutionStepStatus, string> = {
  pending: "Ожидает выполнения",
  in_progress: "Выполняется",
  completed: "Выполнено",
  failed: "Не удалось выполнить",
  paused: "Ожидает продолжения",
};
export const CompletedPlansMenu = memo(function CompletedPlansMenu({
  plans,
  slot = 0,
}: {
  plans?: ExecutionPlan[];
  slot?: number;
}) {
  const { t } = useTranslation(),
    [open, setOpen] = useState(false),
    [position, setPosition] = useState({ left: 0, top: 0, width: 390, maxHeight: 480 });
  const button = useRef<HTMLButtonElement>(null),
    menu = useRef<HTMLDivElement>(null);
  const records = useMemo(() => completedExecutionPlans(plans ?? []), [plans]);
  function close() {
    setOpen(false);
    button.current?.focus();
  }
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = button.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(390, Math.max(220, window.innerWidth - 24)),
        top = Math.min(rect.bottom + 8, window.innerHeight - 130);
      setPosition({
        left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
        top,
        width,
        maxHeight: Math.max(100, Math.min(500, window.innerHeight - top - 14)),
      });
    };
    place();
    menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };
    const scroll = (event: Event) => {
      if (event.target instanceof Node && menu.current?.contains(event.target)) return;
      place();
    };
    document.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", escape);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [open, slot]);
  if (!records.length) return null;
  return (
    <div className="completed-plan-control">
      <button
        ref={button}
        type="button"
        className="collapse-button completed-plan-trigger"
        aria-label={t("Завершённые планы")}
        data-tooltip={t("Завершённые планы")}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8l-5-5Z" />
          <path d="M14 3v5h5M8 12l1.5 1.5L12 11m1.5 2H16M8 17h8" />
        </svg>
      </button>
      {open &&
        createPortal(
          <div
            ref={menu}
            className="completed-plans-menu"
            role="dialog"
            aria-label={t("Завершённые планы")}
            style={{
              left: position.left,
              top: position.top,
              width: position.width,
              maxHeight: position.maxHeight,
            }}
          >
            <header>
              <div>
                <strong>{t("Завершённые планы")}</strong>
                <small>{t("История этого чата")}</small>
              </div>
              <button
                type="button"
                className="completed-plans-close"
                onClick={close}
                aria-label={t("Закрыть")}
                data-tooltip={t("Закрыть")}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="m6 6 8 8M14 6l-8 8" />
                </svg>
              </button>
            </header>
            <div className="completed-plans-list">
              {records.map((record) => (
                <details key={record.id} className="completed-plan-record">
                  <summary>
                    <div>
                      <strong>{record.title}</strong>
                      <time dateTime={new Date(record.finishedAt).toISOString()}>
                        {new Date(record.finishedAt).toLocaleString(locale(), {
                          day: "numeric",
                          month: "long",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </time>
                      <span className="completed-plan-reason">
                        {t(
                          record.reason === "user" ? "Закрыт по просьбе пользователя" : "Все шаги выполнены",
                        )}{" "}
                        · {record.steps.filter((step) => step.status === "completed").length} /{" "}
                        {record.steps.length}
                      </span>
                    </div>
                    <svg viewBox="0 0 20 20" aria-hidden="true">
                      <path d="m6 8 4 4 4-4" />
                    </svg>
                  </summary>
                  <ol>
                    {record.steps.map((step) => (
                      <li key={step.id}>
                        <span
                          className={"completed-plan-step-mark " + step.status}
                          role="img"
                          aria-label={t(statuses[step.status])}
                          data-tooltip={t(statuses[step.status])}
                        >
                          <svg viewBox="0 0 20 20" aria-hidden="true">
                            {step.status === "completed" ? (
                              <path d="m4 10 4 4 8-8" />
                            ) : step.status === "failed" ? (
                              <path d="m5 5 10 10M15 5 5 15" />
                            ) : (
                              <circle cx="10" cy="10" r="6" />
                            )}
                          </svg>
                        </span>
                        <div>
                          <span>{step.text}</span>
                          <small>
                            {t(statuses[step.status])}
                            {step.detail ? " · " + step.detail : ""}
                          </small>
                        </div>
                      </li>
                    ))}
                  </ol>
                </details>
              ))}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
});
