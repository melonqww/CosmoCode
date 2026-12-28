import {useCallback} from "react";
import {setVideoClosing,applyRecoveredVideo,canRecoverVideoJob,listCloudVideoJobs,recoverCloudVideoJob,RECOVER_VIDEO_EVENT,type CloudVideoJob} from "./lib/video";
import {removeChatTestEnvironment} from "./lib/testEnvironment";
import { AgentAccessDialog } from "./components/modals/AgentAccessSettings";
import { effectiveAgentAccess, pathWithinScope } from "./lib/agentAccess";
import { CloseIcon } from "./components/ui/CloseIcon";
import { acknowledgeVisibleChat, useChatVisibility } from "./lib/useChatVisibility";
import { useApiModelContext } from "./lib/useApiModelContext";
import { IMAGE_EDITOR_EVENT } from "./lib/imageWorkspace";
import type { GeneratedImageRecord } from "./lib/imageGeneration";
import { resolveLocalModelContext } from "./lib/modelContext";
import { thinkingBadge } from "./lib/thinkingBadge";
import { useModelSpeeds } from "./lib/useModelSpeeds";
import { warmModelCatalog } from "./lib/huggingFace";
import { resumeInterruptedLibraryDownloads } from "./lib/modelLibrary";
import { chatModel } from "./lib/chatModel";
import { useProjectFolders } from "./lib/useProjectFolders";
import { listen } from "@tauri-apps/api/event";
import { mergeTokenUsage, type TokenUsage } from "./lib/tokenUsage";
import { followChatBottom } from "./lib/chatScroll";
import { composerAction } from "./lib/composerAction";
import { UserQuestionSession, type UserQuestion } from "./lib/userQuestions";
import { useCatalogNotices } from "./lib/catalogNotices";
import { defaultCompletionSound, playCompletionSound } from "./lib/completionSounds";
import { matchesChatFilter, type ChatFilter } from "./lib/chatFilter";
import { useAutomationScheduler } from "./lib/useAutomationScheduler";
import { useChatLifecycle } from "./lib/useChatLifecycle";
import { globalSubagentQueue } from "./lib/subagentRuntime";
import { refreshSkillAvailability } from "./lib/skills";
import { startCatalogUpdates } from "./lib/catalogUpdates";
import { useSkillCommands } from "./lib/useSkillCommands";
import {
  flushPreferences,
  readPreference,
  useWorkspaceValue as useLocalStorage,
  subscribeWorkspace,
  workspaceError,
  useWorkspaceValue,
} from "./lib/workspaceStorage";
import { extractRailTurns, type RailTurn } from "./lib/messageRail";
import { useTextUndo } from "./lib/useTextUndo";
import { formatTurnNavigationHint, matchesHotkey, resolveHotkeys } from "./lib/hotkeys";
import { createForkedChat, getForkFamily, MAX_FORKS_PER_CHAT } from "./lib/chatFork";
import { type PlanArtifact } from "./components/chat/PlanCard";
import { useProjectReorder } from "./lib/projectReorder";
import obsidianLogo from "./assets/obsidian-logo.svg";

import {
  usePersonalNotes,
  type NoteCapture,
} from "./lib/personalNotes";
import { automaticContextWindow, useResourceScheduler } from "./lib/resourceScheduler";
import { attachmentError, modelAttachmentLimit } from "./lib/attachmentPolicy";
import { useVoiceInput } from "./lib/voiceInput";
import { revisionView, type RevisionPager } from "./lib/revisionView";
import { EditMessageDialog } from "./components/EditMessageDialog";
import { type MessageRevision } from "./lib/messageRevision";
import { t } from "./i18n";
import { useTranslation } from "react-i18next";
import { SettingsSidebar, type SettingsCategory } from "./components/SettingsSidebar";
import { modelDisplayName, contextChoices } from "./lib/modelCatalog";
import { useModelSetup } from "./lib/modelSetup";
import { useSdRuntimeStatus } from "./lib/sdEngine";
import { DiffusionEngineModal } from "./components/models/DiffusionEngineModal";
import { modelLinkLimit } from "./lib/messageLinks";
import { LinkHelpModal } from "./components/chat/MessageLinkUI";
import { enableChatNotifications, notifyChatFinished } from "./lib/notifications";
import { DeleteConfirmation } from "./components/DeleteConfirmation";
import { useHardwareAdvisor, assessHardware, hardwareKey } from "./lib/hardwareAdvisor";
import { HardwareWarning, type HardwareChoice } from "./components/models/HardwareAdvice";
import { useChatDrafts } from "./lib/chatDrafts";
import { useFileDrop } from "./lib/fileDrop";
import { useChatHistory } from "./lib/chatHistory";
import { ToolApprovalDialog } from "./components/ToolApprovalDialog";
import { AppTitlebar } from "./components/AppTitlebar";
import { type ToolApproval } from "./lib/agentTools";
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import "./App.css";
import {
  outputBudget,
  setActiveApiProvider,
  setApiThinkingPreferences,
  resolveApiTarget,
  stopLocalChat,
} from "./lib/localInference";
import {
  isRunActive,
  maintainArchive,
} from "./lib/chatLifecycle";
import {
  defaults,
  type Attachment,
  type Chat,
  type ContextMenu,
  type Message,
  type Mode,
  type Project,
  type ProjectEditorDraft,
  type QuestionResume,
  type Settings,
} from "./types/workspace";
import {
  hydrateChats,
  mergeProjectPaths,
  nearestChoice,
  projectFolders,
  resizeTextArea,
} from "./lib/workspaceHelpers";
import {
  LibraryIcon,
  NotesIcon,
  SidebarIcon,
} from "./components/app/AppIcons";
import { TooltipLayer } from "./components/app/TooltipLayer";
const SettingsPage = lazy(() => import("./components/settings/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const AutomationsWorkspace = lazy(() => import("./components/AutomationsWorkspace").then((m) => ({ default: m.AutomationsWorkspace })));
const McpWorkspace = lazy(() => import("./components/McpWorkspace").then((m) => ({ default: m.McpWorkspace })));
const DocumentLibrary = lazy(() => import("./components/DocumentLibrary").then((m) => ({ default: m.DocumentLibrary })));
const PersonalNotesWorkspace = lazy(() => import("./components/PersonalNotes").then((m) => ({ default: m.PersonalNotesWorkspace })));
const ObsidianWorkspace = lazy(() => import("./components/ObsidianWorkspace").then((m) => ({ default: m.ObsidianWorkspace })));
import {
  DEFAULT_API_CONTEXT_WINDOW,
} from "./lib/apiPresets";
import {
  CreateProjectModal,
  HierarchyDialogModal,
  ProjectEditorModal,
  RenameChatModal,
} from "./components/modals/WorkspaceModals";
import { WorkspaceContextMenu } from "./components/modals/WorkspaceContextMenu";
import { RightPanels } from "./components/app/RightPanels";
import { WorkspaceSidebar } from "./components/app/WorkspaceSidebar";
import { ConversationMessages } from "./components/app/ConversationMessages";
import { ChatHeader } from "./components/app/ChatHeader";
import { ChatComposer } from "./components/composer/ChatComposer";
import { runChatSend, type ActiveInferenceRun } from "./lib/chatSendRunner";

export { SettingsPage };

function App() {
  const [profileError, setProfileError] = useState(workspaceError);
  const [profileErrorDismissed, setProfileErrorDismissed] = useState(false);
  const [profileBackingUp, setProfileBackingUp] = useState(false);
  const backupInProgress = useRef<Promise<string> | null>(null);
  useEffect(
    () =>
      subscribeWorkspace(() => {
        setProfileError(workspaceError());
        setProfileErrorDismissed(false);
      }),
    [],
  );
  useEffect(() => {
    refreshSkillAvailability();
    return startCatalogUpdates();
  }, []);
  const { i18n } = useTranslation();
  const mcpNotices = useCatalogNotices("mcp"),
    skillNotices = useCatalogNotices("skill");
  const personalNotes = usePersonalNotes();
  const [noteCapture, setNoteCapture] = useState<(NoteCapture & { x: number; y: number }) | null>(null);
  const modelSetup = useModelSetup();
  useEffect(() => {
    void invoke("set_interface_labels", {
      openLabel: t("Открыть CosmoCode"),
      automationsLabel: t("Автоматизации"),
      quitLabel: t("Выход"),
      tooltip: t("CosmoCode"),
    }).catch(() => {
      /* No native tray in browser previews. */
    });
  }, [i18n.language]);
  const [projects, setProjects] = useLocalStorage<Project[]>("photon-workspace-projects-v1", []);
  const projectReorder = useProjectReorder(projects, setProjects);
  const [
    chats,
    setChats,
    historyReady,
    historyError,
    loadHistoryRange,
    setHistoryViewport,
    isAppExiting,
    shuttingDown,
    flushHistory,
  ] = useChatHistory<Message, Chat>(hydrateChats, async () => {
    await invoke("mcp_stop", { id: null }).catch(() => {});
    setVideoClosing(true);
    await stopAllGenerations();
    await flushDrafts();
    await personalNotes.flush();
    await flushPreferences();
    await backupInProgress.current;
  });

  // One recovery queue per mounted workspace. No new paid request is invented:
  // native code permits receipt GET or documented same-key replay only.
  const recoveryStarted=useRef(false);
  const recoveryChats=useRef(chats);recoveryChats.current=chats;
  const recoveringVideo=useRef(new Set<string>());
  const recoverVideo=useCallback(async(job:CloudVideoJob,automatic:boolean)=>{
    if(recoveringVideo.current.has(job.id))return;
    recoveringVideo.current.add(job.id);
    window.dispatchEvent(new CustomEvent("cloud-video-recovery",{detail:{id:job.id,status:"recovering"}}));
    try{
      // History loads message stubs lazily, including inactive chats and older
      // subagent turns. Hydrate only the originating record and parent link.
      const child=recoveryChats.current.find(c=>c.id===job.chatId);
      const index=child?.messages.findIndex(m=>m.id===job.messageId)??-1;
      if(!child||index<0)throw Error("video_scope");
      const target=child.messages[index].unloaded?(await loadHistoryRange(child,index,index+1))[index]:child.messages[index];
      const existing=target.generatedVideo?.find(r=>r.id==="video-job-"+job.id);
      const parent=recoveryChats.current.find(c=>c.id===child.parentChatId);
      const parentIndex=parent?.messages.findIndex(m=>m.id===child.subagent?.parentMessageId)??-1;
      const parentMessage=parent&&parentIndex>=0?(parent.messages[parentIndex].unloaded?(await loadHistoryRange(parent,parentIndex,parentIndex+1))[parentIndex]:parent.messages[parentIndex]):undefined;
      if(existing&&(!parentMessage||parentMessage.activity?.some(a=>a.subagent?.id===child.id&&a.subagent.generatedVideo?.some(r=>r.id===existing.id))))return;
      const record=existing??await recoverCloudVideoJob(job,automatic);
      setChats(current=>applyRecoveredVideo(current,job,record));
      window.dispatchEvent(new Event("stored-video-changed"));
      window.dispatchEvent(new CustomEvent("cloud-video-recovery",{detail:{id:job.id,status:"completed"}}));
    }catch(error){
      window.dispatchEvent(new CustomEvent("cloud-video-recovery",{detail:{id:job.id,status:"failed",error:String(error)}}));
    }finally{recoveringVideo.current.delete(job.id)}
  },[setChats,loadHistoryRange]);
  useEffect(()=>{
    if(!historyReady)return;
    const listener=(event:Event)=>{const job=(event as CustomEvent<CloudVideoJob>).detail;if(job&&canRecoverVideoJob(job))void recoverVideo(job,false)};
    window.addEventListener(RECOVER_VIDEO_EVENT,listener);
    if(!recoveryStarted.current){
      recoveryStarted.current=true;
      void listCloudVideoJobs().then(async jobs=>{
        for(const job of jobs){
          if((job.hasReceipt||job.status==="completed")&&job.status!=="paused"&&canRecoverVideoJob(job))await recoverVideo(job,true);
        }
      }).catch(()=>{});
    }
    return()=>window.removeEventListener(RECOVER_VIDEO_EVENT,listener);
  },[historyReady,recoverVideo]);
  const [settings, setSettings] = useLocalStorage<Settings>("photon-workspace-settings-v1", defaults);
  useEffect(() => {
    setActiveApiProvider(settings.apiProvider ?? null);
  }, [settings.apiProvider]);
  useEffect(() => {
    void invoke("set_minimize_to_tray", {
      enabled: settings.minimizeToTray !== false,
    }).catch(() => {});
  }, [settings.minimizeToTray]);
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    void listen("cosmocode-open-automations", () => {
      if (!active) return;
      setAutomationsOpen(true);
      setSettingsOpen(false);
      setStorageOpen(false);
      setIntegrationsOpen(false);
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    }).catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);
  const resourceScheduler = useResourceScheduler(settings.reserveRAMGB ?? 7);
  const notificationSettings = useRef(settings);
  notificationSettings.current = settings;
  const notificationChats = useRef(chats);
  notificationChats.current = chats;
  const [projectModes, setProjectModes] = useLocalStorage<Record<string, Mode>>(
    "photon-project-modes-v1",
    {},
  );
  const [hardwareWarningsHidden, setHardwareWarningsHidden] = useLocalStorage<Record<string, boolean>>(
    "cosmocode-hardware-warning-dismissals-v1",
    {},
  );
  const hardwareWarningsEnabled =
    settings.hardwareWarningsEnabled ?? !Object.values(hardwareWarningsHidden).some(Boolean);
  const hardwareWarningsEnabledRef = useRef(hardwareWarningsEnabled);
  hardwareWarningsEnabledRef.current = hardwareWarningsEnabled;
  const [hardwareChoice, setHardwareChoice] = useState<HardwareChoice | null>(null);
  const hardwareChoiceSequence = useRef(0);
  const hardwareAcknowledged = useRef(new Set<string>());
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [pendingChat, setPendingChat] = useState<{
    id: string;
    projectId: string | null;
    folderId?: string | null;
    draftKey?: string;
  } | null>(null);

  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState("");
  const [chatFilter, setChatFilter] = useState<ChatFilter>("all");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [storageOpen, setStorageOpen] = useState(false);
  const [integrationsOpen, setIntegrationsOpen] = useState(false);
  const [automationsOpen, setAutomationsOpen] = useState(false);
  const [storageTab, setStorageTab] = useState<"documents" | "notes" | "obsidian">("documents");
  const [obsidianMounted, setObsidianMounted] = useState(false);
  const obsidianVisible = !settingsOpen && storageOpen && !integrationsOpen && storageTab === "obsidian";
  useEffect(() => { if (obsidianVisible) setObsidianMounted(true); }, [obsidianVisible]);
  const [openSearchSettings, setOpenSearchSettings] = useState(false);
  const [settingsCategory, setSettingsCategory] = useState<SettingsCategory>("appearance");
  const [settingsVoiceRequested, setSettingsVoiceRequested] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      const display = readPreference<{ pageSize: string }>("cosmocode.model-catalog-display.v1", {
        pageSize: "12",
      });
      warmModelCatalog(Number(display.pageSize) || 12);
      void resumeInterruptedLibraryDownloads();
    }, 2000);
    return () => clearTimeout(timer);
  }, []);
  const currentChatLocalModel = chats.find((chat) => chat.id === selectedChatId)?.localModel;
  const advisorModel =
    currentChatLocalModel && !currentChatLocalModel.startsWith("api:")
      ? currentChatLocalModel
      : settings.localModel && !settings.localModel.startsWith("api:")
        ? settings.localModel
        : "qwen3.5:4b";
  const advisor = useHardwareAdvisor(
    advisorModel,
    settingsOpen && settingsCategory === "model",
  );
  useEffect(() => {
    if (modelSetup.connected || modelSetup.models.some(m => m.name.startsWith("gguf:"))) void advisor.refresh();
  }, [modelSetup.connected, modelSetup.models, advisor.refresh]);
  const sdEngine = useSdRuntimeStatus();
  const [sdModalDismissed, setSdModalDismissed] = useState(false);
  const hasLocalImageModel = modelSetup.models.some((m) =>
    m.capabilities?.includes("image-generation"),
  );
  const showDiffusionModal =
    hasLocalImageModel && !sdEngine.loading && !sdEngine.status.installed && !sdModalDismissed;
  useEffect(() => {
    const onFocus = () => {
      void modelSetup.refresh(false);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [modelSetup.refresh]);
  const shownSearchNotices = useRef(new Set<string>());
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [planningEnabled, setPlanningEnabled] = useState(false);
  const [visualEnabled, setVisualEnabled] = useState(false);
  const [documentEnabled, setDocumentEnabled] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (addMenuOpen) addMenuRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
  }, [addMenuOpen]);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelMenuTab, setModelMenuTab] = useState<"local" | "api">("local");
  const [apiModelSearch, setApiModelSearch] = useState("");
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [insightWindow, setInsightWindow] = useState<"github" | "tokens" | null>(null);
  const [projectPanelOpen, setProjectPanelOpen] = useState(false);
  const [imageEditorTarget,setImageEditorTarget]=useState<GeneratedImageRecord|null>(null);
  function leaveImageEditor(){if(imageEditorTarget&&!window.confirm(t("Закрыть редактор без сохранения правок?")))return false;setImageEditorTarget(null);return true;}
  useEffect(()=>{let active=true;const open=(event:Event)=>{const image=(event as CustomEvent<GeneratedImageRecord>).detail;if(!image?.path)return;void(async()=>{try{const stored=image.path.startsWith('data:')?await invoke<GeneratedImageRecord>('store_chat_image',{chatId:selectedChatId??'uploads',dataUrl:image.path,name:image.prompt}):image;if(!active)return;setImageEditorTarget(stored);setDocumentPreview(null);setPlanPreview(null);setProjectPanelOpen(true);}catch{if(active)setNotice(t('Не удалось открыть изображение.'));}})();};window.addEventListener(IMAGE_EDITOR_EVENT,open);return()=>{active=false;window.removeEventListener(IMAGE_EDITOR_EVENT,open);};},[selectedChatId]);
  const [projectPanelRetained, setProjectPanelRetained] = useState(false);
  useEffect(() => {
    if (projectPanelOpen) {
      setProjectPanelRetained(true);
      return;
    }
    const timer = window.setTimeout(() => setProjectPanelRetained(false), 300);
    return () => window.clearTimeout(timer);
  }, [projectPanelOpen]);
  const [diffTarget, setDiffTarget] = useState<{ requestId: string; path?: string } | null>(null);
  const [documentPreview, setDocumentPreview] = useState<string | null>(null);
  const [planPreview, setPlanPreview] = useState<{ plan: PlanArtifact; text: string } | null>(null);
  useEffect(() => {
    setPlanPreview(null);
  }, [selectedChatId]);
  useEffect(() => {
    if (documentPreview) setPlanPreview(null);
  }, [documentPreview]);
  const [projectTab, setProjectTab] = useState<"files" | "context" | "diff" | "subagents" | "created">("files");
  const [activeSubagentId, setActiveSubagentId] = useState<string | null>(null);
  const [changesRevision, setChangesRevision] = useState(0);
  useEffect(() => {
    setDocumentPreview(null);
    setImageEditorTarget(null);
    setDiffTarget(null);
    setActiveSubagentId(null);
    setProjectTab((current) => (current === "diff" ? "files" : current));
  }, [selectedChatId]);
  function openSubagentInDrawer(subagentId: string) {
    if(!leaveImageEditor())return;
    setDocumentPreview(null);
    setPlanPreview(null);
    setActiveSubagentId(subagentId);
    setProjectTab("subagents");
    setProjectPanelOpen(true);
  }
  function openChanges(requestId: string, path?: string) {
    if(!leaveImageEditor())return;
    setDocumentPreview(null);
    setDiffTarget({ requestId, path });
    setProjectTab("diff");
    setProjectPanelOpen(true);
  }
  const [messageEdit, setMessageEdit] = useState<MessageRevision | null>(null);
  useEffect(() => {
    setMessageEdit(null);
  }, [selectedChatId]);
  useEffect(() => {
    const prevent = (event: Event) => event.preventDefault();
    document.addEventListener("contextmenu", prevent, true);
    return () => document.removeEventListener("contextmenu", prevent, true);
  }, []);
  const [copiedMessage, setCopiedMessage] = useState<number | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenu | null>(null);
  const [editingChatId, setEditingChatId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [agentAccessChatId,setAgentAccessChatId]=useState<string|null>(null);
  const [obsidianAccessBusy,setObsidianAccessBusy]=useState(false);
  const [renameChat, setRenameChat] = useState<Chat | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [projectEditor, setProjectEditor] = useState<ProjectEditorDraft | null>(null);
  const [projectModal, setProjectModal] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [projectEmoji, setProjectEmoji] = useState("✨");
  const [projectFoldersDraft, setProjectFoldersDraft] = useState<string[]>([]);
  const [hierarchyDialog, setHierarchyDialog] = useState<{
    kind: "project" | "folder" | "createFolder";
    projectId: string;
    id?: string;
    parentId?: string | null;
    name: string;
  } | null>(null);
  const composerKey =
    selectedChatId && chats.some((chat) => chat.id === selectedChatId)
      ? "chat:" + selectedChatId
      : (pendingChat?.draftKey ??
        "new:" +
          (pendingChat?.id === selectedChatId
            ? (pendingChat.projectId ?? "general") + (pendingChat.folderId ? ":" + pendingChat.folderId : "")
            : "general"));
  const [speechBusy, setSpeechBusy] = useState(false);
  const {
    draft,
    setDraft,
    setDraftForKey,
    pendingLinks,
    setPendingLinks,
    files,
    setFiles,
    ready: draftsReady,
    error: draftError,
    flush: flushDrafts,
    retry: retryDrafts,
  } = useChatDrafts(composerKey);
  const voice = useVoiceInput(
    (text) => setDraft((current) => current + (current && !/\s$/.test(current) ? " " : "") + text),
    setSpeechBusy,
    shuttingDown || settingsOpen || storageOpen || !draftsReady,
    composerKey,
    () => {
      setSettingsVoiceRequested(true);
      setSettingsCategory("tuning");
      setSettingsOpen(true);
    },
  );
  const voiceActive = voice.phase === "recording" || voice.phase === "transcribing";
  const fileLimit = modelAttachmentLimit(settings.localModel ?? "qwen3.5:4b");
  const linkLimit = modelLinkLimit(
    settings.localModel ?? "qwen3.5:4b",
    advisor.model?.name === (settings.localModel ?? "qwen3.5:4b")
      ? advisor.model?.details?.parameter_size
      : undefined,
  );
  const [linkHelpOpen, setLinkHelpOpen] = useState(false);
  useEffect(() => {
    if (!pendingLinks.length) setLinkHelpOpen(false);
  }, [pendingLinks.length]);

  const [notice, setNotice] = useState("");
  useProjectFolders(projects, setProjects, setNotice);

  function noteMenu(event: ReactMouseEvent, capture: NoteCapture) {
    event.preventDefault();
    event.stopPropagation();
    setNoteCapture({
      ...capture,
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - 245)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - 70)),
    });
  }
  async function saveToNotes(capture: NoteCapture) {
    setNoteCapture(null);
    try {
      await personalNotes.create(capture);
      setNotice(t("Сохранено в личные заметки"));
    } catch (reason) {
      setNotice(t("Не удалось сохранить заметку") + ": " + String(reason));
    }
  }
  useEffect(() => {
    if (!noteCapture) return;
    const close = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setNoteCapture(null);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [noteCapture]);
  const [toolApproval, setToolApproval] = useState<ToolApproval | null>(null);
  const [budgetPrompt, setBudgetPrompt] = useState<{
    requestId: string;
    spentUSD: number;
    limitUSD: number;
    costIncomplete?: boolean;
    model: string;
    chatTitle: string;
  } | null>(null);
  const budgetQueue = useRef<
    {
      requestId: string;
      info: { requestId: string; spentUSD: number; limitUSD: number; costIncomplete?: boolean; model: string; chatTitle: string };
      resolve: (allowed: boolean) => void;
    }[]
  >([]);
  function resolveBudgetApproval(allowed: boolean, requestId?: string) {
    const entries = budgetQueue.current;
    const selected = requestId
      ? entries.filter((item) => item.requestId === requestId || item.requestId.startsWith(`${requestId}:`))
      : entries.slice(0, 1);
    budgetQueue.current = entries.filter((item) => !selected.includes(item));
    selected.forEach((item) => item.resolve(allowed));
    setBudgetPrompt(budgetQueue.current[0]?.info ?? null);
  }
  function requestBudgetApproval(info: {
    requestId?: string;
    spentUSD: number;
    limitUSD: number;
    costIncomplete?: boolean;
    model: string;
    chatTitle: string;
  }) {
    const requestId = info.requestId ?? "";
    if (
      requestId &&
      ![...activeInference.current.values()].some(
        (run) => (run.requestId === requestId || requestId.startsWith(`${run.requestId}:`)) && !run.cancel,
      )
    ) {
      return Promise.resolve(false);
    }
    return new Promise<boolean>((resolve) => {
      const entryInfo = { ...info, requestId };
      budgetQueue.current.push({ requestId, info: entryInfo, resolve });
      setBudgetPrompt(budgetQueue.current[0]?.info ?? null);
    });
  }
  useEffect(() => {
    if (historyError) setNotice(historyError);
  }, [historyError]);
  useEffect(() => {
    if (draftError) setNotice(draftError);
  }, [draftError]);
  useEffect(() => {
    if (resourceScheduler.error) setNotice(resourceScheduler.error);
  }, [resourceScheduler.error]);
  const approvalQueue = useRef<
    { requestId: string; request: ToolApproval; resolve: (allowed: boolean) => void }[]
  >([]);
  function resolveToolApproval(allowed: boolean, requestId?: string) {
    const entries = approvalQueue.current;
    const selected = requestId
      ? entries.filter((item) => item.requestId === requestId || item.requestId.startsWith(`${requestId}:`))
      : entries.slice(0, 1);
    approvalQueue.current = entries.filter((item) => !selected.includes(item));
    selected.forEach((item) => item.resolve(allowed));
    setToolApproval(approvalQueue.current[0]?.request ?? null);
  }
  function requestToolApproval(request: ToolApproval, requestId: string, chatTitle: string) {
    if (
      ![...activeInference.current.values()].some(
        (run) => (run.requestId === requestId || requestId.startsWith(`${run.requestId}:`)) && !run.cancel,
      )
    )
      return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      approvalQueue.current.push({ requestId, request: { ...request, chatTitle, requestId }, resolve });
      setToolApproval(approvalQueue.current[0]?.request ?? null);
    });
  }
  const usageListener = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    usageListener.current = listen<TokenUsage>("cosmocode-token-usage", ({ payload }) => {
      if (disposed || !payload.id || !payload.requestId) return;
      if (payload.speedSaveError) setNotice(t("Не удалось сохранить замер скорости."));
      setChats((current) =>
        current.map((chat) => {
          if (!chat.messages.some((message) => message.id === payload.requestId || (Boolean(message.id) && payload.requestId.startsWith(`${message.id}:`)))) return chat;
          const previous = chat.tokenUsage?.find((record) => record.id === payload.id);
          const taskId =
            previous?.taskId ??
            (chat.taskMemory?.intent?.turn?.mode === "work"
              ? chat.taskMemory.intent.task?.sourceId
              : undefined) ??
            payload.requestId;
          return { ...chat, tokenUsage: mergeTokenUsage(chat.tokenUsage ?? [], { ...payload, taskId }) };
        }),
      );
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((reason) => {
        if ("__TAURI_INTERNALS__" in window) setNotice(String(reason));
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [setChats]);
  const questionSessions = useRef(new Map<string, UserQuestionSession>());
  const [questionBusy, setQuestionBusy] = useState(false);
  const activeInference = useRef(
    new Map<string, ActiveInferenceRun>(),
  );
  const sending = useRef(new Set<string>());
  const selectedChatRef = useRef(selectedChatId);
  selectedChatRef.current = selectedChatId;
  const { visibleChatRef, windowActive, isChatVisible } = useChatVisibility(settingsOpen || storageOpen || automationsOpen ? null : selectedChatId);
  useEffect(() => {
    const id = visibleChatRef.current;
    if (!id || !chats.some(chat => chat.id === id && chat.hasUnreadCompletion)) return;
    setChats(current => acknowledgeVisibleChat(current, id));
  }, [windowActive, selectedChatId, settingsOpen, storageOpen, automationsOpen, chats, setChats]);
  const filePicker = useRef<HTMLInputElement>(null);
  const messageInput = useRef<HTMLTextAreaElement>(null);
  const draftUndo = useTextUndo(composerKey, draft, setDraft, messageInput);
  const skillCommands = useSkillCommands(
    draft,
    setDraft,
    messageInput,
    composerKey,
    voiceActive || !draftsReady,
  );
  const modePickerRef = useRef<HTMLDivElement>(null);
  const modelPickerRef = useRef<HTMLDivElement>(null);
  const contextPickerRef = useRef<HTMLDivElement>(null);
  const scrollPanelRef = useRef<HTMLElement>(null);
  const followOutput = useRef(true);
  const selectedChat = chats.find((chat) => chat.id === selectedChatId) ?? null;
  const pendingQuestion = selectedChat?.userQuestions?.find((q) => q.status === "pending");
  function updateQuestionDraft(id: string, draft: NonNullable<UserQuestion["draft"]>) {
    setChats((current) =>
      current.map((chat) =>
        chat.id === selectedChatId
          ? { ...chat, userQuestions: chat.userQuestions?.map((q) => (q.id === id ? { ...q, draft } : q)) }
          : chat,
      ),
    );
  }
  async function replyToQuestion(question: UserQuestion, answer: string) {
    const session = questionSessions.current.get(question.requestId);
    if (session) {
      session.answer(question.id, answer);
      return;
    }
    if (!selectedChat || questionBusy) return;
    setQuestionBusy(true);
    try {
      const position = selectedChat.messages.findIndex((message) => message.id === question.requestId);
      let userIndex = position - 1;
      while (userIndex >= 0 && selectedChat.messages[userIndex].role !== "user") userIndex--;
      if (position < 0 || userIndex < 0) throw Error(t("Не удалось восстановить задачу."));
      const loaded = await loadHistoryRange(
        selectedChat,
        Math.min(selectedChat.historyStart ?? 0, userIndex),
        position + 1,
      );
      if (selectedChatRef.current !== selectedChat.id) return;
      const message = loaded[position];
      if (!message || userIndex < 0) throw Error(t("Не удалось восстановить задачу."));
      const questions = (selectedChat.userQuestions ?? [])
        .filter((q) => q.requestId === question.requestId)
        .map((q) =>
          q.id === question.id ? { ...q, status: "answered" as const, answer, answeredAt: Date.now() } : q,
        );
      void send(undefined, true, undefined, {
        original: loaded[userIndex],
        message,
        previous: loaded.slice(0, userIndex),
        questions,
      }).catch((reason) => setNotice(String(reason)));
    } catch (reason) {
      setNotice(String(reason));
    } finally {
      setQuestionBusy(false);
    }
  }
  async function resumeInterruptedTask(
    message: Message,
    overrides?: Partial<Parameters<typeof runChatSend>[0]>,
  ) {
    if (!selectedChat || questionBusy || isCurrentChatRunning) return;
    setQuestionBusy(true);
    try {
      const position = selectedChat.messages.findIndex((item) => item.id === message.id);
      let userIndex = position - 1;
      while (userIndex >= 0 && selectedChat.messages[userIndex].role !== "user") userIndex--;
      if (
        position !== selectedChat.messages.length - 1 ||
        userIndex < 0 ||
        message.run?.status !== "interrupted"
      )
        throw Error(t("Не удалось восстановить задачу."));
      const loaded = await loadHistoryRange(
        selectedChat,
        Math.min(selectedChat.historyStart ?? 0, userIndex),
        position + 1,
      );
      if (selectedChatRef.current !== selectedChat.id) return;
      const questions = (selectedChat.userQuestions ?? []).filter(
        (question) => question.requestId === message.id,
      );
      if (questions.some((question) => question.status === "pending")) {
        setNotice(t("Сначала ответьте на уточнение."));
        return;
      }
      void send(
        undefined,
        true,
        undefined,
        {
          original: loaded[userIndex],
          message: loaded[position],
          previous: loaded.slice(0, userIndex),
          questions,
        },
        overrides,
      ).catch((reason) => setNotice(String(reason)));
    } catch (reason) {
      setNotice(String(reason));
    } finally {
      setQuestionBusy(false);
    }
  }
  function applyRecoveryAction(
    message: Message,
    action: { kind: "context"; context: number } | { kind: "model"; modelId: string; label: string },
  ) {
    if (!selectedChat || isCurrentChatRunning || questionBusy) return;
    if (action.kind === "context") {
      const nextContext = action.context;
      const nextChat: Chat = { ...selectedChat, contextLimit: nextContext };
      setChats((current) =>
        current.map((chat) => (chat.id === selectedChat.id ? { ...chat, contextLimit: nextContext } : chat)),
      );
      void resumeInterruptedTask(message, {
        selectedChat: nextChat,
        contextLimit: nextContext,
      });
      return;
    }
    const isApi = action.modelId.startsWith("api:");
    const display = modelDisplayName(action.modelId);
    let nextContext: number | undefined;
    if (!isApi) {
      const targetMarks = contextChoices(action.modelId, !selectedProject);
      const configured = settings.modelContexts?.[action.modelId] ?? settings.defaultContext ?? 32000;
      const used = Math.max(0, selectedChat.contextUsed ?? 0);
      const preferred = nearestChoice(configured, targetMarks);
      nextContext =
        preferred >= used
          ? preferred
          : (targetMarks.find((mark) => mark >= used) ?? targetMarks[targetMarks.length - 1]);
    }
    const nextChat: Chat = {
      ...selectedChat,
      model: display,
      localModel: action.modelId,
      ...(nextContext !== undefined ? { contextLimit: nextContext } : {}),
    };
    setChats((current) =>
      current.map((chat) => (chat.id === selectedChat.id ? nextChat : chat)),
    );
    void resumeInterruptedTask(message, {
      selectedChat: nextChat,
      ...(nextContext !== undefined ? { contextLimit: nextContext } : {}),
    });
  }
  function stopQuestion(question: UserQuestion) {
    if (questionSessions.current.has(question.requestId)) void stopGeneration();
    else
      setChats((current) =>
        current.map((chat) =>
          chat.id === selectedChatId
            ? {
                ...chat,
                userQuestions: chat.userQuestions?.map((q) =>
                  q.requestId === question.requestId && q.status === "pending"
                    ? { ...q, status: "cancelled" }
                    : q,
                ),
              }
            : chat,
        ),
      );
  }
  const [visibleMessages, setVisibleMessages] = useState(30);
  const [revisionSelection, setRevisionSelection] = useState<Record<string, string>>({});
  useEffect(() => {
    setRevisionSelection({});
  }, [selectedChatId]);
  const revisionLayout = useMemo(
    () => revisionView(selectedChat?.messages ?? [], revisionSelection),
    [selectedChat?.messages, revisionSelection],
  );
  const railTurns = useMemo(
    () => (selectedChat ? extractRailTurns(selectedChat.messages, revisionLayout.visible) : []),
    [selectedChat, revisionLayout.visible],
  );
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [highlightedMessageKey, setHighlightedMessageKey] = useState<string | null>(null);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState("");
  const [chatSearchIndex, setChatSearchIndex] = useState(0);
  const pendingRailJump = useRef<{ chatId: string; messageIndex: number; turnId: string } | null>(null);
  const prependScrollAnchor = useRef<{ chatId: string; scrollHeight: number; scrollTop: number } | null>(
    null,
  );
  const programmaticScrollUntil = useRef(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  useEffect(() => {
    setVisibleMessages(30);
  }, [selectedChatId]);
  useEffect(() => {
    setHistoryViewport(
      selectedChatId,
      Math.max(0, (selectedChat?.messages.length ?? 0) - visibleMessages),
      selectedChat?.messages.length ?? 0,
      activeSubagentId,
    );
  }, [selectedChatId, visibleMessages, selectedChat?.messages.length, activeSubagentId, setHistoryViewport]);
  useEffect(() => {
    if (!selectedChat) {
      setHistoryLoading(false);
      return;
    }
    let alive = true;
    const start = Math.max(0, selectedChat.messages.length - visibleMessages);
    if (!selectedChat.messages.slice(start).some((message) => message.unloaded)) {
      setHistoryLoading(false);
      return;
    }
    setHistoryLoading(true);
    void loadHistoryRange(selectedChat, start, selectedChat.messages.length)
      .catch((reason) => {
        if (alive) setNotice(String(reason));
      })
      .finally(() => {
        if (alive) setHistoryLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedChatId, visibleMessages, selectedChat?.messages.length, loadHistoryRange]);
  const selectedProjectId = selectedChat
    ? selectedChat.projectId
    : pendingChat?.id === selectedChatId
      ? pendingChat.projectId
      : null;
  const selectedProject = projects.find((project) => project.id === selectedProjectId) ?? null;
  const query = search.trim().toLocaleLowerCase();
  const activeChats = useMemo(() => chats.filter((chat) => !chat.archived && !chat.forkRootId && !chat.parentChatId), [chats]);
  const forkFamily = useMemo(() => getForkFamily(chats, selectedChat), [chats, selectedChat]);
  const [forkBusy, setForkBusy] = useState(false);
  async function forkCurrentChat() {
    if (!selectedChat || !forkFamily || forkBusy || !selectedChat.messages.length) return;
    if (forkFamily.forks.length >= MAX_FORKS_PER_CHAT) {
      setNotice(t("Для одного чата можно создать не более {{count}} веток.", { count: MAX_FORKS_PER_CHAT }));
      return;
    }
    setForkBusy(true);
    try {
      const fullMessages = selectedChat.messages.some((m) => m.unloaded)
        ? await loadHistoryRange(selectedChat, 0, selectedChat.messages.length)
        : selectedChat.messages;
      const loadedChat: Chat = { ...selectedChat, messages: fullMessages };
      const parentLabel = selectedChat.id === forkFamily.root.id ? t("Основной") : selectedChat.title;
      const forkNum = forkFamily.forks.length + 1;
      const forkTitle =
        selectedChat.id === forkFamily.root.id
          ? t("Ветка {{count}} · Основной", { count: forkNum })
          : t("Ветка {{count}} · от {{parent}}", { count: forkNum, parent: parentLabel });
      const forked: Chat = {
        ...createForkedChat(loadedChat, fullMessages.length - 1, revisionLayout.visible, {
          title: forkTitle,
          forkRootId: forkFamily.root.id,
        }),
        model: selectedChat.model ?? settings.model,
        localModel: selectedChat.localModel ?? settings.localModel,
      };
      setChats((current) => [
        forked,
        ...current.map((c) =>
          c.id === selectedChat.id && !c.localModel
            ? { ...c, model: settings.model, localModel: settings.localModel }
            : c,
        ),
      ]);
      setSelectedChatId(forked.id);
    } catch (reason) {
      setNotice(String(reason));
    } finally {
      setForkBusy(false);
    }
  }
  async function deleteFork(forkId: string) {
    const run = activeInference.current.get(forkId);
    if (run) {
      await stopGeneration(forkId);
      await run.done;
    }
    const fork=chats.find(chat=>chat.id===forkId);
    if(fork){try{await removeChatTestEnvironment(fork);}catch(error){setNotice(String(error));return;}}
    const fallbackRoot = forkFamily?.root.id ?? null;
    setChats((current) => current.filter((chat) => chat.id !== forkId));
    if (selectedChatRef.current === forkId) setSelectedChatId(fallbackRoot);
  }
  const effectiveChatFilter =
    chatFilter.startsWith("project:") && !projects.some((project) => "project:" + project.id === chatFilter)
      ? "all"
      : chatFilter;
  const filteredSidebar = !!query || effectiveChatFilter !== "all";
  const searchChats = useMemo(
    () =>
      activeChats
        .filter(
          (chat) =>
            matchesChatFilter(chat, effectiveChatFilter) &&
            (!query || chat.title.toLocaleLowerCase().includes(query)),
        )
        .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned)),
    [activeChats, query, effectiveChatFilter],
  );
  const activeProjectId = selectedProjectId;
  const accessMode: Mode = activeProjectId ? (projectModes[activeProjectId] ?? "confirm") : settings.mode;
  const activeModelId = chatModel(selectedChat, settings.localModel);
  useEffect(() => {
    if (!historyReady) return;
    setChats((current) => {
      let changed = false;
      const next = current.map((chat) => {
        if (chat.localModel || !chat.messages.some((message) => message.role === "assistant" && message.model)) return chat;
        changed = true;
        const localModel = chatModel(chat);
        return { ...chat, localModel, model: modelDisplayName(localModel) };
      });
      return changed ? next : current;
    });
  }, [historyReady, chats, setChats]);
  const isActiveApiModel = activeModelId.startsWith("api:");
  const [thinkingRegistryVersion, setThinkingRegistryVersion] = useState(0);
  const { dynamicApiContext } = useApiModelContext(activeModelId, settings.apiProvider, (preset, res) => {
    if (!Object.keys(res.modelContexts ?? {}).length && !res.thinkingModels?.length) return;
        setSettings((current) => {
          const cfg = current.apiProvider;
          if (!cfg) return current;
          const prevEntry = cfg.providers?.[preset];
          const mergedContexts = { ...(prevEntry?.modelContexts ?? {}), ...(res.modelContexts ?? {}) };
          const nextThinking = res.thinkingModels?.length ? res.thinkingModels : prevEntry?.thinkingModels;
          return {
            ...current,
            apiProvider: {
              ...cfg,
              modelContexts: { ...(cfg.modelContexts ?? {}), ...(res.modelContexts ?? {}) },
              thinkingModels: nextThinking ?? cfg.thinkingModels,
              providers: {
                ...(cfg.providers ?? {}),
                ...(prevEntry
                  ? {
                      [preset]: {
                        ...prevEntry,
                        modelContexts: mergedContexts,
                        thinkingModels: nextThinking,
                      },
                    }
                  : {}),
              },
            },
          };
        });
  });
  const [thinkingPrefs, setThinkingPrefs] = useWorkspaceValue<Record<string, { enabled: boolean; level?: string }>>(
    "cosmocode.thinking-controls.v1", {},
  );
  useEffect(() => { setApiThinkingPreferences(thinkingPrefs); }, [thinkingPrefs]);
  const [activeThinking, setActiveThinking] = useState<{model:string;mode:string;values:(string|boolean)[];default?:string|boolean}|null>(null);
  useEffect(() => {
    let alive=true;let stop:(()=>void)|undefined;
    const stops: (() => void)[] = [];
    for (const eventName of ["cosmocode-thinking-registry-updated", "cosmocode-local-thinking-updated"]) {
      void listen(eventName, () => setThinkingRegistryVersion((v) => v + 1)).then((fn) => { if (alive) stops.push(fn); else fn(); }).catch(() => {});
    }
    stop = () => { for (const fn of stops) fn(); };
    return ()=>{alive=false;stop?.()};
  }, []);
  useEffect(() => {
    let alive=true;
    setActiveThinking((current) => (current?.model === activeModelId ? current : null));
    const target=isActiveApiModel?resolveApiTarget(activeModelId):null;
    const command=isActiveApiModel?"api_model_thinking_support":"model_thinking_support";
    if((isActiveApiModel&&!target)||(!isActiveApiModel&&!modelSetup.connected&&!activeModelId.startsWith("gguf:")))return;
    const args=target?{baseUrl:target.baseUrl,providerId:target.providerId,model:target.modelId}:{model:activeModelId};
    void invoke<{mode:string;values:(string|boolean)[];default?:string|boolean}>(command,args)
      .then(controls=>{if(alive)setActiveThinking({model:activeModelId,...controls});})
      .catch(()=>{});
    return ()=>{alive=false};
  },[activeModelId,isActiveApiModel,modelSetup.connected,settings.apiProvider,thinkingRegistryVersion]);
  const activeThinkingBadge = useMemo(() => {
    const label=thinkingBadge(activeThinking?.model===activeModelId?activeThinking:null,thinkingPrefs[activeModelId]);
    return label?t(label):null;
  }, [thinkingPrefs, activeModelId, activeThinking]);
  const activeLocalModel = isActiveApiModel
    ? (settings.localModel && !settings.localModel.startsWith("api:") ? settings.localModel : "qwen3.5:4b")
    : activeModelId || (settings.localModel ?? "qwen3.5:4b");
  const trainedContextLimit = assessHardware(advisor.hardware, advisor.model, 32000).modelContextLimit;
  const {marks: contextMarks, limit: localContextLimit} = resolveLocalModelContext(
    activeLocalModel, trainedContextLimit,
    selectedChat?.contextLimit ?? settings.modelContexts?.[activeLocalModel] ?? settings.defaultContext ?? 32000,
    !selectedProject,
    selectedChat?.messages.some(message => isRunActive(message.run)) ? selectedChat.contextLimit : undefined,
  );
  const contextLimit = isActiveApiModel ? (dynamicApiContext ?? DEFAULT_API_CONTEXT_WINDOW) : localContextLimit;
  const contextUsed = Math.max(0, selectedChat?.contextUsed ?? 0);
  const speedCache = useModelSpeeds(modelMenuOpen);

  const maximumAssessment = assessHardware(advisor.hardware, advisor.model, contextLimit);
  const scheduledContext = resourceScheduler.tasks.find(
    (task) =>
      task.model === (settings.localModel ?? "qwen3.5:4b") &&
      selectedChat?.messages.some((message) => message.id === task.requestId),
  )?.context;
  const estimatedContext = automaticContextWindow(
    contextUsed + Math.ceil(draft.length / 2),
    outputBudget(contextLimit, activeLocalModel),
    contextLimit,
    maximumAssessment.modelContextLimit,
  );
  const memoryContext = scheduledContext ?? estimatedContext;
  const hardwareAssessment = assessHardware(advisor.hardware, advisor.model, memoryContext);

  const latestUserId = selectedChat?.messages
    .slice()
    .reverse()
    .find((message) => message.role === "user")?.id;
  const latestReplyId = selectedChat?.messages
    .slice()
    .reverse()
    .find((message) => message.role === "assistant")?.id;
  const isCurrentChatRunning =
    !!pendingQuestion || (selectedChat?.messages.some((message) => isRunActive(message.run)) ?? false);
  const composerMode = composerAction({
    running: isCurrentChatRunning,
    allowFollowUp:!!(selectedChatId&&activeInference.current.get(selectedChatId)?.enqueueFollowUp),
    text: draft,
    files: files.length,
    links: pendingLinks.length,
    last: selectedChat?.messages[selectedChat.messages.length - 1],
  });
  const composerLabel = t(
    composerMode === "stop"
      ? "Остановить ответ"
      : composerMode === "resume"
        ? "Продолжить задачу"
        : "Отправить",
  );
  const blockedContextLimits = contextMarks.filter(
    (value) => value < contextUsed || (isCurrentChatRunning && value < contextLimit),
  );
  const contextProgress = Math.min(100, (contextUsed / Math.max(1, contextLimit)) * 100);

  const standalone = searchChats.filter((chat) => chat.projectId === null);

  useEffect(() => {
    const clean = () => setChats((current) => maintainArchive(current));
    const timer = window.setInterval(clean, 60000);
    window.addEventListener("focus", clean);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", clean);
    };
  }, [setChats]);
  useEffect(() => {
    return () => {
      for (const run of activeInference.current.values()) {
        run.cancel = true;
        void stopLocalChat(run.requestId);
      }
      approvalQueue.current.splice(0).forEach((item) => item.resolve(false));
      budgetQueue.current.splice(0).forEach((item) => item.resolve(false));
    };
  }, []);
  useEffect(() => {
    const name = modelDisplayName(settings.localModel ?? "qwen3.5:4b");
    if (settings.model !== name) setSettings((current) => ({ ...current, model: name }));
  }, [settings.localModel, settings.model, setSettings]);
  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
  }, [settings.theme]);
  useEffect(() => {
    const root = document.documentElement;
    for (const [variable, value] of [
      ["--accent-primary", settings.accentColor],
      ["--accent-secondary", settings.secondaryAccentColor],
      ["--accent-skill", settings.skillAccentColor],
    ] as const) {
      if (value && /^#[0-9a-f]{6}$/i.test(value)) root.style.setProperty(variable, value);
      else root.style.removeProperty(variable);
    }
  }, [settings.accentColor, settings.secondaryAccentColor, settings.skillAccentColor]);
  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(""), notice === t("Не удалось прочитать память Obsidian. Ответ будет без заметок Vault.") ? 8000 : 2400);
    return () => window.clearTimeout(id);
  }, [notice]);
  useEffect(() => {
    const closeMenus = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!addMenuRef.current?.contains(target)) setAddMenuOpen(false);
      if (!modePickerRef.current?.contains(target)) setModeMenuOpen(false);
      if (!modelPickerRef.current?.contains(target)) setModelMenuOpen(false);
      if (!contextPickerRef.current?.contains(target)) setContextMenuOpen(false);
    };
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setAddMenuOpen(false);
        setModeMenuOpen(false);
        setModelMenuOpen(false);
        setContextMenuOpen(false);
        setContextMenu(null);
      }
    };
    document.addEventListener("pointerdown", closeMenus);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeMenus);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, []);
  useLayoutEffect(() => {
    if (settingsOpen || storageOpen) return;
    resizeTextArea(messageInput.current, 220);
  }, [draft, settingsOpen, storageOpen, selectedChatId]);
  useLayoutEffect(() => {
    if (settingsOpen || storageOpen) return;
    const panel = scrollPanelRef.current,
      content = panel?.querySelector<HTMLElement>(".conversation");
    if (!panel || !content) return;
    followOutput.current = true;
    panel.scrollTop = panel.scrollHeight;
    return followChatBottom(panel, content, followOutput);
  }, [selectedChatId, settingsOpen, storageOpen]);
  useLayoutEffect(() => {
    const panel = scrollPanelRef.current;
    if (panel && !settingsOpen && !storageOpen && followOutput.current) panel.scrollTop = panel.scrollHeight;
  }, [selectedChat?.messages, settingsOpen, storageOpen]);
  useEffect(() => {
    setActiveTurnId(railTurns[railTurns.length - 1]?.id ?? null);
    setHighlightedMessageKey(null);
    setChatSearchOpen(false);
    setChatSearchQuery("");
    setChatSearchIndex(0);
    pendingRailJump.current = null;
    prependScrollAnchor.current = null;
  }, [selectedChatId]);
  const chatSearchMatches = useMemo(() => {
    const needle = chatSearchQuery.trim().toLocaleLowerCase();
    if (!needle || !selectedChat) return [] as number[];
    const hits: number[] = [];
    selectedChat.messages.forEach((message, index) => {
      if (!revisionLayout.visible.has(index)) return;
      const body = (message.text || message.preview || "").toLocaleLowerCase();
      if (body.includes(needle)) hits.push(index);
    });
    return hits;
  }, [chatSearchQuery, selectedChat, revisionLayout.visible]);
  useEffect(() => {
    setChatSearchIndex(0);
  }, [chatSearchQuery, selectedChatId]);
  function jumpToMessageIndex(messageIndex: number, turnId?: string) {
    if (!selectedChat) return;
    followOutput.current = false;
    const id = turnId ?? selectedChat.messages[messageIndex]?.id ?? `legacy:${messageIndex}`;
    pendingRailJump.current = { chatId: selectedChat.id, messageIndex, turnId: id };
    const neededVisible = selectedChat.messages.length - messageIndex + 4;
    if (neededVisible > visibleMessages) setVisibleMessages((current) => Math.max(current, neededVisible));
    const rangeStart = Math.max(0, messageIndex - 2);
    const rangeEnd = Math.min(selectedChat.messages.length, messageIndex + 6);
    if (selectedChat.messages.slice(rangeStart, rangeEnd).some((message) => message.unloaded)) {
      void loadHistoryRange(selectedChat, rangeStart, selectedChat.messages.length).catch((reason) =>
        setNotice(String(reason)),
      );
    }
    if (turnId) setActiveTurnId(turnId);
    requestAnimationFrame(() => {
      const jump = pendingRailJump.current;
      const panel = scrollPanelRef.current;
      if (!jump || !panel || selectedChatRef.current !== jump.chatId) return;
      const target = panel.querySelector<HTMLElement>(`.message[data-message-index="${jump.messageIndex}"]`);
      if (!target) return;
      pendingRailJump.current = null;
      const panelTop = panel.getBoundingClientRect().top;
      const targetTop = panel.scrollTop + (target.getBoundingClientRect().top - panelTop) - 72;
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      programmaticScrollUntil.current = Date.now() + 650;
      panel.scrollTo({ top: Math.max(0, targetTop), behavior: reduced ? "auto" : "smooth" });
      setHighlightedMessageKey(
        selectedChat.messages[jump.messageIndex]?.id ?? `${jump.chatId}-${jump.messageIndex}`,
      );
    });
  }
  useEffect(() => {
    if (!chatSearchOpen || !chatSearchMatches.length) return;
    const safe = Math.min(chatSearchIndex, chatSearchMatches.length - 1);
    jumpToMessageIndex(chatSearchMatches[safe]);
  }, [chatSearchOpen, chatSearchIndex, chatSearchMatches]);
  const resolvedHotkeys = useMemo(() => resolveHotkeys(settings.hotkeys), [settings.hotkeys]);
  const railShortcutHint = useMemo(
    () => formatTurnNavigationHint(resolvedHotkeys.prevTurn, resolvedHotkeys.nextTurn),
    [resolvedHotkeys],
  );
  useEffect(() => {
    if (settingsOpen || storageOpen) return;
    const onShortcut = (event: globalThis.KeyboardEvent) => {
      if (matchesHotkey(event, resolvedHotkeys.newChat)) {
        event.preventDefault();
        startChat();
        return;
      }
      if (!selectedChat) return;
      if (matchesHotkey(event, resolvedHotkeys.searchChat)) {
        event.preventDefault();
        setChatSearchOpen(true);
        return;
      }
      if (
        railTurns.length > 0 &&
        (matchesHotkey(event, resolvedHotkeys.prevTurn) || matchesHotkey(event, resolvedHotkeys.nextTurn))
      ) {
        event.preventDefault();
        const isPrev = matchesHotkey(event, resolvedHotkeys.prevTurn);
        const currentIdx = railTurns.findIndex((turn) => turn.id === activeTurnId);
        const base = currentIdx < 0 ? railTurns.length - 1 : currentIdx;
        const nextIdx = isPrev ? Math.max(0, base - 1) : Math.min(railTurns.length - 1, base + 1);
        const target = railTurns[nextIdx];
        if (target) jumpToMessageIndex(target.messageIndex, target.id);
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [selectedChat, settingsOpen, storageOpen, railTurns, activeTurnId, resolvedHotkeys]);
  useEffect(() => {
    if (
      !selectedChat ||
      settingsOpen ||
      storageOpen ||
      selectedChat.messages.length <= visibleMessages ||
      historyLoading
    )
      return;
    const panel = scrollPanelRef.current;
    if (!panel) return;
    const onScroll = () => {
      if (
        pendingRailJump.current ||
        prependScrollAnchor.current ||
        historyLoading ||
        Date.now() < programmaticScrollUntil.current
      )
        return;
      if (panel.scrollTop >= 160) return;
      followOutput.current = false;
      prependScrollAnchor.current = {
        chatId: selectedChat.id,
        scrollHeight: panel.scrollHeight,
        scrollTop: panel.scrollTop,
      };
      setVisibleMessages((value) => value + 30);
    };
    panel.addEventListener("scroll", onScroll, { passive: true });
    return () => panel.removeEventListener("scroll", onScroll);
  }, [selectedChat, visibleMessages, historyLoading, settingsOpen, storageOpen]);
  useLayoutEffect(() => {
    const anchor = prependScrollAnchor.current;
    if (
      !anchor ||
      !selectedChat ||
      selectedChat.id !== anchor.chatId ||
      historyLoading ||
      pendingRailJump.current
    )
      return;
    const panel = scrollPanelRef.current;
    if (!panel) return;
    const delta = panel.scrollHeight - anchor.scrollHeight;
    if (delta > 0) panel.scrollTop = anchor.scrollTop + delta;
    prependScrollAnchor.current = null;
  }, [selectedChat?.messages, visibleMessages, historyLoading]);
  useEffect(() => {
    if (!selectedChat || settingsOpen || storageOpen || railTurns.length < 2) {
      setActiveTurnId(null);
      return;
    }
    const panel = scrollPanelRef.current;
    if (!panel) return;
    let frame: number | undefined;
    const updateActive = () => {
      frame = undefined;
      const nodes = Array.from(panel.querySelectorAll<HTMLElement>(".message.user[data-message-index]"));
      if (!nodes.length) {
        setActiveTurnId(railTurns[railTurns.length - 1]?.id ?? null);
        return;
      }
      if (panel.scrollHeight - panel.scrollTop - panel.clientHeight < 28) {
        setActiveTurnId(railTurns[railTurns.length - 1]?.id ?? null);
        return;
      }
      const panelTop = panel.getBoundingClientRect().top;
      const threshold = panelTop + Math.min(panel.clientHeight * 0.38, 240);
      let activeIndex = Number(nodes[0].dataset.messageIndex);
      for (const node of nodes) {
        if (node.getBoundingClientRect().top <= threshold) activeIndex = Number(node.dataset.messageIndex);
        else break;
      }
      const matched =
        railTurns.find((turn) => turn.messageIndex === activeIndex) ?? railTurns[railTurns.length - 1];
      setActiveTurnId(matched?.id ?? null);
    };
    const schedule = () => {
      if (frame === undefined) frame = requestAnimationFrame(updateActive);
    };
    schedule();
    panel.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      panel.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [selectedChat, settingsOpen, storageOpen, railTurns, visibleMessages]);
  useEffect(() => {
    const jump = pendingRailJump.current;
    if (!jump || !selectedChat || selectedChat.id !== jump.chatId || settingsOpen || storageOpen) return;
    const panel = scrollPanelRef.current;
    if (!panel) return;
    const target = panel.querySelector<HTMLElement>(`.message[data-message-index="${jump.messageIndex}"]`);
    if (!target) return;
    pendingRailJump.current = null;
    requestAnimationFrame(() => {
      const panelTop = panel.getBoundingClientRect().top;
      const targetTop = panel.scrollTop + (target.getBoundingClientRect().top - panelTop) - 72;
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      programmaticScrollUntil.current = Date.now() + 650;
      panel.scrollTo({ top: Math.max(0, targetTop), behavior: reduced ? "auto" : "smooth" });
      setHighlightedMessageKey(
        selectedChat.messages[jump.messageIndex]?.id ?? `${jump.chatId}-${jump.messageIndex}`,
      );
    });
  }, [selectedChat, visibleMessages, historyLoading, settingsOpen, storageOpen]);
  useEffect(() => {
    if (!highlightedMessageKey) return;
    const timer = window.setTimeout(() => setHighlightedMessageKey(null), 1500);
    return () => window.clearTimeout(timer);
  }, [highlightedMessageKey]);
  function jumpToRailTurn(turn: RailTurn) {
    jumpToMessageIndex(turn.messageIndex, turn.id);
  }
  useEffect(() => {
    hardwareChoiceSequence.current++;
    setHardwareChoice(null);
  }, [selectedChatId, draft, files, settings.localModel, contextLimit]);
  async function proposeHardwareChoice(
    kind: "model" | "context",
    modelName: string,
    context: number,
    apply: () => void,
  ) {
    if (!hardwareWarningsEnabledRef.current) {
      apply();
      return;
    }
    const intent = ++hardwareChoiceSequence.current;
    const maximum = await advisor.evaluate(modelName, context);
    const evaluatedContext = automaticContextWindow(
      contextUsed + Math.ceil(draft.length / 2),
      outputBudget(context, modelName),
      context,
      maximum.modelContextLimit,
    );
    const assessment = maximum.unsupportedContext
      ? maximum
      : await advisor.evaluate(modelName, evaluatedContext);
    if (intent !== hardwareChoiceSequence.current) return;
    const key = hardwareKey(advisor.hardware) + ":" + kind;
    if (
      (assessment.warn || (kind === "model" && assessment.status === "unknown")) &&
      hardwareWarningsEnabledRef.current
    )
      setHardwareChoice({
        kind,
        assessment,
        modelName,
        context,
        evaluatedContext: maximum.unsupportedContext ? undefined : evaluatedContext,
        hardware: advisor.hardware,
        apply,
        key,
      });
    else apply();
  }
  function finishHardwareChoice(hide: boolean) {
    const choice = hardwareChoice;
    if (!choice) return;
    if (hide) setResourceWarnings(false);
    hardwareAcknowledged.current.add(choice.key + ":" + choice.modelName + ":" + choice.context);
    setHardwareChoice(null);
    choice.apply();
  }
  function setResourceWarnings(enabled: boolean) {
    hardwareWarningsEnabledRef.current = enabled;
    hardwareChoiceSequence.current++;
    setHardwareChoice(null);
    setSettings((current) => ({ ...current, hardwareWarningsEnabled: enabled }));
    setHardwareWarningsHidden({});
    hardwareAcknowledged.current.clear();
  }
  function patchSettings(patch: Partial<Settings>) {
    if ((patch.obsidianMemoryEnabled!==undefined || patch.agentExcludedVaultPaths!==undefined || patch.obsidianVaultPath!==undefined) && (activeInference.current.size || obsidianAccessBusy)) {setNotice(t("Wait for active agent tasks to finish before changing access."));return;}
    const targetProfile = patch.localModel ?? settings.localModel ?? "qwen3.5:4b";
    const nextContext = nearestChoice(
      patch.defaultContext ??
        patch.modelContexts?.[targetProfile] ??
        settings.modelContexts?.[targetProfile] ??
        settings.defaultContext ??
        32000,
      contextChoices(targetProfile, true),
    );
    const apply = () =>
      setSettings((current) => ({
        ...current,
        ...patch,
        ...(patch.modelContexts
          ? { modelContexts: { ...current.modelContexts, ...patch.modelContexts } }
          : {}),
      }));
    if (patch.notifications === true && !settings.notifications) {
      void enableChatNotifications()
        .then((granted) => {
          if (granted) apply();
          else setNotice(t("Уведомления запрещены. Разрешите их в настройках системы."));
        })
        .catch(() => setNotice(t("Не удалось включить системные уведомления.")));
      return;
    }
    if (patch.apiProvider !== undefined) {
      apply();
      window.setTimeout(() => void flushPreferences().catch(() => {}), 0);
      return;
    }
    // Audio models do not use the LLM context/VRAM estimate; their native scheduler enforces resource admission.
    if (patch.localModel && (patch.localModel.startsWith("api:") || patch.localModel.startsWith("audio-gen:") || patch.localModel.startsWith("video-gen:"))) {
      apply();
      return;
    }
    if (patch.localModel && patch.localModel !== settings.localModel)
      void proposeHardwareChoice("model", patch.localModel, nextContext, apply);
    else if (
      patch.defaultContext !== undefined &&
      patch.defaultContext !== (settings.defaultContext ?? 32000)
    )
      void proposeHardwareChoice("context", settings.localModel ?? "qwen3.5:4b", patch.defaultContext, apply);
    else apply();
  }
  const automaticModelChoice = useRef(patchSettings);
  automaticModelChoice.current = patchSettings;
  useEffect(() => {
    if (!modelSetup.connected) return;
    if (settings.localModel?.startsWith("api:")) return;
    const requested = modelSetup.requestedModel;
    const job = requested ? modelSetup.downloads.find((item) => item.model === requested) : undefined;
    const completed =
      job?.state === "completed"
        ? modelSetup.models.find((item) => item.name.toLowerCase() === requested?.toLowerCase())
        : undefined;
    if (job && (["failed", "cancelled"].includes(job.state) || !!completed)) modelSetup.clearRequestedModel();
    const current = modelSetup.models.find((item) => item.name === settings.localModel);
    const choice = completed ?? (!requested && !current ? modelSetup.models[0] : undefined);
    if (choice && choice.name !== settings.localModel)
      automaticModelChoice.current({ model: modelDisplayName(choice.name), localModel: choice.name });
  }, [
    modelSetup.connected,
    modelSetup.models,
    modelSetup.downloads,
    modelSetup.requestedModel,
    modelSetup.clearRequestedModel,
    settings.localModel,
  ]);
  function startChat(projectId: string | null = null, folderId: string | null = null) {
    if(!leaveImageEditor())return;
    const id = crypto.randomUUID();
    setPendingChat({ id, projectId, folderId });
    setSelectedChatId(id);
    setSettingsOpen(false);
    setStorageOpen(false);
    setAutomationsOpen(false);
    if (!projectId) setProjectPanelOpen(false);
    window.setTimeout(() => messageInput.current?.focus(), 0);
  }
  function addProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = projectName.trim();
    if (!name || !projectFoldersDraft.length) return;
    const id = crypto.randomUUID();
    setProjects((current) => [
      { id, name, emoji: projectEmoji, rootPath: projectFoldersDraft[0], folderPaths: projectFoldersDraft },
      ...current,
    ]);
    setProjectModes((current) => ({ ...current, [id]: "confirm" }));
    setExpanded((current) => ({ ...current, [id]: true }));
    setProjectModal(false);
    setProjectName("");
    setProjectEmoji("✨");
    setProjectFoldersDraft([]);
    setSettingsOpen(false);
    setStorageOpen(false);
    setAutomationsOpen(false);
  }
  function beginRenameChat(chat: Chat) {
    setEditingChatId(chat.id);
    setEditingTitle(chat.title);
    setContextMenu(null);
  }
  function openChatRename(chat: Chat) {
    setRenameChat(chat);
    setRenameDraft(chat.title);
    setContextMenu(null);
  }
  function saveChatRenameDialog() {
    const title = renameDraft.trim().slice(0, 64);
    if (renameChat && title)
      setChats((current) => current.map((chat) => (chat.id === renameChat.id ? { ...chat, title } : chat)));
    setRenameChat(null);
  }
  function openProjectSettings(project: Project) {
    setProjectEditor({
      id: project.id,
      name: project.name,
      emoji: project.emoji,
      folders: projectFolders(project),
      agentAccess:project.agentAccess,agentExcludedPaths:project.agentExcludedPaths??[],
    });
    setEditingChatId(null);
    setContextMenu(null);
  }
  function saveChatName(id: string) {
    const title = editingTitle.trim();
    if (title) setChats((current) => current.map((chat) => (chat.id === id ? { ...chat, title } : chat)));
    setEditingChatId(null);
  }
  function saveProjectSettings() {
    if (!projectEditor || activeInference.current.size||obsidianAccessBusy) return;
    const name = projectEditor.name.trim();
    const folders = [...new Set(projectEditor.folders.filter(Boolean))];
    if (!name) return;
    setProjects((current) =>
      current.map((project) =>
        project.id === projectEditor.id
          ? { ...project, name, emoji: projectEditor.emoji, rootPath: folders[0] ?? null, folderPaths: folders, agentAccess:projectEditor.agentAccess,agentExcludedPaths:projectEditor.agentExcludedPaths }
          : project,
      ),
    );
    setProjectEditor(null);
  }
  function changeProjectEmoji(emoji: string) {
    if (!projectEditor) return;
    const id = projectEditor.id;
    setProjectEditor(current => current?.id === id ? { ...current, emoji } : current);
    setProjects(current => current.map(project => project.id === id ? { ...project, emoji } : project));
  }
  async function addProjectExclusion(directory:boolean){
    if(activeInference.current.size||obsidianAccessBusy)return;
    try{
      const selected=await openDialog({directory,multiple:true,title:t(directory?"Exclude folders":"Exclude files")});
      if(!selected)return;
      const paths=Array.isArray(selected)?selected:[selected];
      setProjectEditor(current=>current?{...current,agentExcludedPaths:[...new Set([...(current.agentExcludedPaths??[]),...paths.filter(path=>current.folders.some(root=>pathWithinScope(root,path)))])]}:current);
    }catch(error){setNotice(String(error));}
  }
  async function addProjectFolder() {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: true,
        title: t("Добавить папки проекта"),
      });
      if (!selected) return;
      const folders = Array.isArray(selected) ? selected : [selected];
      setProjectEditor((current) =>
        current ? { ...current, folders: mergeProjectPaths(current.folders, folders) } : current,
      );
    } catch (error) {
      setNotice(t("Не удалось добавить папку: {{value0}}", { value0: String(error) }));
    }
  }
  const {
    deleteTarget,
    setDeleteTarget,
    deleteBusy,
    deleteError,
    deleteChat,
    deleteProject,
    deleteFolder,
    confirmDeletion,
    togglePinned,
    hierarchyPinned,
    toggleHierarchyPinned,
    archiveChat,
    restoreChat,
    deleteArchivedChat,
  } = useChatLifecycle({
    chats,
    setChats,
    projects,
    setProjects,
    selectedChatId,
    selectedChatRef,
    setSelectedChatId,
    setPendingChat,
    setDraft,
    setPendingLinks,
    setFiles,
    composerKey,
    setExpanded,
    setProjectModes,
    setProjectEditor,
    setContextMenu,
    setSettingsOpen,
    setStorageOpen,
    setAutomationsOpen,
    revealChatFolder,
    activeInference,
    stopGeneration,
    isAppExiting,
  });
  function showContextMenu(event: ReactMouseEvent, kind: ContextMenu["kind"], id: string) {
    event.preventDefault();
    setContextMenu({
      x: Math.min(event.clientX, window.innerWidth - 210),
      y: Math.min(event.clientY, window.innerHeight - 112),
      kind,
      id,
    });
  }
  function revealChatFolder(chat: Chat) {
    const project = projects.find((item) => item.id === chat.projectId);
    if (!project) return;
    const open: Record<string, boolean> = { [project.id]: true };
    const seen = new Set<string>();
    let id = chat.folderId;
    while (id && !seen.has(id)) {
      seen.add(id);
      open[id] = true;
      id = project.chatFolders?.find((folder) => folder.id === id)?.parentId;
    }
    setExpanded((current) => ({ ...current, ...open }));
  }
  function openFolderCreate(projectId: string, parentId: string | null = null) {
    setContextMenu(null);
    setHierarchyDialog({ kind: "createFolder", projectId, parentId, name: "" });
  }
  function openHierarchyRename(kind: "project" | "folder", id: string) {
    const project = projects.find((item) =>
      kind === "project" ? item.id === id : item.chatFolders?.some((folder) => folder.id === id),
    );
    if (!project) return;
    setContextMenu(null);
    setHierarchyDialog({
      kind,
      projectId: project.id,
      id,
      name: kind === "project" ? project.name : project.chatFolders!.find((folder) => folder.id === id)!.name,
    });
  }
  function saveHierarchy() {
    if (!hierarchyDialog) return;
    const name = hierarchyDialog.name.trim();
    if (!name) return;
    const entry = hierarchyDialog;
    const id = entry.kind === "createFolder" ? crypto.randomUUID() : entry.id!;
    setProjects((current) =>
      current.map((project) => {
        if (project.id !== entry.projectId) return project;
        if (entry.kind === "project") return { ...project, name };
        if (entry.kind === "folder")
          return {
            ...project,
            chatFolders: (project.chatFolders ?? []).map((folder) =>
              folder.id === id ? { ...folder, name } : folder,
            ),
          };
        if (entry.parentId && !project.chatFolders?.some((folder) => folder.id === entry.parentId))
          return project;
        return {
          ...project,
          chatFolders: [...(project.chatFolders ?? []), { id, name, parentId: entry.parentId ?? null }],
        };
      }),
    );
    setExpanded((current) => ({
      ...current,
      [entry.projectId]: true,
      ...(entry.parentId ? { [entry.parentId]: true } : {}),
      [id]: true,
    }));
    setSearch("");
    setHierarchyDialog(null);
  }
  function openRowMenu(event: ReactMouseEvent, kind: "project" | "folder", id: string) {
    const rect = event.currentTarget.getBoundingClientRect();
    setContextMenu({
      kind,
      id,
      x: Math.max(8, Math.min(rect.right, window.innerWidth - 218)),
      y: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 190)),
    });
  }
  function selectChat(chat: Chat) {
    if(!leaveImageEditor())return;
    if (chat.hasUnreadCompletion)
      setChats((current) =>
        current.map((item) => (item.id === chat.id ? { ...item, hasUnreadCompletion: false } : item)),
      );
    revealChatFolder(chat);
    setPendingChat(null);
    setSelectedChatId(chat.id);
    setSettingsOpen(false);
    setStorageOpen(false);
    setAutomationsOpen(false);
    if (!chat.projectId) setProjectPanelOpen(false);
  }
  const notificationSelectChat = useRef(selectChat);
  notificationSelectChat.current = selectChat;
  useEffect(() => {
    if (!historyReady || !("__TAURI_INTERNALS__" in window)) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    const openTarget = (target: string | null) => {
      if (disposed || !target) return;
      if (target.startsWith("chat:")) {
        const chat = notificationChats.current.find((item) => item.id === target.slice(5));
        if (chat) notificationSelectChat.current(chat);
      } else if (target.startsWith("obsidian:")) {
        const vaultPath = target.slice(9);
        if (vaultPath) setSettings(current=>({...current,obsidianVaultPath:vaultPath}));
        setSettingsOpen(false); setIntegrationsOpen(false); setStorageOpen(true); setStorageTab("obsidian");
      }
    };
    void listen<string>("cosmocode-notification-activated", ({payload}) => {
      openTarget(payload);
      void invoke("take_completion_activation");
    }).then(async (unlisten) => {
      if (disposed) { unlisten(); return; }
      stop = unlisten;
      openTarget(await invoke<string | null>("take_completion_activation"));
    }).catch((reason) => setNotice(String(reason)));
    return () => { disposed = true; stop?.(); };
  }, [historyReady]);
  function setMode(mode: Mode) {
    if (activeProjectId) setProjectModes((current) => ({ ...current, [activeProjectId]: mode }));
    else patchSettings({ mode });
  }
  function setContextLimit(nextLimit: number) {
    const value = nearestChoice(nextLimit, contextMarks);
    if (value < contextUsed || (isCurrentChatRunning && value < contextLimit)) {
      setNotice(t("Этот лимит меньше занятого контекста. Дождитесь сжатия или завершения текущего ответа."));
      return;
    }
    const apply = () => {
      if (selectedChat)
        setChats((current) =>
          current.map((chat) =>
            chat.id === selectedChat.id &&
            value >= (chat.contextUsed ?? 0) &&
            !(
              chat.messages.some((message) => isRunActive(message.run)) &&
              value < (chat.contextLimit ?? 32000)
            )
              ? { ...chat, contextLimit: value }
              : chat,
          ),
        );
      else
        setSettings((current) => ({
          ...current,
          modelContexts: { ...current.modelContexts, [settings.localModel ?? "qwen3.5:4b"]: value },
        }));
    };
    if (value === contextLimit) return;
    void proposeHardwareChoice("context", settings.localModel ?? "qwen3.5:4b", value, apply);
  }
  async function chooseProjectFolder() {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: true,
        title: t("Добавить папки проекта"),
      });
      if (selected)
        setProjectFoldersDraft((current) =>
          mergeProjectPaths(current, Array.isArray(selected) ? selected : [selected]),
        );
    } catch (error) {
      setNotice(t("Не удалось выбрать папку: {{value0}}", { value0: String(error) }));
    }
  }
  async function openExternalAttachment(attachment: Attachment) {
    try {
      await invoke("open_attachment_in_default_app", { name: attachment.name, dataUrl: attachment.dataUrl });
    } catch (error) {
      setNotice(t("Не удалось открыть файл: {{value0}}", { value0: String(error) }));
    }
  }
  async function openProjectFile(rootPath: string, relativePath: string) {
    try {
      await invoke("open_project_file", { root: rootPath, relativePath });
    } catch (error) {
      setNotice(t("Не удалось открыть файл: {{value0}}", { value0: String(error) }));
    }
  }
  async function openProjectFolder(rootPath: string, relativePath = "") {
    try {
      await invoke("open_project_folder", { root: rootPath, relativePath });
    } catch (error) {
      setNotice(String(error));
    }
  }
  async function openProjectTerminal(rootPath: string) {
    try {
      await invoke("open_project_terminal", { root: rootPath });
    } catch (error) {
      setNotice(String(error));
    }
  }
  function attachFiles(list: FileList | File[] | null) {
    if (!list) return;
    if (!draftsReady) {
      setNotice(t("Загружаем черновики…"));
      return;
    }
    const rejected = Array.from(list).map(attachmentError).filter(Boolean);
    const incoming = Array.from(list).filter((file) => !attachmentError(file));
    if (rejected.length) setNotice(rejected.join("\n"));
    setFiles((current) => {
      const allowed = Math.max(0, fileLimit - current.length);
      if (incoming.length > allowed)
        setNotice(
          t("Для {{model}} можно прикрепить до {{count}} файлов.", {
            model: settings.model,
            count: fileLimit,
          }),
        );
      return [...current, ...incoming.slice(0, allowed)];
    });
    if (filePicker.current) filePicker.current.value = "";
  }
  useEffect(()=>{
    let live=true;
    const attach=(event:Event)=>{const record=(event as CustomEvent<import("./lib/video").VideoRecord>).detail;const chat=selectedChat;
      if(!record?.path||!chat||selectedChatRef.current!==chat.id||settingsOpen||storageOpen||automationsOpen)return;
      const visible=record.path.split("/")[0]===chat.id||chat.messages.some(m=>(m.generatedVideo??[]).some(v=>v.path===record.path)||(m.activity??[]).some(a=>a.subagent?.generatedVideo?.some(v=>v.path===record.path)));
      if(!visible)return;
      if(record.bytes>12*1024*1024||(record.duration??61)>60){setNotice(t("Video attachments are limited to 12 MiB and 60 seconds"));return}
      void (async()=>{try{const data=await invoke<string>("read_generated_video",{path:record.path});const blob=await (await fetch(data)).blob();if(live&&selectedChatRef.current===chat.id)attachFiles([new File([blob],record.path.split("/").pop()??"video."+record.format,{type:record.mimeType})]);}catch{if(live)setNotice(t("Invalid or oversized video attachment"));}})();
    };
    window.addEventListener("cosmocode-attach-generated-video",attach);
    return()=>{live=false;window.removeEventListener("cosmocode-attach-generated-video",attach)};
  },[selectedChatId,selectedChat,draftsReady,fileLimit,settings.model,settingsOpen,storageOpen,automationsOpen]);
  async function createProfileBackup(action?: () => Promise<string>) {
    if (backupInProgress.current) return backupInProgress.current;
    if (activeInference.current.size)
      throw new Error(t("Дождитесь завершения задач перед резервным копированием."));
    setProfileBackingUp(true);
    const operation = (async () => {
      await flushPreferences();
      await flushDrafts();
      await personalNotes.flush();
      await flushHistory();
      return action ? action() : invoke<string>("storage_backup");
    })();
    backupInProgress.current = operation;
    try {
      return await operation;
    } finally {
      backupInProgress.current = null;
      setProfileBackingUp(false);
    }
  }
  const fileDrop = useFileDrop(
    !settingsOpen && !storageOpen && draftsReady,
    files.length,
    fileLimit,
    attachFiles,
    setNotice,
  );
  async function stopGeneration(chatId: string | null = selectedChatRef.current, preserveQuestions = false) {
    const run = chatId ? activeInference.current.get(chatId) : undefined;
    if (!run) return;
    run.cancel = true;
    questionSessions.current.get(run.requestId)?.cancel(preserveQuestions);
    resolveToolApproval(false, run.requestId);
    resolveBudgetApproval(false, run.requestId);
    try {
      await stopLocalChat(run.requestId);
    } catch (error) {
      setNotice(String(error));
    }
  }
  async function stopAllGenerations() {
    hardwareChoiceSequence.current++;
    setHardwareChoice(null);
    globalSubagentQueue.stopAll();
    const runs = [...activeInference.current.values()];
    await Promise.all(runs.map((run) => stopGeneration(run.chatId, true)));
    await Promise.all(runs.map((run) => run.done));
  }
  async function announceChatFinished(
    chatId: string,
    answer: string,
    failed = false,
    complete = true,
    fallbackTitle = t("Чат"),
  ) {
    if (isAppExiting()) return;
    const viewing = await isChatVisible(chatId);
    if (viewing || isAppExiting()) {
      if (viewing) setChats(current=>acknowledgeVisibleChat(current, chatId));
      return;
    }
    if (!failed && complete && answer.trim()) setChats(current=>current.map(chat=>chat.id===chatId?{...chat,hasUnreadCompletion:true}:chat));
    const preference = notificationSettings.current.completionSound ?? defaultCompletionSound;
    if (!failed && complete && answer.trim() && preference?.enabled)
      void playCompletionSound(preference.id, false, preference.volume).catch(() =>
        setNotice(t("Не удалось воспроизвести звук.")),
      );
    if (!notificationSettings.current.notifications) return;
    const chat = notificationChats.current.find((item) => item.id === chatId);
    void notifyChatFinished(chat?.title ?? fallbackTitle, answer, failed, "chat:" + chatId, async () => !isAppExiting() && !(await isChatVisible(chatId))).catch((reason) =>
      setNotice(t("Не удалось показать системное уведомление.") + " " + String(reason)),
    );
  }
  async function send(
    event?: FormEvent,
    hardwareApproved = false,
    revision?: MessageRevision,
    resume?: QuestionResume,
    overrides?: Partial<Parameters<typeof runChatSend>[0]>,
  ) {
    return runChatSend(
      {
        speechBusy,
        isAppExiting,
        selectedChat,
        selectedChatId,
        selectedProject,
        pendingChat,
        settings,
        draft,
        setDraft,
        pendingLinks,
        setPendingLinks,
        files,
        setFiles,
        composerMode,
        resumeInterruptedTask,
        isCurrentChatRunning,
        fileLimit,
        linkLimit,
        draftsReady,
        historyReady,
        resourceScheduler,
        modelSetup,
        sending,
        activeInference,
        contextLimit,
        contextUsed,
        hardwareAssessment,
        hardwareWarningsEnabled,
        hardwareWarningsHidden,
        hardwareAcknowledged,
        advisor,
        proposeHardwareChoice,
        shownSearchNotices,
        setMessageEdit,
        setRevisionSelection,
        setDiffTarget,
        setProjectTab,
        setChangesRevision,
        planningEnabled,
        visualEnabled,
        documentEnabled,
        accessMode,
        setChats,
        setSelectedChatId,
        selectedChatRef,
        visibleChatRef,
        notificationChats,
        questionSessions,
        usageListener,
        loadHistoryRange,
        flushHistory,
        requestToolApproval,
        resolveToolApproval,
        requestBudgetApproval,
        announceChatFinished,
        setNotice,
        ...overrides,
      },
      event,
      hardwareApproved,
      revision,
      resume,
    );
  }
  const anyChatRunning = chats.some((chat) => chat.messages.some((message) => isRunActive(message.run)));
  const backgroundTaskSummary = useMemo(() => {
    const visibleChatId = !settingsOpen && !storageOpen && !automationsOpen ? selectedChatId : null;
    const running: Chat[] = [];
    const waiting: Chat[] = [];
    const paused: Chat[] = [];
    for (const chat of chats) {
      if (chat.archived || chat.parentChatId || chat.id === visibleChatId) continue;
      const last = chat.messages[chat.messages.length - 1];
      const run = last?.run;
      if (!run) continue;
      const queued = last?.id
        ? resourceScheduler.tasks.some((task) => task.requestId === last.id && task.status === "waiting")
        : false;
      if (queued) {
        waiting.push(chat);
      } else if (isRunActive(run)) {
        running.push(chat);
      } else if (
        run.status === "interrupted" &&
        (run.interruptedReason === "restart" || run.interruptedReason === "budget")
      ) {
        paused.push(chat);
      }
    }
    const firstTarget = running[0] ?? waiting[0] ?? paused[0] ?? null;
    return { running: running.length, waiting: waiting.length, paused: paused.length, firstTarget };
  }, [chats, selectedChatId, settingsOpen, storageOpen, automationsOpen, resourceScheduler.tasks]);
  const { automations, triggerAutomation, runningAutomationIds } = useAutomationScheduler({
    chats,
    projects,
    shuttingDown,
    draftsReady,
    historyReady,
    resourceSchedulerReady: resourceScheduler.ready,
    anyChatRunning,
    notificationSettings,
    setNotice,
    send,
  });
  function onInputKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || draftUndo.onKeyDown(event) || skillCommands.onKeyDown(event)) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  }
  function toggleProject(projectId: string) {
    setExpanded((current) => ({
      ...current,
      [projectId]: !(current[projectId] ?? selectedProjectId === projectId),
    }));
  }
  function chatsForProject(projectId: string) {
    return searchChats.filter((chat) => chat.projectId === projectId);
  }

  async function selectRevision(pager: RevisionPager, next: number) {
    if (!selectedChat || historyLoading || next < 0 || next >= pager.versions.length) return;
    const version = pager.versions[next],
      start = version.indices[0],
      end = version.indices[version.indices.length - 1] + 1;
    setVisibleMessages((current) => Math.max(current, selectedChat.messages.length - start));
    try {
      await loadHistoryRange(selectedChat, start, end);
      if (selectedChatRef.current === selectedChat.id)
        setRevisionSelection((current) => ({ ...current, [pager.root]: version.id }));
    } catch (reason) {
      setNotice(String(reason));
    }
  }
  async function copyMessage(text: string, index: number) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMessage(index);
      setNotice(t("Скопировано"));
      window.setTimeout(() => setCopiedMessage(null), 1400);
    } catch {
      setNotice(t("Не удалось скопировать сообщение"));
    }
  }

  return (
    <div className="app-frame">
      <AppTitlebar />
      <div
        inert={shuttingDown || profileBackingUp}
      aria-busy={shuttingDown || profileBackingUp}
      className={`app-shell ${sidebarCollapsed && !settingsOpen ? "sidebar-collapsed" : ""} ${projectPanelOpen && !settingsOpen && (imageEditorTarget || (!storageOpen && (selectedProject || selectedChat || documentPreview || planPreview))) ? "project-panel-open" : ""}`}
    >
      {settingsOpen ? (
        <SettingsSidebar
          modelSetup={modelSetup}
          category={settingsCategory}
          onChange={(category) => {
            setSettingsVoiceRequested(false);
            setSettingsCategory(category);
          }}
          onBack={() => {
            setSettingsOpen(false);
            requestAnimationFrame(() =>
              document
                .querySelector<HTMLButtonElement>(
                  sidebarCollapsed ? ".main-collapse-button" : ".settings-button",
                )
                ?.focus(),
            );
          }}
          onHome={() => startChat()}
        />
      ) : (
        <WorkspaceSidebar
          sidebarCollapsed={sidebarCollapsed}
          storageOpen={storageOpen}
          integrationsOpen={integrationsOpen}
          automationsOpen={automationsOpen}
          activeAutomationsCount={automations.filter((item) => item.enabled).length}
          settingsOpen={settingsOpen}
          hasCatalogUpdates={mcpNotices.unread.length > 0 || skillNotices.unread.length > 0}
          search={search}
          setSearch={setSearch}
          query={query}
          effectiveChatFilter={effectiveChatFilter}
          setChatFilter={setChatFilter}
          filteredSidebar={filteredSidebar}
          projects={projects}
          chats={chats}
          standalone={standalone}
          selectedProjectId={selectedProjectId}
          selectedChatId={selectedChatId}
          selectedChat={selectedChat}
          expanded={expanded}
          setExpanded={setExpanded}
          contextMenu={contextMenu}
          projectReorder={projectReorder}
          chatsForProject={chatsForProject}
          startChat={startChat}
          selectChat={selectChat}
          toggleProject={toggleProject}
          openChatRename={openChatRename}
          togglePinned={togglePinned}
          archiveChat={archiveChat}
          showContextMenu={showContextMenu}
          openRowMenu={openRowMenu}
          onOpenStorage={() => {
            setSettingsOpen(false);
            setStorageOpen(true);
            setAutomationsOpen(false);
            setIntegrationsOpen(false);
            setContextMenuOpen(false);
            setModelMenuOpen(false);
          }}
          onOpenIntegrations={() => {
            setSettingsOpen(false);
            setStorageOpen(true);
            setAutomationsOpen(false);
            setIntegrationsOpen(true);
            setContextMenuOpen(false);
            setModelMenuOpen(false);
          }}
          onOpenAutomations={() => {
            setSettingsOpen(false);
            setStorageOpen(false);
            setIntegrationsOpen(false);
            setAutomationsOpen(true);
            setContextMenuOpen(false);
            setModelMenuOpen(false);
          }}
          onCreateProject={() => {
            setProjectName("");
            setProjectFoldersDraft([]);
            setProjectModal(true);
          }}
          onOpenSettings={() => {
            setOpenSearchSettings(false);
            setContextMenu(null);
            setModelMenuOpen(false);
            setContextMenuOpen(false);
            setModeMenuOpen(false);
            setSettingsOpen(true);
          }}
        />
      )}

      {shuttingDown &&
        createPortal(
          <div className="app-exit-overlay" role="status">
            {t("Останавливаем задачи и сохраняем диалоги…")}
          </div>,
          document.body,
        )}
      {hardwareChoice && (
        <HardwareWarning
          key={hardwareChoice.key + hardwareChoice.modelName + hardwareChoice.context}
          choice={hardwareChoice}
          onContinue={finishHardwareChoice}
          onClose={(hide) => {
            if (hide) setResourceWarnings(false);
            hardwareChoiceSequence.current++;
            setHardwareChoice(null);
          }}
        />
      )}
      {linkHelpOpen &&
        createPortal(
          <LinkHelpModal
            limit={linkLimit}
            model={settings.model}
            enabled={settings.linkHelpEnabled !== false}
            onToggle={() => patchSettings({ linkHelpEnabled: settings.linkHelpEnabled === false })}
            onClose={() => setLinkHelpOpen(false)}
          />,
          document.body,
        )}
      {toolApproval &&
        createPortal(
          <ToolApprovalDialog
            key={toolApproval.requestId}
            request={toolApproval}
            onReply={(allowed) => resolveToolApproval(allowed, toolApproval.requestId)}
          />,
          document.body,
        )}
      {budgetPrompt &&
        createPortal(
          <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={t("Лимит расходов API")}>
            <div className="modal-card budget-modal-card">
              <h3>{t(budgetPrompt.costIncomplete ? "Стоимость генерации неизвестна" : "Достигнут лимит расходов API")}</h3>
              <p>
                {t(
                  budgetPrompt.costIncomplete
                    ? "В чате «{{chat}}» часть стоимости изображений неизвестна. Подтверждённые или оценённые расходы: ≈ ${{spent}}, лимит: ${{limit}}. Продолжить работу с моделью {{model}}?"
                    : "В чате «{{chat}}» уже израсходовано ≈ ${{spent}} (лимит: ${{limit}}). Продолжить работу с моделью {{model}}?",
                  {
                    chat: budgetPrompt.chatTitle,
                    spent: budgetPrompt.spentUSD.toFixed(budgetPrompt.spentUSD < 0.01 ? 4 : 2),
                    limit: budgetPrompt.limitUSD.toFixed(budgetPrompt.limitUSD < 0.01 ? 4 : 2),
                    model: budgetPrompt.model,
                  },
                )}
              </p>
              <div className="budget-modal-actions">
                <button
                  type="button"
                  className="secondary-action"
                  onClick={() => resolveBudgetApproval(false, budgetPrompt.requestId)}
                >
                  {t("Остановить")}
                </button>
                <button
                  type="button"
                  className="primary-action"
                  onClick={() => resolveBudgetApproval(true, budgetPrompt.requestId)}
                >
                  {t("Продолжить")}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
      <main
        {...fileDrop.handlers}
        className={`main-panel ${fileDrop.hover ? "file-drop-active" : ""} ${projectPanelOpen && !settingsOpen && !storageOpen && selectedProject ? "with-project-panel" : ""}`}
        ref={scrollPanelRef}
      >
        {settingsOpen ? (
          <Suspense fallback={<div className="workspace-loading-fallback" aria-busy="true" />}>
          <SettingsPage
            initialSpeech={settingsVoiceRequested}
            modelSetup={{
              ...modelSetup,
              busyModels: [
                ...new Set([
                  ...modelSetup.busyModels,
                  ...chats.flatMap((chat) =>
                    chat.messages
                      .filter((message) => isRunActive(message.run) && !!message.model)
                      .map((message) => message.model!),
                  ),
                ]),
              ],
            }}
            openSearch={openSearchSettings}
            category={settingsCategory}
            onCategoryChange={setSettingsCategory}
            advisor={advisor}
            assessment={assessHardware(
              advisor.hardware,
              advisor.model,
              nearestChoice(
                settings.modelContexts?.[settings.localModel ?? "qwen3.5:4b"] ??
                  settings.defaultContext ??
                  32000,
                contextChoices(settings.localModel ?? "qwen3.5:4b"),
              ),
            )}
            hardwareWarningsEnabled={hardwareWarningsEnabled}
            onToggleHardwareWarnings={() => setResourceWarnings(!hardwareWarningsEnabled)}
            settings={settings}
            patchSettings={patchSettings}
            onBackup={createProfileBackup}
            archivedChats={chats.filter((chat) => chat.archived && !chat.forkRootId && !chat.parentChatId)}
            onRestore={restoreChat}
            onDeleteArchived={deleteArchivedChat}
          />
          </Suspense>
        ) : automationsOpen ? (
          <Suspense fallback={<div className="workspace-loading-fallback" aria-busy="true" />}>
          <AutomationsWorkspace
            sidebarControl={
              <button
                className="collapse-button main-collapse-button"
                onClick={() => setSidebarCollapsed((value) => !value)}
                aria-label={sidebarCollapsed ? t("Развернуть боковую панель") : t("Свернуть боковую панель")}
                data-tooltip={sidebarCollapsed ? t("Показать чаты") : t("Скрыть чаты")}
              >
                <SidebarIcon />
              </button>
            }
            automations={automations}
            projects={projects}
            chats={chats}
            busyRunning={anyChatRunning}
            runningAutomationIds={runningAutomationIds}
            onCreateWithAi={() => {
              startChat();
              setDraftForKey("new:general", "/automation ");
              window.setTimeout(() => {
                const input = messageInput.current;
                if (input) {
                  input.focus();
                  input.setSelectionRange(input.value.length, input.value.length);
                }
              }, 20);
            }}
            onRunNow={(item) => triggerAutomation(item)}
            onOpenChat={(chatId) => {
              const found = chats.find((c) => c.id === chatId);
              if (found) selectChat(found);
            }}
          />
          </Suspense>
        ) : storageOpen && integrationsOpen ? (
          <Suspense fallback={<div className="workspace-loading-fallback" aria-busy="true" />}>
          <McpWorkspace
            sidebarControl={
              <button
                className="collapse-button main-collapse-button"
                onClick={() => setSidebarCollapsed((value) => !value)}
                aria-label={sidebarCollapsed ? t("Развернуть боковую панель") : t("Свернуть боковую панель")}
                data-tooltip={sidebarCollapsed ? t("Показать чаты") : t("Скрыть чаты")}
              >
                <SidebarIcon />
              </button>
            }
          />
          </Suspense>
        ) : storageOpen ? (
          <>
            <header className="main-header storage-header">
              <div className="header-sidebar-controls">
                <button
                  type="button"
                  className="collapse-button main-collapse-button"
                  onClick={() => setSidebarCollapsed((value) => !value)}
                  aria-label={
                    sidebarCollapsed ? t("Развернуть боковую панель") : t("Свернуть боковую панель")
                  }
                  data-tooltip={sidebarCollapsed ? t("Показать чаты") : t("Скрыть чаты")}
                >
                  <SidebarIcon />
                </button>
              </div>
              <div className="storage-navigation" role="group" aria-label={t("Хранилище")}>
                <button
                  type="button"
                  className={storageTab === "documents" ? "active" : ""}
                  aria-pressed={storageTab === "documents"}
                  onClick={() => setStorageTab("documents")}
                >
                  <LibraryIcon />
                  <span>{t("Библиотека документов")}</span>
                </button>
                <button
                  type="button"
                  className={storageTab === "notes" ? "active" : ""}
                  aria-pressed={storageTab === "notes"}
                  onClick={() => setStorageTab("notes")}
                >
                  <NotesIcon />
                  <span>{t("Личные заметки")}</span>
                </button>
                <button
                  type="button"
                  className={storageTab === "obsidian" ? "active" : ""}
                  aria-pressed={storageTab === "obsidian"}
                  onClick={() => setStorageTab("obsidian")}
                >
                  <img className="obsidian-tab-icon" src={obsidianLogo} width={16} height={16} style={{width:16,height:16,flex:"none",objectFit:"contain"}} alt="" aria-hidden="true" />
                  <span>Obsidian</span>
                </button>
              </div>
            </header>
            <Suspense fallback={<div className="workspace-loading-fallback" aria-busy="true" />}>
            {storageTab === "obsidian" ? null : storageTab === "notes" ? (
              <PersonalNotesWorkspace
                store={personalNotes}
                source={(note) => {
                  const chat = chats.find((item) => item.id === note.sourceChatId);
                  return {
                    title: chat?.title || note.sourceChatTitle || t("Исходный чат"),
                    status: chat ? (chat.archived ? "archived" : "available") : "deleted",
                  };
                }}
                onSource={(note) => {
                  const chat = chats.find((item) => item.id === note.sourceChatId);
                  if (!chat) setNotice(t("Этот чат был удалён. Заметка сохранена."));
                  else if (chat.archived)
                    setNotice(t("Этот чат архивирован. Его можно восстановить в архиве."));
                  else selectChat(chat);
                }}
              />
            ) : (
              <DocumentLibrary
                historyReady={historyReady}
                chats={chats}
                onChat={(id) => {
                  const chat = chats.find((item) => item.id === id);
                  if (chat) selectChat(chat);
                }}
              />
            )}
            </Suspense>
          </>
        ) : (
          <>
            <ChatHeader
              sidebarCollapsed={sidebarCollapsed}
              setSidebarCollapsed={setSidebarCollapsed}
              composerKey={composerKey}
              selectedProject={selectedProject}
              selectedChat={selectedChat}
              chats={chats}
              setChats={setChats}
              settings={settings}
              pendingLinksCount={pendingLinks.length}
              forkFamily={forkFamily}
              forkBusy={forkBusy}
              editingChatId={editingChatId}
              setEditingChatId={setEditingChatId}
              editingTitle={editingTitle}
              setEditingTitle={setEditingTitle}
              projectPanelOpen={projectPanelOpen}
              setProjectPanelOpen={setProjectPanelOpen}
              onOpenMaterials={()=>{if(imageEditorTarget&&!window.confirm(t("Закрыть редактор без сохранения правок?")))return;const editing=!!imageEditorTarget;setImageEditorTarget(null);setDocumentPreview(null);setPlanPreview(null);if(!selectedProject)setProjectTab(current=>current==="subagents"&&!editing?"subagents":"created");setProjectPanelOpen(open=>editing||!open);}}
              onOpenAgentAccess={()=>setAgentAccessChatId(selectedChat?.id??null)}
              onOpenGithub={() => setInsightWindow("github")}
              onOpenTokens={() => setInsightWindow("tokens")}
              onOpenLinks={() => setLinkHelpOpen(true)}
              saveChatName={saveChatName}
              beginRenameChat={beginRenameChat}
              selectChat={selectChat}
              deleteFork={deleteFork}
              forkCurrentChat={forkCurrentChat}
            />
            <ConversationMessages
              selectedChat={selectedChat}
              selectedProject={selectedProject}
              railTurns={railTurns}
              activeTurnId={activeTurnId}
              railShortcutHint={railShortcutHint}
              scrollPanelRef={scrollPanelRef}
              jumpToRailTurn={jumpToRailTurn}
              chatSearchOpen={chatSearchOpen}
              setChatSearchOpen={setChatSearchOpen}
              chatSearchQuery={chatSearchQuery}
              setChatSearchQuery={setChatSearchQuery}
              chatSearchMatches={chatSearchMatches}
              chatSearchIndex={chatSearchIndex}
              setChatSearchIndex={setChatSearchIndex}
              historyLoading={historyLoading}
              visibleMessages={visibleMessages}
              revisionLayout={revisionLayout}
              highlightedMessageKey={highlightedMessageKey}
              resourceScheduler={resourceScheduler}
              pendingQuestion={pendingQuestion}
              isChatInActiveInference={Boolean(selectedChat && activeInference.current.has(selectedChat.id))}
              noteMenu={noteMenu}
              saveToNotes={saveToNotes}
              openExternalAttachment={openExternalAttachment}
              onPreviewPlan={(plan, text) => {
                if(!leaveImageEditor())return;
                setDocumentPreview(null);
                setPlanPreview({ plan, text });
                setProjectPanelOpen(true);
              }}
              onPreviewDocument={(id) => {
                if(!leaveImageEditor())return;
                setDocumentPreview(id);
                setProjectPanelOpen(true);
              }}
              changesRevision={changesRevision}
              isCurrentChatRunning={isCurrentChatRunning}
              openChanges={openChanges}
              latestReplyId={latestReplyId}
              setDiffTarget={setDiffTarget}
              setProjectTab={setProjectTab}
              onOpenSubagent={openSubagentInDrawer}
              copiedMessage={copiedMessage}
              copyMessage={copyMessage}
              selectRevision={selectRevision}
              latestUserId={latestUserId}
              setMessageEdit={setMessageEdit}
              onApplyRecovery={applyRecoveryAction}
            />
            <ChatComposer
              isActiveApiModel={isActiveApiModel}
              selectedChat={selectedChat}
              selectedChatId={selectedChatId}
              selectedProject={selectedProject}
              settings={settings}
              isCurrentChatRunning={isCurrentChatRunning}
              draftsReady={draftsReady}
              draftError={draftError}
              retryDrafts={retryDrafts}
              fileDropHover={fileDrop.hover}
              pendingLinks={pendingLinks}
              setPendingLinks={setPendingLinks}
              shownSearchNotices={shownSearchNotices.current}
              onConfigureSearch={() => {
                setOpenSearchSettings(true);
                setSettingsCategory("model");
                setSettingsOpen(true);
              }}
              linkLimit={linkLimit}
              files={files}
              setFiles={setFiles}
              openExternalAttachment={openExternalAttachment}
              setNotice={setNotice}
              pendingQuestion={pendingQuestion}
              questionBusy={questionBusy}
              isChatInActiveInference={activeInference.current.has(selectedChatId ?? "")}
              updateQuestionDraft={updateQuestionDraft}
              replyToQuestion={replyToQuestion}
              stopQuestion={stopQuestion}
              voice={voice}
              voiceActive={voiceActive}
              send={send}
              skillCommands={skillCommands}
              draft={draft}
              setDraft={setDraft}
              messageInput={messageInput}
              onInputKeyDown={onInputKeyDown}
              addMenuRef={addMenuRef}
              addMenuOpen={addMenuOpen}
              setAddMenuOpen={setAddMenuOpen}
              filePicker={filePicker}
              attachFiles={attachFiles}
              planningEnabled={planningEnabled}
              visualEnabled={visualEnabled}
              setVisualEnabled={setVisualEnabled}
              documentEnabled={documentEnabled}
              setDocumentEnabled={setDocumentEnabled}
              setPlanningEnabled={setPlanningEnabled}
              modePickerRef={modePickerRef}
              modeMenuOpen={modeMenuOpen}
              setModeMenuOpen={setModeMenuOpen}
              accessMode={accessMode}
              setMode={setMode}
              contextPickerRef={contextPickerRef}
              contextMeterProps={{
                open: contextMenuOpen,
                onToggle: () => setContextMenuOpen((open) => !open),
                selectedChat,
                isApiModel: (selectedChat?.localModel ?? settings.localModel ?? "").startsWith("api:"),
                apiContextKnown: dynamicApiContext !== undefined,
                apiModelId: selectedChat?.localModel ?? settings.localModel ?? "",
                contextUsed,
                contextLimit,
                contextProgress,
                contextMarks,
                blockedContextLimits,
                hardwareAssessment: maximumAssessment,
                onUnavailable: () =>
                  setNotice(t("Недостаточно места для текущего контекста. Дождитесь сжатия.")),
                onChangeLimit: setContextLimit,
              }}
              modelPickerProps={{
                modelPickerRef,
                modelMenuOpen,
                setModelMenuOpen,
                modelMenuTab,
                setModelMenuTab,
                apiModelSearch,
                setApiModelSearch,
                selectedChat,
                settings,
                activeThinkingBadge,
                modelSetup,
                speedCache,
                contextLimit,
                hardwareAssessment: maximumAssessment,
                thinkingPrefs,
                setThinkingPrefs,
                onSelectModel: (display, localModel) => {
                  if (selectedChat) {
                    const isApi = localModel.startsWith("api:");
                    setChats((current) =>
                      current.map((chat) => {
                        if (chat.id !== selectedChat.id) return chat;
                        if (isApi) return { ...chat, model: display, localModel };
                        const targetMarks = contextChoices(localModel, !selectedProject);
                        const configured =
                          settings.modelContexts?.[localModel] ?? settings.defaultContext ?? 32000;
                        const used = Math.max(0, chat.contextUsed ?? 0);
                        const preferred = nearestChoice(configured, targetMarks);
                        const nextLimit =
                          preferred >= used
                            ? preferred
                            : (targetMarks.find((mark) => mark >= used) ??
                                targetMarks[targetMarks.length - 1]);
                        return { ...chat, model: display, localModel, contextLimit: nextLimit };
                      }),
                    );
                  } else {
                    patchSettings({ model: display, localModel });
                  }
                },
                onOpenApiSettings: () => {
                  setModelMenuOpen(false);
                  setOpenSearchSettings(false);
                  patchSettings({
                    apiProvider: {
                      ...settings.apiProvider,
                      preset: settings.apiProvider?.preset ?? "openrouter",
                      baseUrl: settings.apiProvider?.baseUrl ?? "https://openrouter.ai/api/v1",
                      hasCredential: settings.apiProvider?.hasCredential ?? false,
                      model: settings.apiProvider?.model ?? "",
                      models: settings.apiProvider?.models ?? [],
                      enabled: true,
                    },
                  });
                  setSettingsCategory("tuning");
                  setSettingsOpen(true);
                },
                onOpenCatalog: () => {
                  setModelMenuOpen(false);
                  setOpenSearchSettings(false);
                  setSettingsCategory("catalog");
                  setSettingsOpen(true);
                },
              }}
              shuttingDown={shuttingDown}
              composerMode={composerMode}
              composerLabel={composerLabel}
              speechBusy={speechBusy}
              historyLoading={historyLoading}
              historyReady={historyReady}
              stopGeneration={stopGeneration}
            />
          </>
        )}
        {(obsidianMounted || obsidianVisible) && (
          <Suspense fallback={null}>
          <ObsidianWorkspace
          active={obsidianVisible}
          materialChats={chats.filter(chat=>!chat.subagent).flatMap(chat=>{const project=projects.find(item=>item.id===chat.projectId);const scope=effectiveAgentAccess(project,chat,settings);return scope.excludedPaths.length?[]:scope.access.attachments||scope.access.materials?[{id:chat.id,title:chat.title,allowAttachments:scope.access.attachments,allowMaterials:scope.access.materials,autoEligible:!chat.projectId&&!chat.parentChatId}]:[];})}
          agentExclusions={settings.agentExcludedVaultPaths??[]}
          onAgentExclusionsChange={agentExcludedVaultPaths=>{if(!activeInference.current.size&&!obsidianAccessBusy)patchSettings({agentExcludedVaultPaths});}}
          onAccessBusyChange={setObsidianAccessBusy}
          accessBusy={activeInference.current.size>0||obsidianAccessBusy}
          vaultPath={settings.obsidianVaultPath}
          onVaultChange={(obsidianVaultPath) => patchSettings({ obsidianVaultPath })}
          localModels={modelSetup.models}
          apiProvider={settings.apiProvider}
          defaultModel={settings.localModel ?? modelSetup.models[0]?.name ?? ""}
          modelContexts={settings.modelContexts}
          defaultContext={settings.defaultContext}
          effort={settings.effort}
          hotkeys={settings.hotkeys}
        />
          </Suspense>
        )}
      </main>

      <RightPanels
        imageEditorTarget={imageEditorTarget}
        setImageEditorTarget={setImageEditorTarget}
        projectPanelOpen={projectPanelOpen}
        setProjectPanelOpen={setProjectPanelOpen}
        projectPanelRetained={projectPanelRetained}
        settingsOpen={settingsOpen}
        storageOpen={storageOpen}
        planPreview={planPreview}
        setPlanPreview={setPlanPreview}
        documentPreview={documentPreview}
        setDocumentPreview={setDocumentPreview}
        selectedProject={selectedProject}
        selectedChat={selectedChat}
        selectedChatId={selectedChatId}
        chats={chats}
        setChats={setChats}
        setProjects={setProjects}
        projectTab={projectTab}
        setProjectTab={setProjectTab}
        activeSubagentId={activeSubagentId}
        setActiveSubagentId={setActiveSubagentId}
        loadSubagentMessages={(chat) => loadHistoryRange(chat, 0, chat.messages.length)}
        onFlushHistory={flushHistory}
        projectMemoryEnabled={settings.projectMemoryEnabled !== false}
        diffTarget={diffTarget}
        openChanges={openChanges}
        changesRevision={changesRevision}
        setChangesRevision={setChangesRevision}
        isCurrentChatRunning={isCurrentChatRunning}
        setNotice={setNotice}
        openProjectFile={openProjectFile}
        openProjectFolder={openProjectFolder}
        openProjectTerminal={openProjectTerminal}
        insightWindow={insightWindow}
        setInsightWindow={setInsightWindow}
        composerKey={composerKey}
        contextLimit={contextLimit}
        isActiveApiModel={isActiveApiModel}
        budgetLimitUSD={settings.apiBudgetLimitUSD ?? null}
        onBudgetLimitChange={(limit) =>
          setSettings((current) => ({ ...current, apiBudgetLimitUSD: limit }))
        }
      />
      {backgroundTaskSummary.firstTarget && (
        <button
          type="button"
          className="background-tasks-pill"
          onClick={() => selectChat(backgroundTaskSummary.firstTarget!)}
          title={backgroundTaskSummary.firstTarget.title}
        >
          <span className="background-tasks-dot" aria-hidden="true" />
          {[
            backgroundTaskSummary.running > 0
              ? t("В фоне: {{count}}", { count: backgroundTaskSummary.running })
              : null,
            backgroundTaskSummary.waiting > 0
              ? t("В очереди: {{count}}", { count: backgroundTaskSummary.waiting })
              : null,
            backgroundTaskSummary.paused > 0
              ? t("На паузе: {{count}}", { count: backgroundTaskSummary.paused })
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </button>
      )}
      <TooltipLayer />
      {profileError && !profileErrorDismissed && (
        <div className="profile-save-error" role="alert">
          {t(
            "Не удалось сохранить настройки. Изменения остаются в памяти; повторите сохранение перед выходом.",
          )}
          <button
            className="profile-error-dismiss"
            aria-label={t("Закрыть")}
            onClick={() => setProfileErrorDismissed(true)}
          >
            <CloseIcon size={15} />
          </button>
          <span>{profileError}</span>
          <button onClick={() => void flushPreferences().catch(() => {})}>{t("Повторить")}</button>
        </div>
      )}
      {notice && <div className="notice">{notice}</div>}
      {noteCapture && (
        <div className="context-menu-backdrop" onMouseDown={() => setNoteCapture(null)}>
          <div
            className="context-menu note-capture-menu"
            role="menu"
            style={{ left: noteCapture.x, top: noteCapture.y }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button autoFocus role="menuitem" onClick={() => void saveToNotes(noteCapture)}>
              {t("Добавить в личные заметки")}
            </button>
          </div>
        </div>
      )}
      {contextMenu && (
        <WorkspaceContextMenu
          contextMenu={contextMenu}
          chats={chats}
          projects={projects}
          hierarchyPinned={hierarchyPinned}
          onClose={() => setContextMenu(null)}
          onTogglePinned={toggleHierarchyPinned}
          onRenameChat={openChatRename}
          onRenameHierarchy={openHierarchyRename}
          onCreateFolder={openFolderCreate}
          onProjectSettings={openProjectSettings}
          onDeleteChat={deleteChat}
          onDeleteFolder={deleteFolder}
          onDeleteProject={deleteProject}
        />
      )}
      {hierarchyDialog && (
        <HierarchyDialogModal
          dialog={hierarchyDialog}
          onChange={(name) => setHierarchyDialog((current) => (current ? { ...current, name } : null))}
          onClose={() => setHierarchyDialog(null)}
          onSave={saveHierarchy}
        />
      )}
      {messageEdit && !hardwareChoice && (
        <EditMessageDialog
          text={messageEdit.text}
          originalText={messageEdit.originalText}
          onChange={(text) => setMessageEdit((current) => (current ? { ...current, text } : null))}
          onCancel={() => setMessageEdit(null)}
          onSave={() => void send(undefined, false, messageEdit)}
        />
      )}
      {deleteTarget && (
        <DeleteConfirmation
          key={deleteTarget.kind + deleteTarget.id}
          kind={deleteTarget.kind}
          name={deleteTarget.name}
          busy={deleteBusy}
          error={deleteError}
          onCancel={() => {
            if (!deleteBusy) setDeleteTarget(null);
          }}
          onConfirm={() => void confirmDeletion()}
        />
      )}
      {renameChat && (
        <RenameChatModal
          chat={renameChat}
          draft={renameDraft}
          onChange={setRenameDraft}
          onClose={() => setRenameChat(null)}
          onSave={saveChatRenameDialog}
        />
      )}
      {agentAccessChatId&&(()=>{const chat=chats.find(item=>item.id===agentAccessChatId);if(!chat)return null;const project=projects.find(item=>item.id===chat.projectId);return <AgentAccessDialog value={chat.agentAccess} parent={project?.agentAccess} disabled={activeInference.current.size>0||obsidianAccessBusy} onChange={agentAccess=>setChats(current=>current.map(item=>item.id===chat.id?{...item,agentAccess}:item))} onClose={()=>setAgentAccessChatId(null)}/>;})()}

      {projectEditor && (
        <ProjectEditorModal
          editor={projectEditor}
          projects={projects}
          onChange={setProjectEditor}
          onEmojiChange={changeProjectEmoji}
          onAddFolder={() => void addProjectFolder()}
          onAddExclusion={directory=>void addProjectExclusion(directory)}
          accessBusy={activeInference.current.size>0||obsidianAccessBusy}
          onDeleteProject={deleteProject}
          onClose={() => setProjectEditor(null)}
          onSave={saveProjectSettings}
        />
      )}
      {projectModal && (
        <CreateProjectModal
          name={projectName}
          emoji={projectEmoji}
          folders={projectFoldersDraft}
          onNameChange={setProjectName}
          onEmojiChange={setProjectEmoji}
          onRemoveFolder={(folder) =>
            setProjectFoldersDraft((current) => current.filter((path) => path !== folder))
          }
          onChooseFolder={() => void chooseProjectFolder()}
          onClose={() => setProjectModal(false)}
          onSubmit={addProject}
        />
      )}
      <DiffusionEngineModal
        open={showDiffusionModal}
        installing={sdEngine.installing}
        percent={sdEngine.percent}
        error={sdEngine.error}
        onInstall={() => sdEngine.install()}
        onClose={() => setSdModalDismissed(true)}
      />
      </div>
    </div>
  );
}

export default App;
