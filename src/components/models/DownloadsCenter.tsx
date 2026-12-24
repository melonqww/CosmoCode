import { CloseIcon } from "../ui/CloseIcon";
import {ExtensionTransfer} from "../ExtensionTransfer";
import {
  useLibraryModels,
  usePendingLibraryDownloads,
  libraryDownloadActive,
  libraryDownloadJobActive,
  cancelLibraryDownload,
  pauseLibraryDownload,
  resumeLibraryDownload,
  discardLibraryDownload,
} from "../../lib/modelLibrary";
import { ModelFolderButton } from "./RepositoryDownload";
import { invoke } from "@tauri-apps/api/core";
import {
  useSpeechDownload,
  cancelSpeechDownload,
  type SpeechStatus,
  type SpeechModel,
} from "../../lib/speechModels";
import {
  startModelComponentsInstall,
  cancelModelComponentsInstall,
  cancelSdEngineInstall,
  isModelComponentsTransfer,
  isSdEngineTransfer,
} from "../../lib/sdEngine";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { locale, t } from "../../i18n";
import type { ModelSetupState } from "../../lib/modelSetup";
import { modelDisplayName } from "../../lib/modelCatalog";
import { useTransferActivity, finishTransfer } from "../../lib/transferActivity";
import { useTransferRates } from "../../lib/useTransferRates";
import type { TransferRate } from "../../lib/transferSpeed";
import { localMcp } from "../../lib/mcp";
import { localSkills, skillCatalog } from "../../lib/skills";
import {
  cancelAppUpdateDownload,
  installAppUpdate,
  useAppUpdater,
} from "../../lib/appUpdater";
import "./DownloadsCenter.css";
import {useWorkspaceValue} from "../../lib/workspaceStorage";
import {enableChatNotifications} from "../../lib/notifications";

function DownloadIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5" />
    </svg>
  );
}
type InstalledExtension = { id: string; name: string; kind: "mcp" | "skill"; installedAt?: number };

export function DownloadsCenter({ setup }: { setup: ModelSetupState }) {
  useTranslation();
  const records = useTransferActivity();
  const appUpdate = useAppUpdater();
  const [open, setOpen] = useState(false);
  const active = records.filter((record) => record.status === "running" || (record.status === "paused" && ["skill","mcp"].includes(record.kind)));
  const activeModels = setup.downloads.filter((job) => ["running", "pausing", "cancelling"].includes(job.state));
  const count =
    active.length +
    (appUpdate.status === "downloading" ? 1 : 0) +
    activeModels.filter(
      (job) => !active.some((record) => record.kind === "model" && record.resourceId === job.model),
    ).length;
  return (
    <>
      <div className="settings-sidebar-downloads">
        <button
          type="button"
          className="downloads-launcher"
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
        >
          <DownloadIcon />
          <span>{t("Загрузки")}</span>
          {count > 0 && <span className="downloads-count">{count}</span>}
        </button>
      </div>
      {open && <DownloadsDialog setup={setup} onClose={() => setOpen(false)} />}
    </>
  );
}

function DownloadsDialog({ setup, onClose }: { setup: ModelSetupState; onClose: () => void }) {
  const [downloadNotifications,setDownloadNotifications]=useWorkspaceValue<boolean>("cosmocode.download-notifications.v1",true);
  const records = useTransferActivity();
  const appUpdate = useAppUpdater();
  const hasAppUpdateCard = appUpdate.status === "downloading" || appUpdate.status === "ready" || appUpdate.status === "installing";
  const library = useLibraryModels();
  const pendingLibrary = usePendingLibraryDownloads();
  const root = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<"active" | "installed">("active");
  const [extensions, setExtensions] = useState<InstalledExtension[]>([]);
  const [speechModels, setSpeechModels] = useState<SpeechModel[]>([]);
  const speechDownload = useSpeechDownload();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const previous = document.activeElement;
    root.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  useEffect(() => {
    let alive = true;
    async function load() {
      const [mcps, skills, speech] = await Promise.allSettled([
        localMcp.list(),
        localSkills.list(),
        invoke<SpeechStatus>("speech_status"),
      ]);
      if (!alive) return;
      const entries: InstalledExtension[] = [];
      if (mcps.status === "fulfilled")
        for (const { config } of mcps.value.connections) {
          if (config.catalogId) entries.push({ id: config.catalogId, name: config.name, kind: "mcp" });
        }
      if (skills.status === "fulfilled")
        for (const installed of skills.value.installed) {
          if (installed.installedAt > 0)
            entries.push({
              id: installed.id,
              name: skillCatalog.find((skill) => skill.id === installed.id)?.name ?? installed.id,
              kind: "skill",
              installedAt: installed.installedAt * 1000,
            });
        }
      if (speech.status === "fulfilled") setSpeechModels(speech.value.models.filter((model) => model.ready));
      setExtensions(entries);
      setLoading(false);
      setError(
        mcps.status === "rejected" || skills.status === "rejected"
          ? t("Часть расширений не удалось проверить.")
          : "",
      );
    }
    void load();
    window.addEventListener("cosmocode-mcp-changed", load);
    window.addEventListener("cosmocode-skills-changed", load);
    window.addEventListener("cosmocode-speech-changed", load);
    return () => {
      alive = false;
      window.removeEventListener("cosmocode-mcp-changed", load);
      window.removeEventListener("cosmocode-skills-changed", load);
      window.removeEventListener("cosmocode-speech-changed", load);
    };
  }, []);
  const active = records.filter((record) => record.status === "running");
  const pausedLibrary = pendingLibrary.filter((item) => !libraryDownloadJobActive(item.id));
  const pausedModels = records.filter((record) => record.kind === "model" && record.status === "paused" &&
    !setup.downloads.some((job) => job.model === record.resourceId && ["running", "pausing", "cancelling"].includes(job.state)) &&
    !setup.models.some((model) => model.name === record.resourceId));
  const fallbackJobs = setup.downloads.filter(
    (job) =>
      ["running", "pausing", "cancelling"].includes(job.state) &&
      !active.some((record) => record.kind === "model" && record.resourceId === job.model),
  );
  const rates = useTransferRates([
    ...active,
    ...fallbackJobs.map((job) => ({
      id: `ollama:${job.model}`,
      downloadedBytes: job.completed,
      totalBytes: job.total,
      phase: job.stage,
    })),
  ]);
  const newestCatalog = records.find((record) => record.kind === "catalog" && record.operation === "check");
  const attention = records
    .filter(
      (record) =>
        (record.status === "failed" || record.status === "interrupted") &&
        (record.kind !== "catalog" || record.operation !== "check" || record.id === newestCatalog?.id),
    )
    .slice(0, 5);
  const latest = (kind: string, id: string) =>
    records.find(
      (record) =>
        record.kind === kind &&
        record.resourceId.toLowerCase() === id.toLowerCase() &&
        record.status === "completed",
    );
  const date = (value?: number) =>
    value
      ? new Date(value).toLocaleString(locale(), {
          day: "numeric",
          month: "short",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "";
  const bytes = (value: number) => {
    const unit =
      value >= 1024 ** 3
        ? { size: 1024 ** 3, label: "ГБ" }
        : value >= 1024 ** 2
          ? { size: 1024 ** 2, label: "МБ" }
          : value >= 1024
            ? { size: 1024, label: "КБ" }
            : { size: 1, label: "Б" };
    return (
      (Math.max(0, value) / unit.size).toLocaleString(locale(), { maximumFractionDigits: 2 }) +
      " " +
      t(unit.label)
    );
  };
  const closeOnBackdrop = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) onClose();
  };
  const transferRate = (rate?: TransferRate) => {
    if (!rate) return null;
    const seconds = rate.secondsRemaining;
    const minutes = seconds == null ? 0 : Math.max(1, Math.ceil(seconds / 60));
    const duration = seconds == null ? null : seconds < 60
      ? t("{{count}} с", { count: Math.max(1, Math.ceil(seconds)) })
      : minutes < 60 ? t("{{count}} мин", { count: minutes })
      : t("{{hours}} ч {{minutes}} мин", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
    return (
      <div className="transfer-rate-meta">
        <span>{bytes(rate.bytesPerSecond)}/{t("с")}</span>
        <span>{duration ? t("Осталось ≈ {{time}}", { time: duration }) : t("Ожидание данных…")}</span>
      </div>
    );
  };
  return createPortal(
    <div className="downloads-backdrop" onMouseDown={closeOnBackdrop}>
      <div
        ref={root}
        className="downloads-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="downloads-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
          if (event.key === "Tab") {
            const controls = [
              ...root.current!.querySelectorAll<HTMLElement>(
                'button:not(:disabled):not([tabindex="-1"]),input:not(:disabled),select:not(:disabled)',
              ),
            ];
            const index = controls.indexOf(document.activeElement as HTMLElement);
            if (event.shiftKey && index <= 0) {
              event.preventDefault();
              controls[controls.length - 1]?.focus();
            } else if (!event.shiftKey && (index === controls.length - 1 || index < 0)) {
              event.preventDefault();
              controls[0]?.focus();
            }
          }
        }}
      >
        <header className="downloads-dialog-heading">
          <div>
            <h2 id="downloads-title">{t("Загрузки")}</h2>
            <p>{t("Модели, расширения и фоновые обновления.")}</p>
          </div>
          <button
            type="button"
            className="downloads-close"
            onClick={onClose}
            aria-label={t("Закрыть загрузки")}
          >
            <CloseIcon size={15} />
          </button>
        </header>
        <div
          className="downloads-tabs"
          data-active={tab}
          role="tablist"
          aria-label={t("Списки загрузок")}
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const next =
              event.key === "Home"
                ? "active"
                : event.key === "End"
                  ? "installed"
                  : tab === "active"
                    ? "installed"
                    : "active";
            setTab(next);
            document.getElementById(`downloads-${next}-tab`)?.focus();
          }}
        >
          <span className="downloads-tab-indicator" aria-hidden="true" />
          <button
            type="button"
            role="tab"
            id="downloads-active-tab"
            aria-controls="downloads-active-panel"
            tabIndex={tab === "active" ? 0 : -1}
            aria-selected={tab === "active"}
            onClick={() => setTab("active")}
          >
            {t("Активные")}
            <span>{active.length + fallbackJobs.length + (hasAppUpdateCard ? 1 : 0)}</span>
          </button>
          <button
            type="button"
            role="tab"
            id="downloads-installed-tab"
            aria-controls="downloads-installed-panel"
            tabIndex={tab === "installed" ? 0 : -1}
            aria-selected={tab === "installed"}
            onClick={() => setTab("installed")}
          >
            {t("Установленные")}
            <span>{setup.models.length + library.length + speechModels.length + extensions.length}</span>
          </button>
        </div>
        <div
          key={tab}
          className="downloads-body"
          role="tabpanel"
          id={`downloads-${tab}-panel`}
          aria-labelledby={`downloads-${tab}-tab`}
        >
          {tab === "active" ? (
            <>
              {hasAppUpdateCard && (
                <article className="app-update-download-card">
                  <div className="app-update-download-top">
                    <strong>
                      {t("Обновление CosmoCode {{version}}", { version: appUpdate.latestVersion })}
                    </strong>
                    <span>
                      {appUpdate.status === "ready"
                        ? t("Готово к установке")
                        : appUpdate.status === "installing"
                          ? t("Установка…")
                          : `${appUpdate.percent}%${appUpdate.total > 0 ? ` · ${bytes(appUpdate.downloaded)} / ${bytes(appUpdate.total)}` : ""}`}
                    </span>
                  </div>
                  <div className="app-update-download-bar">
                    <span style={{ width: `${appUpdate.percent}%` }} />
                  </div>
                  <div className="app-update-download-actions">
                    {appUpdate.status === "downloading" ? (
                      <button type="button" onClick={() => void cancelAppUpdateDownload()}>
                        {t("Отменить")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="install-blue"
                        disabled={appUpdate.status === "installing"}
                        onClick={() => void installAppUpdate()}
                      >
                        {appUpdate.status === "installing" ? t("Установка…") : t("Установить")}
                      </button>
                    )}
                  </div>
                </article>
              )}
              {!hasAppUpdateCard && !active.length && !fallbackJobs.length && !pausedLibrary.length && !pausedModels.length && (
                <div className="downloads-empty">
                  <DownloadIcon />
                  <h3>{t("Сейчас ничего не скачивается")}</h3>
                  <p>{t("Новые загрузки и установки появятся здесь.")}</p>
                </div>
              )}
              {active.map((record) => {
                if (["mcp","skill"].includes(record.kind)) return <article className="transfer-row" key={record.id}><h3>{record.name}</h3><ExtensionTransfer record={record}/></article>;
                const percent =
                  record.totalBytes > 0
                    ? Math.min(100, (record.downloadedBytes / record.totalBytes) * 100)
                    : undefined;
                const cancellable =
                  record.kind === "library"
                    ? libraryDownloadActive(record.id)
                    : record.kind === "speech"
                      ? speechDownload?.receipt === record.id && speechDownload.busy
                      : record.kind === "engine"
                        ? isSdEngineTransfer(record.id) || isModelComponentsTransfer(record.id)
                        : record.kind === "model" &&
                          setup.downloads.some(
                            (job) => job.model === record.resourceId && job.state === "running",
                          );
                return (
                  <article className="transfer-row" key={record.id}>
                    <div className="transfer-heading">
                      <div>
                        <h3>{t(record.name)}</h3>
                        <p>
                          {t(
                            record.kind === "speech"
                              ? "Распознавание речи"
                              : record.kind === "engine"
                                ? record.resourceId.startsWith("components:")
                                  ? "Файлы модели"
                                  : "Движок"
                                : ["model", "library"].includes(record.kind)
                                  ? "Модель"
                                  : record.kind === "catalog"
                                    ? "Фоновая проверка"
                                    : record.kind === "mcp"
                                      ? "MCP-сервер"
                                      : "Скилл",
                          )}
                        </p>
                      </div>
                      {cancellable && <div className="transfer-actions">
                      {["model", "library"].includes(record.kind) && (
                        <button type="button" disabled={record.phase === "pausing" || (record.kind === "library" && record.downloadedBytes === 0)}
                          data-tooltip={t("Приостановить и сохранить прогресс")}
                          onClick={() => void (record.kind === "library" ? pauseLibraryDownload(record.id) : setup.pause(record.resourceId))
                            .catch((reason) => setError(String(reason)))}>
                          {t(record.phase === "pausing" ? "Приостанавливаем…" : "Пауза")}
                        </button>
                      )}
                      {(
                        <button
                          type="button"
                          onClick={() =>
                            record.kind === "library"
                              ? void cancelLibraryDownload(record.id)
                              : record.kind === "speech"
                                ? void cancelSpeechDownload(record.id)
                                : record.kind === "engine"
                                  ? isSdEngineTransfer(record.id)
                                    ? void cancelSdEngineInstall(record.id)
                                    : void cancelModelComponentsInstall(record.id)
                                  : void setup.cancel(record.resourceId)
                          }
                        >
                          {t("Отменить")}
                        </button>
                      )}</div>}
                    </div>
                    <progress
                      max={100}
                      value={percent}
                      aria-label={t("Загрузка {{name}}", { name: record.name })}
                    />
                    <div className="transfer-progress-meta">
                      <span>
                        {t(
                          record.phase === "pausing" ? "Приостанавливаем…" : record.phase === "verifying"
                            ? "Проверка файлов…"
                            : record.phase === "installing"
                              ? "Устанавливаем…"
                              : "Выполняется…",
                        )}
                      </span>
                      <span>
                        {percent === undefined
                          ? ""
                          : `${Math.round(percent)}%${record.kind === "model" && record.phase === "downloading" ? " · " + t("известных компонентов") : ""} · ${bytes(record.downloadedBytes)} / ${bytes(record.totalBytes)}`}
                      </span>
                    </div>
                    {transferRate(rates[record.id])}
                    {record.kind === "model" && record.phase === "downloading" && <small className="transfer-size-note">{t("Общий объём уточняется по мере получения списка компонентов.")}</small>}
                  </article>
                );
              })}
              {fallbackJobs.map((job) => (
                <article className="transfer-row" key={job.model}>
                  <div className="transfer-heading">
                    <div>
                      <h3>{modelDisplayName(job.model)}</h3>
                      <p>{t("Модель")}</p>
                    </div>
                    <div className="transfer-actions">
                    {job.state === "running" && <button type="button" onClick={() => void setup.pause(job.model)}>{t("Пауза")}</button>}
                    <button
                      type="button"
                      disabled={job.state !== "running"}
                      onClick={() => void setup.cancel(job.model)}
                    >
                      {t("Отменить")}
                    </button>
                    </div>
                  </div>
                  <progress
                    max={job.total || undefined}
                    value={job.total ? job.completed : undefined}
                    aria-label={t("Загрузка {{name}}", { name: modelDisplayName(job.model) })}
                  />
                  {job.total > 0 && (
                    <div className="transfer-progress-meta">
                      <span>{Math.min(100, Math.round(job.completed / job.total * 100))}%</span>
                      <span>{bytes(job.completed)} / {bytes(job.total)}</span>
                    </div>
                  )}
                  {transferRate(rates[`ollama:${job.model}`])}
                  {job.stage === "downloading" && <small className="transfer-size-note">{t("Общий объём уточняется по мере получения списка компонентов.")}</small>}
                </article>
              ))}
              {pausedModels.map((record) => (
                <article className="transfer-row" key={record.id}>
                  <div className="transfer-heading">
                    <div><h3>{record.name}</h3><p>{t("Модель · приостановлена")}</p></div>
                    <div className="transfer-actions">
                      <button type="button" disabled={!setup.connected || !!setup.starting} onClick={() => void setup.start(record.resourceId)}>{t("Продолжить")}</button>
                      <button type="button" onClick={() => void invoke("cancel_model_download", { model: record.resourceId }).then(() => finishTransfer(record.id, "cancelled")).catch((reason) => setError(String(reason)))}>{t("Отменить загрузку")}</button>
                    </div>
                  </div>
                  <div className="transfer-progress-meta"><span>{t("Прогресс сохранён")}</span><span>{bytes(record.downloadedBytes)}{record.totalBytes > 0 ? " / " + bytes(record.totalBytes) : ""}</span></div>
                </article>
              ))}
              {pausedLibrary.map((item) => {
                const percent =
                  item.totalBytes > 0
                    ? Math.min(100, (item.downloadedBytes / item.totalBytes) * 100)
                    : 0;
                return (
                  <article className="transfer-row" key={`pending-${item.id}`}>
                    <div className="transfer-heading">
                      <div>
                        <h3>{item.repo}</h3>
                        <p>{t("Модель · приостановлена")}</p>
                      </div>
                      <div className="transfer-actions">
                        <button type="button" onClick={() => void resumeLibraryDownload(item).catch((reason) => setError(String(reason)))}>
                          {t("Продолжить")}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void discardLibraryDownload(item.id).catch((reason) => setError(String(reason)))
                          }
                        >
                          {t("Отменить загрузку")}
                        </button>
                      </div>
                    </div>
                    <progress
                      max={100}
                      value={percent}
                      aria-label={t("Загрузка {{name}}", { name: item.repo })}
                    />
                    <div className="transfer-progress-meta">
                      <span>{t("Можно продолжить с места остановки")}</span>
                      <span>
                        {`${Math.round(percent)}% · ${bytes(item.downloadedBytes)} / ${bytes(item.totalBytes)}`}
                      </span>
                    </div>
                  </article>
                );
              })}
              {attention.length > 0 && (
                <div className="transfer-attention">
                  <h3>{t("Требуют внимания")}</h3>
                  {attention.map((record) => {
                    const canResumeOllama =
                      record.kind === "model" &&
                      setup.connected &&
                      !setup.models.some((m) => m.name === record.resourceId) &&
                      !setup.downloads.some(
                        (job) =>
                          job.model === record.resourceId &&
                          ["running", "pausing", "cancelling"].includes(job.state),
                      );
                    return (
                      <div key={record.id}>
                        <strong>{record.name}</strong>
                        <p>{record.error || t("Установка была прервана. Проверьте её результат.")}</p>
                        {record.kind === "engine" && record.resourceId.startsWith("components:") && (
                          <button type="button" disabled={active.some(item=>item.resourceId===record.resourceId)} onClick={() => void startModelComponentsInstall(record.resourceId.slice("components:".length))}>
                            {t("Повторить загрузку")}
                          </button>
                        )}
                        {canResumeOllama && (
                          <button type="button" onClick={() => void setup.start(record.resourceId)}>
                            {t("Продолжить")}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <>
              <h3 className="downloads-group-title">{t("Модели")}</h3>
              {!setup.models.length && (
                <p className="downloads-note">
                  {t(
                    setup.connected
                      ? "Установленных моделей пока нет."
                      : "Не удалось прочитать список локальных моделей. Проверьте папку моделей.",
                  )}
                </p>
              )}
              {setup.models.map((model) => {
                const completed = latest("model", model.name)?.completedAt;
                const modified = model.modified_at ? Date.parse(model.modified_at) : NaN;
                return (
                  <article className="installed-transfer" key={model.name}>
                    <span className="installed-transfer-icon" aria-hidden="true">
                      {modelDisplayName(model.name)[0]}
                    </span>
                    <div>
                      <h3>{modelDisplayName(model.name)}</h3>
                      <p>
                        {model.name}
                        {model.size ? ` · ${bytes(model.size)}` : ""}
                      </p>
                      <small>
                        {completed
                          ? t("Установлено {{date}}", { date: date(completed) })
                          : Number.isFinite(modified)
                            ? t("Файл модели изменён {{date}}", { date: date(modified) })
                            : t("Дата установки не сохранена")}
                      </small>
                    </div>
                    <ModelFolderButton kind="ollama" id={model.name} />
                    <span className="installed-transfer-check" aria-label={model.missingComponents?.some(c=>c.role!=="vision_projector") ? t("Не хватает файлов") : model.missingComponents?.length ? t("Vision projector is missing") : t("Установлено")}>
                      {model.missingComponents?.some(c=>c.role!=="vision_projector") ? t("Не хватает файлов") : model.missingComponents?.length ? t("Vision projector is missing") : "✓"}
                    </span>
                  </article>
                );
              })}
              {library.map((model) => (
                <article className="installed-transfer" key={"library:" + model.id}>
                  <span className="installed-transfer-icon" aria-hidden="true">
                    M
                  </span>
                  <div>
                    <h3>{model.repo}</h3>
                    <p>{bytes(model.bytes)}</p>
                    <small>{t("Установлено {{date}}", { date: date(model.installedAt) })}</small>
                  </div>
                  <ModelFolderButton kind="library" id={model.id} />
                </article>
              ))}
              {speechModels.map((model) => (
                <article className="installed-transfer" key={"speech:" + model.id}>
                  <span className="installed-transfer-icon" aria-hidden="true">
                    W
                  </span>
                  <div>
                    <h3>{model.name}</h3>
                    <p>
                      {t("Распознавание речи")} · {bytes(model.bytes)}
                    </p>
                    <small>
                      {latest("speech", model.id)?.completedAt
                        ? t("Установлено {{date}}", { date: date(latest("speech", model.id)?.completedAt) })
                        : t("Дата установки не сохранена")}
                    </small>
                  </div>
                  <ModelFolderButton kind="speech" id={model.id} />
                  <span className="installed-transfer-check" aria-label={t("Установлено")}>
                    ✓
                  </span>
                </article>
              ))}
              <h3 className="downloads-group-title">{t("Расширения")}</h3>
              {loading ? (
                <p className="downloads-note">{t("Проверяем…")}</p>
              ) : !extensions.length ? (
                <p className="downloads-note">{t("Скачанных расширений пока нет.")}</p>
              ) : (
                extensions.map((extension) => {
                  const installedAt =
                    latest(extension.kind, extension.id)?.completedAt ?? extension.installedAt;
                  return (
                    <article className="installed-transfer" key={extension.kind + extension.id}>
                      <span className="installed-transfer-icon" aria-hidden="true">
                        {extension.kind === "mcp" ? "M" : "S"}
                      </span>
                      <div>
                        <h3>{t(extension.name)}</h3>
                        <p>{extension.kind === "mcp" ? "MCP" : t("Скилл")}</p>
                        <small>
                          {installedAt
                            ? t("Установлено {{date}}", { date: date(installedAt) })
                            : t("Дата установки не сохранена")}
                        </small>
                      </div>
                      <ModelFolderButton kind={extension.kind} id={extension.id} />
                      <span className="installed-transfer-check" aria-label={t("Установлено")}>
                        ✓
                      </span>
                    </article>
                  );
                })
              )}
              {error && (
                <p className="downloads-note" role="alert">
                  {error}
                </p>
              )}
            </>
          )}
        </div>
        <footer className="downloads-dialog-footer">
          <label className="download-notification-toggle"><input type="checkbox" checked={downloadNotifications} onChange={event=>{const enabled=event.target.checked;if(!enabled)setDownloadNotifications(false);else void enableChatNotifications().then(allowed=>{setDownloadNotifications(allowed);if(!allowed)setError(t("Уведомления запрещены. Разрешите их в настройках системы."));}).catch(()=>setError(t("Уведомления запрещены. Разрешите их в настройках системы.")));}}/>{t("Уведомлять о завершении загрузок")}</label>
          {error && tab === "active" && <span role="alert">{error}</span>}
          <button type="button" onClick={onClose}>
            {t("Готово")}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
