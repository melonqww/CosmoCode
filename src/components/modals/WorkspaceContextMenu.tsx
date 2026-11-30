import { t } from "../../i18n";
import { PinActionIcon, PinnedStarIcon } from "../ui/Icons";
import type { Chat, ContextMenu, Project } from "../../types/workspace";

export function WorkspaceContextMenu({
  contextMenu,
  chats,
  projects,
  hierarchyPinned,
  onClose,
  onTogglePinned,
  onRenameChat,
  onRenameHierarchy,
  onCreateFolder,
  onProjectSettings,
  onDeleteChat,
  onDeleteFolder,
  onDeleteProject,
}: {
  contextMenu: ContextMenu;
  chats: Chat[];
  projects: Project[];
  hierarchyPinned: (kind: "chat" | "project" | "folder", id: string) => boolean;
  onClose: () => void;
  onTogglePinned: (kind: "chat" | "project" | "folder", id: string) => void;
  onRenameChat: (chat: Chat) => void;
  onRenameHierarchy: (kind: "project" | "folder", id: string) => void;
  onCreateFolder: (projectId: string, parentId: string | null) => void;
  onProjectSettings: (project: Project) => void;
  onDeleteChat: (chat: Chat) => void;
  onDeleteFolder: (id: string) => void;
  onDeleteProject: (project: Project) => void;
}) {
  const pinned = hierarchyPinned(contextMenu.kind, contextMenu.id);
  return (
    <div className="context-menu-backdrop" onMouseDown={onClose}>
      <div
        className="context-menu"
        role="menu"
        style={{ left: contextMenu.x, top: contextMenu.y }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button
          className="pin-menu-action"
          role="menuitemcheckbox"
          aria-checked={pinned}
          onClick={() => onTogglePinned(contextMenu.kind, contextMenu.id)}
        >
          {pinned ? <PinnedStarIcon /> : <PinActionIcon />}
          <span>
            {t(
              contextMenu.kind === "chat"
                ? pinned
                  ? "Открепить чат"
                  : "Закрепить чат"
                : contextMenu.kind === "project"
                  ? pinned
                    ? "Открепить проект"
                    : "Закрепить проект"
                  : pinned
                    ? "Открепить папку"
                    : "Закрепить папку",
            )}
          </span>
        </button>
        <button
          role="menuitem"
          onClick={() => {
            if (contextMenu.kind === "chat") {
              const chat = chats.find((item) => item.id === contextMenu.id);
              if (chat) onRenameChat(chat);
            } else {
              onRenameHierarchy(contextMenu.kind, contextMenu.id);
            }
          }}
        >
          {t(
            contextMenu.kind === "project"
              ? "Переименовать проект"
              : contextMenu.kind === "folder"
                ? "Переименовать папку"
                : "Переименовать",
          )}
        </button>
        {contextMenu.kind !== "chat" && (
          <button
            role="menuitem"
            onClick={() => {
              const project = projects.find((item) =>
                contextMenu.kind === "project"
                  ? item.id === contextMenu.id
                  : item.chatFolders?.some((folder) => folder.id === contextMenu.id),
              );
              if (project) onCreateFolder(project.id, contextMenu.kind === "folder" ? contextMenu.id : null);
            }}
          >
            {t("Создать подпапку")}
          </button>
        )}
        {contextMenu.kind === "project" && (
          <button
            role="menuitem"
            onClick={() => {
              const project = projects.find((item) => item.id === contextMenu.id);
              if (project) onProjectSettings(project);
            }}
          >
            {t("Настройки проекта")}
          </button>
        )}
        <button
          role="menuitem"
          className="danger-action"
          onClick={() => {
            if (contextMenu.kind === "chat") {
              const chat = chats.find((item) => item.id === contextMenu.id);
              if (chat) onDeleteChat(chat);
            } else if (contextMenu.kind === "folder") {
              onDeleteFolder(contextMenu.id);
            } else {
              const project = projects.find((item) => item.id === contextMenu.id);
              if (project) onDeleteProject(project);
            }
          }}
        >
          {t(
            contextMenu.kind === "chat"
              ? "Удалить чат"
              : contextMenu.kind === "folder"
                ? "Удалить папку"
                : "Удалить проект",
          )}
        </button>
      </div>
    </div>
  );
}
