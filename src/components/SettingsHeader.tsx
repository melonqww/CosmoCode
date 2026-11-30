import { useLayoutEffect, useRef, type ReactNode } from "react";

const collapseDistance = 96;
const barHeight = 54;
const compactScale = 17 / 27;
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const ease = (value: number) => value * value * (3 - 2 * value);

/** One heading moves from its page position into a full-width, pinned top bar. */
export function SettingsHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const heading = root.current;
    const panel = heading?.closest<HTMLElement>(".main-panel");
    const content = heading?.parentElement;
    const text = heading?.querySelector("h1");
    const bar = heading?.querySelector<HTMLElement>(".settings-scroll-bar");
    if (!heading || !panel || !content || !text || !bar) return;
    let frame = 0;
    let active = true;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    // Each category mounts its own header, so it starts expanded before paint.
    panel.scrollTop = 0;
    function paint() {
      if (!active) return;
      frame = 0;
      const panelBox = panel!.getBoundingClientRect();
      const headingBox = heading!.getBoundingClientRect();
      const contentBox = content!.getBoundingClientRect();
      const scroll = Math.max(0, panel!.scrollTop);
      const progress = reducedMotion.matches
        ? Number(scroll >= collapseDistance)
        : ease(clamp(scroll / collapseDistance));
      const barOpacity = reducedMotion.matches ? progress : ease(clamp((scroll - 88) / 32));
      const originX = headingBox.left - panelBox.left + text!.offsetLeft;
      const originY = contentBox.top - panelBox.top + scroll + text!.offsetTop;
      const destinationY = (barHeight - text!.offsetHeight * compactScale) / 2;
      const desiredY = originY + (destinationY - originY) * progress;
      const expandedWidth = heading!.clientWidth;
      const actionLeft = (panelBox.left - headingBox.left) * progress;
      const actionTop = text!.offsetTop + (panelBox.top - headingBox.top - text!.offsetTop) * progress;
      const values: Record<string, string> = {
        "--settings-title-x": `${(20 - originX) * progress}px`,
        "--settings-title-y": `${desiredY - (headingBox.top - panelBox.top) - text!.offsetTop}px`,
        "--settings-title-scale": String(1 + (compactScale - 1) * progress),
        "--settings-description-opacity": String(1 - ease(clamp(progress * 1.5))),
        "--settings-description-y": `${-6 * progress}px`,
        "--settings-bar-left": `${panelBox.left - headingBox.left}px`,
        "--settings-bar-top": `${panelBox.top - headingBox.top}px`,
        "--settings-bar-width": `${panel!.clientWidth}px`,
        "--settings-bar-opacity": String(barOpacity),
        "--settings-actions-left": `${actionLeft}px`,
        "--settings-actions-top": `${actionTop}px`,
        "--settings-actions-width": `${expandedWidth + (panel!.clientWidth - expandedWidth) * progress}px`,
        "--settings-bar-height": actions && panel!.clientWidth < 900 ? "92px" : "54px",
      };
      for (const [key, value] of Object.entries(values)) heading!.style.setProperty(key, value);
      heading!.dataset.collapsed = String(scroll >= collapseDistance);
      heading!.dataset.toolbarStacked = String(panel!.clientWidth < 900);
      bar!.style.pointerEvents = barOpacity > 0.5 ? "auto" : "none";
    }
    function schedule() {
      if (active && !frame) frame = requestAnimationFrame(paint);
    }
    paint();
    panel.addEventListener("scroll", schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(panel);
    observer.observe(heading);
    reducedMotion.addEventListener("change", schedule);
    void document.fonts?.ready.then(schedule);
    return () => {
      active = false;
      panel.removeEventListener("scroll", schedule);
      observer.disconnect();
      reducedMotion.removeEventListener("change", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <header
      ref={root}
      className={"settings-heading settings-scroll-heading" + (actions ? " has-actions" : "")}
    >
      <div className="settings-scroll-bar" aria-hidden="true" />
      <h1>{title}</h1>
      {!actions && <p>{description}</p>}
      {actions && <div className="settings-header-actions">{actions}</div>}
    </header>
  );
}
