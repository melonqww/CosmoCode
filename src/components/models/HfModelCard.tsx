import { useState, type MouseEvent } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { locale, t } from "../../i18n";
import { hfRepo, useHfFiles, type HfModel } from "../../lib/huggingFace";
import { modelCatalog, installedModel } from "../../lib/modelCatalog";
import type { ModelSetupState } from "../../lib/modelSetup";
import { measuredImageSpeed, type SpeedData } from "../../lib/modelSpeed";
import { ImageSpeedValue } from "./ImageSpeedValue";
import { MissingComponentsBanner } from "./MissingComponentsBanner";
import { OptionalMtpBanner } from "./OptionalMtpBanner";
import {
  estimateCatalogSpeed,
  estimateQuantBytes,
  filterModelVariants,
  formatSpeedValue,
  isModelCompatible,
  isModelInstallable,
  pickDefaultVariant,
  quantPrecisionBits,
  variantBillions,
} from "../../lib/catalogSpeed";
import {
  useSpeechStatus,
  useSpeechDownload,
  startCatalogSpeechDownload,
  cancelSpeechDownload,
} from "../../lib/speechModels";
import { RepositoryDownloadAction, ModelFolderButton } from "./RepositoryDownload";
import { CatalogSelect } from "../ui/CatalogSelect";

export function HfModelCard({
  entry,
  setup,
  quants,
  diskLimit,
  compatibleOnly = false,
  speedData = null,
  onDelete,
}: {
  entry: HfModel;
  setup: ModelSetupState;
  quants: string[];
  diskLimit: string;
  compatibleOnly?: boolean;
  speedData?: SpeedData | null;
  onDelete: (tag: string, name: string) => void;
}) {
  const files = useHfFiles(entry),
    model = files.model;
  const variants = filterModelVariants(model, quants, diskLimit, compatibleOnly);
  const [choice, setChoice] = useState(""),
    [linkError, setLinkError] = useState("");
  const variant =
    variants.find((item) => item.quant === choice) ??
    pickDefaultVariant(variants);
  const tag = entry.localTag ?? (variant ? `hf.co/${model.id}:${variant.quant}` : "");
  const found = setup.models.find(
    (local) =>
      local.name.toLowerCase() === tag.toLowerCase() ||
      (hfRepo(local.name)?.toLowerCase() === model.id.toLowerCase() &&
        (local.details?.quantization_level ?? local.name.split(":").slice(-1)[0])?.toLowerCase() ===
          variant?.quant.toLowerCase()),
  );
  const job = setup.downloads.find((job) => job.model.toLowerCase() === tag.toLowerCase());
  const running = job?.state === "running" || job?.state === "pausing" || job?.state === "cancelling",
    active = setup.downloads.some((job) => ["running", "pausing", "cancelling"].includes(job.state));
  const busy = found && setup.busyModels.some((name) => name.toLowerCase() === found.name.toLowerCase());
  const removable =
    found &&
    (hfRepo(found.name) !== null || modelCatalog.some((known) => installedModel([found], known.localModel)));
  const bytes = found?.size ?? variant?.bytes ?? (model.libraryId ? model.variants[0]?.bytes : null);
  const isImage=model.task === "text-to-image" || found?.capabilities?.includes("image-generation") === true;
  const installable = isModelInstallable(model);
  const modelCompatible = isModelCompatible(model);
  const variantIncompatible = installable && !!variant && !variant.complete;

  const estimateVariantSpeed = (quantName: string, quantBytes: number | null) =>
    estimateCatalogSpeed(model, quantName, quantBytes, speedData, setup.models);

  const selectedSpeed = variant
    ? estimateVariantSpeed(variant.quant, found?.size ?? variant.bytes)
    : found
      ? estimateVariantSpeed(found.details?.quantization_level ?? found.name, found.size ?? null)
      : null;

  const estimatedBytesForLoad =
    bytes ?? (variant ? estimateQuantBytes(model, variant.quant, variant.bytes) : null);
  const displayBillions = variantBillions(model, variant);
  const precisionBits = variant ? quantPrecisionBits(variant.quant) : null;

  const loadInfo = (() => {
    if (isImage || !modelCompatible || variantIncompatible || !estimatedBytesForLoad || !speedData?.deviceInfo?.ramGB)
      return null;
    const ramGB = speedData.deviceInfo.ramGB;
    const vramGB = speedData.deviceInfo.gpus?.reduce((sum, gpu) => sum + (gpu.totalGB ?? 0), 0) ?? 0;
    const weightGB = estimatedBytesForLoad / 1024 ** 3;
    const estimatedGB = weightGB * 1.2 + 0.8;
    const fitsComfortably = vramGB > 0 ? estimatedGB <= vramGB * 0.88 : estimatedGB <= ramGB * 0.55;
    if (fitsComfortably) {
      return {
        level: "ok" as const,
        label: t("Обычная нагрузка"),
        hint: t("Ориентировочно потребуется около {{need}} ГБ памяти.", {
          need: estimatedGB.toLocaleString(locale(), { maximumFractionDigits: 1 }),
        }),
      };
    }
    const heavy = estimatedGB > Math.max(vramGB, ramGB * 0.85);
    return {
      level: heavy ? ("heavy" as const) : ("elevated" as const),
      label: t("Повышенная нагрузка"),
      hint: heavy
        ? t("Ориентировочно потребуется около {{need}} ГБ — может не поместиться в доступную память ({{ram}} ГБ RAM).", {
            need: estimatedGB.toLocaleString(locale(), { maximumFractionDigits: 1 }),
            ram: Math.round(ramGB),
          })
        : t("Ориентировочно потребуется около {{need}} ГБ — возможна высокая нагрузка на память и процессор.", {
            need: estimatedGB.toLocaleString(locale(), { maximumFractionDigits: 1 }),
          }),
    };
  })();
  const taskLabel: Record<string, string> = {
    "text-to-image": "Генерация картинок",
    "text-to-video": "Генерация видео",
    "text-to-audio": "Генерация аудио",
    "automatic-speech-recognition": "Расшифровка аудио",
  };
  const href = entry.id.startsWith("local:") ? null : `https://huggingface.co/${model.id}`;
  async function open(event?: MouseEvent<HTMLAnchorElement>) {
    event?.preventDefault();
    if (!href) return;
    try {
      await openUrl(href);
      setLinkError("");
    } catch {
      setLinkError(t("Не удалось открыть сайт"));
    }
  }
  return (
    <article className="catalog-model-card">
      <div className="catalog-model-header">
        <div className="catalog-model-mark" aria-hidden="true">
          {model.family === "Qwen" ? "Q" : model.name[0]?.toUpperCase()}
        </div>
        <div className="catalog-model-identity">
          <h2>
            {href ? (
              <a href={href} onClick={open} data-tooltip={t("Открыть модель на Hugging Face")}>
                {model.name}
              </a>
            ) : (
              model.name
            )}
          </h2>
        </div>
      </div>
      <p className="catalog-model-description">
        {entry.localTag ? t("Установлена локально.") : model.id.split("/")[0]}
      </p>
      <div className="catalog-model-tags">
        {displayBillions > 0 && (
          <span
            data-tooltip={t(
              "Число параметров модели ({{billions}}B) одинаково для всех квантов; при смене кванта меняется битность весов, объём памяти и скорость.",
              { billions: displayBillions.toLocaleString(locale(), { maximumFractionDigits: 1 }) },
            )}
          >
            {displayBillions.toLocaleString(locale(), { maximumFractionDigits: 1 })}B
          </span>
        )}
        {variant && precisionBits !== null && (
          <span
            data-tooltip={
              precisionBits >= 16
                ? t("Без квантования ({{bits}}-бит) — максимальное качество, но большой объём памяти.", {
                    bits: precisionBits,
                  })
                : t("Квантование {{quant}} ({{bits}}-бит на параметр).", {
                    quant: variant.quant,
                    bits: precisionBits,
                  })
            }
          >
            {precisionBits >= 16
              ? `${precisionBits}-${t("бит")} (${t("без сжатия")})`
              : `${precisionBits}-${t("бит")}`}
          </span>
        )}
        <span>{t(model.family)}</span>
        {isImage && <span>{t("Генерация картинок")}</span>}
        {(model.format || (!isImage && (entry.localTag || model.variants.length > 0))) && (
          <span>{model.format || "GGUF"}</span>
        )}
        {model.gated && <span>{t("Требуется доступ")}</span>}
        {(!modelCompatible || variantIncompatible) && (
          <span
            className="catalog-tag-incompatible"
            data-tooltip={t(
              model.gated
                ? "Для этой модели требуется доступ в аккаунте Hugging Face."
                : variantIncompatible
                  ? "Этот вариант квантования несовместим с автоматической загрузкой."
                  : "Запуск этой модели пока не поддерживается текущим движком.",
            )}
          >
            {t(!modelCompatible ? "Несовместимо" : "Квант несовместим")}
          </span>
        )}
        {loadInfo && (
          <span className={`catalog-tag-load-${loadInfo.level}`} data-tooltip={loadInfo.hint}>
            {loadInfo.label}
          </span>
        )}
        {isImage && <ImageSpeedValue sample={measuredImageSpeed(found,speedData)}/>}
        {(model.imageCompanionBytes ?? 0) > 0 && <span data-tooltip={t("Required compatible VAE and text encoder; download after primary model")}>{t("Additional files: {{size}} GiB",{size:((model.imageCompanionBytes ?? 0)/1024**3).toLocaleString(locale(),{maximumFractionDigits:1})})}</span>}
        {isImage && model.imageCompanionsRequired && !(model.imageCompanionBytes ?? 0) && <span data-tooltip={t("Compatible companion sizes are checked after primary installation.")}>{t("Additional files required")}</span>}
        {modelCompatible && !variantIncompatible && selectedSpeed && (
          <span
            className="catalog-tag-speed"
            data-tooltip={
              selectedSpeed.basis === "measured"
                ? t("Измерено на этом компьютере")
                : selectedSpeed.basis === "samples" && selectedSpeed.source
                  ? t("Прогноз по замерам на этом компьютере. Учтено моделей: {{count}}. Источники: {{models}}.", {
                      count: selectedSpeed.sources.length, models: selectedSpeed.sources.join(", "),
                    })
                  : t("Примерная оценка скорости по характеристикам этого компьютера")
            }
          >
            {formatSpeedValue(selectedSpeed, locale())} {t("ток/с")}
          </span>
        )}
        {model.censorship === "uncensored" && <span>{t("Без цензуры")}</span>}
        {model.censorship === "censored" && <span>{t("С цензурой")}</span>}
      </div>
      {variants.length > 0 && (
        <div className="catalog-variant">
          <span>{isImage?t("Weight variant"):t("Квантование")}</span>
          <CatalogSelect
            label={isImage?t("Weight variant"):t("Квантование {{name}}", { name: model.name })}
            value={variant?.quant ?? ""}
            onChange={setChoice}
            options={variants.map((item) => {
              if (!item.complete) {
                return { value: item.quant, label: `${item.quant} · ${t("Несовместим")}` };
              }
              const speed = estimateVariantSpeed(item.quant, item.bytes);
              if (speed) {
                return {
                  value: item.quant,
                  label: `${item.quant} · ${formatSpeedValue(speed, locale())} ${t("ток/с")}`,
                };
              }
              return { value: item.quant, label: item.quant };
            })}
          />
        </div>
      )}
      {found?.mtpStatus && !isImage && <OptionalMtpBanner model={found} runtimeReady={setup.runtimeExternalMtp && (found.mtpExternalFormat!=="nextn" || setup.runtimeExternalNextnMtp)} onInstalled={()=>setup.refresh(true)}/>}
      {found && !!found.missingComponents?.length && <MissingComponentsBanner model={found.name} components={found.missingComponents} onInstalled={()=>setup.refresh(true)}/>}
      {files.error && (
        <p className="catalog-error" role="alert">
          {t("Не удалось получить список файлов модели.")}
        </p>
      )}
      {linkError && (
        <p className="catalog-error" role="alert">
          {linkError}
        </p>
      )}
      {running && (
        <div className="catalog-download" role="status">
          <div>
            <span>{t(job.state === "pausing" ? "Приостанавливаем…" : job.state === "cancelling" ? "Останавливаем загрузку…" : "Скачивание…")}</span>
            <span>{job.total > 0 ? Math.round((job.completed / job.total) * 100) + "%" : ""}</span>
          </div>
          <progress
            max={job.total || undefined}
            value={job.total ? job.completed : undefined}
            aria-label={t("Загрузка модели {{name}}", { name: model.name })}
          />
        </div>
      )}
      {job?.state === "failed" && (
        <p className="catalog-error" role="alert">
          {t("Не удалось скачать модель: {{error}}", { error: job.error ?? "" })}
        </p>
      )}
      <footer className="catalog-model-footer">
        <div className="catalog-model-size">
          <strong>
            {bytes
              ? `${(bytes / 1024 ** 3).toLocaleString(locale(), { maximumFractionDigits: 2 })} ${t("ГБ")}`
              : estimatedBytesForLoad && installable
                ? `≈ ${(estimatedBytesForLoad / 1024 ** 3).toLocaleString(locale(), { maximumFractionDigits: 2 })} ${t("ГБ")}`
                : files.loading
                  ? t("Уточняем размер…")
                  : installable
                    ? t("Размер неизвестен")
                    : t(taskLabel[model.task] ?? "Страница модели")}
          </strong>
          <small>
            {t(
              found || model.libraryId
                ? "На диске"
                : installable
                  ? bytes
                    ? (isImage?"Model file size":"Размер файлов GGUF")
                    : (isImage?"Estimated model file size":"Примерный размер GGUF")
                  : "Страница модели",
            )}
          </small>
        </div>
        <div className="catalog-model-actions">
          {model.libraryId ||
          (!installable && !model.speechFiles?.length) ||
          (!setup.connected && !isImage && !entry.localTag && !model.speechFiles?.length) ? (
            <RepositoryDownloadAction repo={model.id} />
          ) : model.speechFiles?.length ? (
            <SpeechCatalogAction model={model} />
          ) : running ? (
            <button
              type="button"
              className="catalog-secondary"
              disabled={job.state !== "running"}
              onClick={() => void setup.cancel(tag)}
            >
              {t("Отменить загрузку")}
            </button>
          ) : found ? (
            <>
              {removable && (
                <button
                  type="button"
                  className="catalog-remove"
                  data-tooltip={t("Удалить модель")}
                  aria-label={t("Удалить модель {{name}}", { name: model.name })}
                  disabled={!!busy || active || !!setup.deleting || !!setup.starting}
                  onClick={() => onDelete(found.name, model.name)}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5" />
                  </svg>
                </button>
              )}
              <ModelFolderButton kind="ollama" id={found.name} />
              <span className="catalog-installed">{t("Установлено")}</span>
            </>
          ) : !installable ? (
            <button
              type="button"
              className="catalog-secondary"
              onClick={() => void open()}
              data-tooltip={t("Открыть модель на Hugging Face")}
            >
              {t("Подробнее")}
            </button>
          ) : (
            <button
              type="button"
              className="catalog-primary"
              data-tooltip={t(
                model.gated
                  ? "Эта модель требует доступа в аккаунте Hugging Face."
                  : !variant?.complete
                    ? "Этот вариант GGUF недоступен для автоматической загрузки."
                    : "Скачать модель",
              )}
              disabled={
                (!setup.connected && !isImage) ||
                !!setup.starting ||
                !!setup.deleting ||
                model.gated ||
                !variant?.complete ||
                files.loading ||
                !!files.error
              }
              onClick={() => {
                if (isImage && !window.confirm(t("Скачать модель {{model}}? Размер основных весов: {{size}} байт. Проверьте лицензию на странице модели. Дополнительные файлы скачиваются отдельно.",{model:model.name,size:variant?.bytes?.toLocaleString(locale())??"?"}))) return;
                void setup.start(tag);
              }}
            >
              {t(setup.starting === tag ? "Подготовка…" : "Скачать модель")}
            </button>
          )}
        </div>
      </footer>
    </article>
  );
}

function SpeechCatalogAction({ model }: { model: HfModel }) {
  const [choice, setChoice] = useState(model.speechFiles?.[0] ?? "");
  const { status } = useSpeechStatus(),
    download = useSpeechDownload();
  const ready = status?.models.some((item) => item.ready && item.name === model.id + " · " + choice);
  return (
    <div className="speech-catalog-action">
      <CatalogSelect
        label={t("Вариант распознавания")}
        value={choice}
        onChange={setChoice}
        options={(model.speechFiles ?? []).map((file) => ({
          value: file,
          label: file.replace(/^ggml-/, "").replace(/\.bin$/, ""),
        }))}
      />
      {ready ? (
        <span>{t("Установлено")}</span>
      ) : download?.busy ? (
        <button type="button" onClick={() => void cancelSpeechDownload()}>
          {t("Отменить загрузку")}
        </button>
      ) : (
        <button
          type="button"
          disabled={model.gated || !status?.runtimeReady || status?.busy}
          onClick={() => void startCatalogSpeechDownload(model.id, choice)}
        >
          {t("Скачать модель")}
        </button>
      )}
    </div>
  );
}
