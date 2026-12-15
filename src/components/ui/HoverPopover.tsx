import { t } from "../../i18n";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type FocusEvent } from "react";
import { createPortal } from "react-dom";
export function LinkIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="m10 13 4-4m-6 6-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m2 3 1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0"
        transform="translate(1 0)"
      />
    </svg>
  );
}
export function HoverPopover({
  label,
  children,
  className = "",
  icon,
}: {
  label: string;
  children: ReactNode;
  className?: string;
  icon?: ReactNode;
}) {
  const [open, setOpen] = useState(false),
    [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const anchor = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null),
    timer = useRef<number | undefined>(undefined);
  const id = useId();
  const keep = () => {
    window.clearTimeout(timer.current);
    setOpen(true);
  };
  const close = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(false), 180);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    let frame = 0;
    function place() {
      if (!anchor.current || !panel.current) return;
      const a = anchor.current.getBoundingClientRect(),
        p = panel.current.getBoundingClientRect();
      const v = window.visualViewport,
        margin = 12,
        gap = 8;
      const left = v?.offsetLeft ?? 0,
        top = v?.offsetTop ?? 0,
        w = v?.width ?? window.innerWidth,
        h = v?.height ?? window.innerHeight;
      const minX = left + margin,
        minY = top + margin,
        maxX = left + w - margin,
        maxY = top + h - margin;
      const candidates = [
        {
          x: a.right + gap,
          y: a.top,
          space: (maxX - a.right - gap) * (maxY - minY),
          fits: a.right + gap + p.width <= maxX,
        },
        {
          x: a.left - gap - p.width,
          y: a.top,
          space: (a.left - gap - minX) * (maxY - minY),
          fits: a.left - gap - p.width >= minX,
        },
        {
          x: a.left,
          y: a.bottom + gap,
          space: (maxY - a.bottom - gap) * (maxX - minX),
          fits: a.bottom + gap + p.height <= maxY,
        },
        {
          x: a.left,
          y: a.top - gap - p.height,
          space: (a.top - gap - minY) * (maxX - minX),
          fits: a.top - gap - p.height >= minY,
        },
      ];
      const fitting = candidates.filter((c) => c.fits);
      const chosen = (fitting.length ? fitting : candidates).sort((a, b) => b.space - a.space)[0];
      const next = {
        left: Math.max(minX, Math.min(chosen.x, maxX - p.width)),
        top: Math.max(minY, Math.min(chosen.y, maxY - p.height)),
      };
      setPosition((current) =>
        current && Math.abs(current.left - next.left) < 0.5 && Math.abs(current.top - next.top) < 0.5
          ? current
          : next,
      );
    }
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    place();
    const observer = new ResizeObserver(update);
    if (panel.current) observer.observe(panel.current);
    if (anchor.current) observer.observe(anchor.current);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
    };
  }, [open]);
  function blur(event: FocusEvent) {
    const next = event.relatedTarget;
    if (next instanceof Node && (anchor.current?.contains(next) || panel.current?.contains(next))) return;
    close();
  }
  return (
    <span className={"hover-link-anchor " + className} onMouseEnter={keep} onMouseLeave={close}>
      <button
        ref={anchor}
        type="button"
        className="message-links-trigger"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onFocus={keep}
        onBlur={blur}
        onClick={keep}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            window.clearTimeout(timer.current);
            setOpen(false);
          }
        }}
      >
        {icon ?? <LinkIcon />}
      </button>
      {open &&
        createPortal(
          <div
            ref={panel}
            id={id}
            role="region"
            aria-label={label}
            className="floating-link-menu"
            style={{
              left: position?.left ?? 0,
              top: position?.top ?? 0,
              visibility: position ? "visible" : "hidden",
            }}
            onMouseEnter={keep}
            onMouseLeave={close}
            onFocus={keep}
            onBlur={blur}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                anchor.current?.focus();
                window.clearTimeout(timer.current);
                setOpen(false);
              }
            }}
          >
            {children}
          </div>,
          document.body,
        )}
    </span>
  );
}
export function MenuPages({
  count,
  page,
  onChange,
}: {
  count: number;
  page: number;
  onChange: (page: number) => void;
}) {
  const pages = Math.ceil(count / 4);
  if (pages < 2) return null;
  return (
    <div className="link-menu-pagination">
      <button
        type="button"
        aria-label={t("Предыдущие ссылки")}
        disabled={page === 0}
        onClick={() => onChange(page - 1)}
      >
        ←
      </button>
      <span>
        {page + 1} / {pages}
      </span>
      <button
        type="button"
        aria-label={t("Следующие ссылки")}
        disabled={page >= pages - 1}
        onClick={() => onChange(page + 1)}
      >
        →
      </button>
    </div>
  );
}
