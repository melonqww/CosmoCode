import { isExecutionPlanClosed } from "../../lib/executionPlans";
import { visualFingerprint } from "../../lib/visualBlocks";
import { memo, useState, useEffect, useMemo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { ExecutionPlan, ExecutionStepStatus } from "../../lib/executionPlans";
import "./ExecutionPlans.css";
const planVersion = (plan: ExecutionPlan) => visualFingerprint({ title: plan.title, steps: plan.steps });
const labels: Record<ExecutionStepStatus, string> = {
  pending: "Ожидает выполнения",
  in_progress: "Выполняется",
  completed: "Выполнено",
  failed: "Не удалось выполнить",
  paused: "Ожидает продолжения",
};
function StepStatus({ status }: { status: ExecutionStepStatus }) {
  const { t } = useTranslation();
  return (
    <span
      className={"execution-step-status " + status}
      role="img"
      aria-label={t(labels[status])}
      data-tooltip={t(labels[status])}
    >
      {status === "in_progress" ? (
        <span className="execution-step-spinner" />
      ) : (
        <svg viewBox="0 0 20 20" aria-hidden="true">
          {status === "completed" ? (
            <path d="m4 10 4 4 8-8" />
          ) : status === "failed" ? (
            <path d="m5 5 10 10M15 5 5 15" />
          ) : status === "paused" ? (
            <path d="M7 6v8M13 6v8" />
          ) : (
            <circle cx="10" cy="10" r="6" />
          )}
        </svg>
      )}
    </span>
  );
}
const ExecutionPlanRow = memo(function ExecutionPlanRow({
  plan,
  running,
  onHide,
}: {
  plan: ExecutionPlan;
  running: boolean;
  onHide: (plan: ExecutionPlan) => void;
}) {
  const { t } = useTranslation(),
    [open, setOpen] = useState(false);
  const finished = plan.steps.filter((step) => step.status === "completed").length;
  const current =
    plan.steps.find((step) => step.status === "in_progress") ??
    plan.steps.find((step) => step.status === "failed") ??
    plan.steps.find((step) => step.status === "paused" || step.status === "pending") ??
    plan.steps[plan.steps.length - 1];
  const displayStatus = (status: ExecutionStepStatus) =>
    status === "in_progress" && !running ? "paused" : status;
  const complete = finished === plan.steps.length;
  return (
    <article className={"execution-plan-row " + (open ? "expanded" : "")}>
      <div className="execution-plan-header">
        <button
          type="button"
          className="execution-plan-toggle"
          aria-expanded={open}
          aria-controls={"execution-steps-" + plan.id}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="execution-plan-name">{plan.title}</span>
          <span className="execution-plan-count">
            {finished} / {plan.steps.length}
          </span>
          <svg className="execution-plan-chevron" viewBox="0 0 20 20" aria-hidden="true">
            <path d="m6 8 4 4 4-4" />
          </svg>
        </button>
        <button
          type="button"
          className="execution-plan-dismiss"
          aria-label={t("Скрыть план до следующего изменения")}
          data-tooltip={t("Только скрыть визуально до следующего изменения. План сохранится.")}
          onClick={() => onHide(plan)}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="m6 6 8 8M14 6l-8 8" />
          </svg>
        </button>
      </div>
      {!open && current && (
        <div className="execution-current-step" aria-live={running ? "polite" : "off"}>
          <StepStatus status={complete ? "completed" : displayStatus(current.status)} />
          <span>{complete ? t("План выполнен") : current.text}</span>
          {current.status === "failed" && (
            <small className="execution-failure-label">{t("Не удалось выполнить")}</small>
          )}
        </div>
      )}
      <div className="execution-steps-reveal" inert={!open} aria-hidden={!open}>
        <div>
          <ol id={"execution-steps-" + plan.id} className="execution-steps">
            {plan.steps.map((step) => (
              <li key={step.id}>
                <StepStatus status={displayStatus(step.status)} />
                <div>
                  <span
                    tabIndex={step.completionCriteria ? 0 : undefined}
                    data-tooltip={step.completionCriteria}
                    aria-description={step.completionCriteria}
                  >
                    {step.text}
                  </span>
                  {step.status === "failed" && (
                    <small className="execution-failure-label">{t("Не удалось выполнить")}</small>
                  )}
                  {step.detail && <small>{step.detail}</small>}
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </article>
  );
});
export const ExecutionPlansPanel = memo(function ExecutionPlansPanel({
  plans,
  running,
  chatId,
}: {
  plans?: ExecutionPlan[];
  running: boolean;
  chatId?: string;
}) {
  const { t } = useTranslation(),
    storageKey = "cosmocode-plan-panel-hidden-v1:" + (chatId ?? "new");
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === "true";
    } catch {
      return false;
    }
  });
  const dismissalKey = "cosmocode-dismissed-plans-v1:" + (chatId ?? "new");
  const [dismissed, setDismissed] = useState<Record<string, string>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(dismissalKey) || "{}");
      if (saved && typeof saved === "object" && !Array.isArray(saved))
        return Object.fromEntries(
          Object.entries(saved)
            .filter(([id, value]) => id.length <= 80 && typeof value === "string" && value.length <= 80)
            .slice(0, 100)
            .map(([id, value]) => [id, String(value)]),
        );
    } catch {
      /* Start with every plan visible. */
    }
    return {};
  });
  const versions = useMemo(() => new Map((plans ?? []).map((plan) => [plan.id, planVersion(plan)])), [plans]);
  const visiblePlans = useMemo(
    () =>
      (plans ?? []).filter(
        (plan) => !isExecutionPlanClosed(plan) && dismissed[plan.id] !== versions.get(plan.id),
      ),
    [plans, dismissed, versions],
  );
  useEffect(() => {
    const entries = Object.entries(dismissed),
      kept = entries.filter(([id, version]) => versions.get(id) === version);
    if (kept.length !== entries.length) {
      const next = Object.fromEntries(kept);
      setDismissed(next);
    }
  }, [dismissed, versions, dismissalKey]);
  const dismissPlan = useCallback((plan: ExecutionPlan) => {
    setDismissed((current) => ({ ...current, [plan.id]: planVersion(plan) }));
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(dismissalKey, JSON.stringify(dismissed));
    } catch {
      /* Hiding remains available without storage. */
    }
  }, [dismissed, dismissalKey]);
  if (!visiblePlans.length) return null;
  function toggle() {
    const next = !hidden;
    setHidden(next);
    try {
      localStorage.setItem(storageKey, String(next));
    } catch {
      /* Visibility remains available without storage. */
    }
  }
  return (
    <section
      className={"execution-plans-panel " + (hidden ? "plans-hidden" : "")}
      aria-label={t("Шаги выполнения плана")}
    >
      <button
        type="button"
        className="execution-plans-heading"
        aria-expanded={!hidden}
        aria-controls={"plan-stack-" + (chatId ?? "new")}
        onClick={toggle}
      >
        <span>
          {t("Планы")}
          <small>{visiblePlans.length}</small>
        </span>
        <span>
          {hidden &&
            running &&
            visiblePlans.some((plan) => plan.steps.some((step) => step.status === "in_progress")) && (
              <span className="execution-step-spinner" aria-label={t("Выполняется")} />
            )}
          <span>{t(hidden ? "Показать планы" : "Скрыть планы")}</span>
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="m6 8 4 4 4-4" />
          </svg>
        </span>
      </button>
      <div className="execution-plans-stack-reveal" inert={hidden} aria-hidden={hidden}>
        <div>
          <div className="execution-plans-stack" id={"plan-stack-" + (chatId ?? "new")}>
            {[...visiblePlans].reverse().map((plan) => (
              <ExecutionPlanRow key={plan.id} plan={plan} running={running} onHide={dismissPlan} />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
});
