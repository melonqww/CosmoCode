import { languages, setLanguage, t, type Language } from "../i18n";
import { useTranslation } from "react-i18next";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { DisclosureIcon } from "./ui/Icons";
export function LanguageSelect() {
  const { i18n } = useTranslation();
  const value = i18n.resolvedLanguage ?? "en";
  const onChange = (language: Language) => {
    void setLanguage(language);
  };
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    if (!open) return;
    optionRefs.current[languages.findIndex((theme) => theme.value === value)]?.focus();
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
            ? languages.length - 1
            : (current + (event.key === "ArrowDown" ? 1 : -1) + languages.length) % languages.length;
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
        <LanguageIcon />
        <span>{languages.find((theme) => theme.value === value)?.label}</span>
        <DisclosureIcon className={`theme-chevron ${open ? "open" : ""}`} />
      </button>
      {open && (
        <div className="theme-menu" role="menu" aria-label={t("Язык")}>
          {languages.map((theme, index) => (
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
              <LanguageIcon />
              <span>{theme.label}</span>
              {value === theme.value && <span className="theme-check">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
function LanguageIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="8" />
      <ellipse cx="10" cy="10" rx="3.5" ry="8" />
      <path d="M2 10h16M4 5.5h12M4 14.5h12" />
    </svg>
  );
}
