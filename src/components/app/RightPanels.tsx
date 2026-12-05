import type { Dispatch, SetStateAction } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { t } from "../../i18n";
import { isRunActive } from "../../lib/chatLifecycle";
import type { Chat, Project } from "../../types/workspace";
import { DocumentPreviewPanel } from "../chat/DocumentArtifacts";
import { FileChangesPanel } from "../chat/FileChanges";
import { InsightDialog } from "../ui/InsightDialog";
import { PlanPreviewPanel, type PlanArtifact } from "../chat/PlanCard";
import { ProjectGithubPanel, ProjectTokensPanel } from "../ProjectInsights";
import { ResizablePanel } from "../ui/ResizablePanel";
import { ProjectContextPanel } from "./ProjectContextPanel";
import { ProjectFilesPanel } from "./ProjectFilesPanel";

type RightPanelsProps = {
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
  projectTab: "files" | "context" | "diff";
  setProjectTab: Dispatch<SetStateAction<"files" | "context" | "diff">>;
  projectMemoryEnabled: boolean;
  diffTarget: { requestId: string; path?: string } | null;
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
};

export function RightPanels({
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
  projectMemoryEnabled,
  diffTarget,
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
}: RightPanelsProps) {
  return (
    <>
      {projectPanelOpen && !settingsOpen && !storageOpen && planPreview && (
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
      {projectPanelOpen && !settingsOpen && !storageOpen && !planPreview && documentPreview && (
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
                const tabs = ["files", "context", ...(diffTarget ? ["diff"] : [])] as const;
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
              {(["files", "context", ...(diffTarget ? ["diff"] : [])] as const).map((tab) => (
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
                    tab === "files"
                      ? "Файлы"
                      : tab === "context"
                        ? "Контекст проекта"
                        : tab === "diff"
                          ? "Изменения"
                          : tab === "github"
                            ? "GitHub"
                            : "Токены",
                  )}
                </button>
              ))}
            </div>
            {projectTab === "diff" && diffTarget ? (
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
                        chat.id === selectedChatId
                          ? {
                              ...chat,
                              restoredFiles: [...new Set([...(chat.restoredFiles ?? []), path])],
                              messages: chat.messages.map((message) =>
                                message.checkpointId === diffTarget.requestId
                                  ? {
                                      ...message,
                                      rollbackFiles: [...new Set([...(message.rollbackFiles ?? []), path])],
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
            <ProjectTokensPanel chat={selectedChat} limit={contextLimit} isApiModel={isActiveApiModel} />
          )}
        </InsightDialog>
      )}
    </>
  );
}
