import { locale, t } from "../../i18n";
import { CloseIcon } from "../ui/CloseIcon";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Assessment, Hardware } from "../../lib/hardwareAdvisor";
export function HardwareBadge({ assessment }: { assessment: Assessment }) {
  return (
    <span className={`hardware-badge ${assessment.status}`} data-tooltip={assessment.reason}>
      {assessment.label}
    </span>
  );
}
export function MemoryBreakdown({
  assessment,
  automatic = false,
}: {
  assessment: Assessment;
  automatic?: boolean;
}) {
  const memory = assessment.memory;
  if (!memory) return <p className="memory-unavailable">{t("Пока не удалось оценить расход памяти.")}</p>;
  const gb = (value: number) =>
    value.toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + t(" ГБ");
  const risk = assessment.unsupportedContext
    ? assessment.reason
    : memory.ramShortfallGB > 0
      ? t("Не хватает ≈ ") +
        gb(memory.ramShortfallGB) +
        t(" оперативной памяти; модель может не запуститься.")
      : memory.gpuReserveShortfallGB > 0
        ? t("Видеопамяти может не хватить. Ответы могут идти медленнее.")
        : memory.gpuBudgetGB === undefined
          ? t("Работа на процессоре может быть медленнее.")
          : assessment.warn
            ? t("Большой контекст может замедлить работу.")
            : t("Расход памяти указан примерно.");
  return (
    <div className="memory-summary brief">
      <p>
        <strong>≈ {gb(assessment.estimatedGB!)}</strong> {t(automatic ? " для этого чата ·" : " на задачу ·")}
        {memory.gpuBudgetGB !== undefined ? t("видеопамять ≈ ") + gb(memory.plannedVRAMGB) + " · " : ""}
        {t("оперативная память ≈")} {gb(memory.plannedRAMGB)}
      </p>
      <p className={assessment.warn ? "memory-brief-risk" : ""}>
        {risk}
        {!automatic && assessment.recommendedContext > 0
          ? t(" Рекомендуется ") + assessment.recommendedContext / 1000 + "K."
          : ""}
      </p>
    </div>
  );
}

export function HardwarePanel({
  hardware,
  assessment,
  loading,
  error,
  warningsEnabled,
  onToggleWarnings,
  automatic = false,
}: {
  automatic?: boolean;
  hardware: Hardware | null;
  assessment: Assessment;
  loading: boolean;
  error: string;
  warningsEnabled: boolean;
  onToggleWarnings: () => void;
}) {
  return (
    <section className="hardware-setting">
      <div className="hardware-panel-heading">
        <div>
          <h2>{t("Ваш компьютер")}</h2>
          <p>{t("Свободная память обновляется автоматически.")}</p>
        </div>
      </div>
      {loading && !hardware && <p role="status">{t("Определяем характеристики…")}</p>}
      {hardware && (
        <dl className="computer-resource-grid">
          <div className="computer-cpu">
            <dt>{t("Процессор")}</dt>
            <dd>
              {hardware.cpuName}
              <small>{t("Ядер: {{count}}", { count: hardware.cores })}</small>
            </dd>
          </div>
          <div>
            <dt>{t("Оперативная память")}</dt>
            <dd>
              {hardware.ramGB.toLocaleString(locale(), { maximumFractionDigits: 1 })} {t("ГБ")}
              <small>
                {t("Свободно {{value}} ГБ", {
                  value: hardware.availableRAMGB.toLocaleString(locale(), { maximumFractionDigits: 1 }),
                })}
              </small>
            </dd>
          </div>
          {hardware.gpus
            .filter((gpu) => gpu.dedicated)
            .map((gpu, index) => (
              <div key={index}>
                <dt>{t("Видеокарта")}</dt>
                <dd>
                  {gpu.name}
                  <small>
                    {gpu.totalGB
                      ? gpu.totalGB.toLocaleString(locale(), { maximumFractionDigits: 1 }) +
                        " " +
                        t("ГБ видеопамяти")
                      : t("Объём видеопамяти не определён")}
                    {gpu.freeGB != null
                      ? " · " +
                        t("Свободно {{value}} ГБ", {
                          value: gpu.freeGB.toLocaleString(locale(), { maximumFractionDigits: 1 }),
                        })
                      : ""}
                  </small>
                </dd>
              </div>
            ))}
        </dl>
      )}
      {error && (
        <p className="hardware-error" role="status">
          {error}
        </p>
      )}
      <MemoryBreakdown assessment={assessment} automatic={automatic} />
      <div className="hardware-warning-control">
        <div>
          <strong>{t("Предупреждать о нагрузке")}</strong>
          <p>
            {warningsEnabled ? t("Сообщать, если памяти может не хватить.") : t("Предупреждения выключены.")}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-label={t("Предупреждать о нагрузке")}
          aria-checked={warningsEnabled}
          className={`toggle ${warningsEnabled ? "on" : ""}`}
          onClick={onToggleWarnings}
        >
          <span />
        </button>
      </div>
    </section>
  );
}
export type HardwareChoice = {
  kind: "model" | "context";
  evaluatedContext?: number;
  assessment: Assessment;
  modelName: string;
  context: number;
  hardware: Hardware | null;
  apply: () => void;
  key: string;
};
export function HardwareWarning({
  choice,
  onContinue,
  onClose,
}: {
  choice: HardwareChoice;
  onContinue: (hide: boolean) => void;
  onClose: (hide: boolean) => void;
}) {
  const [hide, setHide] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return createPortal(
    <div className="modal-backdrop hardware-warning-backdrop">
      <div
        ref={ref}
        className="rename-modal hardware-warning brief-warning"
        role="dialog"
        aria-modal="true"
        aria-labelledby="hardware-warning-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose(hide);
          }
          if (event.key === "Tab") {
            const controls = [...ref.current!.querySelectorAll<HTMLElement>("button,input")];
            const index = controls.indexOf(document.activeElement as HTMLElement);
            if (event.shiftKey && index <= 0) {
              event.preventDefault();
              controls[controls.length - 1]?.focus();
            } else if (!event.shiftKey && index === controls.length - 1) {
              event.preventDefault();
              controls[0]?.focus();
            }
          }
        }}
      >
        <div className="modal-title-row">
          <h2 id="hardware-warning-title">
            {choice.kind === "model" ? t("Модель может работать медленнее") : t("Большой контекст")}
          </h2>
          <button
            type="button"
            className="modal-close"
            aria-label={t("Закрыть без изменения")}
            onClick={() => onClose(hide)}
          >
            <CloseIcon size={16} />
          </button>
        </div>
        <div className="hardware-warning-model">
          <strong>{choice.modelName}</strong>
          <span>{Math.round((choice.evaluatedContext ?? choice.context) / 1000) + t("K контекста")}</span>
        </div>
        <MemoryBreakdown assessment={choice.assessment} automatic={choice.evaluatedContext !== undefined} />

        <div className="hardware-warning-control">
          <div>
            <strong>{t("Предупреждать о нагрузке")}</strong>
          </div>
          <button
            type="button"
            role="switch"
            aria-label={t("Предупреждать о нагрузке")}
            aria-checked={!hide}
            className={`toggle ${!hide ? "on" : ""}`}
            onClick={() => setHide((value) => !value)}
          >
            <span />
          </button>
        </div>
        <div className="modal-actions">
          <button type="button" onClick={() => onClose(hide)}>
            {t("Отмена")}
          </button>
          <button type="button" onClick={() => onContinue(hide)}>
            {t("Продолжить")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
export function ChatMemoryEstimate({ assessment }: { assessment: Assessment }) {
  const memory = assessment.memory;
  if (!memory) return <p className="context-memory-compact">{t("Пока не удалось оценить расход памяти.")}</p>;
  const gb = (value: number) =>
    value.toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + t(" ГБ");
  return (
    <div className="context-memory-compact">
      <p>
        {memory.gpuBudgetGB !== undefined && (
          <span>
            {t("Видеопамять")} <strong>≈ {gb(memory.plannedVRAMGB)}</strong>
          </span>
        )}
        <span>
          {t("Оперативная память")} <strong>≈ {gb(memory.plannedRAMGB)}</strong>
        </span>
      </p>
      {memory.ramShortfallGB > 0 && (
        <small className="memory-brief-risk">{t("Для следующего ответа памяти может не хватить.")}</small>
      )}
    </div>
  );
}
