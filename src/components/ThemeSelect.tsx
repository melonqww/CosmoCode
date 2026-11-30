import { t } from "../i18n";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { DisclosureIcon } from "./ui/Icons";
const themes = [
  { value: "dark", label: "Тёмная" },
  { value: "light", label: "Светлая" },
  { value: "system", label: "Системная" },
] as const;
type Theme = (typeof themes)[number]["value"];
export function ThemeSelect({ value, onChange }: { value: Theme; onChange: (theme: Theme) => void }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    if (!open) return;
    optionRefs.current[themes.findIndex((theme) => theme.value === value)]?.focus();
    const outside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, value]);
  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
    if (event.key === "Tab") setOpen(false);
    if (open && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const current = optionRefs.current.findIndex((option) => option === document.activeElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? themes.length - 1
            : (current + (event.key === "ArrowDown" ? 1 : -1) + themes.length) % themes.length;
      optionRefs.current[next]?.focus();
    }
  }
  return (
    <div className="theme-picker" ref={rootRef} onKeyDown={onKeyDown}>
      <button
        type="button"
        ref={triggerRef}
        className="theme-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <ThemeIcon theme={value} />
        <span>{t(themes.find((theme) => theme.value === value)?.label ?? "")}</span>
        <DisclosureIcon className={`theme-chevron ${open ? "open" : ""}`} />
      </button>
      {open && (
        <div className="theme-menu" role="menu" aria-label={t("Тема приложения")}>
          {themes.map((theme, index) => (
            <button
              key={theme.value}
              type="button"
              ref={(element) => {
                optionRefs.current[index] = element;
              }}
              role="menuitemradio"
              aria-checked={value === theme.value}
              onClick={() => {
                onChange(theme.value);
                close();
              }}
            >
              <ThemeIcon theme={theme.value} />
              <span>{t(theme.label)}</span>
              {value === theme.value && <span className="theme-check">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
function ThemeIcon({ theme }: { theme: Theme }) {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      {theme === "dark" ? (
        <path d="M16.5 12.2A7 7 0 0 1 7.8 3.5a7 7 0 1 0 8.7 8.7Z" />
      ) : theme === "light" ? (
        <>
          <circle cx="10" cy="10" r="3.5" />
          <path d="M10 1v2m0 14v2M1 10h2m14 0h2M3.5 3.5 5 5m10 10 1.5 1.5M3.5 16.5 5 15m10-10 1.5-1.5" />
        </>
      ) : (
        <>
          <rect x="2" y="3" width="16" height="11" rx="2" />
          <path d="M7 18h6m-3-4v4" />
        </>
      )}
    </svg>
  );
}
