import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { t } from "../i18n";
import {
  AUTOMATIONS_CHANGED_EVENT,
  loadAutomations,
  markAutomationError,
  markAutomationTriggered,
  recordMissedAutomations,
  type Automation,
} from "./automations";
import { notifyChatFinished } from "./notifications";
import type { Chat, Project } from "../types/workspace";

type AutomationSendOverrides = {
  draft: string;
  setDraft: () => void;
  files: File[];
  setFiles: () => void;
  pendingLinks: string[];
  setPendingLinks: () => void;
  selectedChat: Chat | null;
  selectedChatId: string;
  selectedProject: Project | null;
  pendingChat: { id: string; projectId: string | null; folderId: string | null } | null;
  isCurrentChatRunning: boolean;
  composerMode: "send";
  setSelectedChatId: () => void;
  setDiffTarget: () => void;
  setProjectTab: () => void;
  planningEnabled: boolean;
  visualEnabled: boolean;
  documentEnabled: boolean;
  automationName: string;
  automationTitle?: string;
  onAutomationError: (reason: string) => void;
  onAutomationFinished?: () => void;
};

type UseAutomationSchedulerOptions = {
  chats: Chat[];
  projects: Project[];
  shuttingDown: boolean;
  draftsReady: boolean;
  historyReady: boolean;
  resourceSchedulerReady: boolean;
  anyChatRunning: boolean;
  notificationSettings: MutableRefObject<{ notifications: boolean }>;
  setNotice: (message: string) => void;
  send: (
    event?: undefined,
    hardwareApproved?: boolean,
    revision?: undefined,
    resume?: undefined,
    overrides?: AutomationSendOverrides,
  ) => Promise<void> | void;
};

export function useAutomationScheduler({
  chats,
  projects,
  shuttingDown,
  draftsReady,
  historyReady,
  resourceSchedulerReady,
  anyChatRunning,
  notificationSettings,
  setNotice,
  send,
}: UseAutomationSchedulerOptions) {
  const [automations, setAutomations] = useState<Automation[]>(() => loadAutomations());
  const [runningIds, setRunningIds] = useState<string[]>([]);
  const inFlightRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const sync = () => setAutomations(loadAutomations());
    window.addEventListener(AUTOMATIONS_CHANGED_EVENT, sync);
    return () => window.removeEventListener(AUTOMATIONS_CHANGED_EVENT, sync);
  }, []);

  function triggerAutomation(item: Automation) {
    if (inFlightRef.current.has(item.id)) {
      setNotice(t("Автоматизация «{{name}}» уже выполняется.", { name: item.name }));
      return;
    }
    const failAutomation = (reason: string) => {
      markAutomationError(item.id, reason);
      if (item.notifyOnStart !== false) {
        setNotice(t("Ошибка автоматизации «{{name}}»: {{reason}}", { name: item.name, reason }));
      }
    };
    const rawPrompt = item.prompt.trim();
    if (!rawPrompt) {
      failAutomation(t("Инструкция автоматизации пуста."));
      return;
    }
    const fullPrompt =
      item.goalMode && !/(?:^|\s)\/goal(?:\s|$)/i.test(rawPrompt) ? `/goal ${rawPrompt}` : rawPrompt;
    if (item.projectId && !projects.some((project) => project.id === item.projectId)) {
      failAutomation(t("Привязанный проект был удалён. Обновите настройки автоматизации."));
      return;
    }
    const mode = item.chatMode ?? (item.targetChatId ? "existing" : "new_each_run");
    const existingChat =
      (mode === "existing" || mode === "reuse_new") && item.targetChatId
        ? chats.find((chat) => chat.id === item.targetChatId && !chat.archived)
        : undefined;
    if (mode === "existing" && !existingChat) {
      failAutomation(
        t("Выбранный чат не найден или находится в архиве. Выберите другой чат в настройках автоматизации."),
      );
      return;
    }
    const targetChatId = existingChat?.id ?? crypto.randomUUID();
    const targetProjectId = existingChat?.projectId ?? item.projectId ?? null;
    const targetProject = targetProjectId
      ? projects.find((project) => project.id === targetProjectId) ?? null
      : null;
    const cleanSnippet = rawPrompt.replace(/\s+/g, " ").trim();
    const autoChatTitle = `${t("Автоматизация")} — ${cleanSnippet}`.slice(0, 64);
    inFlightRef.current.add(item.id);
    setRunningIds([...inFlightRef.current]);
    const releaseInFlight = () => {
      if (inFlightRef.current.delete(item.id)) {
        setRunningIds([...inFlightRef.current]);
      }
    };
    markAutomationTriggered(item.id, targetChatId);
    if (item.notifyOnStart !== false) {
      setNotice(t("Запущена автоматизация «{{name}}»", { name: item.name }));
      if (notificationSettings.current.notifications) {
        void notifyChatFinished(item.name, t("Автоматизация запущена в фоне."), false, "auto:" + item.id).catch(
          () => {},
        );
      }
    }
    void Promise.resolve(
      send(undefined, true, undefined, undefined, {
        draft: fullPrompt,
        setDraft: () => {},
        files: [],
        setFiles: () => {},
        pendingLinks: [],
        setPendingLinks: () => {},
        selectedChat: existingChat ?? null,
        selectedChatId: targetChatId,
        selectedProject: targetProject,
        pendingChat: existingChat ? null : { id: targetChatId, projectId: targetProjectId, folderId: null },
        isCurrentChatRunning: false,
        composerMode: "send",
        setSelectedChatId: () => {},
        setDiffTarget: () => {},
        setProjectTab: () => {},
        planningEnabled: false,
        visualEnabled: false,
        documentEnabled: false,
        automationName: item.name,
        automationTitle: existingChat ? undefined : autoChatTitle,
        onAutomationError: (reason) => markAutomationError(item.id, reason),
        onAutomationFinished: releaseInFlight,
      }),
    ).finally(releaseInFlight);
  }

  const stateRef = useRef({
    shuttingDown,
    draftsReady,
    historyReady,
    resourceSchedulerReady,
    anyChatRunning,
    triggerAutomation,
  });
  stateRef.current = {
    shuttingDown,
    draftsReady,
    historyReady,
    resourceSchedulerReady,
    anyChatRunning,
    triggerAutomation,
  };
  const lastCheckAtRef = useRef(0);

  useEffect(() => {
    const checkDue = (force = false) => {
      const state = stateRef.current;
      if (
        state.shuttingDown ||
        !state.draftsReady ||
        !state.historyReady ||
        !state.resourceSchedulerReady ||
        state.anyChatRunning
      ) {
        return;
      }
      const now = Date.now();
      if (!force && now - lastCheckAtRef.current < 4_000) return;
      lastCheckAtRef.current = now;
      // Record runs missed beyond the grace window so stale jobs wait for user confirmation.
      const { items: freshItems, newlyMissed } = recordMissedAutomations(new Date(now));
      if (newlyMissed.length > 0) {
        setNotice(
          newlyMissed.length === 1
            ? t("Пропущена автоматизация «{{name}}». Откройте «Автоматизации», чтобы запустить или пропустить.", {
                name: newlyMissed[0].name,
              })
            : t("Пропущено автоматизаций: {{count}}. Откройте «Автоматизации», чтобы выбрать актуальные.", {
                count: newlyMissed.length,
              }),
        );
      }
      const due = freshItems
        .filter(
          (item) =>
            item.enabled &&
            item.nextRunAt &&
            !inFlightRef.current.has(item.id) &&
            new Date(item.nextRunAt).getTime() <= now,
        )
        .sort((a, b) => new Date(a.nextRunAt!).getTime() - new Date(b.nextRunAt!).getTime())[0];
      if (due) state.triggerAutomation(due);
    };

    let unlisten: (() => void) | undefined;
    let disposed = false;
    const hasTauri = "__TAURI_INTERNALS__" in window;

    if (hasTauri) {
      void listen<{ woke?: boolean }>("cosmocode-automation-tick", (event) => {
        checkDue(Boolean(event.payload?.woke));
      })
        .then((fn) => {
          if (disposed) fn();
          else unlisten = fn;
        })
        .catch(() => {});
    }

    const onVisibilityOrFocus = () => {
      if (document.visibilityState !== "hidden") checkDue(true);
    };
    window.addEventListener("focus", onVisibilityOrFocus);
    document.addEventListener("visibilitychange", onVisibilityOrFocus);

    // Fallback interval for non-Tauri environments (tests / web preview).
    // In Tauri, the native Rust Tokio ticker emits cosmocode-automation-tick even when minimized to tray.
    const fallbackTimer = hasTauri ? undefined : window.setInterval(() => checkDue(false), 20_000);

    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener("focus", onVisibilityOrFocus);
      document.removeEventListener("visibilitychange", onVisibilityOrFocus);
      if (fallbackTimer !== undefined) window.clearInterval(fallbackTimer);
    };
  }, []);

  return { automations, triggerAutomation, runningAutomationIds: runningIds };
}
