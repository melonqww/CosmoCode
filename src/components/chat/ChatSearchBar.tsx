import { useEffect, useRef } from "react";
import { t } from "../../i18n";
import "./ChatSearchBar.css";

type ChatSearchBarProps = {
  query: string;
  matchCount: number;
  activeMatch: number;
  onChange: (value: string) => void;
  onStep: (delta: number) => void;
  onClose: () => void;
};

export function ChatSearchBar({
  query,
  matchCount,
  activeMatch,
  onChange,
  onStep,
  onClose,
}: ChatSearchBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const hasQuery = query.trim().length > 0;
  const counter = hasQuery ? (matchCount > 0 ? `${activeMatch + 1} / ${matchCount}` : "0 / 0") : "";

  return (
    <div className="chat-search-anchor">
      <div className="chat-search-bar" role="search" aria-label={t("Поиск по чату")}>
        <input
          ref={inputRef}
          type="text"
          value={query}
          placeholder={t("Найти в чате…")}
          aria-label={t("Найти в чате…")}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              onClose();
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (matchCount > 0) onStep(event.shiftKey ? -1 : 1);
            }
          }}
        />
        {counter && (
          <span className="chat-search-count" aria-live="polite">
            {counter}
          </span>
        )}
        <button
          type="button"
          disabled={matchCount === 0}
          aria-label={t("Предыдущее совпадение")}
          data-tooltip={t("Предыдущее совпадение")}
          onClick={() => onStep(-1)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m4 10 4-4 4 4" />
          </svg>
        </button>
        <button
          type="button"
          disabled={matchCount === 0}
          aria-label={t("Следующее совпадение")}
          data-tooltip={t("Следующее совпадение")}
          onClick={() => onStep(1)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m4 6 4 4 4-4" />
          </svg>
        </button>
        <button type="button" aria-label={t("Закрыть")} data-tooltip={t("Закрыть")} onClick={onClose}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m4 4 8 8M12 4 4 12" />
          </svg>
        </button>
      </div>
    </div>
  );
}
