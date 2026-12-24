import type { Dispatch, SetStateAction } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { t } from "../../i18n";
import { isRunActive } from "../../lib/chatLifecycle";
import type { Chat, Message, Project } from "../../types/workspace";
import { DocumentPreviewPanel } from "../chat/DocumentArtifacts";
import { FileChangesPanel } from "../chat/FileChanges";
import { InsightDialog } from "../ui/InsightDialog";
import { PlanPreviewPanel, type PlanArtifact } from "../chat/PlanCard";
import { ProjectGithubPanel, ProjectTokensPanel } from "../ProjectInsights";
import { ResizablePanel } from "../ui/ResizablePanel";
import { ProjectContextPanel } from "./ProjectContextPanel";
import { ProjectFilesPanel } from "./ProjectFilesPanel";
import { ProjectSubagentsPanel } from "./ProjectSubagentsPanel";
import {ChatMaterialsPanel} from "./ChatMaterialsPanel";
import {ImageEditorWorkspace} from "../chat/ImageEditorWorkspace";
import type {GeneratedImageRecord} from "../../lib/imageGeneration";

type RightPanelsProps = {
  imageEditorTarget: GeneratedImageRecord|null;
  setImageEditorTarget: Dispatch<SetStateAction<GeneratedImageRecord|null>>;
  projectPanelOpen: boolean;
  setProjectPanelOpen: Dispatch<SetStateAction<boolean>>;
  projectPanelRetained: boolean;
  settingsOpen: boolean;
  storageOpen: boolean;
  planPreview: { plan: PlanArtifact; text: string } | null;
  setPlanPreview: Dispatch<SetStateAction<{ plan: PlanArtifact; text: string } | null>>;
  documentPreview: string | null;
  setDocumentPreview: Dispatch<SetStateAction<string | null>>;
  selectedProject: Project | null;
  selectedChat: Chat | null;
  selectedChatId: string | null;
  chats: Chat[];
  setChats: Dispatch<SetStateAction<Chat[]>>;
  setProjects: Dispatch<SetStateAction<Project[]>>;
  projectTab: "files" | "context" | "diff" | "subagents" | "created";
  setProjectTab: Dispatch<SetStateAction<"files" | "context" | "diff" | "subagents" | "created">>;
  activeSubagentId: string | null;
  setActiveSubagentId: Dispatch<SetStateAction<string | null>>;
  loadSubagentMessages?: (chat: Chat) => Promise<Message[]>;
  onFlushHistory?: () => Promise<void>;
  projectMemoryEnabled: boolean;
  diffTarget: { requestId: string; path?: string } | null;
  openChanges: (requestId: string, path?: string) => void;
  changesRevision: number;
  setChangesRevision: Dispatch<SetStateAction<number>>;
  isCurrentChatRunning: boolean;
  setNotice: Dispatch<SetStateAction<string>>;
  openProjectFile: (rootPath: string, relativePath: string) => Promise<void>;
  openProjectFolder: (rootPath: string, relativePath?: string) => Promise<void>;
  openProjectTerminal: (rootPath: string) => Promise<void>;
  insightWindow: "github" | "tokens" | null;
  setInsightWindow: Dispatch<SetStateAction<"github" | "tokens" | null>>;
  composerKey: string;
  contextLimit: number;
  isActiveApiModel: boolean;
  budgetLimitUSD?: number | null;
  onBudgetLimitChange?: (limit: number | null) => void;
};

export function RightPanels({
  imageEditorTarget,
  setImageEditorTarget,
  projectPanelOpen,
  setProjectPanelOpen,
  projectPanelRetained,
  settingsOpen,
  storageOpen,
  planPreview,
  setPlanPreview,
  documentPreview,
  setDocumentPreview,
  selectedProject,
  selectedChat,
  selectedChatId,
  chats,
  setChats,
  setProjects,
  projectTab,
  setProjectTab,
  activeSubagentId,
  setActiveSubagentId,
  loadSubagentMessages,
  onFlushHistory,
  projectMemoryEnabled,
  diffTarget,
  openChanges,
  changesRevision,
  setChangesRevision,
  isCurrentChatRunning,
  setNotice,
  openProjectFile,
  openProjectFolder,
  openProjectTerminal,
  insightWindow,
  setInsightWindow,
  composerKey,
  contextLimit,
  isActiveApiModel,
  budgetLimitUSD,
  onBudgetLimitChange,
}: RightPanelsProps) {
  return (
    <>
      {imageEditorTarget&&<ResizablePanel inactive={!projectPanelOpen||settingsOpen} className="image-editor-panel-shell" defaultWidth={420}><ImageEditorWorkspace image={imageEditorTarget} onClose={()=>{setImageEditorTarget(null);setProjectPanelOpen(false);}} onSaved={image=>{setImageEditorTarget(image);window.dispatchEvent(new Event("stored-images-changed"));}}/></ResizablePanel>}
      {projectPanelOpen && !imageEditorTarget && !settingsOpen && !storageOpen && planPreview && (
        <ResizablePanel className="document-panel-shell" defaultWidth={440}>
          <PlanPreviewPanel
            key={planPreview.plan.id}
            plan={planPreview.plan}
            text={planPreview.text}
            onClose={() => {
              setPlanPreview(null);
              setProjectPanelOpen(false);
            }}
          />
        </ResizablePanel>
      )}
      {projectPanelOpen && !imageEditorTarget && !settingsOpen && !storageOpen && !planPreview && documentPreview && (
        <ResizablePanel className="document-panel-shell" defaultWidth={440}>
          <DocumentPreviewPanel
            key={documentPreview}
            id={documentPreview}
            onClose={() => {
              setDocumentPreview(null);
              setProjectPanelOpen(false);
            }}
            onProject={selectedProject ? () => setDocumentPreview(null) : undefined}
          />
        </ResizablePanel>
      )}
      {(projectPanelOpen || projectPanelRetained) &&
        !settingsOpen &&
        !storageOpen &&
        !imageEditorTarget &&
        !documentPreview &&
        !planPreview &&
        selectedProject && (
          <ResizablePanel
            inactive={!projectPanelOpen}
            className={`${projectTab === "diff" && diffTarget ? "showing-diff" : ""}`}
          >
            <div
              className="project-panel-tabs"
              role="tablist"
              aria-label={t("Панель проекта")}
              onKeyDown={(event) => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const tabs = ["files", "created", "context", "subagents", ...(diffTarget ? ["diff"] : [])] as const;
                const index = tabs.indexOf(projectTab);
                const next =
                  tabs[
                    event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? tabs.length - 1
                        : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length
                  ];
                setProjectTab(next as typeof projectTab);
                document.getElementById("project-" + next + "-tab")?.focus();
              }}
            >
              {(["files", "created", "context", "subagents", ...(diffTarget ? ["diff"] : [])] as const).map((tab) => {
                const subagentCount =
                  tab === "subagents"
                    ? chats.filter(
                        (c) =>
                          c.subagent &&
                          (selectedChatId ? c.parentChatId === selectedChatId : c.projectId === selectedProject.id),
                      ).length
                    : 0;
                return (
                  <button
                    key={tab}
                    id={"project-" + tab + "-tab"}
                    role="tab"
                    tabIndex={projectTab === tab ? 0 : -1}
                    aria-selected={projectTab === tab}
                    aria-controls={"project-" + tab + "-content"}
                    onClick={() => setProjectTab(tab as typeof projectTab)}
                  >
                    {t(
                      tab === "created" ? "Созданные" : tab === "files"
                        ? "Файлы"
                        : tab === "context"
                          ? "Контекст проекта"
                          : tab === "subagents"
                            ? "Субагенты"
                            : tab === "diff"
                              ? "Изменения"
                              : tab === "github"
                                ? "GitHub"
                                : "Токены",
                    )}
                    {subagentCount > 0 ? ` (${subagentCount})` : ""}
                  </button>
                );
              })}
            </div>
            {projectTab === "created" && selectedChat ? <ChatMaterialsPanel key={selectedChat.id} chat={selectedChat} onClose={()=>setProjectPanelOpen(false)} onDocument={id=>setDocumentPreview(id)} loadMessages={loadSubagentMessages}/> : projectTab === "diff" && diffTarget ? (
              <div
                id="project-diff-content"
                role="tabpanel"
                aria-labelledby="project-diff-tab"
                className="project-tab-content"
              >
                <FileChangesPanel
                  requestId={diffTarget.requestId}
                  initialPath={diffTarget.path}
                  revision={changesRevision}
                  disabled={isCurrentChatRunning}
                  onClose={() => setProjectPanelOpen(false)}
                  onRestored={(label, path) => {
                    setChangesRevision((value) => value + 1);
                    setNotice(t("Восстановлен файл: {{value0}}", { value0: label }));
                    setChats((current) =>
                      current.map((chat) =>
                        chat.id === selectedChatId ||
                        chat.messages.some(
                          (message) =>
                            message.checkpointId === diffTarget.requestId ||
                            message.id === diffTarget.requestId,
                        )
                          ? {
                              ...chat,
                              restoredFiles: [...new Set([...(chat.restoredFiles ?? []), path])],
                              messages: chat.messages.map((message) =>
                                message.checkpointId === diffTarget.requestId ||
                                message.id === diffTarget.requestId
                                  ? {
                                      ...message,
                                      rollbackFiles: [
                                        ...new Set([...(message.rollbackFiles ?? []), path]),
                                      ],
                                    }
                                  : message,
                              ),
                            }
                          : chat,
                      ),
                    );
                  }}
                />
              </div>
            ) : projectTab === "subagents" ? (
              <div
                id="project-subagents-content"
                role="tabpanel"
                aria-labelledby="project-subagents-tab"
                className="project-tab-content"
              >
                <ProjectSubagentsPanel
                  project={selectedProject}
                  parentChatId={selectedChatId}
                  chats={chats}
                  setChats={setChats}
                  activeSubagentId={activeSubagentId}
                  setActiveSubagentId={setActiveSubagentId}
                  loadSubagentMessages={loadSubagentMessages}
                  onFlushHistory={onFlushHistory}
                  onPreviewDocument={(id) => {
                    setDocumentPreview(id);
                    setProjectPanelOpen(true);
                  }}
                  changesRevision={changesRevision}
                  onOpenChanges={openChanges}
                  onClose={() => setProjectPanelOpen(false)}
                />
              </div>
            ) : projectTab === "context" ? (
              <div
                id="project-context-content"
                role="tabpanel"
                aria-labelledby="project-context-tab"
                className="project-tab-content"
              >
                <ProjectContextPanel
                  key={selectedProject.id}
                  project={selectedProject}
                  projectMemoryEnabled={projectMemoryEnabled}
                  onClose={() => setProjectPanelOpen(false)}
                />
              </div>
            ) : (
              <div
                id="project-files-content"
                role="tabpanel"
                aria-labelledby="project-files-tab"
                className="project-tab-content"
              >
                <ProjectFilesPanel
                  key={`${selectedProject.id}-${changesRevision}`}
                  project={selectedProject}
                  onClose={() => setProjectPanelOpen(false)}
                  onChooseFolder={async () => {
                    try {
                      const path = await openDialog({
                        directory: true,
                        multiple: false,
                        title: t("Выберите папку проекта"),
                      });
                      if (typeof path === "string")
                        setProjects((current) =>
                          current.map((item) =>
                            item.id === selectedProject.id ? { ...item, rootPath: path } : item,
                          ),
                        );
                    } catch (error) {
                      setNotice(t("Не удалось выбрать папку: {{value0}}", { value0: String(error) }));
                    }
                  }}
                  onOpenFile={openProjectFile}
                  onOpenFolder={openProjectFolder}
                  onOpenTerminal={openProjectTerminal}
                />
              </div>
            )}
          </ResizablePanel>
        )}

      {insightWindow && !settingsOpen && !storageOpen && (
        <InsightDialog
          key={insightWindow + composerKey}
          title={insightWindow === "github" ? "GitHub" : t("Токены")}
          onClose={() => setInsightWindow(null)}
        >
          {insightWindow === "github" ? (
            <ProjectGithubPanel
              key={selectedProject?.rootPath ?? selectedProject?.id}
              root={selectedProject?.rootPath}
              disabled={chats.some(
                (chat) =>
                  chat.projectId === selectedProject?.id &&
                  chat.messages.some((message) => isRunActive(message.run)),
              )}
              onChanged={() => setChangesRevision((value) => value + 1)}
            />
          ) : (
            <ProjectTokensPanel
              chat={selectedChat}
              subagentChats={
                selectedChat
                  ? chats.filter((c) => c.parentChatId === selectedChat.id)
                  : []
              }
              limit={contextLimit}
              isApiModel={isActiveApiModel}
              budgetLimitUSD={budgetLimitUSD}
              onBudgetLimitChange={onBudgetLimitChange}
            />
          )}
        </InsightDialog>
      )}
      {projectPanelOpen&&!settingsOpen&&!storageOpen&&!imageEditorTarget&&!documentPreview&&!planPreview&&!selectedProject&&selectedChat&&<ResizablePanel><ChatMaterialsPanel key={selectedChat.id} chat={selectedChat} onClose={()=>setProjectPanelOpen(false)} onDocument={id=>setDocumentPreview(id)} loadMessages={loadSubagentMessages}/></ResizablePanel>}
    </>
  );
}
