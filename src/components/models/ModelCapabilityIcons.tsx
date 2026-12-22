import { t } from "../../i18n";
import { restrictedFormatsFor, type ResolvedModalities } from "../../lib/modelModalities";

type CapItem = {
  id: string;
  kind: "input" | "output" | "muted";
  tooltip: string;
  glyph: "text" | "image_in" | "image_out" | "image_missing" | "audio_in" | "audio_out" | "video_in" | "video_out";
};

function buildCapabilityItems(modalities: ResolvedModalities): CapItem[] {
  const items: CapItem[] = [];
  const hasTextOutput = modalities.output.includes("text");
  const hasTextInput = modalities.input.includes("text");
  const isPureImageGen = !hasTextOutput && modalities.output.includes("image");
  if (hasTextOutput || (hasTextInput && !isPureImageGen)) {
    items.push({
      id: "text",
      kind: "input",
      glyph: "text",
      tooltip: t("Обработка и генерация текста"),
    });
  }
  if (modalities.input.includes("image")) {
    const only = restrictedFormatsFor("image", modalities.inputFormats);
    items.push({
      id: "image_in",
      kind: "input",
      glyph: "image_in",
      tooltip: only
        ? t("Анализ изображений (только: {{formats}})", { formats: only.join(", ") })
        : t("Анализ изображений (вход)"),
    });
  } else if (modalities.missingMmproj) {
    items.push({
      id: "image_missing",
      kind: "muted",
      glyph: "image_missing",
      tooltip: t("Поддерживает изображения, но не установлен файл проектора (mmproj) — сейчас доступен только текст"),
    });
  }
  if (modalities.output.includes("image")) {
    const only = restrictedFormatsFor("image", modalities.outputFormats);
    items.push({
      id: "image_out",
      kind: "output",
      glyph: "image_out",
      tooltip: only
        ? t("Создание изображений (только: {{formats}})", { formats: only.join(", ") })
        : t("Создание изображений (генерация)"),
    });
  }
  if (modalities.input.includes("audio")) {
    const only = restrictedFormatsFor("audio", modalities.inputFormats);
    items.push({
      id: "audio_in",
      kind: "input",
      glyph: "audio_in",
      tooltip: only
        ? t("Анализ аудио (только: {{formats}})", { formats: only.join(", ") })
        : t("Анализ и расшифровка аудио (вход)"),
    });
  }
  if (modalities.output.includes("audio")) {
    const only = restrictedFormatsFor("audio", modalities.outputFormats);
    items.push({
      id: "audio_out",
      kind: "output",
      glyph: "audio_out",
      tooltip: only
        ? t("Создание аудио (только: {{formats}})", { formats: only.join(", ") })
        : t("Создание аудио и синтез речи (генерация)"),
    });
  }
  if (modalities.input.includes("video")) {
    const only = restrictedFormatsFor("video", modalities.inputFormats);
    items.push({
      id: "video_in",
      kind: "input",
      glyph: "video_in",
      tooltip: only
        ? t("Анализ видео (только: {{formats}})", { formats: only.join(", ") })
        : t("Анализ видео (вход)"),
    });
  }
  if (modalities.output.includes("video")) {
    const only = restrictedFormatsFor("video", modalities.outputFormats);
    items.push({
      id: "video_out",
      kind: "output",
      glyph: "video_out",
      tooltip: only
        ? t("Создание видео (только: {{formats}})", { formats: only.join(", ") })
        : t("Создание видео (генерация)"),
    });
  }
  return items;
}

function CapabilityGlyph({ glyph }: { glyph: CapItem["glyph"] }) {
  switch (glyph) {
    case "text":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M3 4h10M3 8h10M3 12h6.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case "image_in":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="2" stroke="currentColor" strokeWidth="1.4" />
          <circle cx="5.7" cy="6.1" r="1.1" fill="currentColor" />
          <path d="M3.2 11.7 6.5 8.5l2.2 2.1 1.7-1.6 2.4 2.7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "image_missing":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="2" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2.2 1.8" />
          <path d="M3.2 12.8 12.8 3.2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
        </svg>
      );
    case "image_out":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M9.5 2.8H4.2a2 2 0 0 0-2 2v6.4a2 2 0 0 0 2 2h7.6a2 2 0 0 0 2-2V7.2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
          <path d="M3.3 11.8 6.4 8.7l2 1.9 1.6-1.4 2.1 2.2" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M12.6 1.6v3.2M11 3.2h3.2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
        </svg>
      );
    case "audio_in":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="6" y="2.2" width="4" height="6.8" rx="2" stroke="currentColor" strokeWidth="1.4" />
          <path d="M4 7.6a4 4 0 0 0 8 0M8 11.6v2.2M5.8 13.8h4.4" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
        </svg>
      );
    case "audio_out":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M2.5 6.4h2.4l3-2.6v8.4l-3-2.6H2.5a.8.8 0 0 1-.8-.8V7.2a.8.8 0 0 1 .8-.8Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
          <path d="M10.4 6.2a2.6 2.6 0 0 1 0 3.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          <path d="M13 2.2v3M11.5 3.7h3" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
        </svg>
      );
    case "video_in":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="1.8" y="3.5" width="8.8" height="9" rx="1.8" stroke="currentColor" strokeWidth="1.4" />
          <path d="M10.6 6.7 14.2 4.6v6.8l-3.6-2.1" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
        </svg>
      );
    case "video_out":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M9.4 3.6H3.6a1.8 1.8 0 0 0-1.8 1.8v5.2a1.8 1.8 0 0 0 1.8 1.8h5.2a1.8 1.8 0 0 0 1.8-1.8V7.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
          <path d="M10.6 8.6 13.9 10.6V6.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M12.6 1.8v3.2M11 3.4h3.2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
        </svg>
      );
  }
}

export function ModelCapabilityIcons({
  modalities,
  size = "row",
}: {
  modalities: ResolvedModalities;
  size?: "row" | "compact";
}) {
  const items = buildCapabilityItems(modalities);
  if (items.length === 0) return null;
  return (
    <span className={`model-cap-icons model-cap-icons-${size}`} aria-label={t("Возможности модели")}>
      {items.map((item) => (
        <span
          key={item.id}
          className={`model-cap-icon model-cap-icon-${item.kind}`}
          data-tooltip={item.tooltip}
          aria-label={item.tooltip}
        >
          <CapabilityGlyph glyph={item.glyph} />
        </span>
      ))}
    </span>
  );
}
