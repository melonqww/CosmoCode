import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { openUrl } from "@tauri-apps/plugin-opener";
import { translateGithubText } from "../lib/githubImportI18n";
import {
  collectionRequest,
  localSkills,
  skillsChanged,
  type GithubInspectResult,
  type GithubSkillCandidate,
} from "../lib/skills";

type EditableCandidate = GithubSkillCandidate & {
  selected: boolean;
  customId: string;
  customName: string;
};

const SLUG_RE = /^[a-z][a-z0-9-]{0,47}$/;
const STORAGE_KEY = "cosmocode.github-skill-import-draft.v1";

type ImportMode = "collection" | "unified" | "separate";
type SavedSkillDraft = {
  mode?: ImportMode;
  groupName?: string;
  groupId?: string;
  url: string;
  result: GithubInspectResult | null;
  items: EditableCandidate[];
  activeIndex: number;
};

function loadDraft(): SavedSkillDraft {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { url: "", result: null, items: [], activeIndex: 0 };
    const parsed = JSON.parse(raw) as Partial<SavedSkillDraft>;
    return {
      mode: parsed.mode, groupId: parsed.groupId, groupName: parsed.groupName,
      url: typeof parsed.url === "string" ? parsed.url : "",
      result: parsed.result ?? null,
      items: Array.isArray(parsed.items) ? parsed.items : [],
      activeIndex: typeof parsed.activeIndex === "number" ? parsed.activeIndex : 0,
    };
  } catch {
    return { url: "", result: null, items: [], activeIndex: 0 };
  }
}

export function GithubSkillImportModal({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}) {
  const { t } = useTranslation();
  const initial = loadDraft();
  const [url, setUrl] = useState(initial.url);
  const [inspecting, setInspecting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<GithubInspectResult | null>(initial.result);
  const [items, setItems] = useState<EditableCandidate[]>(initial.items);
  const [activeIndex, setActiveIndex] = useState(initial.activeIndex);
  const [mode,setMode] = useState<ImportMode>(initial.mode ?? "collection");
  const [groupName,setGroupName] = useState(initial.groupName ?? initial.result?.repository.split("/")[1] ?? "");
  const [groupId,setGroupId] = useState(initial.groupId ?? "");
  const urlRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ url, result, items, activeIndex, mode, groupName, groupId }),
      );
    } catch {
      /* Ignore storage quota errors. */
    }
  }, [url, result, items, activeIndex, mode, groupName, groupId]);

  useEffect(() => {
    if (open) {
      setError("");
      setTimeout(() => urlRef.current?.focus(), 0);
    }
  }, [open]);

  if (!open) return null;

  const busy = inspecting || importing;
  const active = items[activeIndex] ?? null;
  const selectedItems = items.filter((item) => item.selected);

  const grouped = mode !== "separate" && selectedItems.length > 1;
  function dismiss() {
    if (!busy) onClose();
  }

  async function inspect() {
    if (!url.trim() || busy) return;
    setInspecting(true);
    setError("");
    setResult(null);
    setItems([]);
    setActiveIndex(0);
    try {
      const inspected = await localSkills.inspectGithub(url.trim());
      setResult(inspected);
      const repo = inspected.repository.split("/")[1];
      setGroupName(repo);
      setGroupId(("pack-" + repo.toLowerCase().replace(/[^a-z0-9]+/g,"-")).slice(0,48).replace(/-+$/, ""));
      const used = new Set<string>();
      setItems(
        inspected.skills.map((skill, idx) => {
          let id = skill.suggestedId;
          for (let n=2; used.has(id); n++) id = skill.suggestedId.slice(0,44) + "-" + n;
          used.add(id);
          return {
            ...skill,
            selected: idx === 0,
            customId: id,
            customName: skill.name,
          };
        }),
      );
    } catch (reason) {
      setError(translateGithubText(String(reason), t));
    } finally {
      setInspecting(false);
    }
  }

  function updateItem(index: number, patch: Partial<EditableCandidate>) {
    setItems((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  }

  async function handleImport() {
    if (!result || busy) return;
    if (selectedItems.length === 0) {
      setError(t("Выберите хотя бы один скилл для импорта."));
      return;
    }
    const seenIds = new Set<string>();
    for (const item of selectedItems) {
      const cleanId = item.customId.trim().replace(/^\/+/, "").toLowerCase();
      if (!SLUG_RE.test(cleanId)) {
        setError(
          t("Команда должна содержать только латинские строчные буквы, цифры и дефис (например: my-skill)."),
        );
        return;
      }
      if (!item.customName.trim()) {
        setError(t("Укажите название для каждого выбранного скилла."));
        return;
      }
      if (seenIds.has(cleanId)) {
        setError(t("Команды выбранных скиллов не должны повторяться."));
        return;
      }
      seenIds.add(cleanId);
    }

    const packId = groupId.trim().replace(/^\/+/, "").toLowerCase();
    if (grouped && (!SLUG_RE.test(packId) || !groupName.trim())) {
      setError(t("Укажите название и корректную команду для группы."));
      return;
    }
    setImporting(true);
    setError("");
    try {
      if (grouped) {
        const request = collectionRequest(result, selectedItems, packId, groupName, mode === "unified");
        if (request.files.length > 256 || request.files.reduce((sum,f) => sum + f.bytes,0) > 16*1024*1024) {
          setError(t("Выберите меньше разделов. Максимум 256 файлов и 16 МБ."));
          return;
        }
        await localSkills.importGithub(request);
      } else {
        for (const item of selectedItems) {
          const cleanId = item.customId.trim().replace(/^\/+/, "").toLowerCase();
          await localSkills.importGithub({
            id: cleanId,
            name: item.customName.trim(),
            description: item.description,
            author: result.author,
            license: result.license,
            repository: result.repository,
            revision: result.revision,
            folder: item.folder,
            files: item.files,
          });
          setItems(previous => previous.map(row => row.folder === item.folder ? {...row, selected:false} : row));
        }
      }
      setItems([]);
      setResult(null);
      skillsChanged();
      onImported();
      onClose();
    } catch (reason) {
      skillsChanged();
      setError(translateGithubText(String(reason), t));
    } finally {
      setImporting(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      <section
        className="mcp-config-dialog skill-details-dialog github-import-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="github-skill-import-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            dismiss();
          }
        }}
      >
        <header>
          <h2 id="github-skill-import-title">{t("Импорт скилла с GitHub")}</h2>
          <button
            type="button"
            className="mcp-dialog-close"
            disabled={busy}
            onClick={dismiss}
            aria-label={t("Закрыть")}
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="m5 5 10 10M15 5 5 15" />
            </svg>
          </button>
        </header>

        <div className="mcp-config-body">
          <p className="mcp-config-help">
            {t("Вставьте ссылку на репозиторий, папку или файл SKILL.md. Скилл проверится и будет обновляться с GitHub.")}
          </p>

          <form
            className="mcp-field-row"
            onSubmit={(event) => {
              event.preventDefault();
              void inspect();
            }}
          >
            <input
              ref={urlRef}
              type="url"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://github.com/owner/repo"
              aria-label={t("Ссылка на GitHub")}
              disabled={busy}
            />
            <button type="submit" disabled={!url.trim() || busy}>
              {inspecting ? t("Проверка...") : t("Проверить")}
            </button>
          </form>

          {error && (
            <p className="mcp-error" role="alert">
              {error}
            </p>
          )}

          {result && (
            <>
              <dl className="skill-metadata">
                <div>
                  <dt>{t("Автор")}</dt>
                  <dd>{result.author}</dd>
                </div>
                <div>
                  <dt>{t("Лицензия")}</dt>
                  <dd>{translateGithubText(result.license, t)}</dd>
                </div>
                <div>
                  <dt>{t("Репозиторий")}</dt>
                  <dd>{result.repository} (★ {result.stars.toLocaleString()})</dd>
                </div>
                <div>
                  <dt>{t("Коммит")}</dt>
                  <dd><code>{result.revision.slice(0, 7)}</code></dd>
                </div>
              </dl>

              <a
                className="skill-source-link"
                href={`https://github.com/${result.repository}/tree/${result.revision}`}
                onClick={(event) => {
                  event.preventDefault();
                  void openUrl(event.currentTarget.href).catch((reason) => setError(String(reason)));
                }}
              >
                {t("Открыть на GitHub")} ↗
              </a>

              {result.limited && <p>{t("Показаны первые 40 навыков. Укажите ссылку на подпапку для остальных.")}</p>}
              {items.length > 1 && (
                <div className="skill-group-options">
                  <label><input type="checkbox" disabled={busy} checked={selectedItems.length === items.length}
                    onChange={e => setItems(items.map(item => ({...item,selected:e.target.checked})))}/>
                    {t("Выбрать все")} ({selectedItems.length}/{items.length})</label>
                  {selectedItems.length > 1 && <>
                    <div className="skill-group-modes">
                      {(["collection","unified","separate"] as const).map(value => (
                        <button key={value} type="button" disabled={busy} aria-pressed={mode===value} onClick={()=>setMode(value)}>
                          {value==="collection"?t("Коллекция"):value==="unified"?t("Единый навык"):t("По отдельности")}
                        </button>
                      ))}
                    </div>
                    {grouped ? <>
                      <small>{mode==="collection" ? t("Одна карточка. Вызов раздела через /команда:раздел.") : t("Одна команда. Модель выбирает нужные разделы по индексу.")}</small>
                      <div className="github-import-fields">
                        <label>{t("Название группы")}<input value={groupName} disabled={busy} maxLength={80} onChange={e=>setGroupName(e.target.value)}/></label>
                        <label>{t("Команда (без /)")}<input value={groupId} maxLength={48} disabled={busy} onChange={e=>setGroupId(e.target.value)}/></label>
                      </div>
                    </> : <small>{t("Каждый навык устанавливается отдельно со своей командой.")}</small>}
                  </>}
                </div>
              )}
              {items.length > 1 && (
                <div className="github-import-list" role="list">
                  {items.map((item, idx) => (
                    <div
                      key={item.folder}
                      role="listitem"
                      className={`github-import-list-item ${idx === activeIndex ? "active" : ""}`}
                      onClick={() => setActiveIndex(idx)}
                    >
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={item.selected}
                        onChange={(event) => updateItem(idx, { selected: event.target.checked })}
                        onClick={(event) => event.stopPropagation()}
                        aria-label={item.customName}
                      />
                      <span className="github-import-list-name">
                        <strong>{item.customName}</strong>
                        <code>{grouped ? (mode === "collection" ? "/" + groupId + ":" : "") : "/"}{item.customId}</code>
                      </span>
                      <span className={`github-risk-badge ${item.riskLevel}`}>
                        {item.riskLevel === "clean"
                          ? t("Чисто")
                          : item.riskLevel === "caution"
                            ? t("Внимание")
                            : t("Риск")}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {active && (
                <>
                  <div className="skill-command-settings">
                    {grouped && <small>{active.folder}</small>}
                    <div className="github-import-fields">
                      <label>
                        <span>{t("Название скилла")}</span>
                        <input
                          type="text"
                          value={active.customName}
                          onChange={(event) =>
                            updateItem(activeIndex, { customName: event.target.value })
                          }
                          disabled={importing}
                        />
                      </label>
                      <label>
                        <span>{grouped ? t("Код раздела") : t("Команда (без /)")}</span>
                        <div className="skill-command-field">
                          <span aria-hidden="true">/</span>
                          <input
                            type="text"
                            value={active.customId}
                            maxLength={48}
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            onChange={(event) =>
                              updateItem(activeIndex, {
                                customId: event.target.value.replace(/^\/+/, ""),
                              })
                            }
                            disabled={importing}
                          />
                        </div>
                      </label>
                    </div>
                  </div>

                  {active.warnings.length > 0 && (
                    <div className={`github-import-warnings ${active.riskLevel}`} role="note">
                      <strong>{t("Проверка безопасности")}</strong>
                      <ul>
                        {active.warnings.map((w, i) => (
                          <li key={i}>{translateGithubText(w, t)}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="github-import-preview-block">
                    <div className="github-import-preview-head">
                      <span>
                        SKILL.md · {active.files.length} {t("файл.")} · {(active.totalBytes / 1024).toFixed(1)} KB
                      </span>
                      <span className={`github-risk-badge ${active.riskLevel}`}>
                        {active.riskLevel === "clean"
                          ? t("Чисто")
                          : active.riskLevel === "caution"
                            ? t("Внимание")
                            : t("Риск")}
                      </span>
                    </div>
                    <pre className="github-import-preview">{active.preview}</pre>
                  </div>
                </>
              )}
            </>
          )}
        </div>

        <footer>
          <button type="button" disabled={busy} onClick={dismiss}>
            {t("Закрыть")}
          </button>
          {result && (
            <button
              type="button"
              className="skill-install-button"
              disabled={busy || selectedItems.length === 0}
              onClick={() => void handleImport()}
            >
              {importing
                ? t("Импорт...")
                : selectedItems.length > 1
                  ? t("Импортировать ({{count}})", { count: selectedItems.length })
                  : t("Установить")}
            </button>
          )}
        </footer>
      </section>
    </div>
  );
}
