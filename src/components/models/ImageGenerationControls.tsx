import { t } from "../../i18n";
import {
  useImageGenerationSettings,
  type ImageModelCapabilities,
} from "../../lib/imageGeneration";
import "./ImageGenerationControls.css";

function qualityLabel(value: string): string {
  switch (value.toLowerCase()) {
    case "draft":
      return t("Черновик");
    case "low":
      return t("Низкое");
    case "medium":
    case "standard":
      return t("Среднее");
    case "high":
      return t("Высокое");
    case "hd":
      return "HD";
    case "max":
    case "ultra":
      return t("Максимальное");
    default:
      return value;
  }
}

export function ImageGenerationControls({
  model,
  capabilities,
}: {
  model: string;
  capabilities: ImageModelCapabilities;
}) {
  const [settings, updateSettings] = useImageGenerationSettings(model, capabilities);

  if (!capabilities.isImageGenerator) return null;

  const hasAspect = capabilities.aspectRatios.length > 0;
  const hasResolution = capabilities.resolutions.length > 0;
  const hasSize = !hasAspect && capabilities.sizes.length > 0;
  const hasQuality = capabilities.qualities.length > 0;
  const hasFormat = capabilities.outputFormats.length > 1;
  const maxCount = capabilities.maxCount && capabilities.maxCount > 1 ? Math.min(capabilities.maxCount, 4) : 1;
  const hasCount = maxCount > 1;
  const hasAnyParam = hasAspect || hasResolution || hasSize || hasQuality || hasFormat || hasCount;

  return (
    <div className="image-gen-controls" aria-label={t("Параметры изображения")}>
      <div className="image-gen-heading">{t("Параметры изображения")}</div>
      {!hasAnyParam && (
        <p className="image-gen-auto-note">
          {t("Модель использует стандартные параметры провайдера.")}
        </p>
      )}
      {hasAspect && (
        <div className="image-gen-row">
          <span className="image-gen-label">{t("Формат")}</span>
          <div className="image-gen-pills" role="group" aria-label={t("Формат")}>
            <button
              type="button"
              className={!settings.aspectRatio ? "active" : ""}
              onClick={() => updateSettings({ aspectRatio: undefined })}
            >
              {t("Авто")}
            </button>
            {capabilities.aspectRatios.map((ratio) => (
              <button
                type="button"
                key={ratio}
                className={settings.aspectRatio === ratio ? "active" : ""}
                onClick={() => updateSettings({ aspectRatio: ratio })}
              >
                {ratio}
              </button>
            ))}
          </div>
        </div>
      )}
      {hasSize && (
        <div className="image-gen-row">
          <span className="image-gen-label">{t("Размер")}</span>
          <div className="image-gen-pills" role="group" aria-label={t("Размер")}>
            <button
              type="button"
              className={!settings.size ? "active" : ""}
              onClick={() => updateSettings({ size: undefined })}
            >
              {t("Авто")}
            </button>
            {capabilities.sizes.map((size) => (
              <button
                type="button"
                key={size}
                className={settings.size === size ? "active" : ""}
                onClick={() => updateSettings({ size })}
              >
                {size}
              </button>
            ))}
          </div>
        </div>
      )}
      {hasResolution && (
        <div className="image-gen-row">
          <span className="image-gen-label">{t("Разрешение")}</span>
          <div className="image-gen-pills" role="group" aria-label={t("Разрешение")}>
            <button
              type="button"
              className={!settings.resolution ? "active" : ""}
              onClick={() => updateSettings({ resolution: undefined })}
            >
              {t("Авто")}
            </button>
            {capabilities.resolutions.map((res) => (
              <button
                type="button"
                key={res}
                className={settings.resolution === res ? "active" : ""}
                onClick={() => updateSettings({ resolution: res })}
              >
                {res}
              </button>
            ))}
          </div>
        </div>
      )}
      {hasQuality && (
        <div className="image-gen-row">
          <span className="image-gen-label">{t("Качество")}</span>
          <div className="image-gen-pills" role="group" aria-label={t("Качество")}>
            <button
              type="button"
              className={!settings.quality ? "active" : ""}
              onClick={() => updateSettings({ quality: undefined })}
            >
              {t("Авто")}
            </button>
            {capabilities.qualities.map((q) => (
              <button
                type="button"
                key={q}
                className={settings.quality === q ? "active" : ""}
                onClick={() => updateSettings({ quality: q })}
              >
                {qualityLabel(q)}
              </button>
            ))}
          </div>
        </div>
      )}
      {hasFormat && (
        <div className="image-gen-row">
          <span className="image-gen-label">{t("Тип файла")}</span>
          <div className="image-gen-pills" role="group" aria-label={t("Тип файла")}>
            <button
              type="button"
              className={!settings.outputFormat ? "active" : ""}
              onClick={() => updateSettings({ outputFormat: undefined })}
            >
              {t("Авто")}
            </button>
            {capabilities.outputFormats.map((fmt) => (
              <button
                type="button"
                key={fmt}
                className={settings.outputFormat === fmt ? "active" : ""}
                onClick={() => updateSettings({ outputFormat: fmt })}
              >
                {fmt}
              </button>
            ))}
          </div>
        </div>
      )}
      {hasCount && (
        <div className="image-gen-row">
          <span className="image-gen-label">{t("Количество")}</span>
          <div className="image-gen-pills" role="group" aria-label={t("Количество")}>
            {Array.from({ length: maxCount }, (_, i) => i + 1).map((n) => (
              <button
                type="button"
                key={n}
                className={(settings.count ?? 1) === n ? "active" : ""}
                onClick={() => updateSettings({ count: n })}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
