import { useEffect, useMemo, useState } from "react";
import { t } from "../../i18n";
import {
  parseAspectGeometry,
  readGeneratedImageUrl,
  type GeneratedImageRecord,
  type ImageGenerationState,
  type ImageSlotProgress,
} from "../../lib/imageGeneration";
import "./GeneratedImageGallery.css";
import { ImageViewer } from "./ImageViewer";

function useResolvedImageUrls(images: GeneratedImageRecord[]) {
  const [urls, setUrls] = useState<Record<string, string>>({});

  useEffect(() => {
    let alive = true;
    for (const img of images) {
      if (!img.path) continue;
      if (urls[img.id]) continue;
      void readGeneratedImageUrl(img.path)
        .then((url) => {
          if (alive && url) {
            setUrls((prev) => (prev[img.id] === url ? prev : { ...prev, [img.id]: url }));
          }
        })
        .catch(() => {});
    }
    return () => {
      alive = false;
    };
  }, [images]);

  return urls;
}

export function GeneratedImageGallery({
  images,
  generation,
  onOpenImage,
  onOpenSubagent,
}: {
  images?: GeneratedImageRecord[];
  generation?: ImageGenerationState;
  onOpenImage?: (image: GeneratedImageRecord) => void;
  onOpenSubagent?: (subagentId: string) => void;
}) {
  const list = images ?? [];
  const [activeIndex, setActiveIndex] = useState(0);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const urls = useResolvedImageUrls(list);

  useEffect(() => {
    if (activeIndex >= list.length && list.length > 0) {
      setActiveIndex(0);
    }
  }, [activeIndex, list.length]);

  const isGenerating = generation?.active === true;
  const subagent = generation?.subagent ?? list[0]?.subagent;

  const geometry = useMemo(() => {
    if (isGenerating && generation) {
      return parseAspectGeometry(generation.aspectRatio, generation.size);
    }
    const active = list[activeIndex] ?? list[0];
    if (active?.width && active?.height) {
      const ratio = active.width / active.height;
      return {
        ratio,
        cssRatio: `${active.width} / ${active.height}`,
        orientation: ratio > 1.08 ? "landscape" : ratio < 0.92 ? "portrait" : "square",
      } as const;
    }
    return parseAspectGeometry(active?.aspectRatio, active?.size);
  }, [isGenerating, generation, list, activeIndex]);

  if (!isGenerating && list.length === 0) return null;

  // Live generation placeholder
  if (isGenerating && generation) {
    const slots: ImageSlotProgress[] = generation.slots.length > 0
      ? generation.slots
      : Array.from({ length: Math.max(1, generation.count) }, (_, i): ImageSlotProgress => ({
          index: i,
          status: "generating",
          percent: null,
        }));
    const latestPreview = [...slots]
      .reverse()
      .find((s) => s.previewDataUrl || s.image?.path);
    const badgeDirection = geometry.orientation === "portrait" ? "vertical" : "rtl";

    return (
      <div className="generated-image-card is-generating">
        {subagent && (
          <button
            type="button"
            className="generated-image-subagent-pill"
            onClick={() => onOpenSubagent?.(subagent.id)}
            data-tooltip={t("Открыть чат субагента")}
          >
            {t("Создаётся в субагенте: {{name}}", { name: subagent.name })}
          </button>
        )}
        <div
          className={`generated-image-stage placeholder orientation-${geometry.orientation}`}
          style={{ aspectRatio: geometry.cssRatio }}
          role="status"
          aria-label={t("Генерация изображения")}
        >
          {latestPreview?.previewDataUrl && (
            <img
              className="generated-image-preview-blur"
              src={latestPreview.previewDataUrl}
              alt=""
            />
          )}
          <div
            className={`generated-image-progress-badges dir-${badgeDirection}`}
            aria-label={t("Прогресс генерации")}
          >
            {slots.map((slot) => {
              const num = slot.index + 1;
              const hasPercent = typeof slot.percent === "number" && Number.isFinite(slot.percent);
              const done = slot.status === "completed";
              const failed = slot.status === "failed";
              const tooltip = done
                ? t("Изображение №{{n}} готово", { n: num })
                : failed
                  ? t("Ошибка генерации изображения №{{n}}", { n: num })
                  : t("Создаётся изображение №{{n}}", { n: num });
              return (
                <span
                  key={slot.index}
                  className={`generated-image-badge status-${slot.status}`}
                  data-tooltip={tooltip}
                  aria-label={tooltip}
                >
                  {done ? (
                    "✓"
                  ) : failed ? (
                    "!"
                  ) : hasPercent ? (
                    `${Math.round(slot.percent!)}%`
                  ) : (
                    <>
                      <span className="generated-image-badge-spinner" aria-hidden="true" />
                      {slots.length === 1 ? t("Генерация…") : `#${num}`}
                    </>
                  )}
                </span>
              );
            })}
          </div>
          {slots.every((s) => s.percent == null && s.status !== "completed") && (
            <span className="generated-image-center-status">
              {slots.length > 1
                ? t("Генерация изображений ({{count}})…", { count: slots.length })
                : t("Генерация изображения…")}
            </span>
          )}
        </div>
      </div>
    );
  }

  // Completed gallery (1 main image + square thumbnails below ONLY when list.length > 1)
  const activeImage = list[activeIndex] ?? list[0]!;
  const activeUrl = urls[activeImage.id] ?? "";

  return (
    <div className="generated-image-card is-ready">
      {viewerIndex !== null && <ImageViewer images={list} initialIndex={viewerIndex} onClose={() => setViewerIndex(null)} />}
      {subagent && (
        <button
          type="button"
          className="generated-image-subagent-pill"
          onClick={() => onOpenSubagent?.(subagent.id)}
          data-tooltip={t("Открыть чат субагента")}
        >
          {t("Создано в субагенте: {{name}}", { name: subagent.name })}
        </button>
      )}
      <div
        className={`generated-image-stage ready orientation-${geometry.orientation}`}
        style={{ aspectRatio: geometry.cssRatio }}
      >
        {activeUrl ? (
          <button
            type="button"
            className="generated-image-main-btn"
            onClick={() => { setViewerIndex(activeIndex); onOpenImage?.(activeImage); }}
            aria-label={t("Открыть изображение")}
          >
            <img
              src={activeUrl}
              alt={activeImage.prompt || t("Сгенерированное изображение")}
              className="generated-image-main"
            />
          </button>
        ) : (
          <div className="generated-image-loading">{t("Загрузка изображения…")}</div>
        )}
      </div>
      {list.length > 1 && (
        <div className="generated-image-thumbs" role="tablist" aria-label={t("Варианты изображения")}>
          {list.map((img, idx) => {
            const thumbUrl = urls[img.id] ?? "";
            const selected = idx === activeIndex;
            return (
              <button
                key={img.id}
                type="button"
                role="tab"
                aria-selected={selected}
                className={`generated-image-thumb${selected ? " active" : ""}`}
                onClick={() => setActiveIndex(idx)}
                data-tooltip={t("Изображение №{{n}}", { n: idx + 1 })}
              >
                {thumbUrl ? (
                  <img src={thumbUrl} alt={t("Изображение №{{n}}", { n: idx + 1 })} />
                ) : (
                  <span>{idx + 1}</span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
