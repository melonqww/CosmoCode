import { useRef, useState } from "react";
import { t } from "../../i18n";
import {
  parseFrontmatter,
  serializeFrontmatter,
  type ObsidianProperty,
} from "../../lib/obsidianMarkdown";
import { CloseIcon } from "../ui/CloseIcon";
import { DisclosureIcon } from "../ui/Icons";

export function ObsidianProperties({
  markdown,
  onChange,
  onFormat,
  onAttachImage,
}: {
  markdown: string;
  onChange: (nextMarkdown: string) => void;
  onFormat?: (prefix: string, suffix: string, placeholder: string) => void;
  onAttachImage?: (file: File) => void;
}) {
  const parsed = parseFrontmatter(markdown);
  const [open, setOpen] = useState(parsed.properties.length > 0);
  const [adding, setAdding] = useState(false);
  const [newKey, setNewKey] = useState("");
  const [newVal, setNewVal] = useState("");
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  const commit = (nextProps: ObsidianProperty[]) => {
    onChange(serializeFrontmatter(nextProps, parsed.body));
  };

  const handleAdd = () => {
    const k = newKey.trim().replace(/\s+/g, "_");
    if (!k) return;
    const isList = k === "tags" || k === "aliases" || newVal.includes(",");
    const val: string | string[] = isList
      ? newVal
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : newVal.trim();
    const existingIdx = parsed.properties.findIndex((p) => p.key === k);
    const next = [...parsed.properties];
    if (existingIdx >= 0) next[existingIdx] = { key: k, value: val };
    else next.push({ key: k, value: val });
    commit(next);
    setNewKey("");
    setNewVal("");
    setAdding(false);
    setOpen(true);
  };

  const handleUpdate = (index: number, raw: string) => {
    const next = [...parsed.properties];
    const current = next[index];
    if (!current) return;
    const isList = current.key === "tags" || current.key === "aliases" || Array.isArray(current.value);
    next[index] = {
      key: current.key,
      value: isList
        ? raw
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : raw,
    };
    commit(next);
  };

  const handleRemove = (index: number) => {
    const next = parsed.properties.filter((_, i) => i !== index);
    commit(next);
  };

  return (
    <div className="obsidian-properties" data-open={open}>
      <div className="obsidian-properties-header">
        <button
          type="button"
          className="obsidian-properties-toggle"
          aria-expanded={open}
          data-tooltip={open ? t("Свернуть свойства заметки") : t("Раскрыть свойства заметки")}
          onClick={() => setOpen((v) => !v)}
        >
          <DisclosureIcon
            className={`obsidian-properties-chevron${open ? " open" : ""}`}
            direction="right"
          />
          <span>
            {t("Свойства")}
            {parsed.properties.length > 0 ? ` (${parsed.properties.length})` : ""}
          </span>
        </button>

        <div className="obsidian-properties-tools" role="toolbar" aria-label={t("Инструменты заметки")} onMouseDown={event=>{if(event.target instanceof Element && event.target.closest(".obsidian-tool-btn"))event.preventDefault();}}>
          {onFormat && (
            <>
              <button
                type="button"
                className="obsidian-tool-btn"
                aria-label={t("Жирный текст")}
                data-tooltip={t("Жирный (**текст**)")}
                onClick={() => onFormat("**", "**", t("текст"))}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="M6 4h5a3 3 0 0 1 0 6H6zm0 6h6a3 3 0 0 1 0 6H6z" />
                </svg>
              </button>
              <button
                type="button"
                className="obsidian-tool-btn"
                aria-label={t("Курсив")}
                data-tooltip={t("Курсив (*текст*)")}
                onClick={() => onFormat("*", "*", t("текст"))}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="M8 4h6M6 16h6m0-12-4 12" />
                </svg>
              </button>
              <button
                type="button"
                className="obsidian-tool-btn"
                aria-label={t("Выделение маркером")}
                data-tooltip={t("Выделение маркером (==текст==)")}
                onClick={() => onFormat("==", "==", t("важно"))}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="m11.8 3.8 4.4 4.4-7.2 7.2H4.6v-4.4zM3.5 17.5h13" />
                </svg>
              </button>
              <button
                type="button"
                className="obsidian-tool-btn"
                aria-label={t("Фрагмент кода")}
                data-tooltip={t("Вставить код (`code`)")}
                onClick={() => onFormat("`", "`", "code")}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="m7 6-4 4 4 4m6-8 4 4-4 4m-2-10-2 12" />
                </svg>
              </button>
              <button
                type="button"
                className="obsidian-tool-btn"
                aria-label={t("Чекбокс")}
                data-tooltip={t("Добавить чекбокс (- [ ])")}
                onClick={() => onFormat("\n- [ ] ", "", t("Задача"))}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <rect x="3.5" y="3.5" width="13" height="13" rx="3" />
                  <path d="m7 10.2 2.2 2.2 4-4.6" />
                </svg>
              </button>
              <button
                type="button"
                className="obsidian-tool-btn"
                aria-label={t("Блок Callout")}
                data-tooltip={t("Вставить блок Callout (> [!note])")}
                onClick={() => onFormat("\n> [!note] ", "\n> ", t("Заголовок"))}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <rect x="3" y="3.5" width="14" height="13" rx="2.5" />
                  <path d="M10 7.5v3.5m0 2.6h.01" />
                </svg>
              </button>
              <button
                type="button"
                className="obsidian-tool-btn"
                aria-label={t("Вики-ссылка")}
                data-tooltip={t("Вставить вики-ссылку ([[Заметка]])")}
                onClick={() => onFormat("[[", "]]", t("Заметка"))}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="M8.5 11.5 11.5 8.5M7 8.5 5.2 10.3a3 3 0 0 0 4.2 4.2l1.8-1.8m1.8-1.8 1.8-1.8a3 3 0 0 0-4.2-4.2L8.8 6.7" />
                </svg>
              </button>
            </>
          )}
          {onAttachImage && (
            <>
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                style={{ display: "none" }}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) onAttachImage(file);
                }}
              />
              <button
                type="button"
                className="obsidian-tool-btn"
                aria-label={t("Вставить изображение")}
                data-tooltip={t("Вставить фото в заметку")}
                onClick={() => imageInputRef.current?.click()}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <rect x="3" y="4" width="14" height="12" rx="2.5" />
                  <circle cx="7.5" cy="8.2" r="1.2" />
                  <path d="m4.5 14 3.5-3.5 2.5 2.5 2.2-2.2 2.8 3.2" />
                </svg>
              </button>
            </>
          )}
          <span className="obsidian-tools-sep" aria-hidden="true" />
          <button
            type="button"
            className="obsidian-properties-add-btn"
            data-tooltip={t("Добавить YAML-свойство заметки")}
            onClick={() => {
              setOpen(true);
              setAdding((v) => !v);
            }}
          >
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12" /></svg><span>{t("Свойство")}</span>
          </button>
        </div>
      </div>

      <div className={`obsidian-properties-collapse${open ? " is-open" : ""}`}>
        <div className="obsidian-properties-collapse-inner">
          <div className="obsidian-properties-body">
            {parsed.properties.map((prop, index) => (
              <div key={`${prop.key}-${index}`} className="obsidian-prop-row">
                <span className="obsidian-prop-key">{prop.key}</span>
                <input
                  className="obsidian-prop-input"
                  value={Array.isArray(prop.value) ? prop.value.join(", ") : prop.value}
                  placeholder={prop.key === "tags" ? t("тег1, тег2") : t("Значение…")}
                  onChange={(event) => handleUpdate(index, event.target.value)}
                />
                <button
                  type="button"
                  className="obsidian-prop-remove"
                  aria-label={t("Удалить свойство")}
                  data-tooltip={t("Удалить свойство")}
                  onClick={() => handleRemove(index)}
                >
                  <CloseIcon size={13} />
                </button>
              </div>
            ))}
            {adding && (
              <div className="obsidian-prop-row is-new">
                <input
                  autoFocus
                  className="obsidian-prop-key-input"
                  value={newKey}
                  placeholder={t("Ключ (напр. tags)")}
                  onChange={(event) => setNewKey(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") handleAdd();
                    if (event.key === "Escape") setAdding(false);
                  }}
                />
                <input
                  className="obsidian-prop-input"
                  value={newVal}
                  placeholder={t("Значение…")}
                  onChange={(event) => setNewVal(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") handleAdd();
                    if (event.key === "Escape") setAdding(false);
                  }}
                />
                <button type="button" className="obsidian-prop-save" onClick={handleAdd}>
                  {t("Ок")}
                </button>
              </div>
            )}
            {parsed.properties.length === 0 && !adding && (
              <p className="obsidian-prop-empty">
                {t("Нет YAML-свойств. Нажмите «+ Свойство», чтобы добавить.")}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
