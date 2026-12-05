import type { Dispatch, MouseEvent as ReactMouseEvent, ReactNode, SetStateAction } from "react";
import { t } from "../../i18n";
import type { ChatFilter } from "../../lib/chatFilter";
import type { useProjectReorder } from "../../lib/projectReorder";
import { aggregateSidebarActivity, chatInFolder } from "../../lib/sidebarChatActivity";
import { visibleProjectFolders } from "../../lib/workspaceHelpers";
import type { Chat, ContextMenu, Project } from "../../types/workspace";
import { CatalogUpdateDot } from "../CatalogUpdateDot";
import { ChatFilterMenu } from "../chat/ChatFilterMenu";
import { DisclosureIcon, PinnedStarIcon } from "../ui/Icons";
import { McpIcon } from "../McpWorkspace";
import { SidebarTaskIndicator } from "../SidebarTaskIndicator";
import { FolderIcon, MoreIcon, PlusIcon, SearchIcon, StorageIcon } from "./AppIcons";
import { ChatRow } from "./ChatRow";

type WorkspaceSidebarProps = {
  sidebarCollapsed: boolean;
  storageOpen: boolean;
  integrationsOpen: boolean;
  automationsOpen: boolean;
  activeAutomationsCount: number;
  settingsOpen: boolean;
  hasCatalogUpdates: boolean;
  search: string;
  setSearch: Dispatch<SetStateAction<string>>;
  query: string;
  effectiveChatFilter: ChatFilter;
  setChatFilter: Dispatch<SetStateAction<ChatFilter>>;
  filteredSidebar: boolean;
  projects: Project[];
  chats: Chat[];
  standalone: Chat[];
  selectedProjectId: string | null;
  selectedChatId: string | null;
  selectedChat: Chat | null;
  expanded: Record<string, boolean>;
  setExpanded: Dispatch<SetStateAction<Record<string, boolean>>>;
  contextMenu: ContextMenu | null;
  projectReorder: ReturnType<typeof useProjectReorder>;
  chatsForProject: (projectId: string) => Chat[];
  startChat: (projectId?: string | null, folderId?: string | null) => void;
  selectChat: (chat: Chat) => void;
  toggleProject: (projectId: string) => void;
  openChatRename: (chat: Chat) => void;
  togglePinned: (chat: Chat) => void;
  archiveChat: (chat: Chat) => void;
  showContextMenu: (event: ReactMouseEvent, kind: ContextMenu["kind"], id: string) => void;
  openRowMenu: (event: ReactMouseEvent, kind: "project" | "folder", id: string) => void;
  onOpenStorage: () => void;
  onOpenIntegrations: () => void;
  onOpenAutomations: () => void;
  onCreateProject: () => void;
  onOpenSettings: () => void;
};

export function WorkspaceSidebar({
  sidebarCollapsed,
  storageOpen,
  integrationsOpen,
  automationsOpen,
  activeAutomationsCount,
  settingsOpen,
  hasCatalogUpdates,
  search,
  setSearch,
  query,
  effectiveChatFilter,
  setChatFilter,
  filteredSidebar,
  projects,
  chats,
  standalone,
  selectedProjectId,
  selectedChatId,
  selectedChat,
  expanded,
  setExpanded,
  contextMenu,
  projectReorder,
  chatsForProject,
  startChat,
  selectChat,
  toggleProject,
  openChatRename,
  togglePinned,
  archiveChat,
  showContextMenu,
  openRowMenu,
  onOpenStorage,
  onOpenIntegrations,
  onOpenAutomations,
  onCreateProject,
  onOpenSettings,
}: WorkspaceSidebarProps) {
  function renderProjectContents(project: Project, projectChats: Chat[]) {
    const isRowSelected = (chat: Chat) =>
      !storageOpen && !settingsOpen && (selectedChatId === chat.id || selectedChat?.forkRootId === chat.id);
    if (effectiveChatFilter === "pinned")
      return projectChats.map((chat) => (
        <ChatRow
          key={chat.id}
          chat={chat}
          selected={isRowSelected(chat)}
          onSelect={() => selectChat(chat)}
          onRename={() => openChatRename(chat)}
          onPin={() => togglePinned(chat)}
          onArchive={() => archiveChat(chat)}
          onContextMenu={(event) => showContextMenu(event, "chat", chat.id)}
        />
      ));
    const row = (chat: Chat) => (
      <ChatRow
        key={chat.id}
        chat={chat}
        selected={isRowSelected(chat)}
        onSelect={() => selectChat(chat)}
        onRename={() => openChatRename(chat)}
        onPin={() => togglePinned(chat)}
        onArchive={() => archiveChat(chat)}
        onContextMenu={(event) => showContextMenu(event, "chat", chat.id)}
      />
    );
    const folders = [...(project.chatFolders ?? [])].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
    const ids = new Set(folders.map((folder) => folder.id));
    const chatsByFolder = new Map<string | null, Chat[]>();
    for (const chat of projectChats) {
      const id = chat.folderId && ids.has(chat.folderId) ? chat.folderId : null;
      const list = chatsByFolder.get(id);
      if (list) list.push(chat);
      else chatsByFolder.set(id, [chat]);
    }
    const views = new Map<string, ReactNode>();
    const children = new Map<string | null, string[]>();
    const ordered = visibleProjectFolders(folders, expanded, !!query);
    for (const { folder } of ordered) {
      const parent = folder.parentId && ids.has(folder.parentId) ? folder.parentId : null;
      const list = children.get(parent);
      if (list) list.push(folder.id);
      else children.set(parent, [folder.id]);
    }
    for (const { folder, open } of [...ordered].reverse()) {
      const taskState = open
        ? null
        : aggregateSidebarActivity(projectChats.filter((chat) => chatInFolder(chat, folder.id, folders)));
      views.set(
        folder.id,
        <div key={folder.id} className="chat-folder-block">
          <div
            className={
              "project-row chat-folder-row" +
              (taskState ? " has-task-state" : "") +
              (contextMenu?.id === folder.id ? " task-actions-open" : "")
            }
          >
            <SidebarTaskIndicator state={taskState} />
            <button
              type="button"
              className="project-select"
              aria-expanded={open}
              aria-controls={"folder-content-" + folder.id}
              onClick={() => setExpanded((current) => ({ ...current, [folder.id]: !open }))}
            >
              <DisclosureIcon className={"folder-disclosure " + (open ? "expanded" : "")} direction="right" />
              <FolderIcon />
              <span className="truncate">{folder.name}</span>
              {folder.pinned && <PinnedStarIcon />}
            </button>
            <div className="project-row-actions">
              <button
                type="button"
                className="project-new-chat"
                aria-label={t("Новый чат в папке")}
                data-tooltip={t("Новый чат в папке")}
                onClick={() => {
                  setExpanded((current) => ({ ...current, [folder.id]: true }));
                  startChat(project.id, folder.id);
                }}
              >
                <PlusIcon />
              </button>
              <button
                type="button"
                className="project-more"
                aria-label={t("Меню папки")}
                data-tooltip={t("Меню папки")}
                aria-haspopup="menu"
                aria-expanded={contextMenu?.id === folder.id}
                onClick={(event) => openRowMenu(event, "folder", folder.id)}
              >
                <MoreIcon />
              </button>
            </div>
          </div>
          <div
            id={"folder-content-" + folder.id}
            className={"chat-folder-reveal " + (open ? "expanded" : "")}
            inert={!open}
            aria-hidden={!open}
          >
            <div className="chat-folder-content">
              {(chatsByFolder.get(folder.id) ?? []).map(row)}
              {(children.get(folder.id) ?? []).map((id) => views.get(id))}
            </div>
          </div>
        </div>,
      );
    }
    return (
      <>
        {(chatsByFolder.get(null) ?? []).map(row)}
        {(children.get(null) ?? []).map((id) => views.get(id))}
      </>
    );
  }

  return (
    <aside className="sidebar" inert={sidebarCollapsed} aria-hidden={sidebarCollapsed}>
      <div className="sidebar-topline">
        <button className="workspace-label" onClick={() => startChat()}>
          <span>CosmoCode</span>
        </button>
        <div className="sidebar-topline-actions">
          <button
            type="button"
            className={`sidebar-top-icon${storageOpen && !integrationsOpen && !settingsOpen ? " active" : ""}`}
            aria-label={t("Хранилище")}
            data-tooltip={t("Хранилище")}
            data-tooltip-side="below"
            aria-pressed={storageOpen && !integrationsOpen && !settingsOpen}
            onClick={onOpenStorage}
          >
            <StorageIcon />
          </button>
          <button
            type="button"
            className={`sidebar-top-icon${storageOpen && integrationsOpen && !settingsOpen ? " active" : ""}`}
            aria-label={t("MCP и скиллы")}
            data-tooltip={t("MCP и скиллы")}
            data-tooltip-side="below"
            aria-pressed={storageOpen && integrationsOpen && !settingsOpen}
            onClick={onOpenIntegrations}
          >
            <McpIcon />
            {hasCatalogUpdates && <CatalogUpdateDot />}
          </button>
        </div>
      </div>
      <div className="sidebar-actions">
        <button
          type="button"
          className={`new-chat sidebar-automations-btn${automationsOpen && !settingsOpen && !storageOpen ? " active" : ""}`}
          onClick={onOpenAutomations}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>{t("Автоматизации")}</span>
          {activeAutomationsCount > 0 && <span className="sidebar-auto-badge">{activeAutomationsCount}</span>}
        </button>
        <button className="new-chat" onClick={() => startChat()}>
          <PlusIcon />
          {t("Новый чат")}
        </button>
      </div>
      <div className={"sidebar-chat-search" + (search.length ? " has-query" : "")}>
        <SearchIcon />
        <input
          className="search-input"
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t("Поиск по чатам")}
          aria-label={t("Поиск по чатам")}
        />
        <ChatFilterMenu value={effectiveChatFilter} projects={projects} onChange={setChatFilter} />
      </div>

      <div className="sidebar-lists">
        {effectiveChatFilter !== "standalone" && (
          <section className="sidebar-section project-reorder-list" ref={projectReorder.listRef}>
            <h2 className="sidebar-section-heading">
              <span>{t("Проекты")}</span>
              <button
                type="button"
                className="section-create"
                aria-label={t("Новый проект")}
                data-tooltip={t("Новый проект")}
                onClick={onCreateProject}
              >
                <PlusIcon />
              </button>
            </h2>
            {!filteredSidebar && projects.length === 0 && (
              <p className="empty-list">{t("Здесь будут ваши проекты")}</p>
            )}
            {[...projects]
              .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
              .map((project) => {
                const projectChats = chatsForProject(project.id);
                if (
                  (effectiveChatFilter.startsWith("project:") &&
                    effectiveChatFilter !== "project:" + project.id) ||
                  (filteredSidebar && projectChats.length === 0)
                )
                  return null;
                const isExpanded =
                  filteredSidebar || (expanded[project.id] ?? selectedProjectId === project.id);
                const taskState = isExpanded
                  ? null
                  : aggregateSidebarActivity(chats.filter((chat) => chat.projectId === project.id));
                return (
                  <div
                    className={
                      "project-block " +
                      (projectReorder.draggingId === project.id ? "project-dragging" : "")
                    }
                    data-project-id={project.id}
                    key={project.id}
                  >
                    <div
                      className={
                        "project-row" +
                        (taskState ? " has-task-state" : "") +
                        (contextMenu?.id === project.id ? " task-actions-open" : "")
                      }
                      onContextMenu={(event) => showContextMenu(event, "project", project.id)}
                    >
                      <SidebarTaskIndicator state={taskState} />
                      <div
                        className="project-select"
                        role="button"
                        tabIndex={0}
                        aria-expanded={Boolean(isExpanded)}
                        onPointerDown={(event) =>
                          projectReorder.start(event, project.id, !filteredSidebar)
                        }
                        onClick={() => {
                          if (!projectReorder.consumeClick()) toggleProject(project.id);
                        }}
                        onKeyDown={(event) => {
                          if (
                            !filteredSidebar &&
                            event.altKey &&
                            (event.key === "ArrowUp" || event.key === "ArrowDown")
                          ) {
                            event.preventDefault();
                            projectReorder.moveKeyboard(project.id, event.key === "ArrowUp" ? -1 : 1);
                          } else if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            toggleProject(project.id);
                          }
                        }}
                      >
                        <span className="project-emoji">{project.emoji}</span>
                        <span className="truncate">{project.name}</span>
                        {project.pinned && <PinnedStarIcon />}
                      </div>
                      <div className="project-row-actions">
                        <button
                          type="button"
                          className="project-new-chat"
                          aria-label={t("Добавить новый чат для проекта")}
                          data-tooltip={t("Добавить новый чат для проекта")}
                          data-tooltip-side="below"
                          onClick={() => {
                            setExpanded((current) => ({ ...current, [project.id]: true }));
                            startChat(project.id);
                          }}
                        >
                          <PlusIcon />
                        </button>
                        <button
                          type="button"
                          className="project-more"
                          aria-label={t("Меню проекта")}
                          data-tooltip={t("Меню проекта")}
                          aria-haspopup="menu"
                          aria-expanded={contextMenu?.id === project.id}
                          onClick={(event) => openRowMenu(event, "project", project.id)}
                        >
                          <MoreIcon />
                        </button>
                      </div>
                    </div>
                    <div
                      className={`project-chats-reveal ${isExpanded ? "expanded" : ""}`}
                      inert={!isExpanded}
                      aria-hidden={!isExpanded}
                    >
                      <div className="project-chats">{renderProjectContents(project, projectChats)}</div>
                    </div>
                  </div>
                );
              })}
            {filteredSidebar && projects.every((project) => chatsForProject(project.id).length === 0) && (
              <p className="empty-list">{t("Совпадений в проектах нет")}</p>
            )}
          </section>
        )}

        {(effectiveChatFilter === "all" ||
          effectiveChatFilter === "standalone" ||
          effectiveChatFilter === "pinned") && (
          <section className="sidebar-section normal-chats">
            <h2 className="sidebar-section-heading">
              <span>{t("Чаты")}</span>
              <button
                type="button"
                className="section-create"
                aria-label={t("Новый чат")}
                data-tooltip={t("Новый чат")}
                onClick={() => startChat()}
              >
                <PlusIcon />
              </button>
            </h2>
            {standalone.map((chat) => (
              <ChatRow
                key={chat.id}
                chat={chat}
                selected={selectedChatId === chat.id || selectedChat?.forkRootId === chat.id}
                onSelect={() => selectChat(chat)}
                onRename={() => openChatRename(chat)}
                onPin={() => togglePinned(chat)}
                onArchive={() => archiveChat(chat)}
                onContextMenu={(event) => showContextMenu(event, "chat", chat.id)}
              />
            ))}
            {standalone.length === 0 && (
              <p className="empty-list">
                {filteredSidebar ? t("Совпадений нет") : t("Начните новый чат")}
              </p>
            )}
          </section>
        )}
      </div>

      <div className="sidebar-bottom">
        <button
          className={`settings-button ${settingsOpen ? "settings-active" : ""}`}
          onClick={onOpenSettings}
        >
          <span>⚙</span>
          {t("Настройки")}
        </button>
      </div>
    </aside>
  );
}
