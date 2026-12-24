import { t } from "../i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isRunActive, recoverRun, type AgentRun } from "./chatLifecycle";
import {activeTransferCount} from "./transferActivity";

type StoredMessage = {
  id?: string;
  revisesMessageId?: string;
  supersededBy?: string;
  role: string;
  text: string;
  sentAt?: number;
  preview?: string;
  unloaded?: boolean;
  run?: AgentRun;
};
type StoredChat<M extends StoredMessage> = { id: string; messages: M[] };
/** Diff only dirty chats and preserve unloaded history placeholders. */
export function buildHistoryPatch<C extends StoredChat<StoredMessage>>(snapshot: C[], saved: C[]) {
  const metadata = (chat: C) => {
    const {messages,...meta}=chat;
    return meta;
  };
  const previous = new Map(saved.map((chat) => [chat.id, chat]));
  const order = snapshot.map((chat) => chat.id);
  const ids = new Set(order);
  const deleted = saved
    .filter((chat) => !ids.has(chat.id))
    .map((chat) => chat.id);
  const updates = snapshot.flatMap((chat) => {
    const before = previous.get(chat.id);
    if (before === chat) return [];
    const messages = chat.messages.flatMap((message, position) =>
      message.unloaded || before?.messages[position] === message ? [] : [{ position, message }],
    );
    return !before || messages.length || JSON.stringify(metadata(before)) !== JSON.stringify(metadata(chat))
      ? [{ id: chat.id, metadata: metadata(chat), messages }]
      : [];
  });
  const changedOrder = order.join("\0") !== saved.map((chat) => chat.id).join("\0");
  return { updates, deleted, order, changedOrder };
}

// Keep one newest pending state, not a queue of every streamed token.
export function useChatHistory<M extends StoredMessage, C extends StoredChat<M>>(
  normalize: (chats: C[]) => C[],
  beforeClose?: () => Promise<void>,
) {
  const [chats, setChats] = useState<C[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [shuttingDown, setShuttingDown] = useState(false);
  const saved = useRef<C[]>([]);
  const latest = useRef<C[]>([]);
  const pending = useRef<C[] | null>(null);
  const busy = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  const readyRef = useRef(false);
  readyRef.current = ready;
  const closeHandler = useRef(beforeClose);
  closeHandler.current = beforeClose;
  const idleWaiters = useRef<(() => void)[]>([]);
  const drain = useRef<() => Promise<void>>(async () => {});
  latest.current = chats;
  const exiting = useRef(false);
  const viewport = useRef<{ chatId: string | null; start: number; end: number; secondaryChatId?: string | null }>({
    chatId: null,
    start: 0,
    end: 0,
    secondaryChatId: null,
  });
  const evict = useRef<() => void>(() => {});
  evict.current = () => {
    const snapshot = latest.current;
    const baseline = new Map(saved.current.map((chat) => [chat.id, chat]));
    const indexed = new Map(snapshot.map(chat => [chat.id, chat]));
    let changed = false;
    const next = snapshot.map((chat) => {
      if (chat.messages.some((message) => message.run && isRunActive(message.run))) return chat;
      if (viewport.current.secondaryChatId && viewport.current.secondaryChatId === chat.id) return chat;
      let changedChat = false;
      const messages = chat.messages.map((message, index) => {
        const visible =
          viewport.current.chatId === chat.id &&
          index >= viewport.current.start &&
          index < viewport.current.end;
        if (visible || message.unloaded || baseline.get(chat.id)?.messages[index] !== message) return message;
        changed = changedChat = true;
        const preview =
          message.preview ??
          (message.role === "user" && message.text
            ? message.text.replace(/\s+/g, " ").trim().slice(0, 140)
            : undefined);
        return {
          id: message.id,
          role: message.role,
          revisesMessageId: message.revisesMessageId,
          supersededBy: message.supersededBy,
          ...(message.sentAt !== undefined ? { sentAt: message.sentAt } : {}),
          ...(preview ? { preview } : {}),
          text: "",
          unloaded: true,
        } as M;
      });
      return changedChat ? { ...chat, messages } : chat;
    });
    if (!changed) return;
    // Only saved, unchanged objects may be evicted. Dirty data always stays until persisted.
    const replacements = new Map(next.map((chat) => [chat.id, chat]));
    saved.current = saved.current.map((chat) => {
      const old = indexed.get(chat.id);
      const replacement = replacements.get(chat.id);
      return old && replacement && old !== replacement
        ? {
            ...chat,
            messages: chat.messages.map((message, index) =>
              old.messages[index] === message && replacement.messages[index]?.unloaded
                ? replacement.messages[index]
                : message,
            ),
          }
        : chat;
    });
    setChats((current) =>
      current.map((chat) => {
        if (chat.messages.some((message) => message.run && isRunActive(message.run))) return chat;
        const old = indexed.get(chat.id);
        const replacement = replacements.get(chat.id);
        if (!old || !replacement || old === replacement) return chat;
        return {
          ...chat,
          messages: chat.messages.map((message, index) =>
            old.messages[index] === message && replacement.messages[index]?.unloaded
              ? replacement.messages[index]
              : message,
          ),
        };
      }),
    );
  };
  const setViewport = useCallback(
    (chatId: string | null, start: number, end: number, secondaryChatId?: string | null) => {
      viewport.current = {
        chatId,
        start,
        end,
        secondaryChatId: secondaryChatId !== undefined ? secondaryChatId : viewport.current.secondaryChatId,
      };
      evict.current();
    },
    [],
  );
  const isExiting = useCallback(() => exiting.current, []);
  drain.current = async () => {
    if (busy.current || !pending.current) return;
    const snapshot = pending.current;
    pending.current = null;
    busy.current = true;
    const { updates, deleted, order, changedOrder } = buildHistoryPatch(snapshot,saved.current);
    try {
      if (updates.length || deleted.length || changedOrder)
        await invoke("save_history_patch", { chats: updates, deleted, order });
      saved.current = snapshot;
      if (!exiting.current) evict.current();
      if (mounted.current) setError("");
    } catch (reason) {
      // A later save compares against the last successful state, so nothing is dropped.
      if (mounted.current) setError(t("Не удалось сохранить историю: {{error}}", { error: String(reason) }));
      pending.current = latest.current;
    } finally {
      busy.current = false;
      idleWaiters.current.splice(0).forEach((resolve) => resolve());
      if (pending.current && mounted.current) {
        timer.current = setTimeout(() => {
          timer.current = undefined;
          void drain.current();
        }, 500);
      }
    }
  };
  useEffect(() => {
    mounted.current = true;
    let alive = true;
    void (async () => {
      let loaded = await invoke<C[] | null>("load_chat_history");
      if (loaded === null) {
        const legacy = JSON.parse(localStorage.getItem("photon-workspace-chats-v1") ?? "[]") as C[];
        await invoke("import_chat_history", { chats: legacy });
        loaded = await invoke<C[]>("load_chat_history");
      }
      if (!alive) return;
      saved.current = loaded ?? [];
      setChats(normalize(loaded ?? []));
      setReady(true);
    })().catch((reason) => {
      if (alive)
        setError(
          t("История не загружена; запись отключена, чтобы сохранить исходные данные. {{error}}", {
            error: String(reason),
          }),
        );
    });
    return () => {
      alive = false;
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);
  useEffect(() => {
    if (!ready) return;
    pending.current = chats;
    const previous = new Map(saved.current.map((chat) => [chat.id, chat]));
    const finished = chats.some((chat) => {
      const before = previous.get(chat.id);
      if (before === chat) return false;
      return chat.messages.some((message,index) => !message.unloaded && message.run && !isRunActive(message.run) && before?.messages[index] !== message);
    });
    if (finished) {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = undefined;
      }
      void drain.current();
    } else if (!timer.current && !busy.current)
      timer.current = setTimeout(() => {
        timer.current = undefined;
        void drain.current();
      }, 500);
  }, [chats, ready]);
  useEffect(() => {
    const flush = () => {
      pending.current = latest.current;
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = undefined;
      }
      void drain.current();
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const exit = async () => {
      if (exiting.current || disposed) return;
      exiting.current = true;
      setShuttingDown(true);
      try {
        if (!readyRef.current) throw new Error(t("Дождитесь загрузки истории перед выходом."));
        if(activeTransferCount()>0&&!window.confirm(t("При полном выходе загрузки остановятся. Чтобы продолжить их в фоне, закройте окно в трей. Всё равно выйти?")))throw new Error(t("Выход отменён. Загрузки продолжаются в фоне."));
        await closeHandler.current?.();
        // Force React to commit the final interrupted run and complete tool protocol.
        flushSync(() => setChats((current) => current));
        if (timer.current) {
          clearTimeout(timer.current);
          timer.current = undefined;
        }
        if (busy.current) await new Promise<void>((resolve) => idleWaiters.current.push(resolve));
        pending.current = latest.current;
        await drain.current();
        if (pending.current)
          throw new Error(t("Последние изменения не сохранены. Выход отменён; попробуйте ещё раз."));
        await invoke("complete_app_exit");
      } catch (reason) {
        if (mounted.current) {
          setError(String(reason));
          setShuttingDown(false);
        }
        exiting.current = false;
        await invoke("abort_app_exit").catch(() => {});
      }
    };
    void listen("cosmocode-exit-requested", () => {
      void exit();
    })
      .then(async (stop) => {
        if (disposed) {
          stop();
          return;
        }
        unlisten = stop;
        // A tray click during startup must not be lost before the listener was attached.
        if (await invoke<boolean>("shutdown_requested")) void exit();
      })
      .catch((reason) => {
        if (mounted.current)
          setError(t("Не удалось подключить сохранение при выходе: {{error}}", { error: String(reason) }));
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  const loadRange = useCallback(async (chat: C, start: number, end: number) => {
    const result = [...chat.messages];
    for (let offset = start; offset < end; offset += 30) {
      const limit = Math.min(end, offset + 30);
      if (!result.slice(offset, limit).some((message) => message.unloaded)) continue;
      const rows = await invoke<{ position: number; message: M }[]>("load_chat_messages", {
        chatId: chat.id,
        start: offset,
        end: limit,
      });
      for (const { position, message } of rows) {
        if (!result[position]?.unloaded) continue;
        const recovered =
          message.run && isRunActive(message.run) ? { ...message, run: recoverRun(message.run) } : message;
        result[position] = recovered as M;
        // Loading unchanged data is not a new write. Interrupted runs still get saved.
        if (recovered === message)
          saved.current = saved.current.map((item) =>
            item.id === chat.id
              ? {
                  ...item,
                  messages: item.messages.map((old, index) =>
                    index === position && old.unloaded ? message : old,
                  ),
                }
              : item,
          );
      }
    }
    if (result.slice(start, end).some((message) => message.unloaded))
      throw new Error(t("Часть истории не загружена. Запрос модели отменён, чтобы не потерять контекст."));
    if (mounted.current)
      setChats((current) =>
        current.map((item) =>
          item.id === chat.id
            ? {
                ...item,
                messages: item.messages.map((old, index) =>
                  old.unloaded && result[index] && !result[index].unloaded ? result[index] : old,
                ),
              }
            : item,
        ),
      );
    return result;
  }, []);
  const flush = useCallback(async () => {
    if (!readyRef.current) throw new Error(t("Дождитесь загрузки истории перед выходом."));
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = undefined;
    }
    if (busy.current) await new Promise<void>((resolve) => idleWaiters.current.push(resolve));
    pending.current = latest.current;
    await drain.current();
    if (pending.current)
      throw new Error(t("Последние изменения не сохранены. Выход отменён; попробуйте ещё раз."));
  }, []);
  return [chats, setChats, ready, error, loadRange, setViewport, isExiting, shuttingDown, flush] as const;
}
