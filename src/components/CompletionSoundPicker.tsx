import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { t } from "../i18n";
import { DisclosureIcon } from "./ui/Icons";
export type SoundOption = { id: string; name: string; custom?: boolean };
export function CompletionSoundPicker({
  sounds,
  value,
  disabled,
  onChange,
  onEdit,
}: {
  sounds: SoundOption[];
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
  onEdit: (id: string) => void;
}) {
  const [open, setOpen] = useState(false),
    root = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    menu = useRef<HTMLDivElement>(null),
    id = useId();
  const selected = sounds.find((s) => s.id === value);
  useEffect(() => {
    if (!open) return;
    (menu.current?.querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus();
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
    if (event.key === "Tab") setOpen(false);
    if (!open && ["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      setOpen(true);
      return;
    }
    if (open && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const options = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("button") ?? []),
        index = options.findIndex((e) => e === document.activeElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? options.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
      options[next]?.focus();
    }
  }
  return (
    <div ref={root} className="completion-sound-picker" onKeyDown={keys}>
      <button
        ref={trigger}
        type="button"
        className="completion-sound-trigger"
        disabled={disabled}
        aria-label={t("Звук завершения чата")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{selected?.name ?? t("Звук недоступен")}</span>
        <DisclosureIcon className={open ? "open" : ""} />
      </button>
      {open && (
        <div
          ref={menu}
          id={id}
          role="menu"
          aria-label={t("Звук завершения чата")}
          className="completion-sound-menu"
        >
          {sounds.map((sound) => (
            <div className="completion-sound-option" key={sound.id} role="none">
              <button
                type="button"
                role="menuitemradio"
                aria-checked={sound.id === value}
                onClick={() => {
                  onChange(sound.id);
                  close();
                }}
              >
                <span>{sound.name}</span>
                {sound.id === value && (
                  <span className="sound-check" aria-hidden="true">
                    ✓
                  </span>
                )}
              </button>
              {sound.custom && (
                <button
                  type="button"
                  role="menuitem"
                  className="sound-edit"
                  aria-label={t("Настроить звук: {{name}}", { name: sound.name })}
                  data-tooltip={t("Настроить звук")}
                  onClick={() => {
                    close();
                    onEdit(sound.id);
                  }}
                >
                  <SoundGear />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
export function SoundGear() {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <path d="m9.5 3-.6 2.1-1.6.9-2.1-.5-2.5 4.3 1.5 1.6v1.8l-1.5 1.6 2.5 4.3 2.1-.5 1.6.9.6 2.1h5l.6-2.1 1.6-.9 2.1.5 2.5-4.3-1.5-1.6v-1.8l1.5-1.6-2.5-4.3-2.1.5-1.6-.9-.6-2.1z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}
