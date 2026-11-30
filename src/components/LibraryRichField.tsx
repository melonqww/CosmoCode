import { useLayoutEffect, useRef, type FormEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { sanitizeNoteHtml, plainNoteHtml } from "../lib/personalNotes";
import "./LibraryRichField.css";
export type RichFormatter = (command: string, value?: string) => void;
export function LibraryRichField({
  label,
  text,
  html,
  limit,
  singleLine = false,
  disabled,
  onChange,
  formatTarget,
  onAttachFiles,
}: {
  label: string;
  text: string;
  html?: string;
  limit: number;
  singleLine?: boolean;
  disabled: boolean;
  onChange: (text: string, html: string) => void;
  formatTarget?: RefObject<RichFormatter | null>;
  onAttachFiles?: () => void;
}) {
  const { t } = useTranslation();
  const editor = useRef<HTMLDivElement>(null),
    range = useRef<Range | null>(null),
    lastEmitted = useRef<string | null>(null);
  const incoming = html ?? plainNoteHtml(text);
  useLayoutEffect(() => {
    if (editor.current && incoming !== lastEmitted.current) {
      editor.current.innerHTML = sanitizeNoteHtml(incoming);
      lastEmitted.current = incoming;
    }
  }, [incoming]);
  function remember() {
    const selection = window.getSelection();
    if (!editor.current || !selection?.rangeCount) return;
    const selected = selection.getRangeAt(0);
    if (editor.current.contains(selected.commonAncestorContainer)) range.current = selected.cloneRange();
  }
  function currentText() {
    const value = (editor.current?.innerText ?? "").replace(/\r/g, "");
    return singleLine ? value.replace(/\n/g, " ") : value;
  }
  function emit() {
    const element = editor.current;
    if (!element) return;
    let plain = currentText();
    if (plain.length > limit) {
      plain = plain.slice(0, limit);
      element.innerHTML = plainNoteHtml(plain);
      const caret = document.createRange();
      caret.selectNodeContents(element);
      caret.collapse(false);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(caret);
    }
    const clean = sanitizeNoteHtml(element.innerHTML);
    lastEmitted.current = clean;
    onChange(plain, clean);
    remember();
  }
  function selectedLength() {
    const selection = window.getSelection();
    return editor.current &&
      selection?.rangeCount &&
      editor.current.contains(selection.getRangeAt(0).commonAncestorContainer)
      ? selection.toString().length
      : 0;
  }
  function beforeInput(event: FormEvent<HTMLDivElement>) {
    const input = event.nativeEvent as InputEvent;
    if (singleLine && ["insertParagraph", "insertLineBreak"].includes(input.inputType)) {
      event.preventDefault();
      return;
    }
    if (
      input.data &&
      !input.isComposing &&
      input.inputType.startsWith("insert") &&
      currentText().length - selectedLength() + input.data.length > limit
    )
      event.preventDefault();
  }
  function activate() {
    remember();
    if (formatTarget) formatTarget.current = format;
  }
  function toolbarFormat(command: string, value?: string) {
    (formatTarget?.current ?? format)(command, value);
  }
  useLayoutEffect(() => {
    if (singleLine) editor.current?.focus();
  }, [singleLine]);
  function format(command: string, value?: string) {
    const element = editor.current;
    if (!element || disabled) return;
    element.focus();
    const selection = window.getSelection();
    if (range.current && element.contains(range.current.commonAncestorContainer)) {
      selection?.removeAllRanges();
      selection?.addRange(range.current);
    }
    document.execCommand("styleWithCSS", false, "false");
    document.execCommand(command, false, value);
    emit();
  }
  return (
    <div className={"library-rich-field " + (singleLine ? "is-title" : "is-description")}>
      <div className="library-rich-label">{label}</div>
      {!singleLine && (
        <div className="note-tools library-rich-tools" role="toolbar" aria-label={t("Оформление текста")}>
          {[
            { command: "bold", label: "Жирный", icon: <b>B</b> },
            { command: "underline", label: "Подчёркнутый", icon: <u>U</u> },
            { command: "italic", label: "Курсив", icon: <i>I</i> },
            { command: "strikeThrough", label: "Зачёркнутый", icon: <s>S</s> },
          ].map((tool) => (
            <button
              type="button"
              key={tool.command}
              disabled={disabled}
              aria-label={t(tool.label)}
              data-tooltip={t(tool.label)}
              onPointerDown={(event) => {
                remember();
                event.preventDefault();
              }}
              onClick={() => toolbarFormat(tool.command)}
            >
              {tool.icon}
            </button>
          ))}
          <span className="note-tool-divider" />
          {["#dddfe3", "#b5bbc7", "#a7bcd3", "#91ba9d", "#8fb8dc", "#b59bd9"].map((color) => (
            <button
              type="button"
              className="note-color"
              key={color}
              disabled={disabled}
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
              <span style={{ background: color === "#dddfe3" ? "var(--text)" : color }} />
            </button>
          ))}
          <span className="note-tool-divider" />
          {[
            { command: "formatBlock", value: "h2", label: "Заголовок", icon: "H₂" },
            { command: "formatBlock", value: "p", label: "Обычный текст", icon: "¶" },
            { command: "insertUnorderedList", value: undefined, label: "Маркированный список", icon: "•≡" },
            { command: "insertOrderedList", value: undefined, label: "Нумерованный список", icon: "1≡" },
            { command: "formatBlock", value: "blockquote", label: "Цитата", icon: "❞" },
            { command: "formatBlock", value: "pre", label: "Блок кода", icon: "</>" },
            { command: "justifyLeft", label: "По левому краю", icon: "≡" },
            { command: "justifyCenter", label: "По центру", icon: "≣" },
            { command: "removeFormat", label: "Убрать оформление", icon: "T×" },
          ].map((tool) => (
            <button
              type="button"
              disabled={disabled}
              key={tool.command}
              aria-label={t(tool.label)}
              data-tooltip={t(tool.label)}
              onPointerDown={(event) => {
                remember();
                event.preventDefault();
              }}
              onClick={() => format(tool.command)}
            >
              {tool.icon}
            </button>
          ))}
          {onAttachFiles && (
            <>
              <span className="note-tool-divider" />
              <button
                type="button"
                disabled={disabled}
                aria-label={t("Прикрепить файлы")}
                data-tooltip={t("Прикрепить файлы")}
                onPointerDown={(event) => event.preventDefault()}
                onClick={onAttachFiles}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m8 13 7-7a3 3 0 0 1 4 4L9 20a5 5 0 0 1-7-7L13 2" />
                </svg>
              </button>
            </>
          )}
        </div>
      )}
      <div
        ref={editor}
        className="library-rich-editor"
        contentEditable={!disabled}
        suppressContentEditableWarning
        role="textbox"
        aria-label={label}
        aria-multiline={!singleLine}
        aria-disabled={disabled}
        data-placeholder={t(singleLine ? "Для чего эти файлы?" : "Короткое описание")}
        onBeforeInput={beforeInput}
        onInput={emit}
        onBlur={remember}
        onFocus={activate}
        onMouseUp={activate}
        onKeyUp={activate}
        onPaste={(event) => {
          event.preventDefault();
          const available = Math.max(0, limit - currentText().length + selectedLength());
          let value = event.clipboardData.getData("text/plain");
          if (singleLine) value = value.replace(/[\r\n]+/g, " ");
          document.execCommand("insertText", false, value.slice(0, available));
          emit();
        }}
      />
      <small className="library-field-count">
        {text.length} / {limit}
      </small>
    </div>
  );
}
