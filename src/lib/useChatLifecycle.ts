import {stopSubagentById} from "./subagents/queue";
import {removeChatTestEnvironment} from "./testEnvironment";
import { useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { archiveRecord, isRunActive, restoreRecord } from "./chatLifecycle";
import type { Chat, Project } from "../types/workspace";

export type DeleteTarget = { kind: "chat" | "project" | "folder"; id: string; name: string };
type HierarchyKind = "chat" | "project" | "folder";
type PendingChat = { id: string; projectId: string | null; folderId?: string | null; draftKey?: string } | null;
type ActiveRun = { chatId: string; requestId: string; cancel: boolean; done: Promise<void> };

type UseChatLifecycleOptions<TEditor extends { id: string } | null> = {
  chats: Chat[];
  setChats: Dispatch<SetStateAction<Chat[]>>;
  projects: Project[];
  setProjects: Dispatch<SetStateAction<Project[]>>;
  selectedChatId: string | null;
  selectedChatRef: MutableRefObject<string | null>;
  setSelectedChatId: Dispatch<SetStateAction<string | null>>;
  setPendingChat: Dispatch<SetStateAction<PendingChat>>;
  setDraft: Dispatch<SetStateAction<string>>;
  setPendingLinks: Dispatch<SetStateAction<string[]>>;
  setFiles: Dispatch<SetStateAction<File[]>>;
  composerKey: string;
  setExpanded: Dispatch<SetStateAction<Record<string, boolean>>>;
  setProjectModes: Dispatch<SetStateAction<Record<string, "confirm" | "auto" | "full">>>;
  setProjectEditor: Dispatch<SetStateAction<TEditor>>;
  setContextMenu: (value: null) => void;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  setStorageOpen: Dispatch<SetStateAction<boolean>>;
  setAutomationsOpen: Dispatch<SetStateAction<boolean>>;
  revealChatFolder: (chat: Chat) => void;
  activeInference: MutableRefObject<Map<string, ActiveRun>>;
  stopGeneration: (chatId?: string | null, preserveQuestions?: boolean) => Promise<void>;
  isAppExiting: () => boolean;
};

export function useChatLifecycle<TEditor extends { id: string } | null>({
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
}: UseChatLifecycleOptions<TEditor>) {
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const deletionInProgress = useRef(false);

  function deleteChat(chat: Chat) {
    setDeleteTarget({ kind: "chat", id: chat.id, name: chat.title });
    setDeleteError("");
    setContextMenu(null);
  }

  function deleteProject(project: Project) {
    setDeleteTarget({ kind: "project", id: project.id, name: project.name });
    setDeleteError("");
    setContextMenu(null);
  }

  function deleteFolder(id: string) {
    const folder = projects
      .flatMap((project) => project.chatFolders ?? [])
      .find((item) => item.id === id);
    if (!folder) return;
    setDeleteTarget({ kind: "folder", id, name: folder.name });
    setDeleteError("");
    setContextMenu(null);
  }

  async function confirmDeletion() {
    const target = deleteTarget;
    if (!target || deletionInProgress.current || isAppExiting()) return;
    deletionInProgress.current = true;
    setDeleteBusy(true);
    setDeleteError("");
    try {
      if (target.kind === "chat") {
        const affectedIds = new Set(
          chats
            .filter((chat) => chat.id === target.id || chat.forkRootId === target.id || chat.parentChatId === target.id)
            .map((chat) => chat.id),
        );
        affectedIds.add(target.id);
        for (const id of affectedIds) stopSubagentById(id);
        const runs = [...affectedIds]
          .map((id) => activeInference.current.get(id))
          .filter((run): run is NonNullable<typeof run> => Boolean(run));
        await Promise.all(runs.map((run) => stopGeneration(run.chatId)));
        await Promise.all(runs.map((run) => run.done));
        await Promise.all(chats.filter(chat=>affectedIds.has(chat.id)).map(removeChatTestEnvironment));
        setChats((current) =>
          current.filter(
            (chat) => chat.id !== target.id && chat.forkRootId !== target.id && chat.parentChatId !== target.id,
          ),
        );
        if (selectedChatRef.current && affectedIds.has(selectedChatRef.current)) {
          setSelectedChatId(null);
          setPendingChat(null);
          setDraft("");
          setPendingLinks([]);
          setFiles([]);
        }
      } else if (target.kind === "folder") {
        const project = projects.find((item) =>
          item.chatFolders?.some((folder) => folder.id === target.id),
        );
        const folder = project?.chatFolders?.find((item) => item.id === target.id);
        if (project && folder) {
          const parentId = folder.parentId ?? null;
          setProjects((current) =>
            current.map((item) =>
              item.id === project.id
                ? {
                    ...item,
                    chatFolders: (item.chatFolders ?? [])
                      .filter((child) => child.id !== target.id)
                      .map((child) => (child.parentId === target.id ? { ...child, parentId } : child)),
                  }
                : item,
            ),
          );
          setChats((current) =>
            current.map((chat) =>
              chat.projectId === project.id && chat.folderId === target.id
                ? { ...chat, folderId: parentId }
                : chat,
            ),
          );
          setPendingChat((current) =>
            current?.projectId === project.id && current.folderId === target.id
              ? { ...current, folderId: parentId, draftKey: current.draftKey ?? composerKey }
              : current,
          );
          setExpanded((current) => ({
            ...Object.fromEntries(Object.entries(current).filter(([id]) => id !== target.id)),
            [project.id]: true,
            ...(parentId ? { [parentId]: true } : {}),
          }));
        }
      } else {
        const projectChats = chats.filter((chat) => chat.projectId === target.id);
        for (const chat of projectChats) stopSubagentById(chat.id);
        const runs = projectChats.flatMap((chat) => {
          const run = activeInference.current.get(chat.id);
          return run ? [run] : [];
        });
        await Promise.all(runs.map((run) => stopGeneration(run.chatId)));
        await Promise.all(runs.map((run) => run.done));
        await Promise.all(projectChats.map(removeChatTestEnvironment));
        setProjects((current) => current.filter((project) => project.id !== target.id));
        setProjectModes((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== target.id)));
        setChats((current) => current.filter((chat) => chat.projectId !== target.id));
        if (projectChats.some((chat) => chat.id === selectedChatRef.current)) {
          setSelectedChatId(null);
          setDraft("");
          setFiles([]);
          setPendingLinks([]);
        }
        setPendingChat((current) => (current?.projectId === target.id ? null : current));
        setProjectEditor((current) => (current?.id === target.id ? (null as TEditor) : current));
      }
      setDeleteTarget(null);
    } catch (reason) {
      setDeleteError(String(reason));
    } finally {
      deletionInProgress.current = false;
      setDeleteBusy(false);
    }
  }

  function togglePinned(chat: Chat) {
    setChats((current) =>
      current.map((item) => (item.id === chat.id ? { ...item, pinned: !item.pinned } : item)),
    );
  }

  function hierarchyPinned(kind: HierarchyKind, id: string) {
    return kind === "chat"
      ? !!chats.find((item) => item.id === id)?.pinned
      : kind === "project"
        ? !!projects.find((item) => item.id === id)?.pinned
        : !!projects.flatMap((item) => item.chatFolders ?? []).find((item) => item.id === id)?.pinned;
  }

  function toggleHierarchyPinned(kind: HierarchyKind, id: string) {
    if (kind === "chat") {
      const chat = chats.find((item) => item.id === id);
      if (chat) togglePinned(chat);
    } else if (kind === "project") {
      setProjects((current) =>
        current.map((project) => (project.id === id ? { ...project, pinned: !project.pinned } : project)),
      );
    } else {
      setProjects((current) =>
        current.map((project) => ({
          ...project,
          chatFolders: project.chatFolders?.map((folder) =>
            folder.id === id ? { ...folder, pinned: !folder.pinned } : folder,
          ),
        })),
      );
    }
    setContextMenu(null);
  }

  function archiveChat(chat: Chat) {
    const now = Date.now();
    const affectedIds = new Set(
      chats
        .filter((item) => item.id === chat.id || item.forkRootId === chat.id || item.parentChatId === chat.id)
        .map((item) => item.id),
    );
    affectedIds.add(chat.id);
    for (const id of affectedIds) {
      if (activeInference.current.has(id)) void stopGeneration(id);
    }
    setChats((current) =>
      current.map((item) =>
        item.id === chat.id || item.forkRootId === chat.id || item.parentChatId === chat.id
          ? {
              ...archiveRecord(item, now),
              pinned: false,
              messages: item.messages.map((message) =>
                isRunActive(message.run)
                  ? { ...message, run: { ...message.run!, status: "interrupted", finishedAt: now } }
                  : message,
              ),
            }
          : item,
      ),
    );
    if (selectedChatId && affectedIds.has(selectedChatId)) setSelectedChatId(null);
  }

  function restoreChat(chat: Chat) {
    const validProjectId =
      chat.projectId && projects.some((project) => project.id === chat.projectId) ? chat.projectId : null;
    setChats((current) =>
      current.map((item) =>
        item.id === chat.id || item.forkRootId === chat.id || item.parentChatId === chat.id
          ? { ...restoreRecord(item), projectId: validProjectId }
          : item,
      ),
    );
    if (validProjectId) setExpanded((current) => ({ ...current, [validProjectId]: true }));
    revealChatFolder(chat);
    setPendingChat(null);
    setSelectedChatId(chat.id);
    setSettingsOpen(false);
    setStorageOpen(false);
    setAutomationsOpen(false);
  }

  async function deleteArchivedChat(chat: Chat) {
    try{await Promise.all(chats.filter(item=>item.id===chat.id||item.forkRootId===chat.id||item.parentChatId===chat.id).map(removeChatTestEnvironment));}catch(error){setDeleteTarget({kind:"chat",id:chat.id,name:chat.title});setDeleteError(String(error));return;}
    setChats((current) =>
      current.filter(
        (item) => item.id !== chat.id && item.forkRootId !== chat.id && item.parentChatId !== chat.id,
      ),
    );
  }

  return {
    deleteTarget,
    setDeleteTarget,
    deleteBusy,
    deleteError,
    setDeleteError,
    deletionInProgress,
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
  };
}
