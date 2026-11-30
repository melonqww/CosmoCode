import { useEffect, useId, useState, type ReactNode } from "react";
import { DisclosureIcon } from "./Icons";
export function AnimatedDisclosure({
  title,
  description,
  children,
  defaultOpen = false,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen),
    [settled, setSettled] = useState(defaultOpen),
    id = useId();
  useEffect(() => {
    if (!open) {
      setSettled(false);
      return;
    }
    const timer = setTimeout(
      () => setSettled(true),
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 280,
    );
    return () => clearTimeout(timer);
  }, [open]);
  return (
    <section
      className={
        "tuning-group animated-disclosure" + (open ? " is-open" : "") + (open && settled ? " is-settled" : "")
      }
    >
      <button
        type="button"
        className="disclosure-trigger"
        aria-expanded={open}
        aria-controls={id}
        aria-labelledby={id + "-label"}
        aria-describedby={description ? id + "-description" : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="disclosure-label">
          <strong id={id + "-label"}>{title}</strong>
          {description && <small id={id + "-description"}>{description}</small>}
        </span>
        <DisclosureIcon />
      </button>
      <div className="disclosure-grid" id={id} aria-hidden={!open} inert={!open}>
        <div className="disclosure-clip">
          <div className="disclosure-content">{children}</div>
        </div>
      </div>
    </section>
  );
}
