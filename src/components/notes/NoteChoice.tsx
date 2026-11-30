import { useEffect, useRef, useState } from "react";

export function NoteChoice({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  return (
    <div
      className="note-choice"
      ref={container}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          setOpen(false);
          container.current?.querySelector("button")?.focus();
        }
      }}
    >
      <span>{label}</span>
      <button
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span>{options.find((item) => item.value === value)?.label}</span>
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="m6 8 4 4 4-4" />
        </svg>
      </button>
      {open && (
        <div className="note-choice-options" role="menu" aria-label={label}>
          {options.map((item) => (
            <button
              type="button"
              role="menuitemradio"
              aria-checked={item.value === value}
              key={item.value}
              onClick={() => {
                onChange(item.value);
                setOpen(false);
                container.current?.querySelector("button")?.focus();
              }}
            >
              {item.label}
              {item.value === value && <span>✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
