import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { locale, t } from "../../i18n";
import {
  appendNoteVisualBlocks,
  copyNote,
  noteHtmlWithoutFileMarkers,
  noteTextHtml,
  removeNoteVisualBlock,
  sanitizeNoteHtml,
  type PersonalNote,
  type PersonalNotesStore,
} from "../../lib/personalNotes";
import { loadAllNoteFileBlocks, type DraftNoteFileBlock } from "../../lib/noteFileBlocks";
import { PinActionIcon as PinIcon, PinnedStarIcon } from "../ui/Icons";
import { FloatingNoteFiles, NoteFileCard, filePresets } from "../NoteFileBlocks";
import { NoteVisualBlocks } from "../NoteVisualBlocks";

export type NoteSource = { title: string; status: "available" | "archived" | "deleted" };

export function NoteEditor({
  note,
  initiallyEditing,
  folders,
  saving,
  onChange,
  onFlush,
  onSource,
  onDelete,
  onError,
  onPin,
  onEdit,
  fileBlocks,
  onFilesChange,
}: {
  fileBlocks?: DraftNoteFileBlock[];
  onFilesChange?: (files: DraftNoteFileBlock[]) => void;
  note: PersonalNote;
  onEdit?: () => void;
  onPin?: () => void;
  initiallyEditing: boolean;
  folders: PersonalNotesStore["folders"];
  saving: boolean;
  onChange: (note: PersonalNote) => void;
  onFlush: () => void;
  source: NoteSource;
  onSource: () => void;
  onDelete: () => void;
  onError: (message: string) => void;
}) {
  const editing = initiallyEditing;
  const [draft, setDraft] = useState(note),
    [copied, setCopied] = useState(false);
  const canvas = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLDivElement>(null),
    range = useRef<Range | null>(null),
    current = useRef(note);
  useLayoutEffect(() => {
    if (!editing) {
      current.current = note;
      setDraft(note);
      if (editor.current) editor.current.innerHTML = noteTextHtml(note.html);
    }
  }, [note.updatedAt, note.html, editing]);
  useEffect(() => {
    if (current.current.pinned !== note.pinned) {
      const next = { ...current.current, pinned: note.pinned };
      current.current = next;
      setDraft(next);
    }
  }, [note.pinned]);
  useEffect(() => {
    if (current.current.folderId !== note.folderId) {
      const next = { ...current.current, folderId: note.folderId };
      current.current = next;
      setDraft(next);
    }
  }, [note.folderId]);
  useEffect(() => {
    if (current.current.folderId && !folders.some((folder) => folder.id === current.current.folderId)) {
      const next = { ...current.current, folderId: null };
      current.current = next;
      setDraft(next);
    }
  }, [folders]);

  useLayoutEffect(() => {
    const body = editor.current;
    if (!body) return;
    body.innerHTML = noteTextHtml(current.current.html);
    range.current = null;
    if (editing && !initiallyEditing) body.focus({ preventScroll: true });
  }, [note.id, editing, initiallyEditing]);
  useEffect(() => {
    if (!editing) return;
    document.addEventListener("selectionchange", remember);
    return () => document.removeEventListener("selectionchange", remember);
  }, [editing]);

  const [loadedFiles, setLoadedFiles] = useState<DraftNoteFileBlock[]>([]);
  const [chosenFiles, setChosenFiles] = useState<File[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const blocks = fileBlocks ?? loadedFiles,
    blocksRef = useRef(blocks);
  blocksRef.current = blocks;
  useEffect(() => {
    if (fileBlocks !== undefined) return;
    let alive = true;
    if (!note.fileBlockCount) {
      setLoadedFiles([]);
      return;
    }
    void loadAllNoteFileBlocks(note.id).then(
      (items) => {
        if (alive) setLoadedFiles(items);
      },
      (reason) => {
        if (alive) onError(String(reason));
      },
    );
    return () => {
      alive = false;
    };
  }, [note.id, note.updatedAt, note.fileBlockCount, fileBlocks]);

  function changeFiles(next: DraftNoteFileBlock[]) {
    blocksRef.current = next;
    onFilesChange?.(next);
  }
  function initialFilePoint() {
    const area = canvas.current?.getBoundingClientRect(),
      selected = range.current?.getBoundingClientRect();
    return { left: 24, y: area && selected && selected.height ? Math.max(0, selected.top - area.top) : 24 };
  }
  function removeFile(id: string) {
    changeFiles(blocksRef.current.filter((block) => block.id !== id));
  }
  function modeFile(id: string) {
    const point = initialFilePoint();
    changeFiles(
      blocksRef.current.map((block) =>
        block.id === id
          ? {
              ...block,
              placement: block.placement === "inline" ? "footer" : "inline",
              left: block.left ?? point.left,
              y: block.y ?? point.y,
            }
          : block,
      ),
    );
  }
  const fileActions = {
    canvas: () => canvas.current,
    onChange: (id: string, changes: Partial<DraftNoteFileBlock>) =>
      changeFiles(blocksRef.current.map((item) => (item.id === id ? { ...item, ...changes } : item))),
    onRemove: removeFile,
    onMode: modeFile,
    onError,
  };
  function attachFiles(placement: "inline" | "footer") {
    const point = initialFilePoint(),
      preset = placement === "inline" ? "rectangle" : "row";
    const additions = chosenFiles.map((file, index): DraftNoteFileBlock => ({
      id: crypto.randomUUID(),
      noteId: note.id,
      file,
      name: file.name,
      extension: file.name.split(".").pop()?.toLowerCase() ?? "",
      size: file.size,
      ...filePresets[preset],
      preset,
      left: point.left + index * 12,
      y: point.y + index * 150,
      position: blocksRef.current.length + index,
      createdAt: Date.now(),
      placement,
      alignment: "left",
    }));
    changeFiles([...blocksRef.current, ...additions]);
    setChosenFiles([]);
  }
  function fileDrop(event: React.DragEvent<HTMLDivElement>) {
    if (!editing) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer.files.length) {
      const files = [...event.dataTransfer.files];
      if (files.some((file) => file.size > 25 * 1024 * 1024)) {
        onError(t("Файл больше 25 МБ"));
        return;
      }
      setChosenFiles(files);
    }
  }

  function change(next: PersonalNote) {
    current.current = next;
    setDraft(next);
    onChange(next);
  }
  function input() {
    if (editor.current)
      change({
        ...current.current,
        html: appendNoteVisualBlocks(
          noteHtmlWithoutFileMarkers(editor.current.innerHTML),
          current.current.html,
        ),
      });
  }

  function remember() {
    const selection = window.getSelection();
    if (!selection?.rangeCount || !editor.current) return;
    const selected = selection.getRangeAt(0);
    if (editor.current.contains(selected.startContainer) && editor.current.contains(selected.endContainer))
      range.current = selected.cloneRange();
  }
  function format(command: string, value?: string) {
    const body = editor.current;
    if (!body || !editing) return;
    const selected = range.current?.cloneRange(),
      selection = window.getSelection();
    body.focus({ preventScroll: true });
    if (selection) {
      selection.removeAllRanges();
      if (selected && body.contains(selected.startContainer) && body.contains(selected.endContainer))
        selection.addRange(selected);
      else {
        const caret = document.createRange();
        caret.selectNodeContents(body);
        caret.collapse(false);
        selection.addRange(caret);
      }
    }
    try {
      document.execCommand("styleWithCSS", false, "false");
      if (!document.execCommand(command, false, value)) {
        onError(t("Не удалось применить оформление. Выделите текст и попробуйте ещё раз."));
        return;
      }
      input();
      remember();
    } catch {
      onError(t("Не удалось применить оформление. Выделите текст и попробуйте ещё раз."));
    }
  }

  async function copy() {
    try {
      await copyNote(
        editor.current ? appendNoteVisualBlocks(editor.current.innerHTML, draft.html) : draft.html,
      );
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch (reason) {
      onError(String(reason));
    }
  }
  async function attachment(action: "open" | "save") {
    try {
      if (action === "open") await invoke("open_personal_note_attachment", { id: note.id });
      else {
        const destination = await save({ defaultPath: draft.attachment?.name, title: t("Сохранить как…") });
        if (destination) await invoke("export_personal_note_attachment", { id: note.id, destination });
      }
    } catch (reason) {
      onError(String(reason));
    }
  }
  return (
    <article tabIndex={0} className={"note-editor " + (editing ? "is-editing" : "")}>
      <header className="note-meta">
        {note.pinned && (
          <span className="note-pinned-mark" data-tooltip={t("Закреплённая заметка")}>
            <PinnedStarIcon />
          </span>
        )}
        <time dateTime={new Date(note.createdAt).toISOString()}>
          {new Date(note.createdAt).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" })}
        </time>
        {note.sourceChatId && (
          <button
            className="note-source"
            onClick={onSource}
            aria-label={t("Открыть исходный чат")}
            data-tooltip={t("Открыть исходный чат")}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m9 4-5 5 5 5M4 9h11a5 5 0 0 1 5 5v5" />
            </svg>
          </button>
        )}
      </header>

      {editing ? (
        <input
          autoFocus={initiallyEditing}
          className="note-title"
          aria-label={t("Название заметки")}
          maxLength={160}
          value={draft.title}
          onChange={(event) => change({ ...current.current, title: event.target.value })}
          onBlur={onFlush}
        />
      ) : (
        <h2 className="note-title">{draft.title}</h2>
      )}
      {editing && (
        <div className="note-tools" role="toolbar" aria-label={t("Оформление заметки")}>
          <button
            data-tooltip={t("Жирный")}
            aria-label={t("Жирный")}
            onPointerDown={(event) => {
              remember();
              event.preventDefault();
            }}
            onClick={() => format("bold")}
          >
            <b>B</b>
          </button>
          <button
            data-tooltip={t("Подчёркнутый")}
            aria-label={t("Подчёркнутый")}
            onPointerDown={(event) => {
              remember();
              event.preventDefault();
            }}
            onClick={() => format("underline")}
          >
            <u>U</u>
          </button>
          <button
            data-tooltip={t("Курсив")}
            aria-label={t("Курсив")}
            onPointerDown={(event) => {
              remember();
              event.preventDefault();
            }}
            onClick={() => format("italic")}
          >
            <i>I</i>
          </button>
          <span className="note-tool-divider" />
          {["#dddfe3", "#b5bbc7", "#a7bcd3", "#91ba9d", "#8fb8dc", "#b59bd9"].map((color) => (
            <button
              key={color}
              className="note-color"
              style={{ "--note-color": color === "#dddfe3" ? "var(--text)" : color } as React.CSSProperties}
              aria-label={t("Цвет текста") + " " + color}
              data-tooltip={t("Цвет текста")}
              onPointerDown={(event) => {
                remember();
                event.preventDefault();
              }}
              onClick={() =>
                format(
                  "foreColor",
                  color === "#dddfe3" && editor.current ? getComputedStyle(editor.current).color : color,
                )
              }
            >
              <span />
            </button>
          ))}
          <span className="note-tool-divider" />
          {[
            { command: "strikeThrough", label: "Зачёркнутый", icon: "S̶" },
            { command: "formatBlock", value: "h2", label: "Заголовок", icon: "H₂" },
            { command: "formatBlock", value: "p", label: "Обычный текст", icon: "¶" },
            { command: "insertUnorderedList", label: "Маркированный список", icon: "•≡" },
            { command: "insertOrderedList", label: "Нумерованный список", icon: "1≡" },
            { command: "formatBlock", value: "blockquote", label: "Цитата", icon: "❞" },
            { command: "formatBlock", value: "pre", label: "Блок кода", icon: "</>" },
            { command: "justifyLeft", label: "По левому краю", icon: "≡" },
            { command: "justifyCenter", label: "По центру", icon: "≣" },
            { command: "removeFormat", label: "Убрать оформление", icon: "T×" },
          ].map((tool) => (
            <button
              key={tool.label}
              data-tooltip={t(tool.label)}
              aria-label={t(tool.label)}
              onPointerDown={(event) => {
                remember();
                event.preventDefault();
              }}
              onClick={() => format(tool.command, tool.value)}
            >
              {tool.icon}
            </button>
          ))}
          <span className="note-tool-divider" />
          <button
            aria-label={t("Прикрепить файлы")}
            data-tooltip={t("Прикрепить файлы")}
            onPointerDown={(event) => {
              remember();
              event.preventDefault();
            }}
            onClick={() => fileInput.current?.click()}
          >
            <svg className="note-attach-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="m8 13 7-7a3 3 0 0 1 4 4L9 20a5 5 0 0 1-7-7L13 2" />
            </svg>
          </button>
        </div>
      )}
      {draft.attachment && (
        <div className="note-attachment">
          <div>
            <strong>{draft.attachment.name}</strong>
            <small>
              {t("{{value0}} МБ", { value0: (draft.attachment.size / 1024 / 1024).toFixed(1) })} ·{" "}
              {t("Копия в заметке")}
            </small>
          </div>
          <button onClick={() => void attachment("open")}>{t("Открыть")}</button>
          <button onClick={() => void attachment("save")}>{t("Сохранить как…")}</button>
        </div>
      )}
      <div
        className="note-canvas"
        ref={canvas}
        style={{
          minHeight: blocks
            .filter((block) => block.placement === "inline")
            .reduce(
              (height, block) =>
                Math.max(
                  height,
                  (block.y ?? block.position * 150) + filePresets[block.preset ?? "rectangle"].height + 20,
                ),
              editing ? 330 : 0,
            ),
        }}
      >
        <div
          key="note-body"
          ref={editor}
          className="note-body"
          contentEditable={editing}
          suppressContentEditableWarning
          role={editing ? "textbox" : undefined}
          aria-multiline={editing ? true : undefined}
          aria-label={t("Текст заметки")}
          data-placeholder={t("Напишите что-нибудь…")}
          onInput={input}
          onBlur={onFlush}
          onMouseUp={remember}
          onKeyUp={remember}
          onPaste={(event) => {
            if (!editing) return;
            event.preventDefault();
            const html = event.clipboardData.getData("text/html");
            if (html) document.execCommand("insertHTML", false, sanitizeNoteHtml(html));
            else document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
            input();
            remember();
          }}
          onDragOver={(event) => {
            if (editing && event.dataTransfer.types.includes("Files")) {
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
            }
          }}
          onDrop={fileDrop}
        />
        <NoteVisualBlocks
          html={draft.html}
          scope={note.id}
          onRemove={(index) => {
            const remaining = removeNoteVisualBlock(current.current.html, index);
            const text = editor.current
              ? noteHtmlWithoutFileMarkers(editor.current.innerHTML)
              : noteTextHtml(remaining);
            change({ ...current.current, html: appendNoteVisualBlocks(text, remaining) });
            onFlush();
          }}
        />
        <FloatingNoteFiles blocks={blocks} editing={editing} actions={fileActions} canvas={canvas} />
      </div>

      {editing && (
        <input
          ref={fileInput}
          className="note-file-input"
          type="file"
          multiple
          aria-label={t("Прикрепить файлы")}
          onChange={(event) => {
            const files = [...(event.currentTarget.files ?? [])];
            event.currentTarget.value = "";
            if (files.some((file) => file.size > 25 * 1024 * 1024)) {
              onError(t("Файл больше 25 МБ"));
              return;
            }
            setChosenFiles(files);
          }}
        />
      )}
      {blocks.some((block) => block.placement === "footer") && (
        <div className="note-files-footer" aria-label={t("Вложения заметки")}>
          {blocks
            .filter((block) => block.placement === "footer")
            .map((block) => (
              <NoteFileCard key={block.id} block={block} editing={editing} actions={fileActions} />
            ))}
        </div>
      )}
      {chosenFiles.length > 0 && (
        <div className="note-file-choice-backdrop">
          <section
            className="note-file-choice"
            role="dialog"
            aria-modal="true"
            aria-label={t("Как прикрепить файлы?")}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setChosenFiles([]);
              }
              if (event.key === "Tab") {
                event.stopPropagation();
                const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
                const first = buttons[0],
                  last = buttons[buttons.length - 1];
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
            <h3>{t("Как прикрепить файлы?")}</h3>
            <p>
              {chosenFiles.length === 1
                ? chosenFiles[0].name
                : t("Выбрано файлов: {{count}}", { count: chosenFiles.length })}
            </p>
            <button type="button" autoFocus onClick={() => attachFiles("footer")}>
              <strong>{t("Под заметкой")}</strong>
              <span>{t("Отдельные вложения после текста")}</span>
            </button>
            <button type="button" onClick={() => attachFiles("inline")}>
              <strong>{t("Поверх текста")}</strong>
              <span>{t("Блоки, которые можно перемещать и менять по размеру")}</span>
            </button>
            <button type="button" className="note-file-choice-cancel" onClick={() => setChosenFiles([])}>
              {t("Отмена")}
            </button>
          </section>
        </div>
      )}
      <footer className="note-footer">
        {editing && (
          <div className="note-edit-status">
            <span role="status">{t(saving ? "Сохраняем…" : "Сохраняется автоматически")}</span>
          </div>
        )}
        <div className="note-actions">
          {onPin && (
            <button
              aria-pressed={!!note.pinned}
              className={note.pinned ? "active" : ""}
              aria-label={t(note.pinned ? "Открепить заметку" : "Закрепить заметку")}
              data-tooltip={t(note.pinned ? "Открепить заметку" : "Закрепить заметку")}
              onClick={onPin}
            >
              {note.pinned ? <PinnedStarIcon /> : <PinIcon />}
            </button>
          )}
          <button
            aria-label={t("Копировать")}
            data-tooltip={t(copied ? "Скопировано" : "Копировать")}
            onClick={() => void copy()}
          >
            {copied ? (
              "✓"
            ) : (
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="8" y="3" width="12" height="14" rx="2" />
                <path d="M16 17v3H4V7h4" />
              </svg>
            )}
          </button>
          <button
            className={editing ? "active" : ""}
            aria-label={t(editing ? "Готово" : "Редактировать заметку")}
            data-tooltip={t(editing ? "Готово" : "Редактировать заметку")}
            onClick={onEdit}
          >
            {editing ? (
              "✓"
            ) : (
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z" />
              </svg>
            )}
          </button>
          <button aria-label={t("Удалить заметку")} data-tooltip={t("Удалить заметку")} onClick={onDelete}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7" />
            </svg>
          </button>
        </div>
      </footer>
    </article>
  );
}
