import type { MouseEvent as ReactMouseEvent } from "react";
import { t } from "../../i18n";
import { chatSidebarActivity } from "../../lib/sidebarChatActivity";
import { PinActionIcon, PinnedStarIcon } from "../ui/Icons";
import { SidebarTaskIndicator } from "../SidebarTaskIndicator";
import { ArchiveIcon } from "./AppIcons";
import type { Chat } from "../../types/workspace";

export function ChatRow({
  chat,
  selected,
  onSelect,
  onRename,
  onPin,
  onArchive,
  onContextMenu,
}: {
  chat: Chat;
  selected: boolean;
  onSelect: () => void;
  onRename: () => void;
  onPin: () => void;
  onArchive: () => void;
  onContextMenu: (event: ReactMouseEvent) => void;
}) {
  const taskState = chatSidebarActivity(chat);
  return (
    <div
      className={`chat-row-wrap ${selected ? "selected" : ""} ${taskState ? "has-task-state" : ""}`}
      onContextMenu={onContextMenu}
    >
      <SidebarTaskIndicator state={taskState} />
      <button
        className="chat-row"
        onClick={onSelect}
        onDoubleClick={(event) => {
          event.preventDefault();
          onRename();
        }}
      >
        {chat.title}
      </button>
      <div className="chat-row-actions">
        <button
          className={`chat-action ${chat.pinned ? "active" : ""}`}
          data-tooltip={chat.pinned ? t("Открепить чат") : t("Закрепить чат")}
          aria-label={chat.pinned ? t("Открепить чат") : t("Закрепить чат")}
          aria-pressed={!!chat.pinned}
          onClick={onPin}
        >
          {chat.pinned ? <PinnedStarIcon /> : <PinActionIcon />}
        </button>
        <button
          className="chat-action"
          data-tooltip={t("Архивировать чат")}
          aria-label={t("Архивировать чат")}
          onClick={onArchive}
        >
          <ArchiveIcon />
        </button>
      </div>
    </div>
  );
}
