import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { ChatFilter } from "../../lib/chatFilter";
import "./ChatFilterMenu.css";

export function ChatFilterMenu({
  value,
  projects,
  onChange,
}: {
  value: ChatFilter;
  projects: { id: string; name: string }[];
  onChange: (value: ChatFilter) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false),
    [position, setPosition] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null),
    options = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();
  const positioned = position !== null;
  const choices: { value: ChatFilter; label: string; icon: string }[] = [
    { value: "all", label: t("Все чаты"), icon: "all" },
    { value: "projects", label: t("В проектах"), icon: "folder" },
    { value: "standalone", label: t("Без проекта"), icon: "chat" },
    { value: "pinned", label: t("Закреплённые"), icon: "star" },
    ...projects.map((project) => ({
      value: `project:${project.id}` as ChatFilter,
      label: project.name,
      icon: "folder",
    })),
  ];
  const selected = choices.find((choice) => choice.value === value) ?? choices[0];
  function close(restore = false) {
    setOpen(false);
    if (restore) trigger.current?.focus();
  }
  useEffect(() => {
    if (!open) return;
    if (positioned) options.current[choices.findIndex((choice) => choice.value === value)]?.focus();
    const outside = (event: PointerEvent) => {
      if (!trigger.current?.contains(event.target as Node) && !panel.current?.contains(event.target as Node))
        setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, value, positioned]);
  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    function place() {
      const button = trigger.current;
      if (!button) return;
      const rect = button.getBoundingClientRect();
      const width = Math.min(240, window.innerWidth - 24);
      const below = window.innerHeight - rect.bottom - 20;
      const above = rect.top - 20;
      const upwards = below < 200 && above > below;
      const maxHeight = Math.min(380, Math.max(100, upwards ? above : below));
      const height = Math.min(panel.current?.scrollHeight ?? 380, maxHeight);
      setPosition({
        left: Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12)),
        top: upwards ? Math.max(12, rect.top - height - 8) : rect.bottom + 8,
        maxHeight,
      });
    }
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, projects.length]);
  function keyboard(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === "Tab") {
      close();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const current = options.current.findIndex((option) => option === document.activeElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? choices.length - 1
          : (current + (event.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length;
    options.current[next]?.focus();
  }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={"chat-filter-trigger" + (value !== "all" ? " active" : "")}
        aria-label={t("Фильтр чатов") + ": " + selected.label}
        data-tooltip={t("Фильтр чатов")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (["ArrowDown", "ArrowUp"].includes(event.key)) {
            event.preventDefault();
            setOpen(true);
          } else if (event.key === "Escape") close();
        }}
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M3 5h4m4 0h6M3 10h9m4 0h1M3 15h1m4 0h9" />
          <circle cx="9" cy="5" r="2" />
          <circle cx="14" cy="10" r="2" />
          <circle cx="6" cy="15" r="2" />
        </svg>
        {value !== "all" && <span className="chat-filter-dot" />}
      </button>
      {open &&
        createPortal(
          <div
            ref={panel}
            id={id}
            role="menu"
            aria-label={t("Фильтр чатов")}
            className="chat-filter-menu"
            style={{
              left: position?.left ?? 0,
              top: position?.top ?? 0,
              maxHeight: position?.maxHeight ?? 380,
              visibility: position ? "visible" : "hidden",
            }}
            onKeyDown={keyboard}
            onBlur={(event) => {
              if (
                event.relatedTarget instanceof Node &&
                !panel.current?.contains(event.relatedTarget) &&
                !trigger.current?.contains(event.relatedTarget)
              )
                close();
            }}
          >
            <div className="chat-filter-caption">{t("Показывать чаты")}</div>
            {choices.map((choice, index) => (
              <div key={choice.value}>
                {index === 4 && <div className="chat-filter-projects-label">{t("Проекты")}</div>}
                <button
                  ref={(element) => {
                    options.current[index] = element;
                  }}
                  type="button"
                  role="menuitemradio"
                  aria-checked={value === choice.value}
                  className={value === choice.value ? "selected" : ""}
                  onClick={() => {
                    onChange(choice.value);
                    close(true);
                  }}
                >
                  <ChoiceIcon kind={choice.icon} />
                  <span className="chat-filter-label">{choice.label}</span>
                  {value === choice.value && (
                    <svg className="chat-filter-check" viewBox="0 0 20 20" aria-hidden="true">
                      <path d="m5 10 3 3 7-7" />
                    </svg>
                  )}
                </button>
              </div>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
function ChoiceIcon({ kind }: { kind: string }) {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      {kind === "folder" ? (
        <path d="M3 6V4.5h5l2 2h7v9H3Z" />
      ) : kind === "star" ? (
        <path d="m10 3 2 4.3 4.7.6-3.4 3.3.8 4.8-4.1-2.3-4.1 2.3.8-4.8L3.3 7.9l4.7-.6Z" />
      ) : kind === "all" ? (
        <>
          <path d="M3 4h11v8H7l-4 3Z" />
          <path d="M7 15h6l4 2V7" />
        </>
      ) : (
        <>
          <path d="M6 3.5h8a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3H8l-4 2v-3a3 3 0 0 1-1-2v-5a3 3 0 0 1 3-3Z" />
          <path d="M6.5 7.5h7m-7 3h4" />
        </>
      )}
    </svg>
  );
}
