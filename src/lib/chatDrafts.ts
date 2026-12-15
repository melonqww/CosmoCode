import { useCallback, useEffect, useRef, useState, type SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n";
type Draft = { text: string; links: string[]; files: File[] };
type SavedDraft = Pick<Draft, "text" | "links">;
type StoredFile = { name: string; mime: string; lastModified: number; data: string };
async function encodeFile(file: File): Promise<StoredFile> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 8192)
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  return { name: file.name, mime: file.type, lastModified: file.lastModified, data: btoa(binary) };
}
function decodeFile(file: StoredFile) {
  return new File([Uint8Array.from(atob(file.data), (character) => character.charCodeAt(0))], file.name, {
    type: file.mime,
    lastModified: file.lastModified,
  });
}
const empty = (): Draft => ({ text: "", links: [], files: [] });
export function useChatDrafts(key: string) {
  const store = useRef(new Map<string, Draft>());
  const dirty = useRef(new Map<string, Draft>());
  const dirtyFiles = useRef(new Map<string, File[]>());
  const loadedFiles = useRef(new Set<string>());
  const loadingFiles = useRef(new Map<string, Promise<StoredFile[]>>());
  const modified = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef<Promise<void> | null>(null);
  const [revision, setRevision] = useState(0);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [ready, setReady] = useState(false),
    [error, setError] = useState("");
  const mounted = useRef(true);
  const flush = useCallback(async () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (inFlight.current) return inFlight.current;
    const save = (async () => {
      while (dirty.current.size) {
        const [draftKey, snapshot] = dirty.current.entries().next().value!;
        try {
          const changedFiles = dirtyFiles.current.get(draftKey);
          const files: StoredFile[] | null = changedFiles === snapshot.files ? [] : null;
          if (files) for (const file of snapshot.files) files.push(await encodeFile(file));
          await invoke("save_chat_draft", {
            key: draftKey,
            text: snapshot.text,
            links: snapshot.links,
            files,
          });
          if (changedFiles === snapshot.files && dirtyFiles.current.get(draftKey) === changedFiles)
            dirtyFiles.current.delete(draftKey);
        } catch (reason) {
          if (mounted.current)
            setError(t("Не удалось сохранить черновик: {{error}}", { error: String(reason) }));
          throw reason;
        }
        if (dirty.current.get(draftKey) === snapshot) dirty.current.delete(draftKey);
      }
      if (mounted.current) setError("");
    })();
    inFlight.current = save;
    try {
      await save;
    } finally {
      if (inFlight.current === save) inFlight.current = null;
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    let active = true;
    void invoke<Record<string, SavedDraft>>("load_chat_drafts")
      .then((saved) => {
        if (!active) return;
        for (const [draftKey, draft] of Object.entries(saved))
          if (!modified.current.has(draftKey))
            store.current.set(draftKey, { ...draft, files: store.current.get(draftKey)?.files ?? [] });
        setRevision((value) => value + 1);
        setReady(true);
      })
      .catch((reason) => {
        if (active) {
          setError(t("Не удалось загрузить черновики: {{error}}", { error: String(reason) }));
          setReady(false);
        }
      });
    const save = () => {
      void flush().catch(() => {});
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") save();
    };
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      active = false;
      mounted.current = false;
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", hidden);
      save();
    };
  }, [flush, loadAttempt]);
  useEffect(() => {
    if (!ready || loadedFiles.current.has(key)) return;
    let active = true;
    let request = loadingFiles.current.get(key);
    if (!request) {
      request = invoke<StoredFile[]>("load_draft_files", { key });
      loadingFiles.current.set(key, request);
    }
    void request
      .then((files) => {
        if (!active) return;
        if (!dirtyFiles.current.has(key)) {
          const previous = store.current.get(key) ?? empty();
          store.current.set(key, { ...previous, files: files.map(decodeFile) });
        }
        loadedFiles.current.add(key);
        setRevision((value) => value + 1);
      })
      .catch((reason) => {
        if (active) setError(t("Не удалось загрузить черновики: {{error}}", { error: String(reason) }));
      })
      .finally(() => {
        loadingFiles.current.delete(key);
      });
    return () => {
      active = false;
    };
  }, [key, ready, loadAttempt]);
  const updateForKey = useCallback(
    <K extends keyof Draft>(targetKey: string, field: K, value: SetStateAction<Draft[K]>) => {
      const previous = store.current.get(targetKey) ?? empty();
      const next = {
        ...previous,
        [field]:
          typeof value === "function" ? (value as (current: Draft[K]) => Draft[K])(previous[field]) : value,
      };
      store.current.set(targetKey, next);
      modified.current.add(targetKey);
      {
        if (field === "files") dirtyFiles.current.set(targetKey, next.files);
        dirty.current.set(targetKey, next);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          void flush().catch(() => {});
        }, 200);
      }
      setRevision((value) => value + 1);
    },
    [flush],
  );
  const update = useCallback(
    <K extends keyof Draft>(field: K, value: SetStateAction<Draft[K]>) => updateForKey(key, field, value),
    [key, updateForKey],
  );
  // Revision triggers a render after edits and hydration; the map keeps all chat drafts.
  void revision;
  const current = store.current.get(key) ?? empty();
  return {
    draft: current.text,
    pendingLinks: current.links,
    files: current.files,
    setDraft: useCallback((value: SetStateAction<string>) => update("text", value), [update]),
    setDraftForKey: useCallback(
      (targetKey: string, value: SetStateAction<string>) => updateForKey(targetKey, "text", value),
      [updateForKey],
    ),
    setPendingLinks: useCallback((value: SetStateAction<string[]>) => update("links", value), [update]),
    setFiles: useCallback((value: SetStateAction<File[]>) => update("files", value), [update]),
    ready: ready && loadedFiles.current.has(key),
    error,
    flush,
    retry: () => {
      setError("");
      setLoadAttempt((value) => value + 1);
    },
  };
}
