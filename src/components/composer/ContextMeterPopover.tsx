import { locale, t } from "../../i18n";
import type { Assessment } from "../../lib/hardwareAdvisor";
import { contextLabelPosition, formatTokens } from "../../lib/workspaceHelpers";
import type { Chat } from "../../types/workspace";
import { ChatMemoryEstimate, HardwareBadge } from "../models/HardwareAdvice";
import { SnapSlider } from "../ui/SnapSlider";

function formatContextLimitLabel(limit: number): string {
  if (limit >= 1_000_000) {
    const millions = limit / 1_000_000;
    if (Math.abs(millions - Math.round(millions)) < 0.06) {
      return `${Math.round(millions)}M`;
    }
    return `${Number(millions.toFixed(1))}M`;
  }
  return formatTokens(limit);
}

export function ContextMeterPopover({
  open,
  onToggle,
  selectedChat,
  isApiModel = false,
  apiContextKnown = true,
  apiModelId: _apiModelId = "",
  contextUsed,
  contextLimit,
  contextProgress,
  contextMarks,
  blockedContextLimits,
  hardwareAssessment,
  onUnavailable,
  onChangeLimit,
}: {
  open: boolean;
  onToggle: () => void;
  selectedChat: Chat | null | undefined;
  isApiModel?: boolean;
  apiContextKnown?: boolean;
  apiModelId?: string;
  contextUsed: number;
  contextLimit: number;
  contextProgress: number;
  contextMarks: number[];
  blockedContextLimits: number[];
  hardwareAssessment: Assessment;
  onUnavailable: () => void;
  onChangeLimit: (next: number) => void;
}) {
  const effectiveLimit = Math.max(1, contextLimit);
  const effectiveProgress = Math.min(100, Math.round((contextUsed / effectiveLimit) * 100));
  const limitLabel = formatContextLimitLabel(effectiveLimit);
  const markIndices = contextMarks.map((_, index) => index);
  const selectedMarkIndex = (() => {
    const exact = contextMarks.indexOf(contextLimit);
    if (exact >= 0) return exact;
    let nearest = 0;
    for (let i = 1; i < contextMarks.length; i++) {
      if (Math.abs(contextMarks[i] - contextLimit) < Math.abs(contextMarks[nearest] - contextLimit)) {
        nearest = i;
      }
    }
    return nearest;
  })();
  const blockedMarkIndices = blockedContextLimits
    .map((value) => contextMarks.indexOf(value))
    .filter((index) => index >= 0);

  return (
    <>
      <button
        type="button"
        className="context-meter"
        onClick={onToggle}
        aria-label={t("Использовано {{value0}} из {{value1}} контекста", {
          value0: formatTokens(contextUsed),
          value1: limitLabel,
        })}
        aria-expanded={open}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle className="context-meter-track" cx="12" cy="12" r="9.25" />
          <circle
            className="context-meter-fill"
            cx="12"
            cy="12"
            r="9.25"
            pathLength={100}
            style={{
              strokeDasharray: "100 100",
              strokeDashoffset: 100 - (isApiModel ? effectiveProgress : contextProgress),
              opacity: (isApiModel ? effectiveProgress : contextProgress) === 0 ? 0 : 1,
            }}
          />
        </svg>
        <span className="context-tooltip" role="tooltip">
          <strong>
            {t("Память чата")}
            {selectedChat?.contextEstimated || (isApiModel && !apiContextKnown) ? t(" · предварительно") : ""}
          </strong>
          <b>
            {effectiveProgress}
            {t("% использовано")}
          </b>
          <span>
            {t("(осталось")} {Math.max(0, 100 - effectiveProgress)}%)
          </span>
          <small>
            {t("Использовано")} {contextUsed.toLocaleString(locale())} / {effectiveLimit.toLocaleString(locale())}{" "}
            {t(" токенов")}
          </small>
          {!isApiModel && selectedChat?.effectiveContext && (
            <small>
              {t("Последнее окно модели: {{count}}K", {
                count: Math.round(selectedChat.effectiveContext / 1000),
              })}
            </small>
          )}
          {selectedChat?.messages.some((message) => message.run?.status === "compacting") && (
            <small>{t("Сокращаем историю…")}</small>
          )}
        </span>
      </button>
      {open && (
        <div className="context-menu-popover">
          <strong>{t("Память чата")}</strong>
          {isApiModel ? (
            <>
              <div className="context-value-row">
                <div className="context-selected">
                  {limitLabel}
                  <small>{t(apiContextKnown ? "окно API-модели" : "предварительный лимит")}</small>
                </div>
              </div>
              <div className="context-usage-summary">
                <strong>
                  {effectiveProgress}
                  {t("% использовано")}
                </strong>
                <span>
                  {contextUsed.toLocaleString(locale())} / {effectiveLimit.toLocaleString(locale())}{" "}
                  {t(" токенов")}
                </span>
              </div>
              {!apiContextKnown && <p className="context-memory-explanation">{t("Провайдер не сообщил размер контекста. Значение используется только как предварительная оценка.")}</p>}
            </>
          ) : (
            <>
              <div className="context-value-row">
                <div className="context-selected">
                  {formatTokens(contextLimit)}
                  <small>{t("максимум")}</small>
                </div>
                <HardwareBadge assessment={hardwareAssessment} />
              </div>
              <div className="context-slider-wrap">
                <SnapSlider
                  value={selectedMarkIndex}
                  min={0}
                  max={Math.max(0, contextMarks.length - 1)}
                  marks={markIndices}
                  label={t("Лимит контекста для этого чата")}
                  deferCommit
                  disabledMarks={blockedMarkIndices}
                  onUnavailable={onUnavailable}
                  onChange={(index) => {
                    const next = contextMarks[index];
                    if (next !== undefined) onChangeLimit(next);
                  }}
                />
              </div>
              <div className="context-labels context-scale">
                {contextMarks.map((value, index) => (
                  <span
                    style={contextLabelPosition(index, markIndices)}
                    key={value}
                    className={blockedContextLimits.includes(value) ? "context-choice-blocked" : ""}
                    data-tooltip={
                      blockedContextLimits.includes(value) ? t("Недоступно до сжатия контекста") : undefined
                    }
                  >
                    {value / 1000}K
                    {hardwareAssessment.status !== "unknown" &&
                      value <= hardwareAssessment.recommendedContext && (
                        <span className="context-recommended-mark" aria-label={t("Рекомендуется")}>
                          {" "}
                          ·
                        </span>
                      )}
                  </span>
                ))}
              </div>
              {blockedContextLimits.length > 0 && (
                <p className="context-limit-note">
                  {t("Меньшие лимиты станут доступны после сжатия контекста.")}
                </p>
              )}
              <div className="context-usage-summary">
                <strong>
                  {Math.min(100, Math.round((contextUsed / contextLimit) * 100))}
                  {t("% использовано")}
                </strong>
                <span>
                  {formatTokens(contextUsed)} {t("из")} {formatTokens(contextLimit)} {t("токенов")}
                </span>
              </div>
              <ChatMemoryEstimate assessment={hardwareAssessment} />
              <p className="context-memory-explanation">
                {t("Короткий чат использует меньше памяти. По мере роста разговора расход увеличивается.")}
              </p>
            </>
          )}
        </div>
      )}
    </>
  );
}
