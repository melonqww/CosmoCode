import { t } from "../../i18n";
import type { MissingModelComponent } from "../../lib/inference/types";
import { modelDisplayName } from "../../lib/modelCatalog";
import { formatBytesShort, useModelComponentInstaller } from "../../lib/sdEngine";
import "./MissingComponentsBanner.css";

/**
 * Non-dismissible warning shown for a specific local model that is missing required companion files.
 * Cannot be closed because the model cannot run until all missing files are installed.
 */
export function MissingComponentsBanner({
  model,
  components,
  onInstalled,
}: {
  model: string;
  components: MissingModelComponent[];
  onInstalled: () => void | Promise<void>;
}) {
  const installer = useModelComponentInstaller(() => {
    void onInstalled();
  });

  if (!components || components.length === 0) return null;

  const visionOnly = components.every(comp=>comp.role === "vision_projector");
  const totalBytes = components.reduce((sum, c) => sum + (c.sizeBytes || 0), 0);
  const isInstallingThis = installer.installingModel === model;

  return (
    <section
      className="missing-components-banner"
      role="alert"
      aria-label={visionOnly ? t("Vision projector is missing") : t("Не хватает файлов для запуска модели")}
    >
      <div className="missing-components-header">
        <div>
          <h3>
            {visionOnly ? t("Install the vision projector for {{model}} ({{size}})",{model:modelDisplayName(model),size:formatBytesShort(totalBytes)}) : t("Для запуска «{{model}}» не хватает файлов ({{count}} · {{size}})", {
              model: modelDisplayName(model),
              count: components.length,
              size: formatBytesShort(totalBytes),
            })}
          </h3>
          <p>
            {visionOnly ? t("Text chat remains available. Download this model-specific file only if you need image input.") : t(
              "Модель нельзя выбрать в чате, пока не будут установлены обязательные дополнительные файлы.",
            )}
          </p>
        </div>
        <div className="missing-components-actions">
          {isInstallingThis ? (
            <span className="missing-components-downloading" role="status">
              {installer.percent !== null
                ? t("Скачивание… {{percent}}%", { percent: installer.percent })
                : t("Скачивание…")}
            </span>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={Boolean(installer.installingModel)}
              onClick={() => void installer.install(model)}
            >
              {t("Установить")}
            </button>
          )}
        </div>
      </div>

      <ul className="missing-components-list">
        {components.map((comp) => (
          <li key={comp.filename}>
            <strong>{comp.label}</strong>
            <span>{formatBytesShort(comp.sizeBytes)}</span>
          </li>
        ))}
      </ul>

      {installer.error && installer.errorModel === model && (
        <p className="missing-components-error" role="alert">
          {installer.error}
        </p>
      )}
    </section>
  );
}
