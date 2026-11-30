import { useEffect, useState } from "react";
import { t, locale } from "../../i18n";
import { averageTokenSpeed, lastGenerationRecords, summarizeCost, formatCost, type TokenUsage } from "../../lib/tokenUsage";
export function GenerationSpeed({
  records = [],
  generating = false,
  requestId,
  isApiModel = false,
}: {
  records?: TokenUsage[];
  generating?: boolean;
  requestId?: string;
  isApiModel?: boolean;
}) {
  const [now, setNow] = useState(Date.now());
  const generation = lastGenerationRecords(records, requestId);
  const active = !isApiModel && (generating || generation.some((record) => record.status === "running"));
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [active]);
  const running = generation.filter(
    (record) =>
      record.status === "running" &&
      typeof record.liveTokensPerSecond === "number" &&
      Number.isFinite(record.liveTokensPerSecond),
  );
  const average = averageTokenSpeed(generation);
  if(isApiModel){
    const cost=summarizeCost(generation);
    if(cost.value===null||cost.value===0)return null;
    return <div className="generation-speed generation-cost"><span>{formatCost(cost,locale())}</span></div>;
  }
  if(!active && average === null)return null;
  const speed = running.reduce(
    (sum, record) =>
      sum +
      (Math.max(now, Date.now()) - (record.speedUpdatedAt ?? 0) < 1500
        ? Math.max(0, record.liveTokensPerSecond!)
        : 0),
    0,
  );
  const format = (value: number) =>
    value.toLocaleString(locale(), { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  return (
    <div className="generation-speed">
      <span
        data-tooltip={t(
          active
            ? "Предварительная скорость потока. Точное среднее — в статистике токенов."
            : "Средняя скорость последней генерации",
        )}
      >
        {active ? (running.length ? "≈ " + format(speed) : "…") : format(average!)} {t("ток/с")}
      </span>
    </div>
  );
}
