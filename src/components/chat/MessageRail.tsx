import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { locale, t } from "../../i18n";
import {
  buildMessageRailItems,
  formatRailRange,
  formatRailTime,
  type RailItem,
  type RailTurn,
} from "../../lib/messageRail";
import "./MessageRail.css";

type HoveredState = {
  item: RailItem;
  left: number;
  anchorTop: number;
};

type MessageRailProps = {
  turns: RailTurn[];
  activeTurnId: string | null;
  shortcutHint?: string;
  scrollContainerRef: React.RefObject<HTMLElement | null>;
  onSelectTurn: (turn: RailTurn) => void;
  onPopoverChange?: (open: boolean) => void;
};

export function MessageRail({
  turns,
  activeTurnId,
  shortcutHint,
  scrollContainerRef,
  onSelectTurn,
  onPopoverChange,
}: MessageRailProps) {
  const items = useMemo(() => buildMessageRailItems(turns), [turns]);
  const [hovered, setHovered] = useState<HoveredState | null>(null);
  const [popoverTop, setPopoverTop] = useState<number>(80);
  useEffect(()=>{onPopoverChange?.(!!hovered);},[hovered,onPopoverChange]);
  useEffect(()=>()=>onPopoverChange?.(false),[onPopoverChange]);
  const railRef = useRef<HTMLElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | undefined>(undefined);

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== undefined) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = undefined;
      setHovered(null);
    }, 150);
  }, [cancelClose]);

  const openForElement = useCallback(
    (item: RailItem, element: HTMLElement) => {
      cancelClose();
      const rect = element.getBoundingClientRect();
      setHovered({
        item,
        left: rect.right + 10,
        anchorTop: rect.top + rect.height / 2,
      });
    },
    [cancelClose],
  );

  useEffect(() => () => cancelClose(), [cancelClose]);

  useEffect(() => {
    setHovered(null);
  }, [items]);

  useEffect(() => {
    const panel = scrollContainerRef.current;
    if (!panel || !hovered) return;
    const closeOnScroll = () => setHovered(null);
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setHovered(null);
    };
    panel.addEventListener("scroll", closeOnScroll, { passive: true });
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      panel.removeEventListener("scroll", closeOnScroll);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [hovered, scrollContainerRef]);

  useLayoutEffect(() => {
    if (!hovered || !popoverRef.current) return;
    const height = popoverRef.current.offsetHeight;
    const minTop = 64;
    const maxTop = Math.max(minTop, window.innerHeight - height - 16);
    const centered = hovered.anchorTop - height / 2;
    setPopoverTop(Math.max(minTop, Math.min(maxTop, centered)));
  }, [hovered]);

  useEffect(() => {
    const rail = railRef.current;
    const activeEl = rail?.querySelector<HTMLElement>(".message-rail-marker.active");
    if (!rail || !activeEl) return;
    const top = activeEl.offsetTop;
    const bottom = top + activeEl.offsetHeight;
    if (top < rail.scrollTop) rail.scrollTop = top;
    else if (bottom > rail.scrollTop + rail.clientHeight) rail.scrollTop = bottom - rail.clientHeight;
  }, [activeTurnId, items]);

  if (items.length === 0) return null;

  const currentLocale = locale();
  const isItemActive = (item: RailItem) =>
    item.kind === "dot" ? item.turn.id === activeTurnId : item.turns.some((turn) => turn.id === activeTurnId);

  const handleTurnClick = (turn: RailTurn) => {
    cancelClose();
    setHovered(null);
    onSelectTurn(turn);
  };

  return (
    <div className="message-rail-anchor">
      <nav
        ref={railRef}
        className="message-rail"
        aria-label={t("Навигация по сообщениям")}
        onScroll={() => setHovered(null)}
        onMouseLeave={scheduleClose}
      >
        {items.map((item) => {
          const active = isItemActive(item);
          const isHovered = hovered?.item.key === item.key;
          const label =
            item.kind === "dot"
              ? item.turn.text || t("Сообщение")
              : `${item.title || t("Группа сообщений")} (${item.turns.length})`;
          return (
            <button
              key={item.key}
              type="button"
              className={`message-rail-marker ${item.kind}${active ? " active" : ""}${isHovered ? " hovered" : ""}`}
              aria-label={label}
              aria-current={active ? "location" : undefined}
              onMouseEnter={(event) => openForElement(item, event.currentTarget)}
              onFocus={(event) => openForElement(item, event.currentTarget)}
              onBlur={(event) => {
                if (!popoverRef.current?.contains(event.relatedTarget as Node | null)) {
                  scheduleClose();
                }
              }}
              onClick={() => handleTurnClick(item.kind === "dot" ? item.turn : item.turns[0])}
            />
          );
        })}
      </nav>
      {hovered &&
        createPortal(
          <div
            ref={popoverRef}
            className={`message-rail-popover${hovered.item.kind === "dot" ? " is-dot" : ""}`}
            style={{ left: hovered.left, top: popoverTop }}
            role="dialog"
            aria-label={
              hovered.item.kind === "oval"
                ? hovered.item.title || t("Группа сообщений")
                : t("Перейти к сообщению")
            }
            onMouseEnter={cancelClose}
            onMouseLeave={scheduleClose}
          >
            {hovered.item.kind === "oval" ? (
              <>
                <div className="message-rail-popover-title">{hovered.item.title || t("Сообщения")}</div>
                <div className="message-rail-popover-meta">
                  {formatRailRange(
                    hovered.item.startAt,
                    hovered.item.endAt,
                    t("{{count}} сообщ.", { count: hovered.item.turns.length }),
                    currentLocale,
                  )}
                </div>
                <div className="message-rail-turns">
                  {hovered.item.turns.map((turn) => {
                    const time = formatRailTime(turn.sentAt, currentLocale);
                    const turnActive = turn.id === activeTurnId;
                    return (
                      <button
                        key={turn.id}
                        type="button"
                        className={`message-rail-turn${turnActive ? " active" : ""}`}
                        onClick={() => handleTurnClick(turn)}
                      >
                        {time && <span className="message-rail-turn-time">{time}</span>}
                        <span className="message-rail-turn-text">{turn.text || t("Сообщение")}</span>
                        {(turn.hasAttachments || turn.hasEdits || turn.hasError) && (
                          <span className="message-rail-turn-badges" aria-hidden="true">
                            {turn.hasAttachments && (
                              <span className="message-rail-badge attachment" title={t("Вложения")}>
                                <svg viewBox="0 0 16 16">
                                  <path d="M10.5 4.5 5.7 9.3a1.6 1.6 0 0 0 2.3 2.3l5.2-5.2a3 3 0 0 0-4.2-4.2L3.6 7.6a4.4 4.4 0 0 0 6.2 6.2l4.1-4.1" />
                                </svg>
                              </span>
                            )}
                            {turn.hasEdits && (
                              <span className="message-rail-badge edit" title={t("Правки файлов")}>
                                <svg viewBox="0 0 16 16">
                                  <path d="M11.2 2.4 13.6 4.8 5.2 13.2 2.4 13.6 2.8 10.8z" />
                                </svg>
                              </span>
                            )}
                            {turn.hasError && (
                              <span className="message-rail-badge error" title={t("Ошибка")}>
                                <svg viewBox="0 0 16 16">
                                  <circle cx="8" cy="8" r="6" />
                                  <path d="M8 5v3.5M8 11h.01" />
                                </svg>
                              </span>
                            )}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
                {shortcutHint && (
                  <div className="message-rail-hint">
                    <span>{t("Переход с клавиатуры")}</span>
                    <kbd>{shortcutHint}</kbd>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="message-rail-dot-preview">
                  {hovered.item.turn.sentAt !== undefined && (
                    <span className="message-rail-turn-time">
                      {formatRailTime(hovered.item.turn.sentAt, currentLocale)}
                    </span>
                  )}
                  <span className="message-rail-dot-preview-text">
                    {hovered.item.turn.text || t("Сообщение")}
                  </span>
                  {(hovered.item.turn.hasAttachments ||
                    hovered.item.turn.hasEdits ||
                    hovered.item.turn.hasError) && (
                    <span className="message-rail-turn-badges" aria-hidden="true">
                      {hovered.item.turn.hasAttachments && (
                        <span className="message-rail-badge attachment" title={t("Вложения")}>
                          <svg viewBox="0 0 16 16">
                            <path d="M10.5 4.5 5.7 9.3a1.6 1.6 0 0 0 2.3 2.3l5.2-5.2a3 3 0 0 0-4.2-4.2L3.6 7.6a4.4 4.4 0 0 0 6.2 6.2l4.1-4.1" />
                          </svg>
                        </span>
                      )}
                      {hovered.item.turn.hasEdits && (
                        <span className="message-rail-badge edit" title={t("Правки файлов")}>
                          <svg viewBox="0 0 16 16">
                            <path d="M11.2 2.4 13.6 4.8 5.2 13.2 2.4 13.6 2.8 10.8z" />
                          </svg>
                        </span>
                      )}
                      {hovered.item.turn.hasError && (
                        <span className="message-rail-badge error" title={t("Ошибка")}>
                          <svg viewBox="0 0 16 16">
                            <circle cx="8" cy="8" r="6" />
                            <path d="M8 5v3.5M8 11h.01" />
                          </svg>
                        </span>
                      )}
                    </span>
                  )}
                </div>
                {shortcutHint && (
                  <div className="message-rail-hint">
                    <span>{t("Переход с клавиатуры")}</span>
                    <kbd>{shortcutHint}</kbd>
                  </div>
                )}
              </>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
