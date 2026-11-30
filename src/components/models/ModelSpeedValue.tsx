import type { ModelSpeed } from "../../lib/modelSpeed";
import { locale, t } from "../../i18n";

// A short-prompt measurement cannot represent the speed of a filled window.
export function ModelSpeedValue({ speed }: { speed: ModelSpeed | null }) {
  if (!speed) return null;
  const number=speed.value.toLocaleString(locale(),{maximumFractionDigits:speed.kind==="measured"?1:0});
  const context=speed.contextTokens?.toLocaleString(locale())??"—";
  const unknown=speed.contextStatus==="unknown";
  const hint=unknown
    ? t("Скорость прежних запросов. Окно {{context}} ещё не измерено.",{context})
    : t("Оценка для окна {{context}} токенов.",{context})+
      (speed.contextStatus==="extrapolated"?" "+t("Точность ниже за пределами замеров."):"");
  const sources=speed.kind==="estimated"?" "+t("Основа: {{count}} моделей.",{count:speed.sources.length}):"";
  return <span className="model-measured-speed" data-kind={speed.kind} data-tooltip={hint+sources+(speed.settingsDiffer?" "+t("Настройки отличаются."):"")}>
    {unknown?t(speed.kind==="measured"?"Замер: {{speed}} ток/с":"Ориентир: ≈ {{speed}} ток/с",{speed:number}):`≈ ${number} ${t("ток/с")}`}
  </span>;
}
