import {ExtensionTransfer} from "./ExtensionTransfer";
import {InstallCancelled} from "../lib/extensionTransfers";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { openUrl } from "@tauri-apps/plugin-opener";
import { translateGithubText } from "../lib/githubImportI18n";
import {
  localSkills,
  skillCatalog,
  skillsChanged,
  type Skill,
  type SkillProgress,
  type SkillState,
} from "../lib/skills";
import {
  commandValidation,
  resetSkillCommand,
  saveSkillCommand,
  skillCommand,
  skillCommandOverrides,
} from "../lib/skillPreferences";
import { markUpdateSeen, useCatalogNotices } from "../lib/catalogNotices";
import { CatalogUpdateDot } from "./CatalogUpdateDot";
import { ModelFolderButton } from "./models/RepositoryDownload";

function SettingsIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m9 3-.6 2.2-2 .9-2-.7-2 3.4 1.6 1.5v2.3L2.4 14l2 3.4 2-.7 2 .9L9 20h4l.6-2.4 2-.9 2 .7 2-3.4-1.6-1.4v-2.3l1.6-1.5-2-3.4-2 .7-2-.9L13 3Z" />
      <circle cx="11" cy="11.5" r="3" />
    </svg>
  );
}

export function SkillsCatalog({
  view,
  query,
  onInstalled,
}: {
  view: "library" | "installed";
  query: string;
  onInstalled: () => void;
}) {
  const { t } = useTranslation();
  const notices = useCatalogNotices("skill");
  const label = (skill: Skill, text: string) =>
    skill.origin === "user" ? translateGithubText(text, t) : t(text);
  const [state, setState] = useState<SkillState>({ installed: [], damaged: [] });
  const [availability, setAvailability] = useState<Record<string, boolean>>({});
  const [ready, setReady] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [selected, setSelected] = useState<Skill | null>(null),
    [busy, setBusy] = useState(false),
    [progress, setProgress] = useState<SkillProgress | null>(null),
    [dialogError, setDialogError] = useState("");
  const [configuring, setConfiguring] = useState(false),
    [command, setCommand] = useState("");
  const alive = useRef(true),
    trigger = useRef<HTMLElement | null>(null),
    closeButton = useRef<HTMLButtonElement>(null),
    operation = useRef<string | null>(null);
  useEffect(() => {
    alive.current = true;
    let current = true;
    const refresh = () =>
      localSkills
        .list()
        .then(
          (value) => {
            if (current) {
              setState(value);
              setReady(true);
            }
          },
          (reason) => {
            if (current) setError(readableError(reason));
          },
        )
        .finally(() => {
          if (current) setLoading(false);
        });
    void refresh();
    const changed = () => {
      void refresh();
    };
    window.addEventListener("cosmocode-skills-changed", changed);
    return () => {
      window.removeEventListener("cosmocode-skills-changed", changed);
      current = false;
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (selected) closeButton.current?.focus();
  }, [selected]);
  useEffect(() => {
    if (configuring && selected) document.getElementById("skill-command-input")?.focus();
  }, [configuring, selected]);
  useEffect(() => {
    if (busy && progress)
      document.querySelector<HTMLButtonElement>(".skill-details-dialog .skill-cancel-button")?.focus();
  }, [busy, !!progress]);
  useEffect(() => {
    let current = true;
    const changed = (event: Event) => setAvailability((event as CustomEvent<Record<string, boolean>>).detail);
    window.addEventListener("cosmocode-skill-availability", changed);
    void localSkills
      .availability()
      .then((value) => {
        if (current) setAvailability(value);
      })
      .catch(() => {});
    return () => {
      current = false;
      window.removeEventListener("cosmocode-skill-availability", changed);
    };
  }, []);
  function readableError(reason: unknown) {
    return /not found|unknown command/i.test(String(reason))
      ? t("Для установки скиллов нужна новая сборка приложения.")
      : translateGithubText(String(reason), t);
  }
  function dismiss() {
    if (busy && !progress) return;
    if (progress) { operation.current=null;setBusy(false);setProgress(null); }
    setSelected(null);
    setDialogError("");
    trigger.current?.focus();
  }
  function show(skill: Skill, settings = false) {
    trigger.current = document.activeElement as HTMLElement;
    setDialogError("");
    setProgress(null);
    setCommand(skillCommand(skill));
    setConfiguring(settings);
    setSelected(skill);
    void markUpdateSeen("skill", skill.id).catch((reason) => setDialogError(String(reason)));
  }
  async function save() {
    if (!selected || busy) return;
    const validation = commandValidation(selected.id, command, skillCommandOverrides());
    if (validation) {
      setDialogError(t(validation));
      return;
    }
    setBusy(true);
    try {
      await saveSkillCommand(selected.id, command);
      skillsChanged();
      if (alive.current) {
        setConfiguring(false);
        setDialogError("");
      }
    } catch {
      setDialogError(t("Не удалось сохранить настройки скилла. Попробуйте ещё раз."));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function install() {
    if (!selected || busy || operation.current) return;
    const skill = selected;
    operation.current = skill.id;
    setBusy(true);
    setDialogError("");
    setProgress({
      phase: "downloading",
      downloadedBytes: 0,
      totalBytes: skill.files.reduce((sum, file) => sum + file.bytes, 0),
    });
    try {
      const installed =
        skill.origin === "user" && skill.repository
          ? await localSkills.updateGithub(skill.id).then((updated) => ({
              id: updated.id,
              revision: updated.revision,
              installedAt: Math.floor(Date.now() / 1000),
            }))
          : await localSkills.install(
              skill.id,
              (value) => {
                if (alive.current && operation.current === skill.id) setProgress(value);
              },
              state.installed.some((item) => item.id === skill.id),
            );
      skillsChanged();
      if (alive.current && operation.current===skill.id) {
        setState((current) => ({
          ...current,
          installed: [...current.installed.filter((item) => item.id !== skill.id), installed],
          damaged: current.damaged.filter((item) => item.id !== skill.id),
        }));
        setSelected(null);
        onInstalled();
      }
    } catch (reason) {
      if (alive.current && operation.current===skill.id && !(reason instanceof InstallCancelled)) setDialogError(readableError(reason));
    } finally {
      if (operation.current===skill.id) {
        operation.current = null;
        if (alive.current) {
        setBusy(false);
        setProgress(null);
        }
      }
    }
  }
  async function remove() {
    if (!selected || busy || operation.current) return;
    const skill = selected;
    operation.current = skill.id;
    setBusy(true);
    setDialogError("");
    try {
      await localSkills.remove(skill.id);
      try {
        await resetSkillCommand(skill.id);
      } catch {
        /* Removal already succeeded; pending preference save is reported by the profile banner. */
      }
      skillsChanged();
      if (alive.current) {
        setState((current) => ({
          ...current,
          installed: current.installed.filter((item) => item.id !== skill.id),
          damaged: current.damaged.filter((item) => item.id !== skill.id),
        }));
        setSelected(null);
      }
    } catch (reason) {
      if (alive.current) setDialogError(readableError(reason));
    } finally {
      operation.current = null;
      if (alive.current) setBusy(false);
    }
  }
  const installedIds = new Set([...state.installed, ...state.damaged].map((item) => item.id));
  const search = query.trim().toLocaleLowerCase();
  const entries = skillCatalog.filter(
    (item) =>
      (view === "installed" || (!item.retiredReason && !["builtin", "user"].includes(item.origin ?? ""))) &&
      installedIds.has(item.id) === (view === "installed") &&
      (view === "installed" || availability[item.id] !== false) &&
      (
        label(item, item.name) +
        " " +
        label(item, item.description) +
        " " +
        skillCommand(item) +
        " " +
        item.author + " " + (item.collection ? item.keywords : "")
      )
        .toLocaleLowerCase()
        .includes(search),
  );
  const installed = selected && installedIds.has(selected.id),
    damage = state.damaged.find((item) => item.id === selected?.id);
  const selectedUpdate = notices.updates.find((item) => item.id === selected?.id)?.version;
  useEffect(() => {
    if (selectedUpdate && selected)
      void markUpdateSeen("skill", selected.id).catch((reason) => setDialogError(String(reason)));
  }, [selected?.id, selectedUpdate]);
  const commandError = selected ? commandValidation(selected.id, command, skillCommandOverrides()) : null;
  return (
    <>
      {error && (
        <p className="mcp-error" role="alert">
          {error}
        </p>
      )}
      <div className="mcp-card-grid" key={view}>
        {entries.map((skill) => (
          <div className="skill-card-shell" key={skill.id}>
            <button type="button" className="mcp-card skill-card" onClick={() => show(skill)}>
              <span className="mcp-card-copy">
                <strong>
                  {label(skill, skill.name)}
                  {notices.unread.some((item) => item.id === skill.id) && <CatalogUpdateDot />}
                </strong>
                <small>/{skillCommand(skill)} {skill.collection && <>· {skill.collection.unified ? t("Единый навык") : t("Коллекция")} ({skill.collection.members.length})</>}</small>
                <span>{label(skill, skill.description)}</span>
                {state.updates?.includes(skill.id) && (
                  <small className="mcp-update-caption">{t("Доступно обновление")}</small>
                )}
              </span>
              {view === "library" && (
                <span className="mcp-card-add" aria-hidden="true">
                  ›
                </span>
              )}
            </button>
            <ExtensionTransfer kind="skill" id={skill.id}/>
            {view === "installed" && skill.origin !== "builtin" && (
              <>
                <ModelFolderButton kind="skill" id={skill.id} />
                <button
                  type="button"
                  className="skill-settings-button"
                  aria-label={t("Настроить скилл {{name}}", { name: label(skill, skill.name) })}
                  onClick={() => show(skill, true)}
                >
                  <SettingsIcon />
                </button>
              </>
            )}
          </div>
        ))}
      </div>
      {!entries.length && (
        <p className="mcp-empty-text" role="status">
          {t(
            loading
              ? "Загружаем скиллы…"
              : search
                ? "Ничего не найдено"
                : view === "installed"
                  ? "Установленных скиллов пока нет."
                  : "Нет доступных скиллов для установки.",
          )}
        </p>
      )}
      {selected && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) dismiss();
          }}
        >
          <section
            className="mcp-config-dialog skill-details-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="skill-details-title"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                dismiss();
              }
              if (event.key === "Tab") {
                const nodes = [
                  ...event.currentTarget.querySelectorAll<HTMLElement>(
                    "button:not(:disabled),a[href],input:not(:disabled)",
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
              <h2 id="skill-details-title">{label(selected, selected.name)}</h2>
              <button
                ref={closeButton}
                type="button"
                className="mcp-dialog-close"
                disabled={busy && !progress}
                onClick={dismiss}
                aria-label={t("Закрыть")}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="m5 5 10 10M15 5 5 15" />
                </svg>
              </button>
            </header>
            <div className="mcp-config-body">
              <code className="skill-command-name">/{skillCommand(selected)}</code>
              <p className="skill-description">{label(selected, selected.details)}</p>
              {selected.collection && <div className="skill-group-options">
                <strong>{selected.collection.unified ? t("Единый навык") : t("Коллекция")} · {selected.collection.members.length}</strong>
                {selected.collection.members.map(member => <details key={member.id}>
                  <summary>{member.name} {!selected.collection?.unified && <code>/{skillCommand(selected)}:{member.id}</code>}</summary>
                  <p>{member.description}</p><small>{member.folder}</small>
                </details>)}
              </div>}
              {installed && configuring && (
                <div className="skill-command-settings">
                  <label htmlFor="skill-command-input">{t("Команда скилла")}</label>
                  <div className="skill-command-field">
                    <span aria-hidden="true">/</span>
                    <input
                      id="skill-command-input"
                      value={command}
                      maxLength={48}
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      aria-describedby="skill-command-help"
                      aria-invalid={!!commandError}
                      onChange={(event) => {
                        setCommand(event.target.value);
                        setDialogError("");
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          save();
                        }
                      }}
                    />
                  </div>
                  <p className="mcp-config-help" id="skill-command-help">
                    {t(
                      "Английские строчные буквы, цифры и дефис; от 1 до 48 символов, первый — буква. Слэш добавляется автоматически.",
                    )}
                  </p>
                  {commandError && (
                    <p className="mcp-error" role="alert">
                      {t(commandError)}
                    </p>
                  )}
                </div>
              )}
              <dl className="skill-metadata">
                <div>
                  <dt>{t("Автор")}</dt>
                  <dd>{selected.origin === "user" ? t(selected.author) : selected.author}</dd>
                </div>
                <div>
                  <dt>{t("Лицензия")}</dt>
                  <dd>{selected.origin === "user" ? t(selected.license) : selected.license}</dd>
                </div>
                <div>
                  <dt>
                    {t(
                      selected.origin === "user" || selected.origin === "builtin"
                        ? "Размер"
                        : "Размер загрузки",
                    )}
                  </dt>
                  <dd>
                    {t("{{value0}} КБ", {
                      value0: (selected.files.reduce((sum, file) => sum + file.bytes, 0) / 1024).toFixed(1),
                    })}
                  </dd>
                </div>
              </dl>
              {selected.repository && (
                <a
                  className="skill-source-link"
                  href={`https://github.com/${selected.repository}/tree/${selected.revision}/${selected.folder}`}
                  onClick={(event) => {
                    event.preventDefault();
                    void openUrl(event.currentTarget.href).catch((reason) =>
                      setDialogError(readableError(reason)),
                    );
                  }}
                >
                  {t("Открыть на GitHub")} ↗
                </a>
              )}
              {selected.capabilities.length > 0 && (
                <div className="skill-capabilities">
                  <h3>{t("Возможности")}</h3>
                  <ul>
                    {selected.capabilities.map((item) => (
                      <li key={item}>{t(item)}</li>
                    ))}
                  </ul>
                </div>
              )}
              <p className="mcp-config-help">
                {t(
                  "После установки введите / в сообщении и выберите скилл. Модель получит полный оригинальный SKILL.md.",
                )}
              </p>
              {selected.retiredReason && (
                <p className="mcp-config-help">
                  {t("Снят с каталога. Установленная копия сохранена.")} {t(selected.retiredReason)}
                </p>
              )}
              {damage && (
                <p className="mcp-error" role="alert">
                  {t("Файлы скилла повреждены. Удалите его и установите заново.")}
                </p>
              )}
              {progress && <ExtensionTransfer kind="skill" id={selected.id}/>}
              {dialogError && (
                <p className="mcp-error" role="alert">
                  {dialogError}
                </p>
              )}
            </div>
            <footer>
              <button type="button" disabled={busy && !progress} onClick={dismiss}>{t("Закрыть")}</button>
              {selected.origin !== "builtin" && state.updates?.includes(selected.id) && (
                <button type="button" disabled={busy} onClick={() => void install()}>
                  {t("Обновить")}
                </button>
              )}
              {selected.origin !== "builtin" &&
                (installed ? (
                  <button type="button" className="mcp-remove" disabled={busy} onClick={() => void remove()}>
                    {t(busy ? "Удаляем…" : "Удалить")}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="skill-install-button"
                    disabled={busy || !ready}
                    onClick={() => void install()}
                  >
                    {t(busy ? "Устанавливаем…" : "Установить")}
                  </button>
                ))}
              {installed &&
                selected.origin !== "builtin" &&
                (configuring ? (
                  <button type="button" disabled={busy || !!commandError} onClick={save}>
                    {t("Сохранить")}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy || !!damage}
                    onClick={() => {
                      setCommand(skillCommand(selected));
                      setConfiguring(true);
                      setDialogError("");
                    }}
                  >
                    {t("Настроить")}
                  </button>
                ))}
            </footer>
          </section>
        </div>
      )}
    </>
  );
}
