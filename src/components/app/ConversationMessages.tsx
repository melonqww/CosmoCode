import {VideoGallery} from "../chat/VideoGallery";
import { useCallback, useRef } from "react";
import type { Dispatch, MouseEvent as ReactMouseEvent, RefObject, SetStateAction } from "react";
import { t } from "../../i18n";
import { isRunActive } from "../../lib/chatLifecycle";
import {LiveFollowUpTimeline} from "../chat/LiveFollowUpTimeline";
import type { RailTurn } from "../../lib/messageRail";
import type { MessageRevision } from "../../lib/messageRevision";
import {
  captureNoteSelection,
  captureNoteVisualBlock,
  plainNoteHtml,
  type NoteCapture,
} from "../../lib/personalNotes";
import type { useResourceScheduler } from "../../lib/resourceScheduler";
import type { RevisionPager } from "../../lib/revisionView";
import { skillInvocations } from "../../lib/skillCommands";
import type { UserQuestion } from "../../lib/userQuestions";
import { readableVisualAnswer } from "../../lib/visualBlocks";
import type { Attachment, Chat, Message, Project } from "../../types/workspace";
import { SecurityAuditReport } from "../chat/SecurityAuditReport";
import { AgentActivity } from "../chat/AgentActivity";
import { AssistantText } from "../chat/AssistantText";
import { ChatSearchBar } from "../chat/ChatSearchBar";
import { DocumentArtifacts } from "../chat/DocumentArtifacts";
import { FileChangesSummary } from "../chat/FileChanges";
import { GeneratedImageGallery } from "../chat/GeneratedImageGallery";
import {AudioGallery} from "../chat/AudioGallery";
import { MessageLinksFlag } from "../chat/MessageLinkUI";
import { MessageRail } from "../chat/MessageRail";
import { PlanCard, type PlanArtifact } from "../chat/PlanCard";
import { SkillCommandText } from "../SkillComposerHighlight";
import { SourceList } from "../chat/SourceList";
import { WelcomeStar } from "../ui/WelcomeStar";
import { CopyIcon } from "./AppIcons";
import { AttachmentCard } from "./Attachments";

const imageLists = new WeakMap<Message, NonNullable<Message["generatedImages"]>>();
function messageImages(message: Message) {
  const cached=imageLists.get(message); if(cached)return cached;
  const directImages=message.generatedImages??[];
  const subagentImages=(message.activity??[]).flatMap(event=>event.subagent?.generatedImages??[]);
  const seen=new Set<string>();
  const images=[...directImages,...subagentImages].filter(image=>{if(!image?.id||seen.has(image.id))return false;seen.add(image.id);return true;});
  imageLists.set(message,images);return images;
}

type ConversationMessagesProps = {
  selectedChat: Chat | null;
  selectedProject: Project | null;
  railTurns: RailTurn[];
  activeTurnId: string | null;
  railShortcutHint: string;
  scrollPanelRef: RefObject<HTMLElement | null>;
  jumpToRailTurn: (turn: RailTurn) => void;
  chatSearchOpen: boolean;
  setChatSearchOpen: Dispatch<SetStateAction<boolean>>;
  chatSearchQuery: string;
  setChatSearchQuery: Dispatch<SetStateAction<string>>;
  chatSearchMatches: number[];
  chatSearchIndex: number;
  setChatSearchIndex: Dispatch<SetStateAction<number>>;
  historyLoading: boolean;
  visibleMessages: number;
  revisionLayout: { visible: Set<number>; pagers: Map<number, RevisionPager> };
  highlightedMessageKey: string | null;
  resourceScheduler: ReturnType<typeof useResourceScheduler>;
  pendingQuestion: UserQuestion | undefined;
  isChatInActiveInference: boolean;
  noteMenu: (event: ReactMouseEvent, capture: NoteCapture) => void;
  saveToNotes: (capture: NoteCapture) => Promise<void>;
  openExternalAttachment: (attachment: Attachment) => Promise<void>;
  onPreviewPlan: (plan: PlanArtifact, text: string) => void;
  onPreviewDocument: (id: string) => void;
  changesRevision: number;
  isCurrentChatRunning: boolean;
  openChanges: (requestId: string, path?: string) => void;
  latestReplyId: string | undefined;
  setDiffTarget: Dispatch<SetStateAction<{ requestId: string; path?: string } | null>>;
  setProjectTab: Dispatch<SetStateAction<"files" | "context" | "diff" | "subagents" | "created">>;
  onOpenSubagent?: (subagentId: string) => void;
  copiedMessage: number | null;
  copyMessage: (text: string, index: number) => Promise<void>;
  selectRevision: (pager: RevisionPager, next: number) => Promise<void>;
  latestUserId: string | undefined;
  setMessageEdit: Dispatch<SetStateAction<MessageRevision | null>>;
  onApplyRecovery?: (
    message: Message,
    action: { kind: "context"; context: number } | { kind: "model"; modelId: string; label: string },
  ) => void;
};

export function ConversationMessages({
  selectedChat,
  selectedProject,
  railTurns,
  activeTurnId,
  railShortcutHint,
  scrollPanelRef,
  jumpToRailTurn,
  chatSearchOpen,
  setChatSearchOpen,
  chatSearchQuery,
  setChatSearchQuery,
  chatSearchMatches,
  chatSearchIndex,
  setChatSearchIndex,
  historyLoading,
  visibleMessages,
  revisionLayout,
  highlightedMessageKey,
  resourceScheduler,
  pendingQuestion,
  isChatInActiveInference,
  noteMenu,
  saveToNotes,
  openExternalAttachment,
  onPreviewPlan,
  onPreviewDocument,
  changesRevision,
  isCurrentChatRunning,
  openChanges,
  latestReplyId,
  setDiffTarget,
  setProjectTab,
  onOpenSubagent,
  copiedMessage,
  copyMessage,
  selectRevision,
  latestUserId,
  setMessageEdit,
  onApplyRecovery,
}: ConversationMessagesProps) {
  const openSubagentRef = useRef(onOpenSubagent); openSubagentRef.current=onOpenSubagent;
  const openSubagent = useCallback((id:string)=>openSubagentRef.current?.(id),[]);
  return (
    <section className={`conversation${railTurns.length >= 2 ? " has-message-rail" : ""}`}>
      {selectedChat && chatSearchOpen && (
        <ChatSearchBar
          query={chatSearchQuery}
          matchCount={chatSearchMatches.length}
          activeMatch={Math.min(chatSearchIndex, Math.max(0, chatSearchMatches.length - 1))}
          onChange={setChatSearchQuery}
          onStep={(delta) =>
            setChatSearchIndex((current) =>
              chatSearchMatches.length
                ? (current + delta + chatSearchMatches.length) % chatSearchMatches.length
                : 0,
            )
          }
          onClose={() => {
            setChatSearchOpen(false);
            setChatSearchQuery("");
          }}
        />
      )}
      {selectedChat && railTurns.length >= 2 && (
        <MessageRail
          turns={railTurns}
          activeTurnId={activeTurnId}
          shortcutHint={railShortcutHint}
          scrollContainerRef={scrollPanelRef}
          onSelectTurn={jumpToRailTurn}
        />
      )}
      {selectedChat?.messages.length ? (
        <div className="messages">
          {historyLoading && (
            <div className="history-loading" role="status">
              {t("Загрузка истории…")}
            </div>
          )}
          {selectedChat.messages.slice(-visibleMessages).map((message, localIndex) => {
            const index = Math.max(0, selectedChat.messages.length - visibleMessages) + localIndex;
            const pager = revisionLayout.pagers.get(index);
            const messageKey = message.id ?? `${selectedChat.id}-${index}`;
            return message.unloaded || !revisionLayout.visible.has(index) ? null : (
              <div
                key={messageKey}
                data-message-index={index}
                className={`message ${message.role}${highlightedMessageKey === messageKey ? " jump-highlight" : ""}`}
              >
                <div className="message-current">
                  {message.revisesMessageId && !message.supersededBy && (
                    <small className="message-revision-label">{t("Запрос изменён")}</small>
                  )}
                  {message.run&&!!message.followUps?.length&&<LiveFollowUpTimeline rows={message.followUps} run={message.run}/>}
                  {message.role === "assistant" && message.run ? (
                    <AgentActivity
                      isImageJob={!!message.imageGeneration && !message.imageGeneration.subagent}
                      isAudioJob={!!message.audioGeneration}
                      isVideoJob={!!message.videoGeneration}
                      questions={(selectedChat?.userQuestions ?? []).filter(
                        (q) => q.requestId === message.id,
                      )}
                      resource={resourceScheduler.tasks.find(
                        (task) =>
                          task.requestId === message.id ||
                          (message.id && task.requestId.startsWith(`${message.id}:`)),
                      )}
                      events={message.activity ?? []}
                      run={
                        message.run &&
                        pendingQuestion?.requestId === message.id &&
                        !isChatInActiveInference
                          ? { ...message.run, status: "waiting" }
                          : message.run
                      }
                      sources={message.sources ?? []}
                      onOpenSubagent={onOpenSubagent}
                    />
                  ) : null}
                  {!message.run && message.sources?.length ? (
                    <SourceList sources={message.sources} />
                  ) : null}
                  {message.role === "user" && message.attachments?.length ? (
                    <div className="message-attachments">
                      {message.attachments.map((attachment, fileIndex) => (
                        <div
                          key={`${attachment.name}-${fileIndex}`}
                          onContextMenu={(event) =>
                            noteMenu(event, {
                              html: attachment.extractedText
                                ? plainNoteHtml(attachment.extractedText)
                                : "",
                              title: attachment.name,
                              sourceChatId: selectedChat.id,
                              sourceChatTitle: selectedChat.title,
                              sourceMessageId: message.id,
                              attachment: { name: attachment.name, dataUrl: attachment.dataUrl },
                            })
                          }
                        >
                          <AttachmentCard
                            attachment={attachment}
                            onOpen={() => void openExternalAttachment(attachment)}
                          />
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {message.role === "assistant" && (() => {
                    const combinedImages = messageImages(message);
                    return combinedImages.length > 0 || message.imageGeneration ? (
                      <GeneratedImageGallery
                        images={combinedImages}
                        generation={message.imageGeneration}
                        onOpenSubagent={openSubagent}
                      />
                    ) : null;
                  })()}
                  {((message.generatedVideo?.length||message.videoGeneration)||(message.activity??[]).some(e=>e.subagent?.generatedVideo?.length||e.subagent?.videoGeneration))?<><VideoGallery records={[...(message.generatedVideo??[]),...(message.activity??[]).flatMap(e=>e.subagent?.generatedVideo??[])]} generation={message.videoGeneration} chatId={selectedChat.id} messageId={message.id} canRecover={!message.run||!isRunActive(message.run)}/>{(message.activity??[]).flatMap(e=>e.subagent?.videoGeneration?[<VideoGallery key={e.subagent.id} records={[]} generation={e.subagent.videoGeneration}/>]:[])}</>:null}
                  {(() => {const records=[...(message.generatedAudio??[]),...(message.activity??[]).flatMap(e=>e.subagent?.generatedAudio??[])];const states=[...(message.audioGeneration?[{...message.audioGeneration,active:message.audioGeneration.active&&!!message.run&&["running","waiting","compacting"].includes(message.run.status)}]:[]),...(message.activity??[]).flatMap(e=>e.subagent?.audioGeneration?[{...e.subagent.audioGeneration,active:e.subagent.audioGeneration.active&&e.subagent.status==="running"&&!!message.run&&["running","waiting","compacting"].includes(message.run.status)}]:[])];return records.length||states.length?<>{states.map((generation,index)=><AudioGallery key={generation.subagent?.id??index} records={[]} generation={generation}/>)}{!!records.length&&<AudioGallery records={[...new Map(records.map(a=>[a.path,a])).values()]}/>}</>:null;})()}
                  {message.plan && message.role === "assistant" ? (
                    <PlanCard
                      plan={message.plan}
                      text={message.text}
                      onPreview={() => onPreviewPlan(message.plan!, message.text)}
                    />
                  ) : (
                    message.text && (
                      <div
                        className="message-text"
                        onContextMenu={(event) => {
                          const visual = captureNoteVisualBlock(event.target);
                          noteMenu(event, {
                            html: visual?.html ?? captureNoteSelection(event.currentTarget),
                            title: visual?.title,
                            sourceChatId: selectedChat.id,
                            sourceChatTitle: selectedChat.title,
                            sourceMessageId: message.id,
                          });
                        }}
                      >
                        {message.role === "assistant" ? (
                          <AssistantText
                            text={message.text}
                            blockScope={message.id}
                            streaming={isRunActive(message.run)}
                          />
                        ) : (
                          <>
                            <MessageLinksFlag text={message.text} pages={message.webPages} />
                            <SkillCommandText
                              text={message.text}
                              ranges={message.skillTextRanges ?? skillInvocations(message.text)}
                            />
                          </>
                        )}
                      </div>
                    )
                  )}
                  {message.error && (
                    <div className="inference-error" role="status">
                      {message.error}
                      {message.id === latestReplyId &&
                        !isCurrentChatRunning &&
                        message.recoveryOptions &&
                        onApplyRecovery && (
                          <div className="recovery-actions">
                            {message.recoveryOptions.smallerContext && (
                              <button
                                type="button"
                                className="resource-wait-btn"
                                onClick={() =>
                                  onApplyRecovery(message, {
                                    kind: "context",
                                    context: message.recoveryOptions!.smallerContext!,
                                  })
                                }
                              >
                                {t("Снизить контекст до {{ctx}}K и продолжить", {
                                  ctx: Math.round(message.recoveryOptions.smallerContext / 1000),
                                })}
                              </button>
                            )}
                            {message.recoveryOptions.largerContext && (
                              <button
                                type="button"
                                className="resource-wait-btn"
                                onClick={() =>
                                  onApplyRecovery(message, {
                                    kind: "context",
                                    context: message.recoveryOptions!.largerContext!,
                                  })
                                }
                              >
                                {t("Увеличить контекст до {{ctx}}K и продолжить", {
                                  ctx: Math.round(message.recoveryOptions.largerContext / 1000),
                                })}
                              </button>
                            )}
                            {message.recoveryOptions.lighterModel && (
                              <button
                                type="button"
                                className="resource-wait-btn"
                                onClick={() =>
                                  onApplyRecovery(message, {
                                    kind: "model",
                                    modelId: message.recoveryOptions!.lighterModel!.id,
                                    label: message.recoveryOptions!.lighterModel!.label,
                                  })
                                }
                              >
                                {t("Продолжить на {{model}}", {
                                  model: message.recoveryOptions.lighterModel.label,
                                })}
                              </button>
                            )}
                          </div>
                        )}
                      {message.errorDetails && (
                        <details>
                          <summary>{t("Технические сведения")}</summary>
                          <pre>{message.errorDetails}</pre>
                        </details>
                      )}
                    </div>
                  )}
                  {message.role === "assistant" && (
                    <DocumentArtifacts
                      events={message.activity}
                      onNoteMenu={(event, artifact) =>
                        noteMenu(event, {
                          html: "",
                          title: artifact.name,
                          sourceChatId: selectedChat.id,
                          sourceChatTitle: selectedChat.title,
                          sourceMessageId: message.id,
                          attachment: { documentId: artifact.id },
                        })
                      }
                      onNote={(artifact) =>
                        void saveToNotes({
                          html: "",
                          title: artifact.name,
                          sourceChatId: selectedChat.id,
                          sourceChatTitle: selectedChat.title,
                          sourceMessageId: message.id,
                          attachment: { documentId: artifact.id },
                        })
                      }
                      onPreview={onPreviewDocument}
                    />
                  )}
                  {message.checkpointId && (
                    <FileChangesSummary
                      requestId={message.checkpointId}
                      revision={changesRevision}
                      disabled={isCurrentChatRunning}
                      onOpen={openChanges}
                      onAvailable={
                        message.id === latestReplyId
                          ? (available) => {
                              setDiffTarget((current) =>
                                available
                                  ? (current ?? { requestId: message.checkpointId! })
                                  : current?.requestId === message.checkpointId
                                    ? null
                                    : current,
                              );
                              if (!available)
                                setProjectTab((current) => (current === "diff" ? "files" : current));
                            }
                          : undefined
                      }
                    />
                  )}
                  {message.role !== "user" && message.attachments?.length ? (
                    <div className="message-attachments">
                      {message.attachments.map((attachment, fileIndex) => (
                        <div
                          key={`${attachment.name}-${fileIndex}`}
                          onContextMenu={(event) =>
                            noteMenu(event, {
                              html: attachment.extractedText
                                ? plainNoteHtml(attachment.extractedText)
                                : "",
                              title: attachment.name,
                              sourceChatId: selectedChat.id,
                              sourceChatTitle: selectedChat.title,
                              sourceMessageId: message.id,
                              attachment: { name: attachment.name, dataUrl: attachment.dataUrl },
                            })
                          }
                        >
                          <AttachmentCard
                            attachment={attachment}
                            onOpen={() => void openExternalAttachment(attachment)}
                          />
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {message.role==="assistant"&&message.auditReport&&<SecurityAuditReport report={message.auditReport}/>}
                  {
                    <div className="message-actions">
                      {message.role === "user" && message.automationName && (
                        <span
                          className="message-automation-tag"
                          data-tooltip={t("Отправлено автоматизацией: {{name}}", { name: message.automationName })}
                        >
                          {t("Автоматизация")}
                        </span>
                      )}
                      {message.role === "user" && message.sentAt && (
                        <time>
                          {new Date(message.sentAt).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </time>
                      )}
                      <button
                        onClick={() =>
                          void copyMessage(
                            message.role === "assistant"
                              ? readableVisualAnswer(message.text)
                              : message.text,
                            index,
                          )
                        }
                        data-tooltip={t(
                          message.role === "assistant"
                            ? "Скопировать ответ"
                            : "Скопировать сообщение",
                        )}
                        aria-label={t(
                          message.role === "assistant"
                            ? "Скопировать ответ"
                            : "Скопировать сообщение",
                        )}
                      >
                        {copiedMessage === index ? "✓" : <CopyIcon />}
                      </button>
                      {pager && (
                        <div
                          className="revision-navigation"
                          role="group"
                          aria-label={t("Версии запроса и ответа")}
                        >
                          <button
                            type="button"
                            disabled={pager.selected === 0 || historyLoading}
                            aria-label={t("Предыдущая версия")}
                            data-tooltip={t("Предыдущая версия")}
                            onClick={() => void selectRevision(pager, pager.selected - 1)}
                          >
                            <svg viewBox="0 0 20 20" aria-hidden="true">
                              <path d="m12 5-5 5 5 5" />
                            </svg>
                          </button>
                          <span aria-live="polite">
                            {pager.selected + 1} / {pager.versions.length}
                          </span>
                          <button
                            type="button"
                            disabled={pager.selected === pager.versions.length - 1 || historyLoading}
                            aria-label={t("Следующая версия")}
                            data-tooltip={t("Следующая версия")}
                            onClick={() => void selectRevision(pager, pager.selected + 1)}
                          >
                            <svg viewBox="0 0 20 20" aria-hidden="true">
                              <path d="m8 5 5 5-5 5" />
                            </svg>
                          </button>
                        </div>
                      )}
                      {message.role === "user" &&
                        message.id === latestUserId &&
                        !message.supersededBy && (
                          <button
                            type="button"
                            disabled={isCurrentChatRunning}
                            onClick={() => {
                              if (selectedChat && message.id)
                                setMessageEdit({
                                  chatId: selectedChat.id,
                                  id: message.id,
                                  text: message.text,
                                  originalText: message.text,
                                });
                            }}
                            data-tooltip={t("Изменить последний запрос")}
                            aria-label={t("Изменить последний запрос")}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z" />
                            </svg>
                          </button>
                        )}
                    </div>
                  }
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="welcome">
          <div className="welcome-symbol">
            <WelcomeStar />
          </div>
          <h1>
            {selectedProject
              ? t("Поработаем над {{value0}}?", { value0: selectedProject.name })
              : t("Над чем поработаем?")}
          </h1>
        </div>
      )}
    </section>
  );
}
