import {ExtensionTransfer} from "./ExtensionTransfer";
import {InstallCancelled} from "../lib/extensionTransfers";
import { CloseIcon } from "./ui/CloseIcon";
import { mcpConfigKey, mcpStatus, type McpCheck } from "../lib/mcpStatus";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { mcpEntries, type McpEntry } from "../lib/catalogUpdates";
import { DownloadProgress } from "./CatalogUpdates";
import { CatalogUpdateDot } from "./CatalogUpdateDot";
import { ModelFolderButton } from "./models/RepositoryDownload";
import { markUpdateSeen, useCatalogNotices } from "../lib/catalogNotices";
import { SkillsCatalog } from "./SkillsCatalog";
import { GithubSkillImportModal } from "./GithubSkillImportModal";
import { GithubMcpImportModal } from "./GithubMcpImportModal";
import {
  localMcp,
  type LocalMcpConfig,
  type McpCatalog,
  type McpConnection,
  type McpProgress,
} from "../lib/mcp";
import retired from "../../tools/retired-catalog.json";
import "./McpWorkspace.css";
export function McpIcon() {
  return (
    <svg className="mcp-navigation-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 8h3.5C7 7.4 6.7 6.8 6.7 6.1a2.3 2.3 0 0 1 4.6 0c0 .7-.3 1.3-.8 1.9H15v4.2c.6-.5 1.2-.8 1.9-.8a2.3 2.3 0 0 1 0 4.6c-.7 0-1.3-.3-1.9-.8V20h-4.5c.5-.6.8-1.2.8-1.9a2.3 2.3 0 0 0-4.6 0c0 .7.3 1.3.8 1.9H4a1 1 0 0 1-1-1v-3.8c.6.5 1.2.8 1.9.8a2.3 2.3 0 0 0 0-4.6c-.7 0-1.3.3-1.9.8V9a1 1 0 0 1 1-1Z" />
      <path d="M19 1.5c.4 1.9 1.1 2.6 3 3-1.9.4-2.6 1.1-3 3-.4-1.9-1.1-2.6-3-3 1.9-.4 2.6-1.1 3-3Z" />
    </svg>
  );
}
type Entry = Pick<
  McpEntry,
  "id" | "name" | "description" | "repository" | "requirements" | "license" | "version"
> & { kind: string; latestVersion?: string; retiredReason?: string };
function Gear() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m9 3-1 3-3 1-2 4 2 2v3l3 2 1 3h5l1-3 3-2v-3l2-2-2-4-3-1-1-3Z" />
      <circle cx="11.5" cy="12" r="3" />
    </svg>
  );
}
export function McpWorkspace({ sidebarControl }: { sidebarControl: ReactNode }) {
  const { t } = useTranslation();
  const mcpNotices = useCatalogNotices("mcp"),
    skillNotices = useCatalogNotices("skill");
  const [checks, setChecks] = useState<Record<string, McpCheck>>({});
  const [reviewed, setReviewed] = useState(mcpEntries),
    [download, setDownload] = useState<McpProgress | null>(null);
  useEffect(() => {
    const changed = () => setReviewed(mcpEntries);
    const connectionsChanged = () => {
      void refresh().catch((reason) => {
        if (alive.current) setPageError(String(reason));
      });
    };
    window.addEventListener("cosmocode-catalog-updates", changed);
    window.addEventListener("cosmocode-mcp-changed", connectionsChanged);
    return () => {
      window.removeEventListener("cosmocode-catalog-updates", changed);
      window.removeEventListener("cosmocode-mcp-changed", connectionsChanged);
    };
  }, []);
  const [tab, setTab] = useState<"mcp" | "skills">("mcp"),
    [view, setView] = useState<"library" | "installed">("library"),
    [skillView, setSkillView] = useState<"library" | "installed">("library");
  const [query, setQuery] = useState(""),
    [skillQuery, setSkillQuery] = useState(""),
    [githubImportOpen, setGithubImportOpen] = useState(false),
    [mcpGithubImportOpen, setMcpGithubImportOpen] = useState(false);
  useEffect(() => {
    setGithubImportOpen(false);
    setMcpGithubImportOpen(false);
  }, [tab]);
  const [connections, setConnections] = useState<McpConnection[]>([]),
    [selected, setSelected] = useState<Entry | null>(null),
    [draft, setDraft] = useState<LocalMcpConfig | null>(null),
    [catalog, setCatalog] = useState<McpCatalog | null>(null);
  const [folders, setFolders] = useState<string[]>([]),
    [secret, setSecret] = useState(""),
    [secretAction, setSecretAction] = useState<"keep" | "replace" | "clear">("keep");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [pageError, setPageError] = useState(""),
    [phase, setPhase] = useState("");
  const alive = useRef(true),
    trigger = useRef<HTMLElement | null>(null),
    closeButton = useRef<HTMLButtonElement>(null),
    operation = useRef<string | null>(null);
  async function refresh() {
    const data = await localMcp.list();
    if (alive.current) setConnections(data.connections);
    return data.connections;
  }
  useEffect(() => {
    alive.current = true;
    void refresh().catch((reason) => setPageError(String(reason)));
    return () => {
      alive.current = false;
      if (operation.current && !operation.current.startsWith("install-")) void localMcp.stop(operation.current).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (selected) closeButton.current?.focus();
  }, [selected]);
  function dismiss() {
    if (busy && !operation.current?.startsWith("install-")) return;
    if(operation.current?.startsWith("install-")){operation.current=null;setBusy(false);setDownload(null);setPhase("");}
    setSelected(null);
    setDraft(null);
    setError("");
    setSecret("");
    trigger.current?.focus();
  }
  function show(entry: Entry, connection?: McpConnection) {
    trigger.current = document.activeElement as HTMLElement;
    setSelected(entry);
    setError("");
    setSecret("");
    setSecretAction("keep");
    setDraft(connection?.config ?? null);
    setCatalog(connection?.catalog ?? null);
    setFolders(
      connection?.config.catalogId === "filesystem"
        ? connection.config.args.slice(1)
        : connection?.config.catalogId === "git"
          ? connection.config.args.slice(1)
          : [],
    );
    if (connection) void markUpdateSeen("mcp", entry.id).catch((reason) => setError(String(reason)));
  }
  async function install(update = false) {
    if (!selected || busy) return;
    const entry = selected;
    setBusy(true);
    setError("");
    setDownload(null);
    setPhase("Скачиваем сервер и зависимости…");
    operation.current = "install-" + entry.id;
    try {
      const config = await localMcp.install(
        entry.id,
        (event) => {
          if (alive.current && operation.current==="install-"+entry.id) setDownload(event);
        },
        update,
      );
      window.dispatchEvent(new Event("cosmocode-mcp-changed"));
      const data = await refresh();
      if (alive.current && operation.current==="install-"+entry.id) {
        setDraft(config);
        setCatalog(data.find((row) => row.config.id === config.id)?.catalog ?? null);
        setView("installed");
        setQuery("");
      }
    } catch (reason) {
      if (alive.current && operation.current==="install-"+entry.id && !(reason instanceof InstallCancelled)) setError(String(reason));
    } finally {
      if (operation.current==="install-"+entry.id) {
        operation.current = null;
        if (alive.current) {
        setBusy(false);
        setPhase("");
        setDownload(null);
        }
      }
    }
  }
  async function chooseFolders() {
    try {
      const chosen = await open({ directory: true, multiple: selected?.id === "filesystem" });
      if (chosen) {
        setFolders(Array.isArray(chosen) ? chosen : [chosen]);
        setCatalog(null);
        setDraft((current) => (current ? { ...current, allowedTools: [] } : null));
      }
    } catch (reason) {
      setError(String(reason));
    }
  }
  function configuration(): LocalMcpConfig {
    if (!draft) throw Error("MCP is not installed");
    const config = { ...draft, args: [...draft.args] };
    if (selected?.id === "filesystem") config.args = [config.args[0], ...folders];
    if (selected?.id === "git") config.args = ["--repository", folders[0]];
    return config;
  }
  async function saveSecret() {
    if (!selected || secretAction === "keep") return;
    await localMcp.secret(selected.id, secretAction === "clear" ? "" : secret);
    setSecret("");
    setSecretAction("keep");
  }
  async function probe() {
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    setPhase("Проверяем подключение…");
    operation.current = draft.id;
    let checked: LocalMcpConfig | null = null;
    try {
      await saveSecret();
      checked = configuration();
      const found = await localMcp.probe(checked);
      if (alive.current) {
        setChecks((current) => ({
          ...current,
          [checked!.id]: { key: mcpConfigKey(checked!), status: "passed" },
        }));
        setCatalog(found);
        setDraft((current) =>
          current
            ? {
                ...current,
                allowedTools: current.allowedTools.filter((name) =>
                  found.tools.some((tool) => tool.name === name),
                ),
              }
            : null,
        );
      }
    } catch (reason) {
      if (alive.current) {
        if (checked)
          setChecks((current) => ({
            ...current,
            [checked!.id]: { key: mcpConfigKey(checked!), status: "failed" },
          }));
        setCatalog(null);
        setError(String(reason));
      }
    } finally {
      operation.current = null;
      if (alive.current) {
        setBusy(false);
        setPhase("");
      }
    }
  }
  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    try {
      await saveSecret();
      await localMcp.save(configuration(), catalog);
      await refresh();
      if (alive.current) {
        setSelected(null);
        setDraft(null);
        setView("installed");
        trigger.current?.focus();
      }
    } catch (reason) {
      if (alive.current) setError(String(reason));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function remove() {
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    try {
      if (draft.catalogId) await localMcp.uninstall(draft.catalogId);
      else await localMcp.remove(draft.id);
      window.dispatchEvent(new Event("cosmocode-mcp-changed"));
      await refresh();
      if (alive.current) {
        setDraft(null);
        setSelected(null);
        trigger.current?.focus();
      }
    } catch (reason) {
      if (alive.current) setError(String(reason));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  const skills = tab === "skills",
    pageView = skills ? skillView : view,
    pageQuery = skills ? skillQuery : query;
  const search = query.trim().toLocaleLowerCase(),
    installed = new Set(connections.map((row) => row.config.catalogId).filter(Boolean));
  const matches = (entry: Entry) =>
    (t(entry.name) + " " + t(entry.description)).toLocaleLowerCase().includes(search);
  const entryFor = (row: McpConnection): Entry =>
    [...reviewed, ...retired.mcps].find((entry) => entry.id === row.config.catalogId) ?? {
      id: row.config.id,
      name: row.config.name,
      description: row.config.description,
      repository: "",
      requirements: "",
      license: "",
      version: row.config.version ?? "",
      kind: "existing",
    };
  const available = reviewed.filter((row) => !installed.has(row.id) && matches(row));
  const mine = connections.filter((row) => matches(entryFor(row)));
  const needFolders = selected?.id === "filesystem" || selected?.id === "git",
    validFolders = !needFolders || folders.length > 0;
  const needsInstall =
    !!draft && connections.some((connection) => connection.config.id === draft.id && connection.needsInstall);
  const draftCheck =
    draft && checks[draft.id]?.key === mcpConfigKey(configuration()) ? checks[draft.id] : null;
  const selectedSource = selected ? reviewed.find((row) => row.id === selected.id) : null;
  const updateVersion =
    draft &&
    !selected?.retiredReason &&
    selectedSource?.latestVersion &&
    selectedSource.latestVersion !== (draft.version ?? selectedSource.version)
      ? selectedSource.latestVersion
      : null;
  useEffect(() => {
    if (updateVersion && selected)
      void markUpdateSeen("mcp", selected.id).catch((reason) => setError(String(reason)));
  }, [selected?.id, updateVersion]);
  return (
    <>
      <header className="main-header storage-header mcp-header">
        {sidebarControl}
        <div className="storage-navigation" role="group" aria-label={t("MCP и скиллы")}>
          <button
            type="button"
            aria-pressed={!skills}
            className={!skills ? "active" : ""}
            onClick={() => {
              setTab("mcp");
            }}
          >
            MCP{mcpNotices.unread.length > 0 && <CatalogUpdateDot />}
          </button>
          <button
            type="button"
            aria-pressed={skills}
            className={skills ? "active" : ""}
            onClick={() => {
              setTab("skills");
            }}
          >
            {t("Скиллы")}
            {skillNotices.unread.length > 0 && <CatalogUpdateDot />}
          </button>
        </div>
      </header>
      <section className="mcp-workspace">
        <div className="mcp-library-toolbar">
          <div className="mcp-catalog-intro">
            <h2>{t(skills ? "Каталог скиллов" : "Каталог MCP")}</h2>
            <p>
              {t(
                skills
                  ? "Инструкции и готовые подходы для задач помощника."
                  : "Инструменты для работы с файлами и приложениями на вашем компьютере.",
              )}
            </p>
          </div>
          <div
            className="mcp-library-switch"
            role="group"
            aria-label={t(skills ? "Каталог скиллов" : "Каталог MCP")}
          >
            <button
              aria-pressed={pageView === "library"}
              className={pageView === "library" ? "active" : ""}
              onClick={() => (skills ? setSkillView("library") : setView("library"))}
            >
              {t("Библиотека")}
            </button>
            <button
              aria-pressed={pageView === "installed"}
              className={pageView === "installed" ? "active" : ""}
              onClick={() => {
                if (skills) setSkillView("installed");
                else {
                  setView("installed");
                  void refresh().catch((reason) => setPageError(String(reason)));
                }
              }}
            >
              {t(skills ? "Мои скиллы" : "Мои MCP")}
              {(skills ? skillNotices : mcpNotices).unread.length > 0 && <CatalogUpdateDot />}
            </button>
          </div>
        </div>
        {skills && (
          <p className="skill-create-hint">
            {t("Создайте свой скилл: напишите")} <code>/create-skill</code> {t("или")}{" "}
            <code>create skill</code> {t("в чате.")}
          </p>
        )}
        <div className="mcp-search-row">
          <div className="mcp-search" role="search">
            <input
              type="search"
              value={pageQuery}
              onChange={(event) => (skills ? setSkillQuery(event.target.value) : setQuery(event.target.value))}
              placeholder={t(skills ? "Поиск скиллов" : "Поиск MCP")}
              aria-label={t(skills ? "Поиск скиллов" : "Поиск MCP")}
            />
          </div>
          <button
            type="button"
            className="skill-github-import-button"
            onClick={() => (skills ? setGithubImportOpen(true) : setMcpGithubImportOpen(true))}
          >
            {t("Импорт с GitHub")}
          </button>
        </div>
        {skills && (
          <GithubSkillImportModal
            open={githubImportOpen}
            onClose={() => setGithubImportOpen(false)}
            onImported={() => {
              setSkillView("installed");
              setSkillQuery("");
            }}
          />
        )}
        {!skills && (
          <GithubMcpImportModal
            open={mcpGithubImportOpen}
            onClose={() => setMcpGithubImportOpen(false)}
            onImported={() => {
              setView("installed");
              setQuery("");
              void refresh().catch((reason) => setPageError(String(reason)));
            }}
          />
        )}
        {skills ? (
          <SkillsCatalog
            view={skillView}
            query={skillQuery}
            onInstalled={() => {
              setSkillView("installed");
              setSkillQuery("");
            }}
          />
        ) : (
          <>
            {pageError && (
              <p className="mcp-error" role="alert">
                {pageError}
              </p>
            )}
            <div className="mcp-card-grid" key={view}>
              {view === "library"
                ? available.map((entry) => (
                    <div className="skill-card-shell" key={entry.id}><button className="mcp-card skill-card" onClick={() => show(entry)}>
                      <span className="mcp-card-copy">
                        <strong>{t(entry.name)}</strong>
                        <span>{t(entry.description)}</span>
                      </span>
                      <span className="mcp-card-add" aria-hidden="true">
                        ›
                      </span>
                    </button><ExtensionTransfer kind="mcp" id={entry.id}/></div>
                  ))
                : mine.map((connection) => {
                    const entry = entryFor(connection);
                    return (
                      <div className="skill-card-shell" key={connection.config.id}>
                        <button className="mcp-card skill-card" onClick={() => show(entry, connection)}>
                          <span className="mcp-card-copy">
                            <strong>
                              {t(entry.name)}
                              {mcpNotices.unread.some((item) => item.id === entry.id) && <CatalogUpdateDot />}
                            </strong>
                            <span>{t(entry.description)}</span>
                            {mcpNotices.updates.some((item) => item.id === entry.id) && (
                              <small className="mcp-update-caption">{t("Доступно обновление")}</small>
                            )}
                            <small>{t(mcpStatus(connection, checks[connection.config.id]))}</small>
                          </span>
                        </button>
                        <ExtensionTransfer kind="mcp" id={entry.id}/><ModelFolderButton kind="mcp" id={entry.id} />
                        <button
                          className="skill-settings-button"
                          aria-label={t("Настроить MCP {{name}}", { name: entry.name })}
                          onClick={() => show(entry, connection)}
                        >
                          <Gear />
                        </button>
                      </div>
                    );
                  })}
            </div>
            {!(view === "library" ? available.length : mine.length) && (
              <p className="mcp-empty-text">
                {t(search ? "Ничего не найдено" : "Нет доступных подключений.")}
              </p>
            )}
          </>
        )}
      </section>
      {selected && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) dismiss();
          }}
        >
          <section
            className="mcp-config-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mcp-config-title"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                dismiss();
              }
              if (event.key === "Tab") {
                const nodes = [
                  ...event.currentTarget.querySelectorAll<HTMLElement>(
                    "button:not(:disabled),input:not(:disabled),a[href]",
                  ),
                ];
                const first = nodes[0],
                  last = nodes[nodes.length - 1];
                if (!nodes.includes(document.activeElement as HTMLElement)) {
                  event.preventDefault();
                  (event.shiftKey ? last : first)?.focus();
                } else if (event.shiftKey && document.activeElement === first) {
                  event.preventDefault();
                  last?.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                  event.preventDefault();
                  first?.focus();
                }
              }
            }}
          >
            <header>
              <h2 id="mcp-config-title">{t(selected.name)}</h2>
              <button ref={closeButton} disabled={busy && !operation.current?.startsWith("install-")} onClick={dismiss} aria-label={t("Закрыть")}>
                <CloseIcon size={15} />
              </button>
            </header>
            <div className="mcp-config-body">
              <p className="skill-description">{t(selected.description)}</p>
              <p className="mcp-config-help">{t(selected.requirements)}</p>
              <dl className="skill-metadata">
                <div>
                  <dt>{t("Автор")}</dt>
                  <dd>{selected.repository.split("/")[0]}</dd>
                </div>
                <div>
                  <dt>{t("Лицензия")}</dt>
                  <dd>{selected.license}</dd>
                </div>
                {selected.version && (
                  <div>
                    <dt>{t("Версия")}</dt>
                    <dd>{draft?.version ?? selected.version}</dd>
                  </div>
                )}
              </dl>
              {selected.repository && (
                <a
                  className="skill-source-link"
                  href={"https://github.com/" + selected.repository}
                  onClick={(event) => {
                    event.preventDefault();
                    void openUrl(event.currentTarget.href).catch((reason) => setError(String(reason)));
                  }}
                >
                  {t("Открыть на GitHub")} ↗
                </a>
              )}
              {!draft && (
                <p className="mcp-config-help">
                  {t("Сервер сохранится в данных CosmoCode. Python и браузер могут занимать сотни МБ.")}
                </p>
              )}
              {selected.retiredReason && (
                <p className="mcp-config-help">
                  {t("Снят с каталога. Установленная копия сохранена.")} {t(selected.retiredReason)}
                </p>
              )}
              {needsInstall && (
                <p className="mcp-config-help">
                  {t(
                    "Для этого MCP нужно заново скачать сервер и зависимости. Затем проверьте папки доступа и подключение.",
                  )}
                </p>
              )}
              {draft && !needsInstall && (
                <>
                  {selected.id === "blender" && (
                    <div className="mcp-access-folders">
                      <button
                        disabled={busy}
                        onClick={() =>
                          void localMcp.blenderAddon().catch((reason) => setError(String(reason)))
                        }
                      >
                        {t("Папка дополнения Blender")}
                      </button>
                      <p className="mcp-config-help">
                        {t(
                          "В Blender установите addon.py, включите MCP for Blender и запустите сервер на порту 9876. Затем проверьте подключение.",
                        )}
                      </p>
                      <p className="mcp-config-help">
                        {t(
                          "Для моделирования разрешите execute_blender_code. Команды выполняются как Python в Blender.",
                        )}
                      </p>
                    </div>
                  )}
                  {needFolders && (
                    <div className="mcp-access-folders">
                      <h4>{t(selected.id === "git" ? "Папка репозитория" : "Папки доступа")}</h4>
                      {folders.map((folder) => (
                        <div className="mcp-access-folder" key={folder}>
                          <span>{folder}</span>
                          <button
                            disabled={busy}
                            aria-label={t("Убрать папку")}
                            onClick={() => {
                              setFolders((values) => values.filter((value) => value !== folder));
                              setCatalog(null);
                              setDraft({ ...draft, allowedTools: [] });
                            }}
                          >
                            <CloseIcon size={15} />
                          </button>
                        </div>
                      ))}
                      <button disabled={busy} onClick={() => void chooseFolders()}>
                        {t("Выбрать папку")}
                      </button>
                    </div>
                  )}
                  {["github", "context7"].includes(selected.id) && (
                    <>
                      <label>
                        {t("Личный API-ключ или токен")}
                        <input
                          type="password"
                          autoComplete="off"
                          value={secret}
                          disabled={busy}
                          placeholder={t("Оставьте пустым, чтобы сохранить текущий ключ")}
                          onChange={(event) => {
                            setSecret(event.target.value);
                            setSecretAction(event.target.value ? "replace" : "keep");
                            setCatalog(null);
                          }}
                        />
                      </label>
                      <label className="mcp-enable">
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={secretAction === "clear"}
                          onChange={(event) => {
                            setSecret("");
                            setSecretAction(event.target.checked ? "clear" : "keep");
                            setCatalog(null);
                          }}
                        />
                        {t("Удалить сохранённый ключ")}
                      </label>
                      <p className="mcp-config-help">
                        {t("Ключ хранится с защитой Windows и не передаётся модели.")}
                      </p>
                    </>
                  )}
                  <div className="mcp-inline-actions">
                    <button disabled={busy || !validFolders} onClick={() => void probe()}>
                      {t("Проверить подключение")}
                    </button>
                  </div>
                  {draftCheck?.status === "passed" && (
                    <p className="mcp-config-help" role="status">
                      {t("Последняя проверка подключения успешна.")}
                    </p>
                  )}
                  {catalog && (
                    <fieldset className="mcp-tool-selection" disabled={busy}>
                      <legend>{t("Разрешённые инструменты")}</legend>
                      <p>{t("Выберите инструменты, которые помощник сможет запросить.")}</p>
                      {catalog.tools.map((tool) => (
                        <label key={tool.name}>
                          <input
                            type="checkbox"
                            checked={draft.allowedTools.includes(tool.name)}
                            onChange={(event) =>
                              setDraft({
                                ...draft,
                                allowedTools: event.target.checked
                                  ? [...draft.allowedTools, tool.name]
                                  : draft.allowedTools.filter((name) => name !== tool.name),
                              })
                            }
                          />
                          <span>
                            <strong>{tool.name}</strong>
                            <small>{tool.description}</small>
                          </span>
                        </label>
                      ))}
                    </fieldset>
                  )}
                  <label className="mcp-enable">
                    <input
                      type="checkbox"
                      disabled={busy || !catalog}
                      checked={draft.enabled}
                      onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}
                    />
                    {t("Доступен помощнику")}
                  </label>
                </>
              )}
              {busy && operation.current?.startsWith("install-") ? <ExtensionTransfer kind="mcp" id={selected.id}/> : busy && (
                <div className="skill-install-progress" role="status">
                  {download ? (
                    <DownloadProgress {...download} />
                  ) : (
                    <>
                      <span>{t(phase)}</span>
                      <progress aria-label={t("Операция MCP")} />
                    </>
                  )}
                  <button
                    className="skill-cancel-button"
                    onClick={() =>
                      void localMcp.stop(operation.current).catch((reason) => setError(String(reason)))
                    }
                  >
                    {t("Остановить")}
                  </button>
                </div>
              )}
              {error && (
                <p className="mcp-error" role="alert">
                  {error}
                </p>
              )}
              {updateVersion && (
                <div className="mcp-update-notice">
                  <strong>{t("Доступно обновление MCP {{version}}", { version: updateVersion })}</strong>
                  <p>
                    {t(
                      "Можно продолжать использовать установленную версию. Обновление начнётся только после нажатия кнопки.",
                    )}
                  </p>
                  <button disabled={busy} onClick={() => void install(true)}>
                    {t("Обновить")} → {updateVersion}
                  </button>
                </div>
              )}
            </div>
            <footer>
              {draft && (
                <button className="mcp-remove" disabled={busy} onClick={() => void remove()}>
                  {t("Удалить")}
                </button>
              )}
              <button disabled={busy} onClick={dismiss}>
                {t("Отмена")}
              </button>
              {needsInstall ? (
                <button disabled={busy} onClick={() => void install()}>
                  {t("Переустановить")}
                </button>
              ) : draft ? (
                <button
                  disabled={
                    busy || !validFolders || (draft.enabled && (!catalog || !draft.allowedTools.length))
                  }
                  onClick={() => void save()}
                >
                  {t("Сохранить")}
                </button>
              ) : (
                !selected.retiredReason && (
                  <button disabled={busy} onClick={() => void install()}>
                    {t("Установить")}
                  </button>
                )
              )}
            </footer>
          </section>
        </div>
      )}
    </>
  );
}
