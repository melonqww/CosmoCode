import type { Dispatch, SetStateAction } from "react";
import { t } from "../../i18n";
import { MAX_FORKS_PER_CHAT, type getForkFamily } from "../../lib/chatFork";
import type { Chat, Project, Settings } from "../../types/workspace";
import { ForkTabs } from "../chat/ForkTabs";
import { HeaderUtilityIcons } from "../ui/HeaderUtilityIcons";
import { FilesPanelIcon, SidebarIcon } from "./AppIcons";
import {TestEnvironmentBadge} from "./TestEnvironmentBadge";
import {AgentBrowserBadge} from "./AgentBrowserBadge";

type ChatHeaderProps = {
  sidebarCollapsed: boolean;
  setSidebarCollapsed: Dispatch<SetStateAction<boolean>>;
  composerKey: string;
  selectedProject: Project | null;
  selectedChat: Chat | null;
  chats: Chat[];
  setChats: Dispatch<SetStateAction<Chat[]>>;
  settings: Settings;
  pendingLinksCount: number;
  forkFamily: ReturnType<typeof getForkFamily>;
  forkBusy: boolean;
  editingChatId: string | null;
  setEditingChatId: Dispatch<SetStateAction<string | null>>;
  editingTitle: string;
  setEditingTitle: Dispatch<SetStateAction<string>>;
  projectPanelOpen: boolean;
  setProjectPanelOpen: Dispatch<SetStateAction<boolean>>;
  onOpenMaterials?: () => void;
  onOpenAgentAccess?:()=>void;
  onOpenGithub: () => void;
  onOpenTokens: () => void;
  onOpenLinks: () => void;
  saveChatName: (id: string) => void;
  beginRenameChat: (chat: Chat) => void;
  selectChat: (chat: Chat) => void;
  deleteFork: (forkId: string) => Promise<void>;
  forkCurrentChat: () => Promise<void>;
};

export function ChatHeader({
  sidebarCollapsed,
  setSidebarCollapsed,
  composerKey,
  selectedProject,
  selectedChat,
  chats,
  setChats,
  settings,
  pendingLinksCount,
  forkFamily,
  forkBusy,
  editingChatId,
  setEditingChatId,
  editingTitle,
  setEditingTitle,
  projectPanelOpen,
  setProjectPanelOpen,
  onOpenMaterials,
  onOpenAgentAccess,
  onOpenGithub,
  onOpenTokens,
  onOpenLinks,
  saveChatName,
  beginRenameChat,
  selectChat,
  deleteFork,
  forkCurrentChat,
}: ChatHeaderProps) {
  return (
    <header
      className={`main-header${forkFamily && forkFamily.tabs.length > 1 ? " has-fork-tabs" : ""}`}
    >
      <div className="header-sidebar-controls">
        <button
          className="collapse-button main-collapse-button"
          onClick={() => setSidebarCollapsed((value) => !value)}
          aria-label={
            sidebarCollapsed ? t("Развернуть боковую панель") : t("Свернуть боковую панель")
          }
          data-tooltip={sidebarCollapsed ? t("Показать чаты") : t("Скрыть чаты")}
        >
          <SidebarIcon />
        </button>
        {selectedChat && !selectedChat.subagent && <button type="button" className="collapse-button" data-tooltip={t("Agent data access")} aria-label={t("Agent data access")} onClick={onOpenAgentAccess}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s7-3.5 7-10V5l-7-3-7 3v7c0 6.5 7 10 7 10Z"/><path d="m9 12 2 2 4-4"/></svg>
        </button>}
        <HeaderUtilityIcons
          key={composerKey}
          scope={composerKey}
          githubAvailable={!!selectedProject}
          tokensAvailable={!!selectedChat?.tokenUsage?.length}
          onGithub={onOpenGithub}
          onTokens={onOpenTokens}
          plans={selectedChat?.executionPlans}
          linksAvailable={pendingLinksCount > 0 && settings.linkHelpEnabled !== false}
          onLinks={onOpenLinks}
        />
      </div>
      {selectedChat && editingChatId === selectedChat.id ? (
        <input
          className="header-rename"
          autoFocus
          maxLength={64}
          value={editingTitle}
          onChange={(event) => setEditingTitle(event.target.value)}
          onBlur={() => saveChatName(selectedChat.id)}
          onKeyDown={(event) => {
            if (event.key === "Enter") saveChatName(selectedChat.id);
            if (event.key === "Escape") setEditingChatId(null);
          }}
        />
      ) : (
        <span
          className="chat-header-title"
          onDoubleClick={() => {
            if (selectedChat) beginRenameChat(forkFamily?.root ?? selectedChat);
          }}
        >
          {selectedProject ? `${selectedProject.emoji} ${selectedProject.name}  /  ` : ""}
          {(forkFamily?.root ?? selectedChat)?.title ?? t("Новый чат")}
        </span>
      )}
      {selectedChat && forkFamily && forkFamily.tabs.length > 1 && (
        <ForkTabs
          tabs={forkFamily.tabs.map((tab) => {
            const isRoot = tab.id === forkFamily.root.id;
            const parentId = tab.forkedFrom?.chatId;
            const parentChat = parentId
              ? forkFamily.tabs.find((item) => item.id === parentId)
              : undefined;
            const parentTitle = !isRoot
              ? parentChat
                ? parentChat.id === forkFamily.root.id
                  ? t("Основной")
                  : parentChat.title
                : t("Основной")
              : undefined;
            return { id: tab.id, title: tab.title, isRoot, parentTitle };
          })}
          activeId={selectedChat.id}
          onSelect={(id) => {
            const target = chats.find((item) => item.id === id);
            if (target) selectChat(target);
          }}
          onRename={(id, nextTitle) =>
            setChats((current) =>
              current.map((item) => (item.id === id ? { ...item, title: nextTitle } : item)),
            )
          }
          onDelete={(id) => void deleteFork(id)}
        />
      )}
      <div className="header-right-actions">
        {selectedChat&&<AgentBrowserBadge key={"browser-"+selectedChat.id} chatId={selectedChat.id} projectId={selectedChat.projectId??null}/>}
        {selectedChat&&<TestEnvironmentBadge key={selectedChat.id} chatId={selectedChat.id} projectId={selectedChat.projectId??null}/>}
        {selectedChat && selectedChat.messages.length > 0 && (
          <button
            type="button"
            className="fork-chat-button"
            disabled={forkBusy || (forkFamily?.forks.length ?? 0) >= MAX_FORKS_PER_CHAT}
            onClick={() => void forkCurrentChat()}
            aria-label={t("Создать ветку чата")}
            data-tooltip={
              (forkFamily?.forks.length ?? 0) >= MAX_FORKS_PER_CHAT
                ? t("Максимум {{count}} веток для одного чата", { count: MAX_FORKS_PER_CHAT })
                : t("Создать ветку (форк)")
            }
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="6" cy="6" r="2.5" />
              <circle cx="18" cy="6" r="2.5" />
              <circle cx="6" cy="18" r="2.5" />
              <path d="M6 8.5v7M18 8.5c0 4-3 5.5-12 5.5" />
            </svg>
          </button>
        )}
        {(selectedProject || selectedChat?.messages.some(message=>message.unloaded||message.generatedImages?.length||message.attachments?.length||message.activity?.some(event=>event.artifact||event.subagent?.artifacts?.length||event.subagent?.generatedImages?.length))) && (
          <button
            className={`project-panel-toggle ${projectPanelOpen ? "active" : ""}`}
            onClick={() => onOpenMaterials?onOpenMaterials():setProjectPanelOpen((open) => !open)}
            aria-label={selectedProject?(projectPanelOpen ? t("Скрыть файлы проекта") : t("Показать файлы проекта")):(projectPanelOpen?t("Скрыть материалы чата"):t("Показать материалы чата"))}
            data-tooltip={selectedProject?(projectPanelOpen ? t("Скрыть файлы проекта") : t("Показать файлы проекта")):(projectPanelOpen?t("Скрыть материалы чата"):t("Показать материалы чата"))}
          >
            <FilesPanelIcon />
          </button>
        )}
      </div>
    </header>
  );
}
