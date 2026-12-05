import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { openUrl } from "@tauri-apps/plugin-opener";
import { translateGithubText } from "../lib/githubImportI18n";
import { localMcp, type GithubMcpInspectResult } from "../lib/mcp";

const SLUG_RE = /^[a-z][a-z0-9-]{0,47}$/;
const STORAGE_KEY = "cosmocode.github-mcp-import-draft.v1";

type SavedMcpDraft = {
  url: string;
  result: GithubMcpInspectResult | null;
  customId: string;
  customName: string;
  command: string;
  argsText: string;
};

function loadDraft(): SavedMcpDraft {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw)
      return { url: "", result: null, customId: "", customName: "", command: "", argsText: "" };
    const parsed = JSON.parse(raw) as Partial<SavedMcpDraft>;
    return {
      url: typeof parsed.url === "string" ? parsed.url : "",
      result: parsed.result ?? null,
      customId: typeof parsed.customId === "string" ? parsed.customId : "",
      customName: typeof parsed.customName === "string" ? parsed.customName : "",
      command: typeof parsed.command === "string" ? parsed.command : "",
      argsText: typeof parsed.argsText === "string" ? parsed.argsText : "",
    };
  } catch {
    return { url: "", result: null, customId: "", customName: "", command: "", argsText: "" };
  }
}

export function GithubMcpImportModal({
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
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<GithubMcpInspectResult | null>(initial.result);
  const [customId, setCustomId] = useState(initial.customId);
  const [customName, setCustomName] = useState(initial.customName);
  const [command, setCommand] = useState(initial.command);
  const [argsText, setArgsText] = useState(initial.argsText);
  const urlRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ url, result, customId, customName, command, argsText }),
      );
    } catch {
      /* Ignore storage quota errors. */
    }
  }, [url, result, customId, customName, command, argsText]);

  useEffect(() => {
    if (open) {
      setError("");
      setTimeout(() => urlRef.current?.focus(), 0);
    }
  }, [open]);

  if (!open) return null;

  const busy = inspecting || saving;

  function dismiss() {
    if (!busy) onClose();
  }

  async function inspect() {
    if (!url.trim() || busy) return;
    setInspecting(true);
    setError("");
    setResult(null);
    try {
      const inspected = await localMcp.inspectGithub(url.trim());
      setResult(inspected);
      setCustomId(inspected.suggestedId);
      setCustomName(inspected.name);
      setCommand(inspected.command);
      setArgsText(inspected.args.join(" "));
    } catch (reason) {
      setError(translateGithubText(String(reason), t));
    } finally {
      setInspecting(false);
    }
  }

  async function handleSave() {
    if (!result || busy) return;
    const cleanId = customId.trim().toLowerCase();
    if (!SLUG_RE.test(cleanId)) {
      setError(
        t("Идентификатор MCP должен содержать только латинские строчные буквы, цифры и дефис."),
      );
      return;
    }
    if (!customName.trim() || !command.trim()) {
      setError(t("Укажите название и команду запуска MCP-сервера."));
      return;
    }
    const parsedArgs = argsText
      .trim()
      .split(/\s+/)
      .filter(Boolean);

    setSaving(true);
    setError("");
    try {
      await localMcp.save(
        {
          id: cleanId,
          catalogId: null,
          version: result.revision.slice(0, 7),
          name: customName.trim(),
          description: result.description || `GitHub: ${result.repository}`,
          command: command.trim(),
          args: parsedArgs,
          cwd: null,
          enabled: false,
          allowedTools: [],
        },
        null,
      );
      window.dispatchEvent(new Event("cosmocode-mcp-changed"));
      onImported();
      onClose();
    } catch (reason) {
      setError(translateGithubText(String(reason), t));
    } finally {
      setSaving(false);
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
        aria-labelledby="github-mcp-import-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            dismiss();
          }
        }}
      >
        <header>
          <h2 id="github-mcp-import-title">{t("Импорт MCP с GitHub")}</h2>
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
            {t("Вставьте ссылку на репозиторий MCP-сервера на GitHub (npm или Python). Сервер добавится выключенным в «Мои MCP», чтобы вы могли проверить его перед запуском.")}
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
              placeholder="https://github.com/owner/mcp-server"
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
                  <dt>{t("Пакет")}</dt>
                  <dd><code>{result.packageName || result.kind}</code></dd>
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

              <div className="skill-command-settings">
                <div className="github-import-fields">
                  <label>
                    <span>{t("Название MCP")}</span>
                    <input
                      type="text"
                      value={customName}
                      onChange={(event) => setCustomName(event.target.value)}
                      disabled={saving}
                    />
                  </label>
                  <label>
                    <span>{t("Идентификатор")}</span>
                    <input
                      type="text"
                      value={customId}
                      maxLength={48}
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      onChange={(event) => setCustomId(event.target.value)}
                      disabled={saving}
                    />
                  </label>
                </div>
                <div className="github-import-fields">
                  <label>
                    <span>{t("Команда запуска")}</span>
                    <input
                      type="text"
                      value={command}
                      onChange={(event) => setCommand(event.target.value)}
                      disabled={saving}
                    />
                  </label>
                  <label>
                    <span>{t("Аргументы")}</span>
                    <input
                      type="text"
                      value={argsText}
                      onChange={(event) => setArgsText(event.target.value)}
                      disabled={saving}
                    />
                  </label>
                </div>
              </div>

              {result.warnings.length > 0 && (
                <div className={`github-import-warnings ${result.riskLevel}`} role="note">
                  <strong>{t("Проверка безопасности")}</strong>
                  <ul>
                    {result.warnings.map((w, i) => (
                      <li key={i}>{translateGithubText(w, t)}</li>
                    ))}
                  </ul>
                </div>
              )}

              {result.preview && (
                <div className="github-import-preview-block">
                  <div className="github-import-preview-head">
                    <span>README.md</span>
                    <span className={`github-risk-badge ${result.riskLevel}`}>
                      {result.riskLevel === "clean"
                        ? t("Чисто")
                        : result.riskLevel === "caution"
                          ? t("Внимание")
                          : t("Риск")}
                    </span>
                  </div>
                  <pre className="github-import-preview">{result.preview}</pre>
                </div>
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
              disabled={busy}
              onClick={() => void handleSave()}
            >
              {saving ? t("Сохранение...") : t("Добавить в Мои MCP")}
            </button>
          )}
        </footer>
      </section>
    </div>
  );
}
