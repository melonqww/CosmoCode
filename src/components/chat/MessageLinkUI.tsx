import { CloseIcon } from "../ui/CloseIcon";
import { t } from "../../i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { extractMessageLinks, type LinkedPage } from "../../lib/messageLinks";
import { HoverPopover, MenuPages } from "../ui/HoverPopover";

function CopyIcon({ done }: { done: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {done ? (
        <path d="m5 12 4 4 10-10" />
      ) : (
        <>
          <rect x="8" y="8" width="12" height="12" rx="2" />
          <path d="M15 8V4H4v11h4" />
        </>
      )}
    </svg>
  );
}
export function LinkChip({
  url,
  skipped = false,
  expanded = false,
  onRemove,
}: {
  url: string;
  skipped?: boolean;
  expanded?: boolean;
  onRemove?: () => void;
}) {
  const ref = useRef<HTMLAnchorElement>(null);
  const [copied, setCopied] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  useEffect(() => {
    if (expanded) return;
    const element = ref.current;
    if (!element) return;
    const update = () => {
      const text = element.firstElementChild as HTMLElement;
      const travel = Math.max(0, text.scrollWidth - element.clientWidth);
      element.style.setProperty("--link-travel", -travel + "px");
      element.style.setProperty("--link-duration", Math.max(4, travel / 30) + "s");
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    update();
    return () => observer.disconnect();
  }, [url, expanded]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setError("");
    } catch {
      setError(t("Не удалось скопировать ссылку"));
    }
  }
  async function open() {
    try {
      await openUrl(url);
      setError("");
    } catch {
      setError(t("Не удалось открыть сайт"));
    }
  }
  return (
    <div
      className={"compact-link" + (skipped ? " over-limit" : "") + (expanded ? " expanded-link" : "")}
      data-tooltip={error || (skipped ? t("Ссылка сверх лимита: ") : "") + url}
    >
      <a
        ref={ref}
        href={url}
        className="compact-link-url"
        onClick={(event) => {
          event.preventDefault();
          void open();
        }}
      >
        <span>{url}</span>
      </a>
      <button
        type="button"
        className="compact-link-copy"
        aria-label={(copied ? t("Скопировано: ") : t("Скопировать ссылку: ")) + url}
        onClick={() => void copy()}
      >
        <CopyIcon done={copied} />
      </button>
      {onRemove && (
        <button
          type="button"
          className="compact-link-remove"
          aria-label={t("Убрать ссылку: ") + url}
          onClick={onRemove}
        >
          <CloseIcon size={15} />
        </button>
      )}
      {error && (
        <span className="link-action-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
export function PendingLinks({
  urls,
  limit,
  onRemove,
}: {
  urls: string[];
  limit: number;
  onRemove: (url: string) => void;
}) {
  return (
    <div className="pending-links compact-links" aria-label={t("Прикреплённые ссылки")}>
      {urls.map((url, index) => (
        <LinkChip key={url} url={url} skipped={index >= limit} onRemove={() => onRemove(url)} />
      ))}
    </div>
  );
}
export function MessageLinksFlag({ text, pages }: { text: string; pages?: LinkedPage[] }) {
  const urls = useMemo(
    () => [...new Set([...extractMessageLinks(text), ...(pages ?? []).map((page) => page.requestedUrl)])],
    [text, pages],
  );
  const [page, setPage] = useState(0);
  const current = Math.min(page, Math.max(0, Math.ceil(urls.length / 4) - 1));
  if (!urls.length) return null;
  return (
    <HoverPopover className="message-links-flag" label={t("Прикреплённые ссылки: ") + urls.length}>
      <strong>
        {t("Ссылки ·")}
        {urls.length}
      </strong>
      <div className="message-links-list">
        {urls.slice(current * 4, current * 4 + 4).map((url) => {
          const entry = pages?.find((item) => item.requestedUrl === url);
          return (
            <div key={url}>
              <LinkChip url={url} expanded />
              {entry && (
                <small>
                  {entry.status === "read"
                    ? t("Прочитано") + (entry.truncated ? t(" · текст сокращён") : "")
                    : entry.status === "pending"
                      ? t("Ожидает чтения.")
                      : entry.status === "skipped"
                        ? t("Пропущено")
                        : t("Не удалось прочитать")}
                </small>
              )}
              {entry && (entry.status === "failed" || entry.status === "skipped") && (
                <p className="message-link-failure">
                  {entry.error ?? t("Не прочитано")} {t("Можно вставить текст страницы или прикрепить файл.")}
                </p>
              )}
            </div>
          );
        })}
      </div>
      <MenuPages count={urls.length} page={current} onChange={setPage} />
    </HoverPopover>
  );
}

export function LinkHelpModal({
  model,
  limit,
  enabled,
  onToggle,
  onClose,
}: {
  model: string;
  limit: number;
  enabled: boolean;
  onToggle: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return (
    <div
      className="modal-backdrop link-help-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        className="rename-modal link-help-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="link-help-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
          if (event.key === "Tab") {
            const controls = [...ref.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
            const index = controls.indexOf(document.activeElement as HTMLButtonElement);
            if (event.shiftKey && index <= 0) {
              event.preventDefault();
              controls[controls.length - 1]?.focus();
            } else if (!event.shiftKey && (index === controls.length - 1 || index < 0)) {
              event.preventDefault();
              controls[0]?.focus();
            }
          }
        }}
      >
        <div className="modal-title-row">
          <h2 id="link-help-title">{t("Как работают ссылки")}</h2>
          <button type="button" className="modal-close" aria-label={t("Закрыть справку")} onClick={onClose}>
            <CloseIcon size={15} />
          </button>
        </div>
        <p>
          {t("Прикрепите ссылки и задайте вопрос — помощник прочитает доступные страницы перед ответом.")}
        </p>
        <div className="link-help-current">
          <strong>{model}</strong>
          <span>
            {t("До")}
            {limit} {t(" ссылок на сообщение")}
          </span>
        </div>
        <p>{t("Лимит ссылок зависит от размера выбранной модели и доступного контекста.")}</p>
        <p>
          {t(
            "Ссылки сверх лимита не будут прочитаны. Длинные страницы могут быть сокращены, а сайты со входом или защитой — недоступны.",
          )}
        </p>
        <p className="link-help-note">
          {t("Количество ссылок зависит от модели. Для неизвестной модели — до 5 ссылок.")}
        </p>
        <div className="hardware-warning-control">
          <div>
            <strong>{t("Больше не показывать")}</strong>
            <p>{t("Справку можно вернуть в настройках.")}</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-label={t("Больше не показывать справку о ссылках")}
            aria-checked={!enabled}
            className={"toggle " + (!enabled ? "on" : "")}
            onClick={onToggle}
          >
            <span />
          </button>
        </div>
        <div className="modal-actions">
          <button type="button" className="cancel-button" onClick={onClose}>
            {t("Понятно")}
          </button>
        </div>
      </div>
    </div>
  );
}
