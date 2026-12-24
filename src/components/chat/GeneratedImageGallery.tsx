import { memo, useEffect, useMemo, useState } from "react";
import { t } from "../../i18n";
import { useTranslation } from "react-i18next";
import { availableGeneratedImages, parseAspectGeometry, readGeneratedImageUrl, readGeneratedImageThumbnail, type GeneratedImageRecord, type ImageGenerationState, type ImageSlotProgress } from "../../lib/imageGeneration";
import "./GeneratedImageGallery.css";
import { ImageViewer } from "./ImageViewer";

function useResolvedImageUrls(images: GeneratedImageRecord[]) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    for (const image of images) {
      if (!image.path || urls[image.id]) continue;
      void readGeneratedImageThumbnail(image.path).then(url => { if (alive && url) setUrls(previous => previous[image.id] === url ? previous : { ...previous, [image.id]: url }); }).catch(() => {});
    }
    return () => { alive = false; };
  }, [images]);
  return urls;
}

export const GeneratedImageGallery = memo(function GeneratedImageGallery({ images, generation, onOpenImage, onOpenSubagent }: {
  images?: GeneratedImageRecord[];
  generation?: ImageGenerationState;
  onOpenImage?: (image: GeneratedImageRecord) => void;
  onOpenSubagent?: (subagentId: string) => void;
}) {
  useTranslation();
  const list = useMemo(() => availableGeneratedImages(images, generation), [images, generation]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [viewerId, setViewerId] = useState<string | null>(null);
  const urls = useResolvedImageUrls(list);
  const activeIndex = Math.max(0, list.findIndex(image => image.id === activeId));
  const activeImage = list[activeIndex];
  const [activeUrl, setActiveUrl] = useState<{path:string;url:string}|null>(null);
  useEffect(() => { let alive = true; if (activeImage?.path) void (activeImage.mimeType === "image/gif" ? readGeneratedImageUrl(activeImage.path) : readGeneratedImageThumbnail(activeImage.path, 1024)).then(url => { if (alive) setActiveUrl({path:activeImage.path,url}); }).catch(() => {}); return () => { alive=false; }; }, [activeImage?.path]);
  const displayedUrl = activeUrl?.path === activeImage?.path ? activeUrl?.url : undefined;
  const isGenerating = generation?.active === true;
  const subagent = generation?.subagent ?? list[0]?.subagent;
  const geometry = activeImage?.width && activeImage?.height
    ? { cssRatio: activeImage.width + " / " + activeImage.height, orientation: activeImage.width / activeImage.height > 1.08 ? "landscape" : activeImage.width / activeImage.height < .92 ? "portrait" : "square" }
    : parseAspectGeometry(generation?.aspectRatio ?? activeImage?.aspectRatio, generation?.size ?? activeImage?.size);
  const slots: ImageSlotProgress[] = generation?.slots.length ? generation.slots : Array.from({ length: Math.max(1, generation?.count ?? 1) }, (_, index) => ({ index, status: "queued", percent: null }));
  const latestPreview = [...slots].reverse().find(slot => slot.previewDataUrl)?.previewDataUrl;
  const open = (image: GeneratedImageRecord) => { setViewerId(image.id); onOpenImage?.(image); };
  if (!generation && !list.length) return null;

  return <div className={"generated-image-card " + (isGenerating ? "is-generating" : "is-ready")}>
    {viewerId !== null && list.length > 0 && <ImageViewer images={list} initialIndex={Math.max(0, list.findIndex(image => image.id === viewerId))} onClose={() => setViewerId(null)} />}
    {subagent && <button type="button" className="generated-image-subagent-pill" onClick={() => onOpenSubagent?.(subagent.id)} data-tooltip={t("Открыть чат субагента")}>{t(isGenerating ? "Создаётся в субагенте: {{name}}" : "Создано в субагенте: {{name}}", { name: subagent.name })}</button>}
    <div className={"generated-image-stage " + (activeImage ? "ready" : "placeholder") + " orientation-" + geometry.orientation} style={{ aspectRatio: geometry.cssRatio }}>
      {activeImage ? displayedUrl ? <button type="button" className="generated-image-main-btn" onClick={() => open(activeImage)} aria-label={t("Открыть изображение")}><img src={displayedUrl} alt={activeImage.prompt || t("Сгенерированное изображение")} className="generated-image-main" /></button> : <div className="generated-image-loading">{t("Загрузка изображения…")}</div>
        : <>{latestPreview && <img className="generated-image-preview-blur" src={latestPreview} alt="" />}<span className="generated-image-center-status" role="status">{!isGenerating ? t("Генерация остановлена") : slots.length > 1 ? t("Генерация изображений ({{count}})…", { count: slots.length }) : t("Генерация изображения…")}</span></>}
    {generation && <div className={"generated-image-progress-row generated-image-progress-badges dir-" + (geometry.orientation === "portrait" ? "vertical" : "rtl")} aria-label={t("Прогресс генерации")}>
      {slots.map(slot => {
        const done = slot.status === "completed", failed = slot.status === "failed", num = slot.index + 1;
        const label = slot.status === "queued" ? t("Ожидает выполнения") + " · #" + num : t(done ? "Изображение №{{n}} готово" : failed ? "Ошибка генерации изображения №{{n}}" : "Создаётся изображение №{{n}}", { n: num });
        const content = done ? "✓ " + num : failed ? "! " + num : (!isGenerating || slot.status === "queued") ? "#" + num : typeof slot.percent === "number" && Number.isFinite(slot.percent) && slot.percent > 0 ? Math.round(slot.percent) + "%" : <><span className="generated-image-badge-spinner" aria-hidden="true" />{slots.length === 1 ? t("Генерация…") : "#" + num}</>;
        return done && slot.image ? <button key={slot.index} type="button" className="generated-image-badge status-completed" data-tooltip={label} aria-label={label} onClick={() => { setActiveId(slot.image!.id); open(slot.image!); }}>{content}</button>
          : <span key={slot.index} className={"generated-image-badge status-" + slot.status} data-tooltip={label} role="status" aria-label={label}>{content}</span>;
      })}
    </div>}
    </div>
    {list.length > 1 && <div className="generated-image-thumbs" role="tablist" aria-label={t("Варианты изображения")}>
      {list.map((image, index) => <button key={image.id} type="button" role="tab" aria-selected={image.id === activeImage?.id} className={"generated-image-thumb" + (image.id === activeImage?.id ? " active" : "")} onClick={() => setActiveId(image.id)} data-tooltip={t("Изображение №{{n}}", { n: index + 1 })}>{urls[image.id] ? <img src={urls[image.id]} alt={t("Изображение №{{n}}", { n: index + 1 })} /> : <span>{index + 1}</span>}</button>)}
    </div>}
  </div>;
});
