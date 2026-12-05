import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";

const keys = [
  "photon-workspace-projects-v1",
  "photon-workspace-settings-v1",
  "photon-project-modes-v1",
  "cosmocode-hardware-warning-dismissals-v1",
  "cosmocode.skill-commands.v1",
  "cosmocode.automations.v1",
  "cosmocode-language-v1",
];
let cache: Record<string, unknown> = {},
  ready = false,
  error = "",
  saving: Promise<void> | null = null;
const pending = new Map<string, unknown>();
const listeners = new Set<() => void>();
const native = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
function report(value: string) {
  error = value;
  listeners.forEach((listener) => listener());
}
export function workspaceError() {
  return error;
}
export function subscribeWorkspace(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export async function initializeWorkspace() {
  if (!native()) {
    ready = true;
    return;
  }
  const legacy: Record<string, unknown> = {};
  for (const key of keys) {
    const text = localStorage.getItem(key);
    if (text !== null) legacy[key] = key === "cosmocode-language-v1" ? text : JSON.parse(text);
  }
  // A failed import/read never mounts App and cannot write empty defaults.
  cache = await invoke<Record<string, unknown>>("workspace_bootstrap", { legacy });
  // The native copy is durable and protected now; remove only credentials from the old WebView copy.
  try {
    const raw = localStorage.getItem("photon-workspace-settings-v1");
    if (raw) {
      const saved = JSON.parse(raw);
      const nativeSettings = cache["photon-workspace-settings-v1"] as {apiProvider?: typeof saved.apiProvider} | undefined;
      const nativeProvider = nativeSettings?.apiProvider;
      const credentialsMatch = (a: unknown, b: unknown) => !a || a === b;
      const legacyProviders = Object.entries(saved?.apiProvider?.providers ?? {});
      const safeToClear = saved?.apiProvider && nativeProvider &&
        credentialsMatch(saved.apiProvider.apiKey, nativeProvider.apiKey) &&
        legacyProviders.every(([id, entry]) => credentialsMatch((entry as {apiKey?:string})?.apiKey, nativeProvider.providers?.[id]?.apiKey));
      if (safeToClear) {
        if ("apiKey" in saved.apiProvider) saved.apiProvider.apiKey = "";
        for (const provider of Object.values(saved.apiProvider.providers ?? {})) {
          if (provider && typeof provider === "object" && "apiKey" in provider) (provider as {apiKey:string}).apiKey = "";
        }
        localStorage.setItem("photon-workspace-settings-v1", JSON.stringify(saved));
      }
    }
  } catch { /* Leave inaccessible or different legacy settings untouched. */ }
  ready = true;
}
export function readPreference<T>(key: string, initial: T): T {
  if (!native()) {
    try {
      const value = localStorage.getItem(key);
      return value === null
        ? initial
        : key === "cosmocode-language-v1"
          ? (value as T)
          : (JSON.parse(value) as T);
    } catch {
      return initial;
    }
  }
  if (!ready) throw new Error("Workspace storage is not ready");
  return key in cache ? (cache[key] as T) : initial;
}
async function drain() {
  try {
    while (pending.size) {
      const [key, value] = pending.entries().next().value!;
      await invoke("workspace_save", { key, value });
      if (pending.get(key) === value) pending.delete(key);
    }
    report("");
  } catch (reason) {
    report(String(reason));
    throw reason;
  }
}
export function flushPreferences(): Promise<void> {
  if (!native()) return Promise.resolve();
  if (!saving && pending.size)
    saving = drain().then(
      () => {
        saving = null;
        // A native completion and another edit may run in adjacent microtasks.
        // Transfer ownership to a fresh drain instead of stranding that edit.
        return pending.size ? flushPreferences() : undefined;
      },
      (reason) => { saving = null; throw reason; },
    );
  return saving ?? Promise.resolve();
}
const keyListeners = new Map<string, Set<(value: unknown) => void>>();
function notifyKey(key: string, value: unknown) {
  const subs = keyListeners.get(key);
  if (!subs) return;
  for (const listener of subs) listener(value);
}
export function writePreference(key: string, value: unknown): Promise<void> {
  if (!native()) {
    localStorage.setItem(key, key === "cosmocode-language-v1" ? String(value) : JSON.stringify(value));
    notifyKey(key, value);
    return Promise.resolve();
  }
  if (!ready) return Promise.reject(new Error("Workspace storage is not ready"));
  cache[key] = value;
  pending.set(key, value);
  notifyKey(key, value);
  return flushPreferences();
}
export function useWorkspaceValue<T>(key: string, initial: T, normalize?: (value: T) => T) {
  const [value, setValue] = useState<T>(() => {
    const saved = readPreference(key, initial);
    return normalize ? normalize(saved) : saved;
  });
  const previous = useRef(value);
  const normalizeRef = useRef(normalize);
  normalizeRef.current = normalize;
  useEffect(() => {
    let subs = keyListeners.get(key);
    if (!subs) {
      subs = new Set();
      keyListeners.set(key, subs);
    }
    const onExternal = (next: unknown) => {
      const resolved = normalizeRef.current ? normalizeRef.current(next as T) : (next as T);
      if (previous.current === resolved) return;
      previous.current = resolved;
      setValue(resolved);
    };
    subs.add(onExternal);
    return () => {
      subs?.delete(onExternal);
      if (subs && subs.size === 0) keyListeners.delete(key);
    };
  }, [key]);
  useEffect(() => {
    if (previous.current === value) return;
    previous.current = value;
    void writePreference(key, value).catch(() => {
      /* Persistent error banner; dirty values retained for retry. */
    });
  }, [key, value]);
  return [value, setValue] as const;
}
