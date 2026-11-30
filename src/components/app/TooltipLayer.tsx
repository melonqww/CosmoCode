import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export function TooltipLayer() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    const show = (event: Event) => {
      const target = event.target;
      setAnchor(target instanceof Element ? target.closest<HTMLElement>("[data-tooltip]") : null);
    };
    const leave = (event: PointerEvent | FocusEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const source = target.closest<HTMLElement>("[data-tooltip]");
      if (source && !(event.relatedTarget instanceof Node && source.contains(event.relatedTarget))) {
        setAnchor(null);
      }
    };
    const hide = () => setAnchor(null);
    document.addEventListener("pointerover", show);
    document.addEventListener("pointerout", leave);
    document.addEventListener("focusin", show);
    document.addEventListener("focusout", leave);
    document.addEventListener("pointerdown", hide);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("pointerover", show);
      document.removeEventListener("pointerout", leave);
      document.removeEventListener("focusin", show);
      document.removeEventListener("focusout", leave);
      document.removeEventListener("pointerdown", hide);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, []);

  useLayoutEffect(() => {
    if (!anchor?.isConnected || !tooltipRef.current) {
      setPosition(null);
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const tooltip = tooltipRef.current.getBoundingClientRect();
    const margin = 8;
    const below = anchor.dataset.tooltipSide === "below" || rect.top < tooltip.height + margin * 2;
    const left = Math.max(
      margin,
      Math.min(window.innerWidth - tooltip.width - margin, rect.left + rect.width / 2 - tooltip.width / 2),
    );
    const preferredTop = below ? rect.bottom + margin : rect.top - tooltip.height - margin;
    const top = Math.max(margin, Math.min(window.innerHeight - tooltip.height - margin, preferredTop));
    setPosition({ left, top });
  }, [anchor]);

  if (!anchor?.dataset.tooltip) return null;
  return createPortal(
    <div
      ref={tooltipRef}
      className="app-tooltip"
      role="tooltip"
      style={{
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        visibility: position ? "visible" : "hidden",
      }}
    >
      {anchor.dataset.tooltip}
    </div>,
    document.body,
  );
}
