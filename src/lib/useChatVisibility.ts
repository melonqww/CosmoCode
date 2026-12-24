import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export function acknowledgeVisibleChat<T extends { id: string; hasUnreadCompletion?: boolean }>(chats: T[], visibleId: string | null): T[] {
  if (!visibleId || !chats.some(chat => chat.id === visibleId && chat.hasUnreadCompletion)) return chats;
  return chats.map(chat => chat.id === visibleId && chat.hasUnreadCompletion ? { ...chat, hasUnreadCompletion: false } : chat);
}

function browserActive() {
  return document.visibilityState !== "hidden" && document.hasFocus();
}

/** OS foreground state is authoritative: WebView focus can be false while its window is active. */
export function useChatVisibility(routeId: string | null) {
  const route = useRef(routeId);
  route.current = routeId;
  const [windowActive, setWindowActive] = useState(browserActive);
  const active = useRef(windowActive);
  const visibleChatRef = useRef<string | null>(null);
  visibleChatRef.current = windowActive ? routeId : null;
  const refreshRef = useRef<() => Promise<boolean>>(async () => active.current);

  useEffect(() => {
    let disposed = false, sequence = 0;
    let stop: (() => void) | undefined;
    let latest = Promise.resolve(active.current);
    const refresh = () => {
      const request = ++sequence;
      latest = (async () => {
        let focused = browserActive();
        if ("__TAURI_INTERNALS__" in window) {
          try {
            const native = await invoke<boolean>("completion_window_active");
            if (typeof native === "boolean") focused = native;
          } catch { /* Use DOM state if the native query is unavailable. */ }
        }
        if (disposed) return false;
        // A newer focus query supersedes this one; never decide from stale state.
        if (request !== sequence) return latest;
        const changed = active.current !== focused;
        active.current = focused;
        visibleChatRef.current = focused ? route.current : null;
        if (changed) setWindowActive(focused);
        return active.current;
      })();
      return latest;
    };
    refreshRef.current = refresh;
    const update = () => { void refresh(); };
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    // Clicking already selected chat content acknowledges it, not only its sidebar row.
    window.addEventListener("pointerdown", update, true);
    document.addEventListener("visibilitychange", update);
    if ("__TAURI_INTERNALS__" in window) {
      void getCurrentWindow().onFocusChanged(update).then(unlisten => {
        if (disposed) unlisten(); else stop = unlisten;
      }).catch(() => {});
    }
    void refresh();
    return () => {
      disposed = true;
      ++sequence;
      stop?.();
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      window.removeEventListener("pointerdown", update, true);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  const isChatVisible = async (chatId: string) => await refreshRef.current() && route.current === chatId;
  return { visibleChatRef, windowActive, isChatVisible };
}
