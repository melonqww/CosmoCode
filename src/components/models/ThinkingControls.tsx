import { useWorkspaceValue } from "../../lib/workspaceStorage";
import { useThinkingSupport } from "../../lib/useThinkingSupport";
import type { ApiProviderConfig } from "../../types/workspace";
import { SnapSlider } from "../ui/SnapSlider";
import { t } from "../../i18n";

const LEVEL_LABELS: Record<string, string> = {
  auto: "Автоматически",
  none: "Выключено",
  minimal: "Минимальное",
  low: "Низкое",
  medium: "Среднее",
  high: "Высокое",
  xhigh: "Очень высокое",
  max: "Максимальное",
};

const LEVEL_SHORT_LABELS: Record<string, string> = {
  auto: "Авто",
  none: "Выкл.",
  minimal: "Мин.",
  low: "Низ.",
  medium: "Сред.",
  high: "Выс.",
  xhigh: "Оч. выс.",
  max: "Макс.",
};

export function ThinkingControls({
  model,
  connected,
  apiConfig,
  sharedPreferences,
  onSharedPreferences,
}: {
  model: string;
  connected: boolean;
  apiConfig?: ApiProviderConfig;
  sharedPreferences?: Record<string, {enabled:boolean;level?:string}>;
  onSharedPreferences?: React.Dispatch<React.SetStateAction<Record<string, {enabled:boolean;level?:string}>>>;
}) {
  const isApi = model.startsWith("api:");
  const { metadata, probing } = useThinkingSupport(model, connected, apiConfig);
  const [localPreferences, setLocalPreferences] = useWorkspaceValue<Record<string, { enabled: boolean; level?: string }>>("cosmocode.thinking-controls.v1", {});
  const preferences = sharedPreferences ?? localPreferences;
  const setPreferences = onSharedPreferences ?? setLocalPreferences;

  if (isApi && probing) {
    return (
      <div className="thinking-controls">
        <div className="thinking-status">
          <span>{t("Усилие и размышления")}</span>
          <span>{t("Проверяем…")}</span>
        </div>
      </div>
    );
  }

  if ((!isApi && !connected) || metadata?.model !== model || !Array.isArray(metadata.controls.values)) {
    return null;
  }
  const controls = metadata.controls;
  const levels = controls.values.filter((value): value is string => typeof value === "string");
  if (controls.mode === "none") return (
    <div className="thinking-controls"><div className="thinking-status"><span>{t("Размышления")}</span><span>{t("У этой модели нет режима размышления")}</span></div></div>
  );
  if (controls.mode === "observed") return (
    <div className="thinking-controls">
      <div className="thinking-status"><span>{t("Размышления")}</span><strong>{t("Подтверждены ответом модели")}</strong></div>
      <p className="thinking-explanation">{t("Модель вернула рассуждение. Возможность отключения пока не подтверждена.")}</p>
    </div>
  );

  // Dynamic API levels slider (exact SnapSlider from ModelCatalog)
  if (isApi && controls.mode === "levels" && levels.length > 0) {
    const choice = preferences[model];
    const options = typeof controls.default === "string" && levels.includes(controls.default) ? levels : ["auto", ...levels];
    const currentLevel = levels.includes(choice?.level ?? "")
      && choice?.enabled ? choice.level!
      : typeof controls.default === "string" && levels.includes(controls.default)
        ? controls.default
        : "auto";
    const currentIndex = Math.max(0, options.indexOf(currentLevel));
    return (
      <div className="thinking-controls">
        <div className="thinking-status">
          <span>{t("Усилие к задаче")}</span>
          <strong>{t(LEVEL_LABELS[currentLevel] ?? currentLevel)}</strong>
        </div>
        <SnapSlider
          value={currentIndex}
          min={0}
          max={options.length - 1}
          marks={options.map((_, index) => index)}
          label={t("Усилие к задаче")}
          onChange={(index) => {
            const nextLevel = options[index] ?? options[0];
            setPreferences((current) => ({
              ...current,
              [model]: nextLevel === "auto" ? { enabled: true } : { enabled: true, level: nextLevel },
            }));
          }}
        />
        <div className="catalog-slider-labels">
          {options.map((lvl) => (
            <span key={lvl}>{t(LEVEL_SHORT_LABELS[lvl] ?? lvl)}</span>
          ))}
        </div>
      </div>
    );
  }

  // Dynamic API boolean toggle (e.g. Gemma via API — thinking on/off like local models)
  if (isApi && controls.mode === "toggle") {
    const choice = preferences[model];
    const enabled = choice?.enabled ?? controls.default === true;
    return (
      <div className="thinking-controls">
        <label className="thinking-toggle">
          <span>{t("Размышления")}</span>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) =>
              setPreferences((current) => ({
                ...current,
                [model]: { enabled: e.target.checked },
              }))
            }
          />
        </label>
        {!choice && controls.default == null && <p className="thinking-explanation">{t("Автоматически")}</p>}
      </div>
    );
  }

  if (controls.mode === "unknown")
    return (
      <div className="thinking-controls">
        <div className="thinking-status">
          <span>{t("Размышления")}</span>
          <span>{t("Режим не подтверждён")}</span>
        </div>
        <p className="thinking-explanation">
          {t(isApi ? "Провайдер не сообщил доступные уровни. Используется режим модели по умолчанию." : "Движок не сообщает, можно ли отключить размышление. Используется режим модели по умолчанию.")}
        </p>
      </div>
    );
  if (!levels.length && !controls.values.includes(true)) return null;
  const always = controls.mode === "always",
    choice = preferences[model],
    enabled = always || (choice?.enabled ?? controls.default !== false),
    level = levels.includes(choice?.level ?? "")
      ? choice!.level!
      : typeof controls.default === "string"
        ? controls.default
        : levels[0];
  return (
    <div className="thinking-controls">
      {always ? (
        <>
          <div className="thinking-status">
            <span>{t("Размышления")}</span>
            <strong>{t("Всегда включено")}</strong>
          </div>
          <p className="thinking-explanation">
            {t(
              controls.reason === "engine_ignores_disable"
                ? "В проверенной связке этих весов и версии llama-server размышление продолжается даже при запросе отключения."
                : "Модель предоставляет только режимы с размышлением. Отключение недоступно.",
            )}
          </p>
        </>
      ) : (
        <label className="thinking-toggle">
          <span>{t("Размышления")}</span>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) =>
              setPreferences((current) => ({ ...current, [model]: { enabled: e.target.checked, level } }))
            }
          />
        </label>
      )}
      {enabled && levels.length > 0 && (
        <div className="thinking-level-slider">
          <div className="thinking-status">
            <span>{t("Усилие к задаче")}</span>
            <strong>{t(LEVEL_LABELS[level] ?? level)}</strong>
          </div>
          <SnapSlider
            value={Math.max(0, levels.indexOf(level))}
            min={0}
            max={levels.length - 1}
            marks={levels.map((_, index) => index)}
            label={t("Усилие к задаче")}
            onChange={(index) => {
              const nextLevel = levels[index] ?? levels[0];
              setPreferences((current) => ({ ...current, [model]: { enabled: true, level: nextLevel } }));
            }}
          />
          <div className="catalog-slider-labels">
            {levels.map((lvl) => (
              <span key={lvl}>{t(LEVEL_SHORT_LABELS[lvl] ?? lvl)}</span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
