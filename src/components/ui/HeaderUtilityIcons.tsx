import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { CompletedPlansMenu } from "../chat/CompletedPlans";
import { isExecutionPlanClosed, type ExecutionPlan } from "../../lib/executionPlans";
type Utility = "plans" | "links" | "tokens";
export function HeaderUtilityIcons({
  plans,
  linksAvailable,
  onLinks,
  scope,
  githubAvailable,
  tokensAvailable,
  onGithub,
  onTokens,
  agentAccessAvailable = false,
  onAgentAccess,
}: {
  githubAvailable: boolean;
  tokensAvailable: boolean;
  onGithub: () => void;
  onTokens: () => void;
  agentAccessAvailable?: boolean;
  onAgentAccess?: () => void;
  plans?: ExecutionPlan[];
  linksAvailable: boolean;
  onLinks: () => void;
  scope: string;
}) {
  const { t } = useTranslation();
  const plansAvailable = useMemo(
    () => !!plans?.some((plan) => isExecutionPlanClosed(plan) || !!plan.completions?.length),
    [plans],
  );
  const storageKey = "cosmocode-header-icon-order-v1:" + scope;
  const [order, setOrder] = useState<Utility[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "[]");
      if (Array.isArray(saved))
        return [
          ...new Set(
            saved.filter(
              (item): item is Utility => item === "plans" || item === "links" || item === "tokens",
            ),
          ),
        ];
    } catch {
      /* Start with current visible controls. */
    }
    return [];
  });
  useEffect(() => {
    setOrder((previous) => {
      const visible: Utility[] = [
        ...(plansAvailable ? ["plans" as const] : []),
        ...(linksAvailable ? ["links" as const] : []),
        ...(tokensAvailable ? ["tokens" as const] : []),
      ];
      const next = [
        ...previous.filter((item) => visible.includes(item)),
        ...visible.filter((item) => !previous.includes(item)),
      ];
      return next.join() === previous.join() ? previous : next;
    });
  }, [plansAvailable, linksAvailable, tokensAvailable]);
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(order));
    } catch {
      /* Ordering remains available for this session. */
    }
  }, [order, storageKey]);
  const visible: Utility[] = [
    ...(plansAvailable ? ["plans" as const] : []),
    ...(linksAvailable ? ["links" as const] : []),
    ...(tokensAvailable ? ["tokens" as const] : []),
  ];
  const ordered = [
    ...order.filter((item) => visible.includes(item)),
    ...visible.filter((item) => !order.includes(item)),
  ];
  if (!ordered.length && !githubAvailable && !agentAccessAvailable) return null;
  return (
    <div className="header-utility-icons">
      {githubAvailable && (
        <button
          type="button"
          className="collapse-button utility-icon"
          aria-label="GitHub"
          data-tooltip="GitHub"
          onClick={onGithub}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M9 19c-4 1-4-2-6-2m12 5v-4c0-1 .2-2-.5-2.5 3-.4 6-1.5 6-6A5 5 0 0 0 19 6c.2-1 .2-2-.2-3 0 0-1.5-.2-4 1a14 14 0 0 0-6 0C6.3 2.8 4.8 3 4.8 3c-.4 1-.4 2-.2 3A5 5 0 0 0 3 9.5c0 4.5 3 5.6 6 6-.7.5-.5 1.5-.5 2.5v4" />
          </svg>
        </button>
      )}
      {ordered.map((item, index) =>
        item === "plans" ? (
          <CompletedPlansMenu key="plans" plans={plans} slot={index} />
        ) : item === "tokens" ? (
          <button
            key="tokens"
            type="button"
            className="collapse-button utility-icon"
            aria-label={t("Токены")}
            data-tooltip={t("Токены")}
            onClick={onTokens}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <ellipse cx="12" cy="6" rx="8" ry="3" />
              <path d="M4 6v6c0 4 16 4 16 0V6M4 12v6c0 4 16 4 16 0v-6" />
            </svg>
          </button>
        ) : (
          <button
            key="links"
            type="button"
            className="collapse-button link-faq-button"
            aria-label={t("FAQ: ограничения ссылок")}
            data-tooltip={t("О ссылках")}
            onClick={onLinks}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M9.5 9a2.5 2.5 0 0 1 5 0c0 2-2.5 2-2.5 4" />
              <path d="M12 16h.01" />
            </svg>
          </button>
        ),
      )}
        {agentAccessAvailable && <button type="button" className="collapse-button utility-icon" data-tooltip={t("Agent data access")} aria-label={t("Agent data access")} onClick={onAgentAccess}>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s7-3.5 7-10V5l-7-3-7 3v7c0 6.5 7 10 7 10Z"/><path d="m9 12 2 2 4-4"/></svg>
        </button>}
    </div>
  );
}
