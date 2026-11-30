import { t } from "../../i18n";
import { useEffect, useRef, type ReactNode, type PointerEvent } from "react";
const storageKey = "cosmocode-right-panel-width-v1";
const minimum = 260;
export function ResizablePanel({
  children,
  className = "",
  defaultWidth = 318,
  inactive = false,
}: {
  children: ReactNode;
  className?: string;
  defaultWidth?: number;
  inactive?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const desired = useRef(defaultWidth);
  const dragging = useRef(false);
  function maximum() {
    const root = panel.current?.closest<HTMLElement>(".app-shell");
    if (!root) return 800;
    const sidebar = root.classList.contains("sidebar-collapsed")
      ? 0
      : (root.querySelector(".sidebar")?.getBoundingClientRect().width ?? 264);
    return Math.max(minimum, Math.min(1100, root.clientWidth - sidebar - 320));
  }
  function apply(width: number, persist = false) {
    const root = panel.current?.closest<HTMLElement>(".app-shell");
    if (!root) return;
    desired.current = Math.max(minimum, Math.min(maximum(), width));
    root.style.setProperty("--right-panel-width", `${desired.current}px`);
    const handle = panel.current?.querySelector("[role=separator]");
    handle?.setAttribute("aria-valuenow", String(Math.round(desired.current)));
    handle?.setAttribute("aria-valuemax", String(Math.round(maximum())));
    if (persist)
      try {
        localStorage.setItem(storageKey, String(Math.round(desired.current)));
      } catch {
        /* Resizing remains available when storage is disabled. */
      }
  }
  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(storageKey));
      if (Number.isFinite(saved) && saved >= minimum) desired.current = saved;
    } catch {
      /* Use default size. */
    }
    apply(desired.current);
    const root = panel.current?.closest<HTMLElement>(".app-shell");
    if (!root) return;
    const observer = new ResizeObserver(() => apply(desired.current));
    observer.observe(root);
    const sidebar = root.querySelector(".sidebar");
    if (sidebar) observer.observe(sidebar);
    return () => {
      observer.disconnect();
      root.classList.remove("resizing-right-panel");
      root.style.removeProperty("--right-panel-width");
    };
  }, []);
  function move(event: PointerEvent<HTMLDivElement>) {
    if (!dragging.current) return;
    const root = panel.current?.closest<HTMLElement>(".app-shell");
    if (root) apply(root.getBoundingClientRect().right - event.clientX);
  }
  function finish(event: PointerEvent<HTMLDivElement>) {
    if (!dragging.current) return;
    dragging.current = false;
    panel.current?.closest(".app-shell")?.classList.remove("resizing-right-panel");
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    apply(desired.current, true);
  }
  return (
    <div
      ref={panel}
      inert={inactive}
      aria-hidden={inactive || undefined}
      className={`project-panel-shell resizable-panel ${className}`}
    >
      <div
        className="panel-resize-handle"
        role="separator"
        aria-label={t("Изменить ширину правой панели")}
        aria-orientation="vertical"
        aria-valuemin={minimum}
        aria-valuemax={1100}
        aria-valuenow={defaultWidth}
        tabIndex={0}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          dragging.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          panel.current?.closest(".app-shell")?.classList.add("resizing-right-panel");
        }}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={() => {
          dragging.current = false;
          panel.current?.closest(".app-shell")?.classList.remove("resizing-right-panel");
        }}
        onDoubleClick={() => apply(defaultWidth, true)}
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          apply(
            event.key === "Home"
              ? minimum
              : event.key === "End"
                ? maximum()
                : desired.current + (event.key === "ArrowLeft" ? 1 : -1) * (event.shiftKey ? 50 : 20),
            true,
          );
        }}
      />
      {children}
    </div>
  );
}
