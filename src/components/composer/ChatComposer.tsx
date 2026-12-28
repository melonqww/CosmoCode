import {useVideoCapabilities} from "../../lib/video";
import { ImageSpeedValue } from "../models/ImageSpeedValue";
import { measuredImageSpeed,measuredAudioSpeed } from "../../lib/modelSpeed";
import {useAudioCapabilities,useAudioSettings} from "../../lib/audio";
import {AudioSpeedValue} from "../models/AudioSpeedValue";
import { useEffect, useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CloseIcon } from "../ui/CloseIcon";
import type {
  ComponentProps,
  Dispatch,
  FormEvent,
  KeyboardEvent,
  RefObject,
  SetStateAction,
} from "react";
import { t } from "../../i18n";
import { planningModeHint } from "../../lib/planningInstructions";
import type { useSkillCommands } from "../../lib/useSkillCommands";
import type { UserQuestion } from "../../lib/userQuestions";
import type { useVoiceInput } from "../../lib/voiceInput";
import { openPendingFile } from "../../lib/workspaceHelpers";
import {
  modeDescriptions,
  modes,
  type Attachment,
  type Chat,
  type Mode,
  type Project,
  type Settings,
} from "../../types/workspace";
import { ExecutionPlansPanel } from "../chat/ExecutionPlans";
import { GenerationSpeed } from "../models/GenerationSpeed";
import { PlanBookIcon } from "../chat/PlanCard";
import { SkillCommandMenu } from "../SkillCommandMenu";
import {
  findUrlAtOffset,
  findUrlRanges,
  SkillComposerHighlight,
} from "../SkillComposerHighlight";
import { UserQuestionPanel } from "../chat/UserQuestionPanel";
import { VoiceInput } from "../VoiceInput";
import { VoiceWaveform } from "../VoiceWaveform";
import { PlusIcon, SendIcon } from "../app/AppIcons";
import { PendingAttachment } from "../app/Attachments";
import { ContextMeterPopover } from "./ContextMeterPopover";
import { ModelPicker } from "./ModelPicker";
import { chatModel } from "../../lib/chatModel";
import { useImageModelCapabilities } from "../../lib/imageGeneration";

type ContextMeterProps = ComponentProps<typeof ContextMeterPopover>;
type ModelPickerProps = ComponentProps<typeof ModelPicker>;

type ChatComposerProps = {
  isActiveApiModel: boolean;
  selectedChat: Chat | null;
  selectedChatId: string | null;
  selectedProject: Project | null;
  settings: Settings;
  isCurrentChatRunning: boolean;
  draftsReady: boolean;
  draftError: string | null;
  retryDrafts: () => void;
  fileDropHover: boolean;
  pendingLinks: string[];
  setPendingLinks: Dispatch<SetStateAction<string[]>>;
  shownSearchNotices: Set<string>;
  onConfigureSearch: () => void;
  linkLimit: number;
  files: File[];
  setFiles: Dispatch<SetStateAction<File[]>>;
  openExternalAttachment: (attachment: Attachment) => Promise<void>;
  setNotice: Dispatch<SetStateAction<string>>;
  pendingQuestion: UserQuestion | undefined;
  questionBusy: boolean;
  isChatInActiveInference: boolean;
  updateQuestionDraft: (id: string, draft: NonNullable<UserQuestion["draft"]>) => void;
  replyToQuestion: (question: UserQuestion, answer: string) => Promise<void>;
  stopQuestion: (question: UserQuestion) => void;
  voice: ReturnType<typeof useVoiceInput>;
  voiceActive: boolean;
  send: (event?: FormEvent) => Promise<void>;
  skillCommands: ReturnType<typeof useSkillCommands>;
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  messageInput: RefObject<HTMLTextAreaElement | null>;
  onInputKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  addMenuRef: RefObject<HTMLDivElement | null>;
  addMenuOpen: boolean;
  setAddMenuOpen: Dispatch<SetStateAction<boolean>>;
  filePicker: RefObject<HTMLInputElement | null>;
  attachFiles: (list: FileList | File[] | null) => void;
  planningEnabled: boolean;
  visualEnabled: boolean;
  setVisualEnabled: Dispatch<SetStateAction<boolean>>;
  documentEnabled: boolean;
  setDocumentEnabled: Dispatch<SetStateAction<boolean>>;
  setPlanningEnabled: Dispatch<SetStateAction<boolean>>;
  modePickerRef: RefObject<HTMLDivElement | null>;
  modeMenuOpen: boolean;
  setModeMenuOpen: Dispatch<SetStateAction<boolean>>;
  accessMode: Mode;
  setMode: (mode: Mode) => void;
  contextPickerRef: RefObject<HTMLDivElement | null>;
  contextMeterProps: ContextMeterProps;
  modelPickerProps: ModelPickerProps;
  shuttingDown: boolean;
  composerMode: "send" | "stop" | "resume";
  composerLabel: string;
  speechBusy: boolean;
  historyLoading: boolean;
  historyReady: boolean;
  stopGeneration: () => Promise<void>;
};

export function ChatComposer({
  isActiveApiModel,
  selectedChat,
  selectedChatId,
  selectedProject,
  isCurrentChatRunning,
  draftsReady,
  draftError,
  retryDrafts,
  fileDropHover,
  pendingLinks,
  setPendingLinks,
  shownSearchNotices,
  onConfigureSearch,
  linkLimit,
  files,
  setFiles,
  openExternalAttachment,
  setNotice,
  pendingQuestion,
  questionBusy,
  isChatInActiveInference,
  updateQuestionDraft,
  replyToQuestion,
  stopQuestion,
  voice,
  voiceActive,
  send,
  skillCommands,
  draft,
  setDraft,
  messageInput,
  onInputKeyDown,
  addMenuRef,
  addMenuOpen,
  setAddMenuOpen,
  filePicker,
  attachFiles,
  planningEnabled,
  visualEnabled,
  setVisualEnabled,
  documentEnabled,
  setDocumentEnabled,
  setPlanningEnabled,
  modePickerRef,
  modeMenuOpen,
  setModeMenuOpen,
  accessMode,
  setMode,
  contextPickerRef,
  contextMeterProps,
  modelPickerProps,
  shuttingDown,
  composerMode,
  composerLabel,
  speechBusy,
  historyLoading,
  historyReady,
  stopGeneration,
}: ChatComposerProps) {
  const activeModelId = chatModel(selectedChat, modelPickerProps.settings.localModel);
  const imageCaps = useImageModelCapabilities(activeModelId, modelPickerProps.settings.apiProvider);
  const audioCaps=useAudioCapabilities(activeModelId,modelPickerProps.settings.apiProvider);
  const videoCaps=useVideoCapabilities(activeModelId,modelPickerProps.settings.apiProvider);
  const [audioSettings]=useAudioSettings(activeModelId,audioCaps);
  const hideContextMeter = videoCaps.generator || audioCaps.generator || (imageCaps.isImageGenerator && !imageCaps.supportsContext);
  const hideGenerationSpeed = videoCaps.generator||imageCaps.isPureImageModel||audioCaps.generator;
  const hasDraftUrls = useMemo(() => findUrlRanges(draft).length > 0, [draft]);
  const [ctrlHeld, setCtrlHeld] = useState(false);
  useEffect(() => {
    if (!hasDraftUrls) {
      setCtrlHeld(false);
      return;
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Control" || event.key === "Meta") setCtrlHeld(true);
    };
    const onKeyUp = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Control" || event.key === "Meta") setCtrlHeld(false);
    };
    const onBlur = () => setCtrlHeld(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [hasDraftUrls]);
  void selectedChatId;
  void shownSearchNotices;
  void onConfigureSearch;
  void linkLimit;
  void setPendingLinks;

  return (
    <div className="composer-area">
      {audioCaps.generator&&<div className="generation-speed"><AudioSpeedValue sample={measuredAudioSpeed(activeModelId,audioCaps,audioSettings,modelPickerProps.speedCache.data)} count={audioSettings.count??1}/></div>}
      {imageCaps.isPureImageModel && !isActiveApiModel && <div className="generation-speed"><ImageSpeedValue sample={measuredImageSpeed(modelPickerProps.modelSetup.models.find(model=>model.name===activeModelId),modelPickerProps.speedCache.data)}/></div>}
      {!hideGenerationSpeed && (
        <GenerationSpeed
          isApiModel={isActiveApiModel}
          records={selectedChat?.tokenUsage}
          generating={isCurrentChatRunning}
          requestId={
            selectedChat?.messages
              .slice()
              .reverse()
              .find((message) => message.role === "assistant")?.id
          }
        />
      )}
      {!draftsReady && (
        <div className="draft-load-status" role="status">
          <span>{t(draftError ? "Не удалось восстановить черновик." : "Загружаем черновики…")}</span>
          {draftError && (
            <button type="button" onClick={retryDrafts}>
              {t("Попробовать снова")}
            </button>
          )}
        </div>
      )}
      {fileDropHover && (
        <div className="file-drop-hint" role="status">
          {t("Отпустите файлы, чтобы прикрепить к сообщению")}
        </div>
      )}
      {files.length > 0 && (
        <div className="files-row">
          {files.map((file, index) => (
            <PendingAttachment
              key={`${file.name}-${index}`}
              file={file}
              onOpen={() => openPendingFile(file, openExternalAttachment, setNotice)}
              onRemove={() => setFiles((current) => current.filter((_, i) => i !== index))}
            />
          ))}
        </div>
      )}
      <ExecutionPlansPanel
        key={selectedChat?.id ?? "new"}
        chatId={selectedChat?.id}
        plans={selectedChat?.executionPlans}
        running={isCurrentChatRunning}
      />
      {pendingQuestion ? (
        <UserQuestionPanel
          key={pendingQuestion.id}
          question={pendingQuestion}
          busy={questionBusy && !isChatInActiveInference}
          waiting={
            !isChatInActiveInference ||
            selectedChat?.messages.some(
              (message) =>
                message.id === pendingQuestion.requestId && message.run?.status === "waiting",
            ) === true
          }
          onDraft={(nextDraft) => updateQuestionDraft(pendingQuestion.id, nextDraft)}
          onReply={(answer) => void replyToQuestion(pendingQuestion, answer)}
          onStop={() => stopQuestion(pendingQuestion)}
        />
      ) : (
        <form className={"composer " + (voiceActive ? "voice-active" : "")} onSubmit={send}>
          <div className="composer-input-stage">
            {skillCommands.open && (
              <SkillCommandMenu
                listId={skillCommands.listId}
                skills={skillCommands.matches}
                active={skillCommands.active}
                usedIds={skillCommands.usedIds}
                warning={skillCommands.warning}
                onChoose={skillCommands.choose}
              />
            )}
            {!skillCommands.open && skillCommands.warning && (
              <p className="skill-composer-warning" role="alert">
                {skillCommands.warning}
              </p>
            )}
            <div
              className={
                "skill-composer-editor" +
                (skillCommands.invocations.length || hasDraftUrls ? " has-skills" : "") +
                (ctrlHeld && hasDraftUrls ? " ctrl-link-ready" : "")
              }
            >
              <SkillComposerHighlight
                text={draft}
                ranges={skillCommands.invocations}
                input={messageInput}
                highlightUrls
              />
              <textarea
                ref={messageInput}
                role="combobox"
                aria-autocomplete="list"
                aria-haspopup="listbox"
                aria-expanded={skillCommands.open}
                aria-controls={skillCommands.open ? skillCommands.listId : undefined}
                aria-activedescendant={
                  skillCommands.open && skillCommands.matches.length
                    ? skillCommands.listId + "-" + skillCommands.active
                    : undefined
                }
                onFocus={skillCommands.focus}
                onSelect={skillCommands.updateCursor}
                readOnly={voiceActive || !draftsReady}
                aria-hidden={voiceActive}
                tabIndex={voiceActive ? -1 : undefined}
                value={draft}
                onChange={(event) => {
                  setDraft(event.target.value);
                  skillCommands.updateCursor();
                }}
                onClick={(event) => {
                  if (!event.ctrlKey && !event.metaKey) return;
                  const target = event.currentTarget;
                  if (target.selectionStart !== target.selectionEnd) return;
                  const url = findUrlAtOffset(draft, target.selectionStart);
                  if (!url) return;
                  event.preventDefault();
                  void openUrl(url).catch(() => {});
                }}
                onPaste={(event) => {
                  if (!draftsReady) {
                    event.preventDefault();
                  }
                }}
                onBlur={() => {
                  skillCommands.blur();
                }}
                onKeyDown={onInputKeyDown}
                rows={1}
                placeholder={t("Напишите CosmoCode…")}
                aria-label={t("Сообщение")}
              />
            </div>
            <VoiceWaveform voice={voice} />
          </div>
          <div className="composer-bottom">
            <div className="composer-controls">
              <div className="composer-add-menu" ref={addMenuRef}>
                <button
                  className="add-file"
                  type="button"
                  data-tooltip={t("Добавить")}
                  onClick={() => setAddMenuOpen((value) => !value)}
                  aria-label={t("Добавить")}
                  aria-haspopup="menu"
                  aria-expanded={addMenuOpen}
                >
                  <PlusIcon />
                </button>
                {addMenuOpen && (
                  <div
                    className="composer-actions-menu"
                    role="menu"
                    onKeyDown={(event) => {
                      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                        event.preventDefault();
                        const buttons = Array.from(
                          event.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
                        );
                        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                        const next =
                          event.key === "Home"
                            ? 0
                            : event.key === "End"
                              ? buttons.length - 1
                              : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) %
                                buttons.length;
                        buttons[next]?.focus();
                      } else if (event.key === "Escape") {
                        event.preventDefault();
                        setAddMenuOpen(false);
                        addMenuRef.current?.querySelector<HTMLButtonElement>(".add-file")?.focus();
                      }
                    }}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAddMenuOpen(false);
                        filePicker.current?.click();
                      }}
                    >
                      <PlusIcon />
                      {t("Прикрепить файлы")}
                    </button>
                    <button type="button" role="menuitemcheckbox" aria-checked={visualEnabled} data-tooltip={t("Таблицы, диаграммы и инфографика через инструмент визуализации")} onClick={()=>{setVisualEnabled(value=>!value);}}>
                      <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="3" width="14" height="14" rx="2"/><path d="M6 14V9M10 14V6M14 14v-4"/></svg>
                      {t(visualEnabled?"Выключить визуализацию":"Создать визуализацию")}
                    </button>
                    <button type="button" role="menuitemcheckbox" aria-checked={documentEnabled} data-tooltip={t("Создать файл PDF, DOCX или PPTX через инструмент документов")} onClick={()=>{setDocumentEnabled(value=>!value);}}>
                      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 3h7l4 4v10H5z"/><path d="M12 3v4h4"/><path d="M8 11h4M8 14h4"/></svg>
                      {t(documentEnabled?"Выключить создание документа":"Создать документ")}
                    </button>
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      data-tooltip={t(planningModeHint)}
                      aria-description={t(planningModeHint)}
                      aria-checked={planningEnabled}
                      onClick={() => {
                        setPlanningEnabled((value) => !value);
                      }}
                    >
                      <PlanBookIcon />
                      {t(
                        planningEnabled
                          ? "Выключить режим планирования"
                          : "Включить режим планирования",
                      )}
                    </button>
                  </div>
                )}
                {planningEnabled && (
                  <button
                    type="button"
                    className="planning-badge"
                    aria-label={t("Выключить режим планирования")}
                    data-tooltip={t(planningModeHint)}
                    aria-description={t(planningModeHint)}
                    onClick={() => setPlanningEnabled(false)}
                  >
                    <PlanBookIcon />
                    <span aria-hidden="true" className="planning-remove">
                      <CloseIcon size={15} />
                    </span>
                  </button>
                )}
                {visualEnabled && <button type="button" className="planning-badge visual-mode-badge" data-tooltip={t("Выключить визуализацию")} aria-label={t("Выключить визуализацию")} onClick={()=>setVisualEnabled(false)}>
                  <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="3" width="14" height="14" rx="2"/><path d="M6 14V9M10 14V6M14 14v-4"/></svg>
                  <span className="planning-remove" aria-hidden="true"><CloseIcon size={15}/></span>
                </button>}
                {documentEnabled && <button type="button" className="planning-badge visual-mode-badge" data-tooltip={t("Выключить создание документа")} aria-label={t("Выключить создание документа")} onClick={()=>setDocumentEnabled(false)}>
                  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 3h7l4 4v10H5z"/><path d="M12 3v4h4"/><path d="M8 11h4M8 14h4"/></svg>
                  <span className="planning-remove" aria-hidden="true"><CloseIcon size={15}/></span>
                </button>}
              </div>
              <input
                ref={filePicker}
                className="hidden-file"
                type="file"
                multiple
                onChange={(event) => attachFiles(event.currentTarget.files)}
              />
              {selectedProject && (
                <div className="mode-picker" ref={modePickerRef}>
                  <button
                    className="mode-trigger"
                    type="button"
                    data-tooltip={t(modes[accessMode])}
                    onClick={() => setModeMenuOpen((open) => !open)}
                    aria-expanded={modeMenuOpen}
                    aria-haspopup="dialog"
                  >
                    <span>{t(modes[accessMode])}</span>
                  </button>
                  {modeMenuOpen && (
                    <div className="mode-menu" role="dialog" aria-label={t("Режим доступа")}>
                      <h2>{t("Разрешения помощника")}</h2>
                      {(Object.keys(modes) as Mode[]).map((mode) => (
                        <button
                          type="button"
                          key={mode}
                          className={`mode-option ${accessMode === mode ? "selected" : ""}`}
                          onClick={() => {
                            setMode(mode);
                            setModeMenuOpen(false);
                          }}
                        >
                          <span>
                            <strong>{t(modes[mode])}</strong>
                            <small>{t(modeDescriptions[mode])}</small>
                          </span>
                          {accessMode === mode && <span className="mode-check">✓</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="composer-controls right-controls">
              {!hideContextMeter && (
                <div className="context-picker" ref={contextPickerRef}>
                  <ContextMeterPopover {...contextMeterProps} />
                </div>
              )}
              <ModelPicker {...modelPickerProps} />
              <VoiceInput voice={voice} disabled={shuttingDown} />
              {isCurrentChatRunning&&composerMode==="send"&&<button type="button" className="send-button" aria-label={t("Stop active task")} data-tooltip={t("Stop active task")} onClick={()=>void stopGeneration()}><span className="stop-generation"/></button>}
              <button
                className={`send-button${composerMode === "resume" ? " resume-generation" : ""}`}
                type="submit"
                disabled={
                  composerMode !== "stop" &&
                  (speechBusy ||
                    questionBusy ||
                    historyLoading ||
                    !historyReady ||
                    !draftsReady ||
                    shuttingDown ||
                    (composerMode === "send" &&
                      !draft.trim() &&
                      !files.length &&
                      !pendingLinks.length))
                }
                aria-label={composerLabel}
                data-tooltip={composerLabel}
                onClick={(event) => {
                  if (composerMode === "stop") {
                    event.preventDefault();
                    void stopGeneration();
                  }
                }}
              >
                {composerMode === "stop" ? (
                  <span className="stop-generation" />
                ) : composerMode === "resume" ? (
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M9 5.5 19 12 9 18.5Z" fill="currentColor" stroke="none" />
                  </svg>
                ) : (
                  <SendIcon />
                )}
              </button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
}
