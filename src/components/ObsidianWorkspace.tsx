import {isScopeExcluded, normalizedScopePath, pathWithinScope,type ScopedMaterialChat} from "../lib/agentAccess";
import type { HotkeyMap } from "../lib/hotkeys";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import obsidianLogo from "../assets/obsidian-logo.svg";
import { t } from "../i18n";
import type { LocalModel } from "../lib/localInference";
import { applyMarkdownWrap, detectWikilinkQuery } from "../lib/obsidianMarkdown";
import type { ApiProviderConfig } from "../types/workspace";
import { ObsidianMiniChat } from "./obsidian/ObsidianMiniChat";
import { ObsidianPreview } from "./obsidian/ObsidianPreview";
import { ObsidianProperties } from "./obsidian/ObsidianProperties";
import "./ObsidianWorkspace.css";

type ObsidianEntry = {
  name: string;
  relativePath: string;
  isDirectory: boolean;
  modified: number;
};

type ObsidianVaultListing = {
  vaultName: string;
  entries: ObsidianEntry[];
};

type ObsidianSearchHit = {
  name: string;
  relativePath: string;
  snippet: string;
};

type TreeNode = {
  name: string;
  relativePath: string;
  isDirectory: boolean;
  children: TreeNode[];
};

function buildTree(entries: ObsidianEntry[], pinned: Set<string>): TreeNode[] {
  const root: TreeNode = { name: "", relativePath: "", isDirectory: true, children: [] };
  const byPath = new Map<string, TreeNode>([["", root]]);
  for (const entry of entries) {
    const parts = entry.relativePath.split("/");
    const parentPath = parts.slice(0, -1).join("/");
    const parent = byPath.get(parentPath) ?? root;
    const node: TreeNode = {
      name: entry.isDirectory ? entry.name : entry.name.replace(/\.md$/i, ""),
      relativePath: entry.relativePath,
      isDirectory: entry.isDirectory,
      children: [],
    };
    parent.children.push(node);
    if (entry.isDirectory) byPath.set(entry.relativePath, node);
  }
  const sortChildren = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      const ap = pinned.has(a.relativePath) ? 1 : 0;
      const bp = pinned.has(b.relativePath) ? 1 : 0;
      if (ap !== bp) return bp - ap;
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });
    for (const child of nodes) {
      if (child.children.length > 0) sortChildren(child.children);
    }
  };
  sortChildren(root.children);
  return root.children;
}

type ContextMenuState = {
  x: number;
  y: number;
  relativePath: string;
  name: string;
  isDirectory: boolean;
};

type DeleteConfirmState = {
  relativePath: string;
  name: string;
  isDirectory: boolean;
};

function nextUntitledPath(entries: ObsidianEntry[], folderPrefix: string): string {
  const existing = new Set(entries.map((e) => e.relativePath.toLowerCase()));
  const base = t("Без названия");
  const prefix = folderPrefix ? `${folderPrefix}/` : "";
  let candidate = `${prefix}${base}.md`;
  let counter = 2;
  while (existing.has(candidate.toLowerCase())) {
    candidate = `${prefix}${base} ${counter}.md`;
    counter += 1;
  }
  return candidate;
}

type ObsidianWorkspaceProps = {
  active?: boolean;
  materialChats?: ScopedMaterialChat[];
  agentExclusions?:string[];
  onAgentExclusionsChange?:(paths:string[])=>void;
  accessBusy?:boolean;
  onAccessBusyChange?:(busy:boolean)=>void;
  vaultPath?: string | null;
  onVaultChange: (path: string | null) => void;
  localModels?: LocalModel[];
  apiProvider?: ApiProviderConfig;
  defaultModel?: string;
  modelContexts?: Record<string, number>;
  defaultContext?: number;
  effort?: string;
  hotkeys?: HotkeyMap;
};

export function ObsidianWorkspace({
  active = true,
  materialChats = [],
  agentExclusions=[],onAgentExclusionsChange,accessBusy=false,onAccessBusyChange,
  vaultPath,
  onVaultChange,
  localModels = [],
  apiProvider,
  defaultModel = "",
  modelContexts,
  defaultContext,
  effort = "Среднее",
  hotkeys,
}: ObsidianWorkspaceProps) {
  const vaultRevision = useRef({path:vaultPath,version:0});
  if(vaultRevision.current.path!==vaultPath) vaultRevision.current={path:vaultPath,version:vaultRevision.current.version+1};
  const vaultListingRequest = useRef(0);
  const [vaultName, setVaultName] = useState("Obsidian");
  const [chatHidden, setChatHidden] = useState(false);
  const [entries, setEntries] = useState<ObsidianEntry[]>([]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState("");
  const [searchHits, setSearchHits] = useState<ObsidianSearchHit[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [editorVault,setEditorVault] = useState(vaultPath);
  const [conflict, setConflict] = useState<{path:string;fresh:string}|null>(null);
  const [chatVaults, setChatVaults] = useState<Record<string,string>>({});
  const [miniBusy,setMiniBusy]=useState<Record<string,boolean>>({});
  const anyMiniBusy=Object.values(miniBusy).some(Boolean);
  useEffect(()=>onAccessBusyChange?.(anyMiniBusy),[anyMiniBusy,onAccessBusyChange]);
  useEffect(() => { if(vaultPath) setChatVaults(current => current[vaultPath]===vaultName ? current : {...current,[vaultPath]:vaultName}); }, [vaultPath,vaultName]);
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [creatingFolderParent, setCreatingFolderParent] = useState("");
  const [newFolderName, setNewFolderName] = useState("");
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renamingIsDir, setRenamingIsDir] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [pointerDrag, setPointerDrag] = useState<{
    path: string;
    name: string;
    isDirectory: boolean;
    startX: number;
    startY: number;
    x: number;
    y: number;
    active: boolean;
  } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const dropTargetRef = useRef<string | null>(null);
  dropTargetRef.current = dropTarget;
  const suppressClickUntilRef = useRef(0);
  const [pinnedPaths, setPinnedPaths] = useState<string[]>([]);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmState | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const saveTimerRef = useRef<number | undefined>(undefined);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [wikiSuggest, setWikiSuggest] = useState<{ start: number; query: string; active: number } | null>(
    null,
  );

  useEffect(() => {
    if (!vaultPath) {
      setPinnedPaths([]);
      return;
    }
    try {
      const raw = window.localStorage.getItem(`obsidian-pinned:${vaultPath}`);
      const parsed = raw ? JSON.parse(raw) : [];
      setPinnedPaths(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []);
    } catch {
      setPinnedPaths([]);
    }
  }, [vaultPath]);

  const updatePinned = useCallback(
    (updater: (prev: string[]) => string[]) => {
      setPinnedPaths((prev) => {
        const next = updater(prev);
        if (vaultPath) {
          try {
            window.localStorage.setItem(`obsidian-pinned:${vaultPath}`, JSON.stringify(next));
          } catch {
            // ignore storage errors
          }
        }
        return next;
      });
    },
    [vaultPath],
  );

  const togglePin = useCallback(
    (relativePath: string) => {
      updatePinned((prev) =>
        prev.includes(relativePath) ? prev.filter((p) => p !== relativePath) : [...prev, relativePath],
      );
    },
    [updatePinned],
  );

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!active || !vaultPath || !selectedPath || deleteConfirm || renamingPath) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Delete") return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      const parts = selectedPath.split("/");
      const name = (parts[parts.length - 1] ?? selectedPath).replace(/\.md$/i, "");
      setDeleteConfirm({ relativePath: selectedPath, name, isDirectory: false });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, vaultPath, selectedPath, deleteConfirm, renamingPath]);

  const loadVault = useCallback(async (root: string) => {
    const revision=vaultRevision.current.version;
    const request=++vaultListingRequest.current;
    setError("");
    try {
      const listing = await invoke<ObsidianVaultListing>("obsidian_list_vault", { root });
      if(vaultRevision.current.path!==root || vaultRevision.current.version!==revision || vaultListingRequest.current!==request) return;
      setVaultName(listing.vaultName);
      setEntries(listing.entries);
    } catch (reason) {
      if(vaultRevision.current.path===root && vaultRevision.current.version===revision && vaultListingRequest.current===request) setError(String(reason));
    }
  }, []);

  useEffect(() => {
    setSelectedPath(null);setContent("");setSavedContent("");setConflict(null);setEditorVault(vaultPath);setEntries([]);setSearchHits([]);
    setVaultName(vaultPath?.replace(/\\/g,"/").split("/").filter(Boolean).pop() || "Obsidian");
    if (!vaultPath) {
      setEntries([]);
      setSelectedPath(null);
      return;
    }
    void loadVault(vaultPath);
  }, [vaultPath, loadVault]);

  useEffect(() => {
    if (!vaultPath || !query.trim()) {
      setSearchHits([]);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      void invoke<ObsidianSearchHit[]>("obsidian_search_vault", {
        root: vaultPath,
        query: query.trim(),
      })
        .then((hits) => {
          if (alive) setSearchHits(hits);
        })
        .catch((reason) => {
          if (alive) setError(String(reason));
        });
    }, 180);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [vaultPath, query]);

  const selectedPathRef = useRef<string | null>(selectedPath);
  selectedPathRef.current = selectedPath;
  const openSeqRef = useRef(0);
  const latestEdit = useRef({vaultPath:editorVault,selectedPath,content,savedContent,conflict});
  latestEdit.current={vaultPath:editorVault,selectedPath,content,savedContent,conflict};
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const draftKey = (root:string,path:string) => `cosmocode.obsidian-note-draft:${JSON.stringify([root,path])}`;
  useEffect(()=>{
    if(!editorVault || !selectedPath) return;
    try {
      if(content===savedContent) window.localStorage.removeItem(draftKey(editorVault,selectedPath));
      else window.localStorage.setItem(draftKey(editorVault,selectedPath),JSON.stringify({content,base:savedContent}));
    } catch {setError(t("Не удалось сохранить резервный черновик заметки. Дождитесь сохранения на диск."));}
  },[editorVault,selectedPath,content,savedContent]);
  const saveNote = useCallback((root:string,path:string,text:string) => {
    const write = writes.current.catch(()=>{}).then(()=>invoke<string>("obsidian_write_note",{root,relativePath:path,content:text}));
    writes.current=write;
    return write;
  }, []);
  useEffect(()=>()=>{
    const edit=latestEdit.current;
    if(edit.vaultPath && edit.selectedPath && edit.content!==edit.savedContent && !edit.conflict)
      void saveNote(edit.vaultPath,edit.selectedPath,edit.content).catch(error=>console.error("Obsidian pending save:",error));
  },[saveNote]);

  // Automatic save with short debounce
  useEffect(() => {
    if (!vaultPath || editorVault!==vaultPath || !selectedPath || content === savedContent || conflict) return;
    if (saveTimerRef.current !== undefined) window.clearTimeout(saveTimerRef.current);
    const targetPath = selectedPath;
    const targetContent = content;
    setSaving(true);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = undefined;
      void saveNote(vaultPath, targetPath, targetContent)
        .then(() => {
          if (selectedPathRef.current === targetPath && latestEdit.current.vaultPath===vaultPath) {
            setSavedContent(targetContent);
          }
        })
        .catch((reason) => {
          setError(String(reason));
        })
        .finally(() => {
          if (selectedPathRef.current === targetPath && latestEdit.current.vaultPath===vaultPath) {
            setSaving(false);
          }
        });
    }, 350);
    return () => {
      if (saveTimerRef.current !== undefined) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = undefined;
      }
    };
  }, [vaultPath, editorVault, selectedPath, content, savedContent, conflict, saveNote]);

  const flushPendingSave = useCallback(async () => {
    if (saveTimerRef.current !== undefined) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = undefined;
    }
    if (!vaultPath || editorVault!==vaultPath || !selectedPath || content === savedContent) return;
    if (conflict) throw new Error(t("Сначала выберите версию заметки: есть несохранённые правки и изменения на диске."));
    const targetPath = selectedPath;
    const targetContent = content;
    await saveNote(vaultPath, targetPath, targetContent);
    if (selectedPathRef.current === targetPath && latestEdit.current.vaultPath===vaultPath) {
      setSavedContent(targetContent);
      setSaving(false);
    }
  }, [vaultPath, editorVault, selectedPath, content, savedContent, conflict, saveNote]);

  const openNote = useCallback(
    async (relativePath: string) => {
      if (!vaultPath) return;
      const seq = ++openSeqRef.current;
      const revision = vaultRevision.current.version;
      setError("");
      try {
        await flushPendingSave();
        if(vaultRevision.current.path!==vaultPath || vaultRevision.current.version!==revision) return;
        const text = await invoke<string>("obsidian_read_note", {
          root: vaultPath,
          relativePath,
        });
        if (openSeqRef.current !== seq || vaultRevision.current.path!==vaultPath || vaultRevision.current.version!==revision) return;
        let draft:{content:string;base:string}|null=null;
        try {
          const saved=JSON.parse(window.localStorage.getItem(draftKey(vaultPath,relativePath))??"null");
          if(typeof saved?.content==="string" && typeof saved?.base==="string") draft=saved;
        } catch { /* The original note remains available even if recovery storage is unavailable. */ }
        setSelectedPath(relativePath);
        setContent(draft?.content ?? text);
        setSavedContent(text);
        setConflict(draft && draft.content!==text && draft.base!==text ? {path:relativePath,fresh:text} : null);
        setSaving(false);
      } catch (reason) {
        if (openSeqRef.current === seq && vaultRevision.current.path===vaultPath && vaultRevision.current.version===revision) setError(String(reason));
      }
    },
    [vaultPath, flushPendingSave],
  );

  async function chooseVault() {
    try {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        title: t("Выберите папку Obsidian Vault"),
      });
      if (typeof picked === "string") {
        await flushPendingSave();
        setSelectedPath(null);
        setContent("");
        setSavedContent("");
        onVaultChange(picked);
      }
    } catch (reason) {
      setError(String(reason));
    }
  }

  async function createInstantNote(folderPrefix = "") {
    if (!vaultPath || busy) return;
    setBusy(true);
    setError("");
    try {
      await flushPendingSave();
      const relPath = nextUntitledPath(entries, folderPrefix);
      const parts = relPath.split("/");
      const title = (parts[parts.length - 1] ?? relPath).replace(/\.md$/i, "");
      const initial = `# ${title}\n\n`;
      const createdPath = await invoke<string>("obsidian_write_note", {
        root: vaultPath,
        relativePath: relPath,
        content: initial,
      });
      if (folderPrefix) {
        setCollapsed((c) => ({ ...c, [folderPrefix]: false }));
      }
      await loadVault(vaultPath);
      setSelectedPath(createdPath);
      setContent(initial);
      setSavedContent(initial);
      setMode("edit");
      setRenamingPath(createdPath);
      setRenamingIsDir(false);
      setRenameDraft(title);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function createFolder(event: React.FormEvent) {
    event.preventDefault();
    if (!vaultPath || !newFolderName.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const folderRel = creatingFolderParent
        ? `${creatingFolderParent}/${newFolderName.trim()}`
        : newFolderName.trim();
      await invoke<string>("obsidian_create_folder", {
        root: vaultPath,
        relativePath: folderRel,
      });
      if (creatingFolderParent) {
        setCollapsed((c) => ({ ...c, [creatingFolderParent]: false }));
      }
      setCreatingFolder(false);
      setCreatingFolderParent("");
      setNewFolderName("");
      await loadVault(vaultPath);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  function remapPathAfterMove(path: string, fromPath: string, toPath: string): string {
    if (path === fromPath) return toPath;
    if (path.startsWith(`${fromPath}/`)) return `${toPath}${path.slice(fromPath.length)}`;
    return path;
  }

  function remapAgentExclusions(from:string,to:string){
    if(!vaultPath||!onAgentExclusionsChange)return;
    const root=vaultPath.replace(/[\\/]+$/,"");const oldPath=root+"/"+from;const nextPath=root+"/"+to;
    const updated=agentExclusions.map(path=>pathWithinScope(oldPath,path)?nextPath+path.replace(/\\/g,"/").slice(oldPath.replace(/\\/g,"/").length):path);
    if(isScopeExcluded(oldPath,agentExclusions)&&!isScopeExcluded(nextPath,updated))updated.push(nextPath);
    if(updated.some((path,i)=>path!==agentExclusions[i])||updated.length!==agentExclusions.length)onAgentExclusionsChange(updated);
  }
  async function commitRename(oldPath: string, isDir: boolean) {
    setRenamingPath(null);
    if (!vaultPath || ((accessBusy||anyMiniBusy)&&agentExclusions.length)) return;
    const trimmed = renameDraft.trim().replace(/[\\/]/g, "");
    if (!trimmed) return;
    const parts = oldPath.split("/");
    const parent = parts.slice(0, -1).join("/");
    const targetName = isDir ? trimmed : `${trimmed}.md`;
    const nextPath = parent ? `${parent}/${targetName}` : targetName;
    if (nextPath === oldPath) return;
    setError("");
    try {
      await flushPendingSave();
      const moved = await invoke<string>("obsidian_move_entry", {
        root: vaultPath,
        fromPath: oldPath,
        toPath: nextPath,
      });
      remapAgentExclusions(oldPath,moved);
      if (selectedPath) {
        const remapped = remapPathAfterMove(selectedPath, oldPath, moved);
        if (remapped !== selectedPath) setSelectedPath(remapped);
      }
      updatePinned((prev) => prev.map((p) => remapPathAfterMove(p, oldPath, moved)));
      await loadVault(vaultPath);
    } catch (reason) {
      setError(String(reason));
    }
  }

  const moveEntryToFolder = useCallback(
    async (entryPath: string, targetFolder: string) => {
      if (!vaultPath || ((accessBusy||anyMiniBusy)&&agentExclusions.length)) return;
      if (targetFolder === entryPath || targetFolder.startsWith(`${entryPath}/`)) return;
      const parts = entryPath.split("/");
      const baseName = parts[parts.length - 1] ?? entryPath;
      const nextPath = targetFolder ? `${targetFolder}/${baseName}` : baseName;
      if (nextPath === entryPath) return;
      setError("");
      try {
        await flushPendingSave();
        const moved = await invoke<string>("obsidian_move_entry", {
          root: vaultPath,
          fromPath: entryPath,
          toPath: nextPath,
        });
        remapAgentExclusions(entryPath,moved);
        if (selectedPath) {
          const remapped = remapPathAfterMove(selectedPath, entryPath, moved);
          if (remapped !== selectedPath) setSelectedPath(remapped);
        }
        updatePinned((prev) => prev.map((p) => remapPathAfterMove(p, entryPath, moved)));
        if (targetFolder) setCollapsed((c) => ({ ...c, [targetFolder]: false }));
        await loadVault(vaultPath);
      } catch (reason) {
        setError(String(reason));
      }
    },
    [vaultPath, flushPendingSave, selectedPath, updatePinned, loadVault,agentExclusions,onAgentExclusionsChange,accessBusy,anyMiniBusy],
  );

  useEffect(() => {
    if (!pointerDrag?.active) {
      document.body.classList.remove("obsidian-dragging");
      return;
    }
    window.getSelection()?.removeAllRanges();
    document.body.classList.add("obsidian-dragging");
    return () => {
      document.body.classList.remove("obsidian-dragging");
    };
  }, [pointerDrag?.active]);

  useEffect(() => {
    if (!pointerDrag) return;
    const handleMove = (event: PointerEvent) => {
      const dx = event.clientX - pointerDrag.startX;
      const dy = event.clientY - pointerDrag.startY;
      const active = pointerDrag.active || Math.hypot(dx, dy) > 5;
      setPointerDrag((curr) => (curr ? { ...curr, x: event.clientX, y: event.clientY, active } : null));
      if (!active) return;
      const el = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null;
      const folderEl = el?.closest("[data-obsidian-folder]") as HTMLElement | null;
      const folderPath = folderEl?.dataset.obsidianFolder;
      if (folderPath) {
        if (folderPath === pointerDrag.path || folderPath.startsWith(`${pointerDrag.path}/`)) {
          setDropTarget(null);
        } else {
          setDropTarget(folderPath);
        }
        return;
      }
      const rootEl = el?.closest("[data-obsidian-root]") as HTMLElement | null;
      setDropTarget(rootEl ? "__root__" : null);
    };
    const handleUp = () => {
      const target = dropTargetRef.current;
      if (pointerDrag.active) {
        suppressClickUntilRef.current = Date.now() + 250;
        if (target) {
          void moveEntryToFolder(pointerDrag.path, target === "__root__" ? "" : target);
        }
      }
      setPointerDrag(null);
      setDropTarget(null);
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
    };
  }, [pointerDrag, moveEntryToFolder]);

  async function performDeleteEntry(target: DeleteConfirmState) {
    if (!vaultPath || busy) return;
    setBusy(true);
    setError("");
    try {
      if (saveTimerRef.current !== undefined) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = undefined;
      }
      await invoke("obsidian_delete_entry", { root: vaultPath, relativePath: target.relativePath });
      if (
        selectedPath &&
        (selectedPath === target.relativePath || selectedPath.startsWith(`${target.relativePath}/`))
      ) {
        setSelectedPath(null);
        setContent("");
        setSavedContent("");
      }
      updatePinned((prev) =>
        prev.filter((p) => p !== target.relativePath && !p.startsWith(`${target.relativePath}/`)),
      );
      setDeleteConfirm(null);
      await loadVault(vaultPath);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  const pinnedSet = useMemo(() => new Set(pinnedPaths), [pinnedPaths]);
  const tree = useMemo(() => buildTree(entries, pinnedSet), [entries, pinnedSet]);

  const noteEntries = useMemo(
    () =>
      entries
        .filter((e) => !e.isDirectory)
        .map((e) => ({ name: e.name.replace(/\.md$/i, ""), relativePath: e.relativePath })),
    [entries],
  );

  const wikiMatches = useMemo(() => {
    if (!wikiSuggest) return [];
    const q = wikiSuggest.query.trim().toLowerCase();
    return noteEntries
      .filter((n) => !q || n.name.toLowerCase().includes(q) || n.relativePath.toLowerCase().includes(q))
      .slice(0, 8);
  }, [wikiSuggest, noteEntries]);

  useEffect(() => {
    if (!vaultPath) return;
    const onVaultChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string; root?: string }>).detail;
      const identity=(root:string)=>root.replace(/\\/g,"/").replace(/\/+$/,"").toLowerCase();
      if(detail?.root && identity(detail.root)!==identity(vaultPath)) return;
      void loadVault(vaultPath);
      if (detail?.path && selectedPath && detail.path.toLowerCase() === selectedPath.toLowerCase()) {
        if(saveTimerRef.current !== undefined) {window.clearTimeout(saveTimerRef.current);saveTimerRef.current=undefined;}
        const path=selectedPath;
        const revision=vaultRevision.current.version;
        const refresh=++openSeqRef.current;
        void invoke<string>("obsidian_read_note", { root: vaultPath, relativePath: selectedPath })
          .then((fresh) => {
            const edit=latestEdit.current;
            if(edit.vaultPath!==vaultPath || edit.selectedPath!==path || vaultRevision.current.version!==revision || openSeqRef.current!==refresh) return;
            if(edit.content!==edit.savedContent) {
              setConflict({path,fresh});setSaving(false);return;
            }
            setContent(fresh);
            setSavedContent(fresh);
          })
          .catch(() => {});
      }
    };
    window.addEventListener("cosmocode-obsidian-changed", onVaultChanged);
    return () => window.removeEventListener("cosmocode-obsidian-changed", onVaultChanged);
  }, [vaultPath, selectedPath, loadVault]);

  function applyToolbarFormat(prefix: string, suffix: string, placeholder: string) {
    if (mode !== "edit") setMode("edit");
    const el = textareaRef.current;
    if (!el) {
      setContent((prev) => `${prev}${prefix}${placeholder}${suffix}`);
      return;
    }
    const start = el.selectionStart ?? content.length;
    const end = el.selectionEnd ?? content.length;
    const scrollPositions: {element: HTMLElement; top: number; left: number}[] = [];
    for (let node: HTMLElement | null = el; node; node = node.parentElement) {
      scrollPositions.push({element: node, top: node.scrollTop, left: node.scrollLeft});
    }
    const { nextText, nextStart, nextEnd } = applyMarkdownWrap(content, start, end, prefix, suffix, placeholder);
    setContent(nextText);
    window.requestAnimationFrame(() => {
      el.focus({preventScroll: true});
      el.setSelectionRange(nextStart, nextEnd);
      for (const position of scrollPositions) {
        position.element.scrollTop = position.top;
        position.element.scrollLeft = position.left;
      }
    });
  }

  function insertWikilink(noteName: string) {
    if (!wikiSuggest) return;
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? wikiSuggest.start + 2 + wikiSuggest.query.length;
    const before = content.slice(0, wikiSuggest.start);
    const after = content.slice(cursor);
    const inserted = `[[${noteName}]]`;
    const next = before + inserted + after;
    const nextPos = before.length + inserted.length;
    setContent(next);
    setWikiSuggest(null);
    window.requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(nextPos, nextPos);
    });
  }

  async function openWikilink(target: string) {
    if (!vaultPath) return;
    const clean = target.split("#")[0].trim().replace(/\.md$/i, "");
    if (!clean) return;
    const exact = noteEntries.find(
      (n) =>
        n.relativePath.replace(/\.md$/i, "").toLowerCase() === clean.toLowerCase() ||
        n.name.toLowerCase() === clean.toLowerCase(),
    );
    if (exact) {
      await openNote(exact.relativePath);
      return;
    }
    try {
      const created = await invoke<string>("obsidian_write_note", {
        root: vaultPath,
        relativePath: `${clean}.md`,
        content: `# ${clean}\n\n`,
      });
      await loadVault(vaultPath);
      await openNote(created);
    } catch (reason) {
      setError(String(reason));
    }
  }

  async function attachImageToNote(file: File) {
    if (!vaultPath) return;
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(new Error(t("Не удалось прочитать изображение")));
        reader.readAsDataURL(file);
      });
      const assetPath = await invoke<string>("obsidian_save_asset", {
        root: vaultPath,
        filename: file.name || "image.png",
        dataBase64: dataUrl,
      });
      applyToolbarFormat(`![[${assetPath}]]`, "", "");
    } catch (reason) {
      setError(String(reason));
    }
  }

  if (!vaultPath) {
    return (
      <section className="obsidian-workspace" style={active ? undefined : {display:"none"}}>
        <div className="obsidian-connect-empty">
          <img src={obsidianLogo} alt="" aria-hidden="true" />
          <h2>{t("Подключите Obsidian Vault")}</h2>
          <p>
            {t(
              "Выберите локальную папку вашего хранилища Obsidian, чтобы просматривать дерево заметок, искать по ним и создавать новые прямо в CosmoCode.",
            )}
          </p>
          <button type="button" className="obsidian-connect-btn" onClick={() => void chooseVault()}>
            {t("Выбрать папку Vault")}
          </button>
          {error && <p className="obsidian-error">{error}</p>}
        </div>
      </section>
    );
  }

  const openContextMenu = (event: React.MouseEvent, node: TreeNode) => {
    event.preventDefault();
    event.stopPropagation();
    const x = Math.min(event.clientX, window.innerWidth - 200);
    const y = Math.min(event.clientY, window.innerHeight - 190);
    setContextMenu({
      x: Math.max(8, x),
      y: Math.max(8, y),
      relativePath: node.relativePath,
      name: node.name,
      isDirectory: node.isDirectory,
    });
  };

  const beginPointerDrag = (event: React.PointerEvent, node: TreeNode) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest("input, .obsidian-dir-add")) return;
    setPointerDrag({
      path: node.relativePath,
      name: node.name,
      isDirectory: node.isDirectory,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      active: false,
    });
  };

  const renderNodes = (nodes: TreeNode[], depth: number): React.ReactNode =>
    nodes.map((node) => {
      const isPinned = pinnedSet.has(node.relativePath);
      const excluded=!!vaultPath&&isScopeExcluded(vaultPath+"/"+node.relativePath,agentExclusions);
      const isRenaming = renamingPath === node.relativePath;
      const isDraggingSelf = pointerDrag?.active && pointerDrag.path === node.relativePath;

      if (node.isDirectory) {
        const isCollapsed = !!collapsed[node.relativePath];
        const isDrop = dropTarget === node.relativePath;
        return (
          <div key={"dir:" + node.relativePath}>
            <div
              className={`obsidian-dir-wrap${isDrop ? " drop-target" : ""}${isDraggingSelf ? " dragging" : ""}`}
              data-obsidian-folder={node.relativePath}
              onPointerDown={(event) => {
                if (!isRenaming) beginPointerDrag(event, node);
              }}
              onContextMenu={(event) => openContextMenu(event, node)}
            >
              <button
                type="button"
                className="obsidian-tree-row"
                style={{ paddingLeft: 8 + depth * 14 }}
                aria-expanded={!isCollapsed}
                onClick={() => {
                  if (isRenaming || Date.now() < suppressClickUntilRef.current) return;
                  setCollapsed((current) => ({
                    ...current,
                    [node.relativePath]: !isCollapsed,
                  }));
                }}
              >
                <svg
                  className={`tree-chevron${isCollapsed ? "" : " expanded"}`}
                  viewBox="0 0 16 16"
                  aria-hidden="true"
                >
                  <path d="m6 4 4 4-4 4" />
                </svg>
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M1.5 3.5h4.3l1.4 1.5h7.3v7.5h-13z" />
                </svg>
                {isRenaming ? (
                  <input
                    className="obsidian-rename-input"
                    autoFocus
                    value={renameDraft}
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) => setRenameDraft(event.target.value)}
                    onBlur={() => void commitRename(node.relativePath, true)}
                    onKeyDown={(event) => {
                      event.stopPropagation();
                      if (event.key === "Enter") void commitRename(node.relativePath, true);
                      if (event.key === "Escape") setRenamingPath(null);
                    }}
                  />
                ) : (
                  <span>{node.name}</span>
                )}
                {excluded&&!isRenaming&&<small className="obsidian-agent-denied" title={t("Excluded from agent")} aria-label={t("Excluded from agent")}>&#8856;</small>}
                {isPinned && !isRenaming && (
                  <svg className="obsidian-pin-icon" viewBox="0 0 16 16" aria-label={t("Закреплено")}>
                    <path d="M8 1.6 9.9 5.5l4.3.6-3.1 3 .7 4.3L8 11.4l-3.8 2 .7-4.3-3.1-3 4.3-.6Z" />
                  </svg>
                )}
              </button>
              <button
                type="button"
                className="obsidian-dir-add"
                aria-label={t("Создать заметку в папке")}
                data-tooltip={t("Создать заметку в папке")}
                onClick={(event) => {
                  event.stopPropagation();
                  void createInstantNote(node.relativePath);
                }}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M8 3.5v9M3.5 8h9" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </button>
            </div>
            {!isCollapsed && renderNodes(node.children, depth + 1)}
          </div>
        );
      }

      return (
        <div
          key={node.relativePath}
          className={`obsidian-tree-row${selectedPath === node.relativePath ? " active" : ""}${isDraggingSelf ? " dragging" : ""}`}
          style={{ paddingLeft: 24 + depth * 14 }}
          onPointerDown={(event) => {
            if (!isRenaming) beginPointerDrag(event, node);
          }}
          onClick={() => {
            if (!isRenaming && Date.now() >= suppressClickUntilRef.current) {
              void openNote(node.relativePath);
            }
          }}
          onDoubleClick={() => {
            setRenamingPath(node.relativePath);
            setRenamingIsDir(false);
            setRenameDraft(node.name);
          }}
          onContextMenu={(event) => openContextMenu(event, node)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 2h6l3 3v9h-9zM9.5 2v3h3" />
          </svg>
          {isRenaming ? (
            <input
              className="obsidian-rename-input"
              autoFocus
              value={renameDraft}
              onClick={(event) => event.stopPropagation()}
              onChange={(event) => setRenameDraft(event.target.value)}
              onBlur={() => void commitRename(node.relativePath, renamingIsDir)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter") void commitRename(node.relativePath, renamingIsDir);
                if (event.key === "Escape") setRenamingPath(null);
              }}
            />
          ) : (
            <span title={`${node.relativePath} · ${t("Двойной клик — переименовать")}`}>{node.name}</span>
          )}
          {excluded&&!isRenaming&&<small className="obsidian-agent-denied" title={t("Excluded from agent")} aria-label={t("Excluded from agent")}>&#8856;</small>}
          {isPinned && !isRenaming && (
            <svg className="obsidian-pin-icon" viewBox="0 0 16 16" aria-label={t("Закреплено")}>
              <path d="M8 1.6 9.9 5.5l4.3.6-3.1 3 .7 4.3L8 11.4l-3.8 2 .7-4.3-3.1-3 4.3-.6Z" />
            </svg>
          )}
        </div>
      );
    });

  return (
    <section className="obsidian-workspace" style={active ? undefined : {display:"none"}}>
      <aside className="obsidian-sidebar">
        <div className="obsidian-vault-bar">
          <button
            type="button"
            className="obsidian-vault-title"
            data-tooltip={t("Открыть папку в проводнике")}
            title={`${vaultPath} — ${t("Открыть папку в проводнике")}`}
            onClick={() =>
              void invoke("obsidian_open_in_explorer", { root: vaultPath }).catch((e) => setError(String(e)))
            }
          >
            <img src={obsidianLogo} alt="" aria-hidden="true" />
            <strong>{vaultName}</strong>
          </button>
          <div className="obsidian-vault-actions">
            <button type="button" className="obsidian-icon-btn obsidian-chat-toggle" aria-label={t(chatHidden?"Показать чат":"Скрыть чат")} data-tooltip={t(chatHidden?"Показать чат":"Скрыть чат")} aria-pressed={!chatHidden} aria-controls="obsidian-mini-chat" onClick={()=>setChatHidden(hidden=>!hidden)}>
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 3.5h12a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H9L4.5 18v-3.5H4A1.5 1.5 0 0 1 2.5 13V5A1.5 1.5 0 0 1 4 3.5Z"/><path d={chatHidden?"M7 9h6M10 6v6":"M7 9h6"}/></svg>
            </button>
            <button
              type="button"
              className="obsidian-icon-btn"
              aria-label={t("Новая заметка")}
              data-tooltip={t("Новая заметка")}
              onClick={() => void createInstantNote("")}
            >
              <svg viewBox="0 0 16 16">
                <path d="M8 3v10M3 8h10" />
              </svg>
            </button>
            <button
              type="button"
              className="obsidian-icon-btn"
              aria-label={t("Новая папка")}
              data-tooltip={t("Новая папка")}
              onClick={() => {
                setCreatingFolderParent("");
                setCreatingFolder((v) => !v);
              }}
            >
              <svg viewBox="0 0 16 16">
                <path d="M1.5 3.5h4.3l1.4 1.5h7.3v7.5h-13zM8 7v3.5M6.25 8.75h3.5" />
              </svg>
            </button>
            <button
              type="button"
              className="obsidian-icon-btn"
              aria-label={t("Обновить")}
              data-tooltip={t("Обновить")}
              onClick={() => void loadVault(vaultPath)}
            >
              <svg viewBox="0 0 16 16">
                <path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7M13.5 2.5v3h-3" />
              </svg>
            </button>
            <button
              type="button"
              className="obsidian-icon-btn"
              aria-label={t("Сменить папку Vault")}
              data-tooltip={t("Сменить папку Vault")}
              onClick={() => void chooseVault()}
            >
              <svg viewBox="0 0 16 16">
                <path d="M2 5.5h12M5.5 2 2 5.5 5.5 9M14 10.5H2M10.5 7l3.5 3.5-3.5 3.5" />
              </svg>
            </button>
          </div>
        </div>

        <div className="obsidian-search-box">
          <input
            type="search"
            value={query}
            placeholder={t("Поиск по заметкам…")}
            aria-label={t("Поиск по заметкам…")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>

        {agentExclusions.length>0&&onAgentExclusionsChange&&<details className="obsidian-agent-exclusions">
          <summary>{t("Agent exclusions")} ({agentExclusions.length})</summary>
          {agentExclusions.map(path=><div key={path}><span title={path}>{pathWithinScope(vaultPath??"",path)?path.replace(/\\/g,"/").slice((vaultPath??"").replace(/\\/g,"/").length+1):path}</span><button type="button" disabled={accessBusy||anyMiniBusy} aria-label={t("Remove exclusion")} data-tooltip={t("Remove exclusion")} onClick={()=>onAgentExclusionsChange(agentExclusions.filter(item=>item!==path))}>&#215;</button></div>)}
        </details>}
        {creatingFolder && (
          <form className="obsidian-new-form" onSubmit={(event) => void createFolder(event)}>
            <input
              autoFocus
              value={newFolderName}
              placeholder={t("Название папки")}
              onChange={(event) => setNewFolderName(event.target.value)}
            />
            <div className="obsidian-new-actions">
              <button type="button" onClick={() => setCreatingFolder(false)}>
                {t("Отмена")}
              </button>
              <button type="submit" disabled={busy || !newFolderName.trim()}>
                {t("Создать")}
              </button>
            </div>
          </form>
        )}

        {error && <p className="obsidian-error">{error}</p>}
        {conflict && <div className="obsidian-error" role="alert">
          <p>{t("Заметка изменена на диске. Ваши несохранённые правки сохранены в редакторе. Выберите версию.")}</p>
          <button type="button" onClick={()=>setConflict(null)}>{t("Сохранить мои правки")}</button>
          <button type="button" onClick={()=>{setContent(conflict.fresh);setSavedContent(conflict.fresh);setConflict(null);}}>{t("Загрузить версию с диска")}</button>
        </div>}

        <div
          className={`obsidian-tree-scroll${dropTarget === "__root__" ? " drop-root" : ""}`}
          data-obsidian-root="1"
        >
          {query.trim() ? (
            searchHits.length === 0 ? (
              <p className="empty-list">{t("Совпадений нет")}</p>
            ) : (
              searchHits.map((hit) => (
                <button
                  key={hit.relativePath}
                  type="button"
                  className={`obsidian-search-hit${selectedPath === hit.relativePath ? " active" : ""}`}
                  onClick={() => void openNote(hit.relativePath)}
                >
                  <strong>{hit.name.replace(/\.md$/i, "")}</strong>
                  <small>{hit.snippet || hit.relativePath}</small>
                </button>
              ))
            )
          ) : tree.length === 0 ? (
            <p className="empty-list">{t("В этой папке пока нет .md заметок.")}</p>
          ) : (
            renderNodes(tree, 0)
          )}
        </div>
      </aside>

      <div className="obsidian-editor-pane">
        {selectedPath ? (
          <>
            <div className="obsidian-editor-bar">
              <span className="obsidian-note-path" title={selectedPath}>
                {selectedPath}
              </span>
              <div className="obsidian-editor-controls">
                <span className="obsidian-save-status">{saving ? t("Сохранение…") : t("Сохранено")}</span>
                <div className="obsidian-mode-switch" role="group">
                  <button
                    type="button"
                    className={mode === "edit" ? "active" : ""}
                    onClick={() => setMode("edit")}
                  >
                    {t("Редактор")}
                  </button>
                  <button
                    type="button"
                    className={mode === "preview" ? "active" : ""}
                    onClick={() => setMode("preview")}
                  >
                    {t("Просмотр")}
                  </button>
                </div>
                <button
                  type="button"
                  className="obsidian-action-btn"
                  data-tooltip={t("Открыть эту заметку в приложении Obsidian")}
                  onClick={() => {
                    const url = `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(selectedPath.replace(/\.md$/i, ""))}`;
                    void openUrl(url).catch(() => {});
                  }}
                >
                  Obsidian
                </button>
                <button
                  type="button"
                  className="obsidian-action-btn danger"
                  disabled={busy}
                  onClick={() => {
                    const parts = selectedPath.split("/");
                    const name = (parts[parts.length - 1] ?? selectedPath).replace(/\.md$/i, "");
                    setDeleteConfirm({ relativePath: selectedPath, name, isDirectory: false });
                  }}
                >
                  {t("Удалить")}
                </button>
              </div>
            </div>
            <ObsidianProperties
              markdown={content}
              onChange={setContent}
              onFormat={applyToolbarFormat}
              onAttachImage={(file) => void attachImageToNote(file)}
            />
            {mode === "edit" ? (
              <div className="obsidian-editor-stack">
                <div className="obsidian-textarea-wrap">
                  {wikiSuggest && wikiMatches.length > 0 && (
                    <div className="obsidian-wikilink-menu" role="listbox">
                      {wikiMatches.map((note, index) => (
                        <button
                          key={note.relativePath}
                          type="button"
                          role="option"
                          aria-selected={index === wikiSuggest.active}
                          className={index === wikiSuggest.active ? "active" : ""}
                          onMouseDown={(event) => {
                            event.preventDefault();
                            insertWikilink(note.name);
                          }}
                        >
                          <strong>{note.name}</strong>
                          <small>{note.relativePath}</small>
                        </button>
                      ))}
                    </div>
                  )}
                  <textarea
                    ref={textareaRef}
                    className="obsidian-textarea"
                    value={content}
                    onChange={(event) => {
                      const next = event.target.value;
                      setContent(next);
                      const detected = detectWikilinkQuery(next, event.target.selectionStart ?? next.length);
                      setWikiSuggest(detected ? { ...detected, active: 0 } : null);
                    }}
                    onKeyDown={(event) => {
                      if (!wikiSuggest || wikiMatches.length === 0) return;
                      if (event.key === "ArrowDown") {
                        event.preventDefault();
                        setWikiSuggest((prev) =>
                          prev ? { ...prev, active: (prev.active + 1) % wikiMatches.length } : null,
                        );
                      } else if (event.key === "ArrowUp") {
                        event.preventDefault();
                        setWikiSuggest((prev) =>
                          prev
                            ? {
                                ...prev,
                                active: (prev.active - 1 + wikiMatches.length) % wikiMatches.length,
                              }
                            : null,
                        );
                      } else if (event.key === "Enter" || event.key === "Tab") {
                        event.preventDefault();
                        const chosen = wikiMatches[wikiSuggest.active];
                        if (chosen) insertWikilink(chosen.name);
                      } else if (event.key === "Escape") {
                        setWikiSuggest(null);
                      }
                    }}
                    onPaste={(event) => {
                      const img = Array.from(event.clipboardData.files ?? []).find((f) =>
                        f.type.startsWith("image/"),
                      );
                      if (img) {
                        event.preventDefault();
                        void attachImageToNote(img);
                      }
                    }}
                  />
                </div>
              </div>
            ) : (
              <div className="obsidian-preview">
                <ObsidianPreview
                  markdown={content}
                  vaultPath={vaultPath}
                  onChangeMarkdown={setContent}
                  onOpenWikilink={(target) => void openWikilink(target)}
                  onSelectTag={(tag) => setQuery(tag)}
                />
              </div>
            )}
          </>
        ) : (
          <div className="obsidian-empty-note">
            <span>{t("Выберите заметку слева или создайте новую.")}</span>
          </div>
        )}
      </div>

      {Object.entries(chatVaults).map(([path,name])=><ObsidianMiniChat
        hidden={!active || chatHidden || path!==vaultPath}
        key={path}
        vaultPath={path}
        vaultName={name}
        materialChats={materialChats}
        agentExclusions={agentExclusions}
        onRunningChange={running=>setMiniBusy(current=>current[path]===running?current:{...current,[path]:running})}
        activeNotePath={path===vaultPath ? selectedPath : null}
        localModels={localModels}
        apiProvider={apiProvider}
        defaultModel={defaultModel}
        modelContexts={modelContexts}
        defaultContext={defaultContext}
        effort={effort}
        hotkeys={hotkeys}
      />)}

      {contextMenu && (
        <div
          className="obsidian-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          role="menu"
          onClick={(event) => event.stopPropagation()}
        >
          {vaultPath&&onAgentExclusionsChange&&(()=>{const target=vaultPath.replace(/[\\/]+$/,"")+"/"+contextMenu.relativePath;const direct=agentExclusions.find(path=>normalizedScopePath(path)===normalizedScopePath(target));const inherited=!direct&&isScopeExcluded(target,agentExclusions);return <button type="button" role="menuitem" disabled={accessBusy||anyMiniBusy||inherited} onClick={()=>{onAgentExclusionsChange(direct?agentExclusions.filter(path=>path!==direct):[...agentExclusions,target]);setContextMenu(null);}}>{t(direct?"Remove agent exclusion":inherited?"Excluded by parent folder":"Exclude from agent")}</button>;})()}
          {contextMenu.isDirectory && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = contextMenu.relativePath;
                  setContextMenu(null);
                  void createInstantNote(target);
                }}
              >
                {t("Создать заметку")}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setCreatingFolderParent(contextMenu.relativePath);
                  setCreatingFolder(true);
                  setNewFolderName("");
                  setContextMenu(null);
                }}
              >
                {t("Создать папку")}
              </button>
              <div className="obsidian-context-sep" />
            </>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              togglePin(contextMenu.relativePath);
              setContextMenu(null);
            }}
          >
            {pinnedSet.has(contextMenu.relativePath) ? t("Открепить") : t("Закрепить")}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRenamingPath(contextMenu.relativePath);
              setRenamingIsDir(contextMenu.isDirectory);
              setRenameDraft(contextMenu.name);
              setContextMenu(null);
            }}
          >
            {t("Переименовать")}
          </button>
          <div className="obsidian-context-sep" />
          <button
            type="button"
            role="menuitem"
            className="danger"
            onClick={() => {
              setDeleteConfirm({
                relativePath: contextMenu.relativePath,
                name: contextMenu.name,
                isDirectory: contextMenu.isDirectory,
              });
              setContextMenu(null);
            }}
          >
            {t("Удалить")}
          </button>
        </div>
      )}

      {deleteConfirm && (
        <div
          className="obsidian-confirm-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => !busy && setDeleteConfirm(null)}
        >
          <div className="obsidian-confirm-modal" onClick={(event) => event.stopPropagation()}>
            <h3>{deleteConfirm.isDirectory ? t("Удалить папку?") : t("Удалить заметку?")}</h3>
            <p className="obsidian-confirm-target">{deleteConfirm.relativePath}</p>
            {deleteConfirm.isDirectory && (
              <p className="obsidian-confirm-warn">
                {t("Папка и все заметки внутри будут удалены безвозвратно.")}
              </p>
            )}
            <div className="obsidian-confirm-actions">
              <button
                type="button"
                className="obsidian-action-btn"
                disabled={busy}
                onClick={() => setDeleteConfirm(null)}
              >
                {t("Отмена")}
              </button>
              <button
                type="button"
                className="obsidian-action-btn danger"
                disabled={busy}
                onClick={() => void performDeleteEntry(deleteConfirm)}
              >
                {t("Удалить")}
              </button>
            </div>
          </div>
        </div>
      )}
      {pointerDrag?.active && (
        <div className="obsidian-drag-ghost" style={{ left: pointerDrag.x + 12, top: pointerDrag.y + 10 }}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            {pointerDrag.isDirectory ? (
              <path d="M1.5 3.5h4.3l1.4 1.5h7.3v7.5h-13z" />
            ) : (
              <path d="M3.5 2h6l3 3v9h-9zM9.5 2v3h3" />
            )}
          </svg>
          <span>{pointerDrag.name}</span>
        </div>
      )}
    </section>
  );
}
