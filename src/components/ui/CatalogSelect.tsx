import "./CatalogSelect.css";
import { useEffect, useRef, useState } from "react";
import { DisclosureIcon } from "./Icons";

export function CatalogSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const selectedIndex = options.findIndex((option) => option.value === value);
  useEffect(() => {
    if (!open) return;
    const bounds = root.current?.getBoundingClientRect();
    const clip = root.current?.closest(".catalog-filters")?.getBoundingClientRect();
    const menuHeight = root.current?.querySelector("[role=menu]")?.getBoundingClientRect().height ?? 0;
    if (bounds) {
      const below = Math.min(window.innerHeight, clip?.bottom ?? window.innerHeight) - bounds.bottom;
      setAbove(below < menuHeight + 6 && bounds.top - (clip?.top ?? 0) > below);
    }
    items.current[selectedIndex]?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, selectedIndex]);
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  return (
    <div
      className="catalog-select"
      ref={root}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          close();
        }
        if (event.key === "Tab") setOpen(false);
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          if (!open) {
            setOpen(true);
            return;
          }
          const current = items.current.findIndex((item) => item === document.activeElement);
          const next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? options.length - 1
                : (current + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length;
          items.current[next]?.focus();
        }
      }}
    >
      <button
        type="button"
        className="catalog-select-trigger"
        ref={trigger}
        aria-label={label}
        data-tooltip={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span>{options.find((option) => option.value === value)?.label}</span>
        <DisclosureIcon className={open ? "open" : ""} />
      </button>
      {open && (
        <div className={"catalog-select-menu" + (above ? " opens-above" : "")} role="menu" aria-label={label}>
          {options.map((option, index) => (
            <button
              type="button"
              key={option.value}
              ref={(element) => {
                items.current[index] = element;
              }}
              role="menuitemradio"
              aria-checked={value === option.value}
              onClick={() => {
                onChange(option.value);
                close();
              }}
            >
              <span>{option.label}</span>
              {value === option.value && <span aria-hidden="true">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
