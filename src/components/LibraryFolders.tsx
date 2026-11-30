import { CloseIcon } from "./ui/CloseIcon";
import { PinActionIcon, PinnedStarIcon } from "./ui/Icons";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
export type LibraryFolder = { id: string; name: string; parentId: string | null; pinned?: boolean };
export function LibraryFolderIcon() {
  return (
    <svg className="note-folder-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 7h7l2 2h9v11H3Z" />
    </svg>
  );
}
export function LibraryPinIcon() {
  return <PinActionIcon />;
}
export function LibraryFolders({
  folders,
  selected,
  count,
  disabled,
  onSelect,
  onSave,
  onDelete,
  onPin,
  filterOpen,
  onOpen,
}: {
  filterOpen: boolean;
  onOpen: () => void;
  folders: LibraryFolder[];
  selected: string | null;
  count: (id: string) => number;
  disabled: boolean;
  onSelect: (id: string) => void;
  onSave: (folder: LibraryFolder) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onPin: (id: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false),
    [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [actions, setActions] = useState<{ id: string; x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<{ mode: "edit" | "delete"; folder: LibraryFolder } | null>(null),
    [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (filterOpen) setOpen(false);
  }, [filterOpen]);
  function create(parentId: string | null = null) {
    setOpen(false);
    setDialog({ mode: "edit", folder: { id: crypto.randomUUID(), name: "", parentId } });
    setError("");
  }
  async function submit() {
    if (!dialog || disabled) return;
    setError("");
    try {
      if (dialog.mode === "delete") await onDelete(dialog.folder.id);
      else {
        if (!dialog.folder.name.trim()) return;
        await onSave({ ...dialog.folder, name: dialog.folder.name.trim() });
      }
      setDialog(null);
    } catch (reason) {
      setError(String(reason));
    }
  }
  function render(parentId: string | null, depth = 0): ReactNode {
    return folders
      .filter((folder) => folder.parentId === parentId)
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || a.name.localeCompare(b.name))
      .map((folder) => {
        const children = folders.some((child) => child.parentId === folder.id),
          unfold = !!expanded[folder.id];
        return (
          <div className="note-folder-node" key={folder.id}>
            <div
              className={
                "notes-folder-menu-row " +
                (!children ? "is-leaf " : "") +
                (selected === folder.id ? "is-selected" : "")
              }
              style={{ paddingLeft: Math.min(depth, 8) * 12 }}
            >
              {children && (
                <button
                  className={"note-folder-chevron " + (unfold ? "expanded" : "")}
                  aria-label={t(unfold ? "Свернуть папку" : "Раскрыть папку")}
                  aria-expanded={unfold}
                  onClick={() => setExpanded((current) => ({ ...current, [folder.id]: !unfold }))}
                >
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path d="m7 5 5 5-5 5" />
                  </svg>
                </button>
              )}
              <button
                className={"note-folder-select " + (selected === folder.id ? "active" : "")}
                aria-pressed={selected === folder.id}
                onClick={() => {
                  onSelect(folder.id);
                  setOpen(false);
                }}
              >
                <LibraryFolderIcon />
                <span>{folder.name}</span>
                {folder.pinned && <PinnedStarIcon />}
                <small>{count(folder.id)}</small>
              </button>
              <button
                className="note-folder-more"
                disabled={disabled}
                aria-label={t("Действия с папкой")}
                data-tooltip={t("Действия с папкой")}
                aria-haspopup="menu"
                aria-expanded={actions?.id === folder.id}
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setActions({
                    id: folder.id,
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
              <div className={"note-folder-children " + (unfold ? "expanded" : "")} inert={!unfold}>
                <div>{render(folder.id, depth + 1)}</div>
              </div>
            )}
          </div>
        );
      });
  }
  return (
    <>
      {error && !dialog && (
        <p className="notes-error" role="alert">
          {error}
          <button aria-label={t("Закрыть")} onClick={() => setError("")}>
            <CloseIcon size={15} />
          </button>
        </p>
      )}
      <div className={"notes-create-shortcut notes-folder-shortcut " + (open ? "is-open" : "")}>
        <button
          ref={trigger}
          className="notes-create-trigger"
          disabled={disabled}
          aria-label={t("Папки документов")}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            onOpen();
            setOpen((value) => !value);
          }}
        >
          <span className="notes-create-tab-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 7h6l2 2h8v11H4Z" />
            </svg>
          </span>
          <span className="notes-create-tab-label">
            {folders.find((folder) => folder.id === selected)?.name ?? t("Папки")}
          </span>
        </button>
      </div>
      {open && (
        <>
          <div className="notes-folder-menu-backdrop" onPointerDown={() => setOpen(false)} />
          <div
            className="notes-folder-menu"
            role="dialog"
            aria-label={t("Папки документов")}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setOpen(false);
                trigger.current?.focus();
              }
            }}
          >
            <header>
              <strong>{t("Папки")}</strong>
              <button
                disabled={disabled}
                aria-label={t("Создать папку")}
                data-tooltip={t("Создать папку")}
                data-tooltip-side="below"
                onClick={() => create()}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="M10 4v12M4 10h12" />
                </svg>
              </button>
            </header>
            <div className="notes-folder-menu-list">
              {folders.length ? render(null) : <p>{t("Папок пока нет")}</p>}
            </div>
          </div>
        </>
      )}
      {actions &&
        createPortal(
          <div className="context-menu-backdrop" onPointerDown={() => setActions(null)}>
            <div
              className="context-menu note-folder-popup"
              role="menu"
              style={{ position: "fixed", left: actions.x, top: actions.y, width: 210 }}
              onPointerDown={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                if (event.key === "Escape") setActions(null);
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
                  autoFocus={index === 0}
                  role="menuitem"
                  disabled={disabled}
                  className={action === "delete" ? "danger-action" : ""}
                  onClick={() => {
                    const folder = folders.find((item) => item.id === actions.id);
                    setActions(null);
                    if (!folder) return;
                    if (action === "pin") {
                      void onPin(folder.id).catch((reason) => setError(String(reason)));
                      return;
                    }
                    if (action === "child") {
                      setExpanded((current) => ({ ...current, [folder.id]: true }));
                      create(folder.id);
                    } else {
                      setOpen(false);
                      setDialog({ mode: action === "delete" ? "delete" : "edit", folder });
                      setError("");
                    }
                  }}
                >
                  {action === "pin" &&
                    (folders.find((folder) => folder.id === actions.id)?.pinned ? (
                      <PinnedStarIcon />
                    ) : (
                      <PinActionIcon />
                    ))}
                  {t(
                    action === "pin"
                      ? folders.find((folder) => folder.id === actions.id)?.pinned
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
      {dialog && (
        <div className="modal-backdrop">
          <section
            className="notes-dialog library-folder-dialog"
            role={dialog.mode === "delete" ? "alertdialog" : "dialog"}
            aria-modal="true"
            aria-labelledby="library-folder-dialog-title"
            onKeyDown={(event) => {
              if (event.key === "Escape" && !disabled) setDialog(null);
              if (event.key === "Tab") {
                const elements = [
                  ...event.currentTarget.querySelectorAll<HTMLElement>("input,button:not(:disabled)"),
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
            <h2 id="library-folder-dialog-title">
              {t(
                dialog.mode === "delete"
                  ? "Удалить папку"
                  : folders.some((folder) => folder.id === dialog.folder.id)
                    ? "Переименовать папку"
                    : dialog.folder.parentId
                      ? "Создать подпапку"
                      : "Создать папку",
              )}
            </h2>
            {dialog.mode === "edit" ? (
              <input
                autoFocus
                aria-label={t("Название папки")}
                maxLength={100}
                value={dialog.folder.name}
                disabled={disabled}
                onChange={(event) =>
                  setDialog({ ...dialog, folder: { ...dialog.folder, name: event.target.value } })
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void submit();
                  }
                }}
              />
            ) : (
              <p>{t("Папка и подпапки будут удалены. Записи останутся в библиотеке.")}</p>
            )}
            {error && (
              <p className="notes-error" role="alert">
                {error}
              </p>
            )}
            <footer>
              <button
                autoFocus={dialog.mode === "delete"}
                disabled={disabled}
                onClick={() => setDialog(null)}
              >
                {t("Отмена")}
              </button>
              <button
                disabled={disabled || (dialog.mode === "edit" && !dialog.folder.name.trim())}
                onClick={() => void submit()}
              >
                {t(dialog.mode === "delete" ? "Удалить" : "Сохранить")}
              </button>
            </footer>
          </section>
        </div>
      )}
    </>
  );
}
