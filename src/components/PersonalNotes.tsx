import { CloseIcon } from "./ui/CloseIcon";
import { RecordDeleteDialog } from "./RecordDeleteDialog";
import { PinActionIcon as PinIcon, PinnedStarIcon } from "./ui/Icons";
import { FolderNavigation, folderBreadcrumbs } from "./FolderNavigation";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n";
import {
  noteText,
  type PersonalNote,
  type NoteSummary,
  type PersonalNotesStore,
} from "../lib/personalNotes";
import { loadAllNoteFileBlocks, type DraftNoteFileBlock, type NoteFileBlock } from "../lib/noteFileBlocks";
import { NoteChoice } from "./notes/NoteChoice";
import { NoteEditor, type NoteSource as Source } from "./notes/NoteEditor";
import { NoteFeedItem } from "./notes/NoteFeedItem";
import "./PersonalNotes.css";

export { NoteChoice };

export function PersonalNotesWorkspace({
  store,
  source,
  onSource,
}: {
  store: PersonalNotesStore;
  source: (note: NoteSummary) => Source;
  onSource: (note: NoteSummary) => void;
}) {
  useTranslation();

  const [folder, setFolderValue] = useState<string | null | "all">("all"),
    [error, setError] = useState("");
  const [draftNote, setDraftNote] = useState<PersonalNote | null>(null),
    [creating, setCreating] = useState(false),
    [visibleCount, setVisibleCount] = useState(20);
  const draftOriginal = useRef<PersonalNote | null>(null),
    originalFiles = useRef<NoteFileBlock[]>([]);
  const [draftFiles, setDraftFiles] = useState<DraftNoteFileBlock[]>([]);
  const [draftFolderMenu, setDraftFolderMenu] = useState(false),
    [discardDraft, setDiscardDraft] = useState(false);
  const [dialog, setDialog] = useState<{
      kind: "folder" | "deleteNote" | "deleteFolder" | "moveNotes";
      id: string;
      name: string;
      parentId?: string | null;
    } | null>(null),
    [busy, setBusy] = useState(false);
  const [folderActions, setFolderActions] = useState<{ id: string; x: number; y: number } | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [folderMenu, setFolderMenu] = useState(false),
    [moveIds, setMoveIds] = useState<string[]>([]),
    [moveFolder, setMoveFolder] = useState<string | null>(null);
  const folderButton = useRef<HTMLButtonElement>(null),
    folderPanel = useRef<HTMLDivElement>(null),
    filterButton = useRef<HTMLButtonElement>(null);
  const [filterMenu, setFilterMenu] = useState(false),
    [query, setQuery] = useState(""),
    [kind, setKind] = useState<"all" | "text" | "files">("all"),
    [order, setOrder] = useState<"new" | "old" | "edited" | "pinned">("pinned");
  const [searchIds, setSearchIds] = useState<Set<string> | null>(null),
    [searchBusy, setSearchBusy] = useState(false);
  const searchFlush = useRef(store.flush);
  searchFlush.current = store.flush;
  useEffect(() => {
    if (folderMenu) folderPanel.current?.focus({ preventScroll: true });
  }, [folderMenu]);
  useEffect(() => {
    setVisibleCount(20);
  }, [query, kind, order, pinnedOnly]);
  useEffect(() => {
    let alive = true;
    const term = query.trim();
    if (!term) {
      setSearchIds(null);
      setSearchBusy(false);
      return;
    }
    setSearchIds(null);
    setSearchBusy(true);
    const timer = setTimeout(() => {
      void (async () => {
        try {
          await searchFlush.current();
          const ids = await invoke<string[]>("search_personal_notes", { query: term });
          if (alive) setSearchIds(new Set(ids));
        } catch (reason) {
          if (alive) setError(String(reason));
        } finally {
          if (alive) setSearchBusy(false);
        }
      })();
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, store.notes]);
  const feed = useRef<HTMLDivElement>(null),
    more = useRef<HTMLDivElement>(null);
  const [navigation, setNavigation] = useState<{ items: (string | null)[]; index: number }>({
    items: ["all"],
    index: 0,
  });
  function setFolder(id: string | null) {
    setFolderValue(id);
    setNavigation((current) => {
      if (current.items[current.index] === id) return current;
      const items = [...current.items.slice(0, current.index + 1), id].slice(-100);
      return { items, index: items.length - 1 };
    });
  }
  function stepNavigation(direction: number) {
    const index = Math.max(0, Math.min(navigation.items.length - 1, navigation.index + direction));
    setNavigation((current) => ({ ...current, index }));
    setFolderValue(navigation.items[index]);
    setFolderMenu(false);
    setFilterMenu(false);
    setVisibleCount(20);
    feed.current?.scrollTo({ top: 0 });
  }
  useEffect(() => {
    if (!store.ready) return;
    const known = new Set(store.folders.map((item) => item.id));
    setNavigation((current) => {
      const items = current.items.map((id) => (id && id !== "all" && !known.has(id) ? "all" : id));
      return items.some((id, index) => id !== current.items[index]) ? { ...current, items } : current;
    });
    if (folder && folder !== "all" && !known.has(folder)) setFolderValue("all");
  }, [store.ready, store.folders, folder]);

  const folderRows: Array<{ item: PersonalNotesStore["folders"][number]; depth: number; label: string }> = [];
  function walkFolders(parent: string | null, depth = 0, path = "") {
    for (const item of store.folders.filter((folder) => (folder.parentId ?? null) === parent)) {
      if (folderRows.some((row) => row.item.id === item.id)) continue;
      const label = path ? path + " / " + item.name : item.name;
      folderRows.push({ item, depth, label });
      walkFolders(item.id, depth + 1, label);
    }
  }
  walkFolders(null);
  const filtered = store.notes
    .filter(
      (item) =>
        (folder === "all" || item.folderId === folder) &&
        (!pinnedOnly || !!item.pinned) &&
        (kind === "all" ||
          (kind === "files"
            ? !!item.attachment || !!item.fileBlockCount
            : !item.attachment && !item.fileBlockCount)) &&
        (!query.trim() || !!searchIds?.has(item.id)),
    )
    .sort(
      (a, b) =>
        (order === "pinned" ? Number(!!b.pinned) - Number(!!a.pinned) : 0) ||
        (order === "old"
          ? a.createdAt - b.createdAt
          : order === "edited"
            ? b.updatedAt - a.updatedAt
            : b.createdAt - a.createdAt) ||
        a.id.localeCompare(b.id),
    );
  const hasFilters = folder !== "all" || !!query.trim() || kind !== "all" || order !== "pinned" || pinnedOnly;
  function resetFilters() {
    setFolder("all");
    setQuery("");
    setKind("all");
    setOrder("pinned");
    setPinnedOnly(false);
    setVisibleCount(20);
  }
  function dismissDraft() {
    if (!draftNote || creating) return;
    const original = draftOriginal.current;
    const changed = original
      ? original.title !== draftNote.title ||
        original.html !== draftNote.html ||
        original.folderId !== draftNote.folderId
      : !!noteText(draftNote.html) || draftNote.title !== t("Новая заметка");
    if (
      changed ||
      JSON.stringify(draftFiles.map(({ file, ...block }) => ({ ...block, pending: !!file }))) !==
        JSON.stringify(originalFiles.current.map((block) => ({ ...block, pending: false })))
    )
      setDiscardDraft(true);
    else setDraftNote(null);
  }

  function selectFolder(id: string | null | "all") {
    setFolderMenu(false);
    setFolder(id);
    setVisibleCount(20);
    feed.current?.scrollTo({ top: 0 });
    void store.flush().catch(() => {});
  }

  function create() {
    draftOriginal.current = null;
    originalFiles.current = [];
    setDraftFiles([]);
    setFolderMenu(false);
    setFilterMenu(false);
    setDraftFolderMenu(false);
    setDiscardDraft(false);
    setError("");
    setDraftNote({
      id: crypto.randomUUID(),
      title: t("Новая заметка"),
      html: "<p><br></p>",
      folderId: folder === "all" ? null : folder,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  }
  async function editNote(note: NoteSummary) {
    if (creating) return;
    setCreating(true);
    setError("");
    try {
      const [loaded, files] = await Promise.all([store.load(note.id), loadAllNoteFileBlocks(note.id)]);
      originalFiles.current = files;
      setDraftFiles(files);
      draftOriginal.current = loaded;
      setDraftNote(loaded);
      setDraftFolderMenu(false);
      setDiscardDraft(false);
      setFolderMenu(false);
      setFilterMenu(false);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setCreating(false);
    }
  }
  async function saveDraft() {
    if (!draftNote || creating) return;
    setCreating(true);
    setError("");
    try {
      await store.saveWithFiles(draftNote, draftFiles, originalFiles.current);
      setDraftNote(null);
      setDiscardDraft(false);
      resetFilters();
      setFolder(draftNote.folderId ?? "all");
      feed.current?.scrollTo({ top: 0, behavior: "smooth" });
    } catch (reason) {
      setError(String(reason));
    } finally {
      setCreating(false);
    }
  }

  useEffect(() => {
    const target = more.current;
    if (!target) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisibleCount((count) => count + 20);
      },
      { root: feed.current, rootMargin: "300px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [visibleCount, filtered.length, folder]);

  function renderFolders(parent: string | null, depth = 0): React.ReactNode {
    return store.folders
      .filter((item) => (item.parentId ?? null) === parent)
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || a.name.localeCompare(b.name))
      .map((item) => {
        const children = store.folders.some((child) => child.parentId === item.id),
          open = !!expanded[item.id];
        return (
          <div className="note-folder-node" key={item.id}>
            <div
              className={
                "notes-folder-menu-row " +
                (!children ? "is-leaf " : "") +
                (folder === item.id ? "is-selected" : "")
              }
              style={{ paddingLeft: Math.min(depth, 8) * 12 }}
            >
              {children ? (
                <button
                  type="button"
                  className={"note-folder-chevron " + (open ? "expanded" : "")}
                  aria-label={t(open ? "Свернуть папку" : "Раскрыть папку")}
                  aria-expanded={open}
                  onClick={() => setExpanded((current) => ({ ...current, [item.id]: !open }))}
                >
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path d="m7 5 5 5-5 5" />
                  </svg>
                </button>
              ) : null}
              <button
                type="button"
                className={"note-folder-select " + (folder === item.id ? "active" : "")}
                aria-pressed={folder === item.id}
                onClick={() => selectFolder(item.id)}
              >
                <svg className="note-folder-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M3 7h7l2 2h9v11H3Z" />
                </svg>
                <span>{item.name}</span>
                {item.pinned && <PinnedStarIcon />}
                <small>{store.notes.filter((note) => note.folderId === item.id).length}</small>
              </button>
              <button
                type="button"
                className="note-folder-more"
                aria-label={t("Действия с папкой")}
                data-tooltip={t("Действия с папкой")}
                aria-haspopup="menu"
                aria-expanded={folderActions?.id === item.id}
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setFolderActions({
                    id: item.id,
                    x: Math.max(8, Math.min(rect.right - 210, window.innerWidth - 218)),
                    y: Math.max(8, Math.min(rect.bottom + 5, window.innerHeight - 190)),
                  });
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="5" cy="12" r="1" />
                  <circle cx="12" cy="12" r="1" />
                  <circle cx="19" cy="12" r="1" />
                </svg>
              </button>
            </div>
            {children && (
              <div className={"note-folder-children " + (open ? "expanded" : "")} inert={!open}>
                <div>{renderFolders(item.id, depth + 1)}</div>
              </div>
            )}
          </div>
        );
      });
  }
  async function submitDialog() {
    if (!dialog || busy) return;
    setBusy(true);
    setError("");
    try {
      if (dialog.kind === "folder") {
        if (!dialog.name.trim()) return;
        const isNew = !store.folders.some((item) => item.id === dialog.id);
        await store.saveFolder(
          dialog.id,
          dialog.name.trim(),
          dialog.parentId ?? store.folders.find((item) => item.id === dialog.id)?.parentId ?? null,
        );
        if (isNew) selectFolder(dialog.id);
      } else if (dialog.kind === "moveNotes") {
        for (const id of moveIds) {
          const note = await store.load(id);
          store.update({ ...note, folderId: moveFolder });
        }
        await store.flush();
      } else if (dialog.kind === "deleteNote") {
        await store.remove(dialog.id);
      } else {
        await store.removeFolder(dialog.id);
        if (folder === dialog.id) selectFolder("all");
      }
      setDialog(null);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="personal-notes" aria-label={t("Личные заметки")}>
      <FolderNavigation
        allLabel={t("Все заметки")}
        allActive={!hasFilters}
        onAll={() => {
          resetFilters();
          setFolderMenu(false);
          setFilterMenu(false);
          feed.current?.scrollTo({ top: 0, behavior: "smooth" });
        }}
        canBack={navigation.index > 0}
        canForward={navigation.index < navigation.items.length - 1}
        onBack={() => stepNavigation(-1)}
        onForward={() => stepNavigation(1)}
        crumbs={
          folder === null
            ? [{ id: "unfiled", name: t("Без папки") }]
            : folderBreadcrumbs(store.folders, folder === "all" ? null : folder)
        }
        onCrumb={(id) => selectFolder(id === "unfiled" ? null : id)}
      />
      <div className="notes-create-shortcut">
        <button
          type="button"
          className="notes-create-trigger"
          disabled={!store.ready || creating}
          aria-label={t("Создать новую заметку")}
          onClick={() => void create()}
        >
          <span className="notes-create-tab-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </span>
          <span className="notes-create-tab-label">{t("Создать новую заметку")}</span>
        </button>
      </div>

      <div className={"notes-create-shortcut notes-folder-shortcut " + (folderMenu ? "is-open" : "")}>
        <button
          ref={folderButton}
          type="button"
          className="notes-create-trigger"
          disabled={!store.ready || busy}
          aria-label={t("Папки заметок")}
          aria-haspopup="dialog"
          aria-expanded={folderMenu}
          onClick={() => {
            setFilterMenu(false);
            setFolderMenu((open) => !open);
          }}
        >
          <span className="notes-create-tab-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 7h6l2 2h8v11H4Z" />
            </svg>
          </span>
          <span className="notes-create-tab-label">
            {store.folders.find((item) => item.id === folder)?.name || t("Папки")}
          </span>
        </button>
      </div>
      {folderMenu && (
        <>
          <div className="notes-folder-menu-backdrop" onPointerDown={() => setFolderMenu(false)} />
          <div
            ref={folderPanel}
            tabIndex={-1}
            className="notes-folder-menu"
            role="dialog"
            aria-label={t("Папки заметок")}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setFolderMenu(false);
                folderButton.current?.focus();
              }
            }}
          >
            <header>
              <strong>{t("Папки")}</strong>
              <button
                type="button"
                aria-label={t("Создать папку")}
                data-tooltip={t("Создать папку")}
                data-tooltip-side="below"
                onClick={() => {
                  setFolderMenu(false);
                  setDialog({ kind: "folder", id: crypto.randomUUID(), name: "" });
                }}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="M10 4v12M4 10h12" />
                </svg>
              </button>
            </header>

            <div className="notes-folder-menu-list">
              {store.folders.length ? renderFolders(null) : <p>{t("Папок пока нет")}</p>}
            </div>
          </div>
        </>
      )}

      {folderActions &&
        createPortal(
          <div className="context-menu-backdrop" onPointerDown={() => setFolderActions(null)}>
            <div
              className="context-menu note-folder-popup"
              role="menu"
              style={{ position: "fixed", left: folderActions.x, top: folderActions.y, width: 210 }}
              onPointerDown={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setFolderActions(null);
                }
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
                  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                  buttons[
                    (index + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length
                  ]?.focus();
                }
              }}
            >
              {(["pin", "rename", "child", "delete"] as const).map((action, index) => (
                <button
                  key={action}
                  type="button"
                  autoFocus={index === 0}
                  role="menuitem"
                  className={action === "delete" ? "danger-action" : ""}
                  onClick={() => {
                    const item = store.folders.find((item) => item.id === folderActions.id);
                    setFolderActions(null);
                    if (!item) return;
                    if (action === "pin") {
                      void store.pinFolder(item.id, !item.pinned).catch((reason) => setError(String(reason)));
                      return;
                    }
                    setFolderMenu(false);
                    if (action === "child") setExpanded((current) => ({ ...current, [item.id]: true }));
                    setDialog(
                      action === "child"
                        ? { kind: "folder", id: crypto.randomUUID(), name: "", parentId: item.id }
                        : action === "rename"
                          ? { kind: "folder", id: item.id, name: item.name, parentId: item.parentId }
                          : { kind: "deleteFolder", id: item.id, name: item.name },
                    );
                  }}
                >
                  {action === "pin" &&
                    (store.folders.find((item) => item.id === folderActions.id)?.pinned ? (
                      <PinnedStarIcon />
                    ) : (
                      <PinIcon />
                    ))}
                  {t(
                    action === "pin"
                      ? store.folders.find((item) => item.id === folderActions.id)?.pinned
                        ? "Открепить папку"
                        : "Закрепить папку"
                      : action === "rename"
                        ? "Переименовать папку"
                        : action === "child"
                          ? "Создать подпапку"
                          : "Удалить папку",
                  )}
                </button>
              ))}
            </div>
          </div>,
          document.body,
        )}
      <div className={"notes-create-shortcut notes-filter-shortcut " + (filterMenu ? "is-open" : "")}>
        <button
          ref={filterButton}
          type="button"
          className={"notes-create-trigger " + (hasFilters ? "active" : "")}
          aria-label={t("Поиск и фильтры")}
          aria-haspopup="dialog"
          aria-expanded={filterMenu}
          onClick={() => {
            setFolderMenu(false);
            setFilterMenu((open) => !open);
          }}
        >
          <span className="notes-create-tab-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 7h7m4 0h5M4 17h3m4 0h9" />
              <circle cx="13" cy="7" r="2" />
              <circle cx="9" cy="17" r="2" />
            </svg>
            {hasFilters && <span className="notes-filter-dot" />}
          </span>
          <span className="notes-create-tab-label">{t("Поиск и фильтры")}</span>
        </button>
      </div>
      {filterMenu && (
        <>
          <div className="notes-folder-menu-backdrop" onPointerDown={() => setFilterMenu(false)} />
          <div
            className="notes-folder-menu notes-filter-menu"
            role="dialog"
            aria-label={t("Поиск и фильтры")}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setFilterMenu(false);
                filterButton.current?.focus();
              }
            }}
          >
            <header>
              <strong>{t("Поиск и фильтры")}</strong>
              <button type="button" aria-label={t("Закрыть")} onClick={() => setFilterMenu(false)}>
                <CloseIcon size={15} />
              </button>
            </header>
            <label className="notes-filter-search">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="10" cy="10" r="6" />
                <path d="m15 15 5 5" />
              </svg>
              <input
                autoFocus
                maxLength={160}
                aria-label={t("Поиск по заметкам")}
                placeholder={t("Поиск по заметкам")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              {query && (
                <button type="button" aria-label={t("Очистить поиск")} onClick={() => setQuery("")}>
                  <CloseIcon size={15} />
                </button>
              )}
            </label>
            <div className="notes-filter-fields">
              <NoteChoice
                label={t("Папка")}
                value={folder ?? "unfiled"}
                options={[
                  { value: "all", label: t("Все заметки") },
                  { value: "unfiled", label: t("Без папки") },
                  ...folderRows.map(({ item, label }) => ({ value: item.id, label })),
                ]}
                onChange={(value) => {
                  selectFolder(value === "unfiled" ? null : value);
                }}
              />
              <NoteChoice
                label={t("Содержимое")}
                value={kind}
                options={[
                  { value: "all", label: t("Все") },
                  { value: "text", label: t("Текст") },
                  { value: "files", label: t("С файлами") },
                ]}
                onChange={(value) => setKind(value as typeof kind)}
              />
              <NoteChoice
                label={t("Порядок")}
                value={order}
                options={[
                  { value: "pinned", label: t("Сначала закреплённые") },
                  { value: "new", label: t("Сначала новые") },
                  { value: "old", label: t("Сначала старые") },
                  { value: "edited", label: t("Недавно изменённые") },
                ]}
                onChange={(value) => setOrder(value as typeof order)}
              />
              <label className="notes-pinned-filter">
                <span>{t("Только закреплённые")}</span>
                <input
                  type="checkbox"
                  checked={pinnedOnly}
                  onChange={(event) => setPinnedOnly(event.target.checked)}
                />
                <span className="notes-filter-switch" aria-hidden="true" />
              </label>
            </div>
            <footer>
              <span role="status">
                {searchBusy ? t("Ищем заметки…") : t("Найдено: {{count}}", { count: filtered.length })}
              </span>
              <button type="button" onClick={resetFilters}>
                {t("Сбросить фильтры")}
              </button>
            </footer>
          </div>
        </>
      )}
      {draftNote && (
        <div className="modal-backdrop notes-compose-backdrop">
          <section
            className="notes-dialog note-compose-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="note-compose-title"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                if (discardDraft) setDiscardDraft(false);
                else dismissDraft();
              }
              if (event.key === "Tab") {
                const targets = [
                  ...event.currentTarget.querySelectorAll<HTMLElement>(
                    discardDraft
                      ? ".note-discard-confirm button"
                      : 'button:not(:disabled),input:not(:disabled),[contenteditable="true"]',
                  ),
                ];
                const first = targets[0],
                  last = targets[targets.length - 1];
                if (event.shiftKey && document.activeElement === first) {
                  event.preventDefault();
                  last?.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                  event.preventDefault();
                  first?.focus();
                }
              }
            }}
          >
            <header className="note-compose-heading">
              <h2 id="note-compose-title">
                {t(draftOriginal.current ? "Редактировать заметку" : "Новая заметка")}
              </h2>
              <button type="button" disabled={creating} aria-label={t("Закрыть")} onClick={dismissDraft}>
                <CloseIcon size={15} />
              </button>
            </header>
            {error && (
              <p className="notes-error" role="alert">
                {error}
              </p>
            )}
            <div className="note-compose-content" inert={creating || discardDraft}>
              <NoteEditor
                note={draftNote}
                fileBlocks={draftFiles}
                onFilesChange={setDraftFiles}
                initiallyEditing={true}
                folders={store.folders}
                saving={false}
                onChange={setDraftNote}
                onFlush={() => {}}
                source={{ title: "", status: "available" }}
                onSource={() => {}}
                onDelete={dismissDraft}
                onError={setError}
              />
            </div>
            <footer className="note-compose-footer">
              <div className="note-compose-folder">
                <button
                  type="button"
                  disabled={creating}
                  aria-expanded={draftFolderMenu}
                  onClick={() => setDraftFolderMenu((open) => !open)}
                >
                  {store.folders.find((item) => item.id === draftNote.folderId)?.name || t("Выбрать папку")} ▾
                </button>
                {draftFolderMenu && (
                  <div className="note-move-menu">
                    <button
                      type="button"
                      onClick={() => {
                        setDraftNote({ ...draftNote, folderId: null });
                        setDraftFolderMenu(false);
                      }}
                    >
                      {t("Без папки")}
                    </button>
                    {folderRows.map(({ item, label }) => (
                      <button
                        type="button"
                        key={item.id}
                        onClick={() => {
                          setDraftNote({ ...draftNote, folderId: item.id });
                          setDraftFolderMenu(false);
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button type="button" disabled={creating} onClick={dismissDraft}>
                {t("Отмена")}
              </button>
              <button
                type="button"
                className="note-compose-save"
                disabled={
                  creating || (!noteText(draftNote.html) && !draftNote.attachment && !draftFiles.length)
                }
                onClick={() => void saveDraft()}
              >
                {t(creating ? "Сохраняем…" : "Сохранить")}
              </button>
            </footer>
            {discardDraft && (
              <div
                className="note-discard-confirm"
                role="alertdialog"
                aria-label={t("Не сохранять заметку?")}
              >
                <p>{t("Не сохранять заметку?")}</p>
                <div>
                  <button type="button" autoFocus onClick={() => setDiscardDraft(false)}>
                    {t("Продолжить редактирование")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDraftNote(null);
                      setDiscardDraft(false);
                    }}
                  >
                    {t("Не сохранять")}
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
      {(error || store.error) && (
        <div className="notes-error" role="alert">
          {t("Не удалось сохранить или открыть заметку.")} {error || store.error}
          <button
            onClick={() => {
              setError("");
              void (store.ready ? store.flush() : store.reload()).catch(() => {});
            }}
          >
            {t("Попробовать снова")}
          </button>
        </div>
      )}
      <div className="notes-layout">
        <div className="notes-feed" ref={feed} aria-label={t("Личные заметки")}>
          <div className="notes-feed-inner">
            {!store.ready || searchBusy ? (
              <p className="notes-loading" role="status">
                {t(searchBusy ? "Ищем заметки…" : "Открываем заметки…")}
              </p>
            ) : filtered.length ? (
              filtered
                .slice(0, visibleCount)
                .map((item) => (
                  <NoteFeedItem
                    key={item.id}
                    summary={item}
                    initial={null}
                    store={store}
                    onEdit={() => void editNote(item)}
                    source={source(item)}
                    onSource={() => onSource(item)}
                    onDelete={() => setDialog({ kind: "deleteNote", id: item.id, name: item.title })}
                    onError={setError}
                  />
                ))
            ) : (
              <div className="notes-welcome">
                <h2>{t(hasFilters ? "Заметок не найдено" : "Сохраните то, что важно")}</h2>
                <p>
                  {t(
                    hasFilters
                      ? "Попробуйте изменить поиск или фильтры."
                      : "Выделите текст в чате и нажмите правой кнопкой мыши — или создайте свою заметку.",
                  )}
                </p>
              </div>
            )}
            {filtered.length > visibleCount && (
              <div ref={more} className="notes-more">
                <button onClick={() => setVisibleCount((count) => count + 20)}>{t("Показать ещё")}</button>
              </div>
            )}
          </div>
        </div>
      </div>
      {dialog?.kind === "deleteNote" && (
        <RecordDeleteDialog
          name={dialog.name}
          title={t("Удалить заметку?")}
          message={t("Заметка будет удалена. Исходный чат и его файлы останутся.")}
          busy={busy}
          error={error}
          onCancel={() => setDialog(null)}
          onConfirm={() => void submitDialog()}
        />
      )}
      {dialog && dialog.kind !== "deleteNote" && (
        <div
          className="modal-backdrop"
          onMouseDown={() => {
            if (!busy) setDialog(null);
          }}
        >
          <form
            className="modal notes-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="notes-dialog-title"
            onMouseDown={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault();
              void submitDialog();
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !busy) setDialog(null);
              if (event.key === "Tab") {
                const elements = [
                  ...event.currentTarget.querySelectorAll<HTMLElement>(
                    "button:not(:disabled),input:not(:disabled)",
                  ),
                ];
                const first = elements[0],
                  last = elements[elements.length - 1];
                if (event.shiftKey && document.activeElement === first) {
                  event.preventDefault();
                  last?.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                  event.preventDefault();
                  first?.focus();
                }
              }
            }}
          >
            <h2 id="notes-dialog-title">
              {t(
                dialog.kind === "folder"
                  ? store.folders.some((item) => item.id === dialog.id)
                    ? "Переименовать папку"
                    : dialog.parentId
                      ? "Создать подпапку"
                      : "Создать папку"
                  : dialog.kind === "moveNotes"
                    ? "Переместить заметки"
                    : "Удалить папку?",
              )}
            </h2>
            {dialog.kind === "folder" ? (
              <input
                autoFocus
                maxLength={64}
                value={dialog.name}
                aria-label={t("Название папки")}
                onChange={(event) => setDialog({ ...dialog, name: event.target.value })}
              />
            ) : dialog.kind === "moveNotes" ? (
              <div className="notes-move-dialog">
                <p>{t("Выберите заметки и папку для переноса.")}</p>
                <div className="notes-move-destinations" role="group" aria-label={t("Папки заметок")}>
                  <button
                    type="button"
                    className={moveFolder === null ? "active" : ""}
                    aria-pressed={moveFolder === null}
                    onClick={() => setMoveFolder(null)}
                  >
                    {t("Без папки")}
                  </button>
                  {store.folders.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={moveFolder === item.id ? "active" : ""}
                      aria-pressed={moveFolder === item.id}
                      onClick={() => setMoveFolder(item.id)}
                    >
                      {item.name}
                    </button>
                  ))}
                </div>
                <div className="notes-move-items">
                  {store.notes.map((item) => (
                    <label key={item.id}>
                      <input
                        type="checkbox"
                        checked={moveIds.includes(item.id)}
                        onChange={(event) =>
                          setMoveIds((ids) =>
                            event.target.checked ? [...ids, item.id] : ids.filter((id) => id !== item.id),
                          )
                        }
                      />
                      <span>{item.title}</span>
                    </label>
                  ))}
                </div>
              </div>
            ) : (
              <p>
                {dialog.name}
                <br />
                {t(
                  dialog.kind === "deleteFolder"
                    ? "Заметки останутся в общей ленте."
                    : "Заметка будет удалена. Исходный чат и его файлы останутся.",
                )}
              </p>
            )}
            <div className="notes-dialog-actions">
              <button
                type="button"
                autoFocus={dialog.kind !== "folder"}
                disabled={busy}
                onClick={() => setDialog(null)}
              >
                {t("Отмена")}
              </button>
              <button
                className={dialog.kind === "folder" || dialog.kind === "moveNotes" ? "" : "danger-action"}
                disabled={
                  busy ||
                  (dialog.kind === "folder" && !dialog.name.trim()) ||
                  (dialog.kind === "moveNotes" && !moveIds.length)
                }
              >
                {t(
                  busy
                    ? "Подождите…"
                    : dialog.kind === "folder"
                      ? "Сохранить"
                      : dialog.kind === "moveNotes"
                        ? "Переместить"
                        : "Удалить",
                )}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
