import {VideoGallery} from "../chat/VideoGallery";
import { useEffect, useRef, useState, type Dispatch, type MouseEvent, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { locale, t } from "../../i18n";
import subagentBadgeIconUrl from "../../assets/subagent-icon.png";
import { modelDisplayName } from "../../lib/modelCatalog";
import { renameSubagentChat, stopSubagentById } from "../../lib/subagentRuntime";
import type { Chat, Message, Project } from "../../types/workspace";
import { AgentActivity } from "../chat/AgentActivity";
import { useResourceScheduleTasks } from "../../lib/resourceScheduler";
import { AssistantText } from "../chat/AssistantText";
import { DocumentArtifacts } from "../chat/DocumentArtifacts";
import {AudioGallery} from "../chat/AudioGallery";
import { GeneratedImageGallery } from "../chat/GeneratedImageGallery";
import { SourceList } from "../chat/SourceList";
import { subagentStatusLabel } from "../chat/SubagentList";
import { FileChangesSummary } from "../chat/FileChanges";
import { ProjectTokensPanel } from "../ProjectInsights";
import { CloseIcon } from "../ui/CloseIcon";
import { CopyResultIcon } from "../ui/Icons";
import { InsightDialog } from "../ui/InsightDialog";
import "./ProjectSubagentsPanel.css";

function BackArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" className="subagents-back-icon" aria-hidden="true">
      <path d="M15 6l-6 6 6 6" />
    </svg>
  );
}

function TokensIcon() {
  return (
    <svg viewBox="0 0 24 24" className="subagents-tokens-icon" aria-hidden="true">
      <ellipse cx="12" cy="6" rx="8" ry="3" />
      <path d="M4 6v6c0 4 16 4 16 0V6M4 12v6c0 4 16 4 16 0v-6" />
    </svg>
  );
}

function formatClock(timestamp?: number): string {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  const sameDay = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(
    locale(),
    sameDay
      ? { hour: "2-digit", minute: "2-digit" }
      : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" },
  );
}

function formatTimeRange(createdAt?: number, finishedAt?: number): string {
  if (!createdAt) return "";
  const start = formatClock(createdAt);
  if (!finishedAt) return start;
  const startDate = new Date(createdAt);
  const endDate = new Date(finishedAt);
  const end =
    startDate.toDateString() === endDate.toDateString()
      ? endDate.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })
      : formatClock(finishedAt);
  return `${start} – ${end}`;
}

export function ProjectSubagentsPanel({
  project,
  parentChatId,
  chats,
  setChats,
  activeSubagentId,
  setActiveSubagentId,
  loadSubagentMessages,
  onFlushHistory,
  onPreviewDocument,
  changesRevision = 0,
  onOpenChanges,
  onClose,
}: {
  project: Project;
  parentChatId: string | null;
  chats: Chat[];
  setChats: Dispatch<SetStateAction<Chat[]>>;
  activeSubagentId: string | null;
  setActiveSubagentId: Dispatch<SetStateAction<string | null>>;
  loadSubagentMessages?: (chat: Chat) => Promise<Message[]>;
  onFlushHistory?: () => Promise<void>;
  onPreviewDocument?: (id: string) => void;
  changesRevision?: number;
  onOpenChanges?: (requestId: string, path?: string) => void;
  onClose: () => void;
}) {
  const [contextMenu, setContextMenu] = useState<{
    chatId: string;
    x: number;
    y: number;
  } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [tokensOpen, setTokensOpen] = useState(false);
  const { tasks: resourceTasks } = useResourceScheduleTasks();
  const renameInputRef = useRef<HTMLInputElement>(null);

  const chatScoped = chats
    .filter((c) => c.subagent && parentChatId && c.parentChatId === parentChatId)
    .sort((a, b) => (b.subagent?.createdAt ?? 0) - (a.subagent?.createdAt ?? 0));
  const projectScoped = chats
    .filter((c) => c.subagent && c.projectId === project.id)
    .sort((a, b) => (b.subagent?.createdAt ?? 0) - (a.subagent?.createdAt ?? 0));
  const list = chatScoped.length > 0 ? chatScoped : projectScoped;
  const activeChat = activeSubagentId
    ? chats.find((c) => c.id === activeSubagentId && c.subagent) ?? null
    : null;

  const loadSubagentMessagesRef = useRef(loadSubagentMessages);
  loadSubagentMessagesRef.current = loadSubagentMessages;
  const activeChatId = activeChat?.id ?? null;
  const hasUnloadedMessages = Boolean(activeChat?.messages.some((m) => m.unloaded));

  // Close the Tokens dialog only when switching to a different subagent, never on live streaming updates.
  useEffect(() => {
    setTokensOpen(false);
  }, [activeChatId]);

  // Hydrate unloaded messages from SQLite whenever a completed/persisted subagent is opened.
  useEffect(() => {
    const loader = loadSubagentMessagesRef.current;
    if (!activeChat || !loader || !hasUnloadedMessages) {
      setLoadingMessages(false);
      return;
    }
    let alive = true;
    setLoadingMessages(true);
    void loader(activeChat)
      .catch(() => {})
      .finally(() => {
        if (alive) setLoadingMessages(false);
      });
    return () => {
      alive = false;
    };
  }, [activeChatId, hasUnloadedMessages]);

  useEffect(() => {
    if (renamingId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renamingId]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [contextMenu]);

  function openMenu(event: MouseEvent, chatId: string) {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({
      chatId,
      x: Math.min(event.clientX, window.innerWidth - 190),
      y: Math.min(event.clientY, window.innerHeight - 110),
    });
  }

  function startRename(chat: Chat) {
    setContextMenu(null);
    setRenamingId(chat.id);
    setRenameDraft(chat.subagent?.name ?? chat.title);
  }

  function commitRename() {
    if (renamingId && renameDraft.trim()) {
      renameSubagentChat(setChats, renamingId, renameDraft);
      // Persist rename immediately so closing the app right away keeps the new name.
      if (onFlushHistory) {
        window.setTimeout(() => {
          void onFlushHistory().catch(() => {});
        }, 50);
      }
    }
    setRenamingId(null);
    setRenameDraft("");
  }

  async function copyMessage(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === key ? null : cur));
      }, 1400);
    } catch {
      /* clipboard unavailable */
    }
  }

  if (activeChat && activeChat.subagent) {
    const meta = activeChat.subagent;
    const isRunning = meta.status === "running" || meta.status === "queued";
    const displayModel = meta.modelDisplayName || modelDisplayName(meta.model);
    const timeRange = formatTimeRange(meta.createdAt, meta.finishedAt);

    return (
      <div className="subagents-panel subagents-detail">
        <header className="subagents-detail-header">
          <button
            type="button"
            className="subagents-back-btn"
            onClick={() => setActiveSubagentId(null)}
            data-tooltip={t("Все субагенты")}
            aria-label={t("Все субагенты")}
          >
            <BackArrowIcon />
            <span>{t("Субагенты")}</span>
          </button>
          <div className="subagents-detail-actions">
            <button
              type="button"
              className="panel-close subagents-tokens-btn"
              onClick={() => setTokensOpen(true)}
              data-tooltip={t("Токены")}
              aria-label={t("Токены")}
            >
              <TokensIcon />
            </button>
            {isRunning && (
              <button
                type="button"
                className="subagents-stop-btn"
                onClick={() => stopSubagentById(activeChat.id)}
                data-tooltip={t("Остановить")}
              >
                {t("Остановить")}
              </button>
            )}
            <button
              type="button"
              className="panel-close"
              onClick={onClose}
              data-tooltip={t("Скрыть файлы проекта")}
              aria-label={t("Скрыть файлы проекта")}
            >
              <CloseIcon size={15} />
            </button>
          </div>
        </header>

        <div className="subagents-detail-identity">
          <div className="subagents-detail-title-wrap">
            <h3>{meta.name}</h3>
            <div className="subagents-detail-sub">
              <span>{displayModel}</span>
              <span>·</span>
              <span className={`subagent-status-pill ${meta.status}`}>
                {subagentStatusLabel(meta.status)}
              </span>
              {timeRange ? (
                <>
                  <span>·</span>
                  <span>{timeRange}</span>
                </>
              ) : null}
            </div>
          </div>
        </div>

        <div className="subagents-detail-messages">
          {loadingMessages && (
            <div className="history-loading" role="status">
              {t("Загрузка истории…")}
            </div>
          )}
          {activeChat.messages.map((message, idx) => {
            if (message.unloaded) return null;
            const key = message.id ?? `${activeChat.id}-${idx}`;
            const msgModel =
              message.role === "assistant"
                ? modelDisplayName(message.model ?? meta.model)
                : displayModel;
            return (
              <div key={key} className={`message ${message.role} subagent-readonly-message`}>
                <div className="message-current">
                  {message.role === "assistant" && message.run ? (
                    <AgentActivity
                      isAudioJob={!!message.audioGeneration}
                      isVideoJob={!!message.videoGeneration}
                      events={message.activity ?? []}
                      run={message.run}
                      sources={message.sources ?? []}
                      resource={resourceTasks.find(
                        (task) =>
                          task.requestId === message.id ||
                          (message.id && task.requestId.startsWith(`${message.id}:`)),
                      )}
                    />
                  ) : null}
                  {message.role==="assistant"&&(message.generatedVideo?.length||message.videoGeneration)&&<VideoGallery records={message.generatedVideo??[]} generation={message.videoGeneration?{...message.videoGeneration,active:message.videoGeneration.active&&message.run?.status==="running"}:undefined} chatId={activeChat?.id} messageId={message.id} canRecover={message.run?.status!=="running"}/>}
                  {message.role==="assistant"&&(message.generatedAudio?.length||message.audioGeneration)&&<AudioGallery records={message.generatedAudio??[]} generation={message.audioGeneration?{...message.audioGeneration,active:message.audioGeneration.active&&message.run?.status==="running"}:undefined}/>}
                  {!message.run && message.sources?.length ? (
                    <SourceList sources={message.sources} />
                  ) : null}
                  {message.role === "user" && message.attachments?.length ? (
                    <div className="message-attachments">
                      {message.attachments.map((att, aIdx) => (
                        <div key={`${att.name}-${aIdx}`} className="message-attachment-chip">
                          <span>{att.name}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {message.role === "assistant" &&
                  ((message.generatedImages?.length ?? 0) > 0 || message.imageGeneration?.active) ? (
                    <GeneratedImageGallery
                      images={message.generatedImages}
                      generation={message.imageGeneration}
                    />
                  ) : null}
                  {message.text ? (
                    message.role === "assistant" ? (
                      <div className="message-text">
                        <AssistantText text={message.text} />
                      </div>
                    ) : (
                      <div className="message-text subagent-task-bubble">{message.text}</div>
                    )
                  ) : null}
                  {message.role === "assistant" && message.activity?.some((e) => e.artifact) ? (
                    <DocumentArtifacts
                      events={message.activity}
                      onPreview={(id) => onPreviewDocument?.(id)}
                    />
                  ) : null}
                  {message.role === "assistant" &&
                  (message.checkpointId || message.id) &&
                  onOpenChanges ? (
                    <FileChangesSummary
                      requestId={message.checkpointId ?? message.id!}
                      revision={changesRevision}
                      disabled={isRunning}
                      onOpen={onOpenChanges}
                    />
                  ) : null}
                  {message.error ? (
                    <p className="message-error" role="alert">
                      {message.error}
                    </p>
                  ) : null}
                  <div className="subagent-msg-hover-bar">
                    <span className="subagent-msg-model">{msgModel}</span>
                    {message.role === "assistant" &&
                  ((message.generatedImages?.length ?? 0) > 0 || message.imageGeneration?.active) ? (
                    <GeneratedImageGallery
                      images={message.generatedImages}
                      generation={message.imageGeneration}
                    />
                  ) : null}
                  {message.text ? (
                      <button
                        type="button"
                        className="subagent-msg-copy-btn"
                        aria-label={t("Копировать")}
                        data-tooltip={copiedId === key ? t("Скопировано") : t("Копировать")}
                        onClick={() => void copyMessage(key, message.text)}
                      >
                        <CopyResultIcon />
                        {copiedId === key && <span>{t("Скопировано")}</span>}
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {tokensOpen && (
          <InsightDialog title={`${t("Токены")} · ${meta.name}`} onClose={() => setTokensOpen(false)}>
            <ProjectTokensPanel
              chat={activeChat}
              limit={meta.contextLimit}
              isApiModel={meta.model.startsWith("api:")}
            />
          </InsightDialog>
        )}
      </div>
    );
  }

  const menuTarget = contextMenu
    ? list.find((c) => c.id === contextMenu.chatId) ?? null
    : null;
  const menuTargetRunning =
    menuTarget?.subagent?.status === "running" || menuTarget?.subagent?.status === "queued";

  return (
    <div className="subagents-panel subagents-list-view">
      <header className="subagents-list-header">
        <div>
          <h3>{t("Субагенты")}</h3>
          <small>{t("Правый клик — остановить или переименовать")}</small>
        </div>
        <button
          type="button"
          className="panel-close"
          onClick={onClose}
          data-tooltip={t("Скрыть файлы проекта")}
          aria-label={t("Скрыть файлы проекта")}
        >
          <CloseIcon size={15} />
        </button>
      </header>

      {list.length === 0 ? (
        <div className="subagents-empty">
          <img src={subagentBadgeIconUrl} alt="" className="subagent-avatar-img large muted" />
          <p>{t("Субагенты ещё не запускались в этом чате.")}</p>
          <small>
            {t("Модель в проектном чате может создавать субагентов для параллельной работы над задачами.")}
          </small>
        </div>
      ) : (
        <div className="subagents-items" role="list">
          {list.map((chat) => {
            const meta = chat.subagent!;
            const isRenaming = renamingId === chat.id;
            const displayModel = meta.modelDisplayName || modelDisplayName(meta.model);
            const timeRange = formatTimeRange(meta.createdAt, meta.finishedAt);
            return (
              <div
                key={chat.id}
                role="listitem"
                className={`subagent-list-card ${meta.status}`}
                onContextMenu={(event) => openMenu(event, chat.id)}
                onClick={() => {
                  if (!isRenaming) setActiveSubagentId(chat.id);
                }}
              >
                <div className="subagent-list-body">
                  <div className="subagent-list-top">
                    {isRenaming ? (
                      <input
                        ref={renameInputRef}
                        type="text"
                        className="subagent-rename-input"
                        value={renameDraft}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onBlur={commitRename}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            commitRename();
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            setRenamingId(null);
                          }
                        }}
                      />
                    ) : (
                      <strong className="subagent-list-name">{meta.name}</strong>
                    )}
                    <span className={`subagent-status-pill ${meta.status}`}>
                      {subagentStatusLabel(meta.status)}
                    </span>
                  </div>
                  <div className="subagent-list-meta">
                    <span className="subagent-list-model">{displayModel}</span>
                    {timeRange ? <span className="subagent-list-time">{timeRange}</span> : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {contextMenu &&
        menuTarget &&
        createPortal(
          <div
            className="subagent-context-menu"
            role="menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              role="menuitem"
              disabled={!menuTargetRunning}
              onClick={() => {
                stopSubagentById(menuTarget.id);
                setContextMenu(null);
              }}
            >
              {t("Остановить")}
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => startRename(menuTarget)}
            >
              {t("Переименовать")}
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}
