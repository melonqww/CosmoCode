import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import "./StorageSettings.css";
type StorageInfo = {
  root: string;
  backups: string;
  hasPreviousProfile?: boolean;
  importError?: string | null;
};
type ImportPreview = {
  id: string;
  createdAt: number;
  appVersion: string;
  files: number;
  bytes: number;
  chats: number;
  notes: number;
  projects: number;
  mcps: number;
};
type Progress = { phase: string; percent: number };
export function StorageSettings({
  onBackup,
}: {
  onBackup: (operation?: () => Promise<string>) => Promise<string>;
}) {
  const { t, i18n } = useTranslation();
  const [info, setInfo] = useState<StorageInfo | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [feedback, setFeedback] = useState(""),
    [progress, setProgress] = useState<Progress | null>(null),
    [preview, setPreview] = useState<ImportPreview | null>(null),
    [queued, setQueued] = useState(false);
  const previewId = useRef<string | null>(null),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    void invoke<StorageInfo>("storage_info").then(
      (value) => {
        if (mounted.current) setInfo(value);
      },
      (reason) => {
        if (mounted.current) setError(String(reason));
      },
    );
    return () => {
      mounted.current = false;
      if (previewId.current) void invoke("storage_import_cancel", { id: previewId.current }).catch(() => {});
    };
  }, []);
  function reset() {
    setError("");
    setFeedback("");
    setProgress(null);
  }
  function channel() {
    const result = new Channel<Progress>();
    result.onmessage = (value) => {
      if (mounted.current) setProgress(value);
    };
    return result;
  }
  async function openFolder(kind: "data" | "backups" | "previous") {
    setError("");
    try {
      if (kind === "previous") await invoke("storage_open_previous");
      else await invoke("storage_open", { backups: kind === "backups" });
    } catch (reason) {
      setError(String(reason));
    }
  }
  async function localBackup() {
    reset();
    setBusy(true);
    try {
      const path = await onBackup(() => invoke<string>("storage_export_backup", { onEvent: channel() }));
      setFeedback(t("Резервная копия создана: {{path}}", { path }));
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  async function exportData() {
    reset();
    setBusy(true);
    try {
      const destination = await save({
        title: t("Экспорт данных CosmoCode"),
        defaultPath: `CosmoCode-${new Date().toLocaleDateString("en-CA")}.cosmocode-backup`,
        filters: [{ name: "CosmoCode backup", extensions: ["cosmocode-backup"] }],
      });
      if (destination) {
        const path = await onBackup(() =>
          invoke<string>("storage_export", { destination, onEvent: channel() }),
        );
        if (mounted.current) setFeedback(t("Экспорт сохранён: {{path}}", { path }));
      }
    } catch (reason) {
      if (mounted.current) setError(String(reason));
    } finally {
      if (mounted.current) {
        setBusy(false);
        setProgress(null);
      }
    }
  }
  async function chooseImport() {
    reset();
    setBusy(true);
    try {
      const source = await open({
        title: t("Импорт данных CosmoCode"),
        multiple: false,
        filters: [{ name: "CosmoCode backup", extensions: ["cosmocode-backup"] }],
      });
      if (typeof source === "string") {
        const result = await invoke<ImportPreview>("storage_import_preview", { source, onEvent: channel() });
        if (mounted.current) {
          previewId.current = result.id;
          setPreview(result);
        } else await invoke("storage_import_cancel", { id: result.id });
      }
    } catch (reason) {
      if (mounted.current) setError(String(reason));
    } finally {
      if (mounted.current) {
        setBusy(false);
        setProgress(null);
      }
    }
  }
  async function cancelImport() {
    if (!preview) return;
    setBusy(true);
    setError("");
    try {
      await invoke("storage_import_cancel", { id: preview.id });
      previewId.current = null;
      setPreview(null);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  async function restore() {
    if (!preview) return;
    reset();
    setBusy(true);
    try {
      await onBackup(async () => {
        await invoke("mcp_stop", { id: null });
        const path = await invoke<string>("storage_import_commit", { id: preview.id });
        setQueued(true);
        previewId.current = null;
        return path;
      });
      await invoke("storage_import_restart");
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  const locked = busy || queued;
  const labels: Record<string, string> = {
    snapshot: "Подготавливаем данные…",
    export: "Упаковываем данные…",
    import: "Проверяем резервную копию…",
  };
  return (
    <div className="profile-data-settings">
      <section className="setting-prompt storage-settings" aria-labelledby="storage-settings-title">
        <h2 id="storage-settings-title">{t("Данные CosmoCode")}</h2>
        <p>{t("Папка чатов, проектов, заметок, документов, MCP и скиллов.")}</p>
        {info?.importError && (
          <p role="alert">
            {t("Импорт не завершён. Текущие данные сохранены.")} {info.importError}
          </p>
        )}
        {info && (
          <>
            <code className="storage-settings-path">{info.root}</code>
            <div className="storage-settings-actions">
              <button type="button" disabled={locked} onClick={() => void openFolder("data")}>
                {t("Открыть папку данных")}
              </button>
              <button type="button" disabled={locked} onClick={() => void openFolder("backups")}>
                {t("Открыть резервные копии")}
              </button>
              {info.hasPreviousProfile && (
                <button type="button" disabled={locked} onClick={() => void openFolder("previous")}>
                  {t("Открыть предыдущие данные")}
                </button>
              )}
            </div>
          </>
        )}
      </section>
      <section className="setting-prompt storage-settings" aria-labelledby="storage-transfer-title">
        <h2 id="storage-transfer-title">{t("Резервные копии и перенос")}</h2>
        <p>{t("Профиль, настройки и расширения — в одном файле.")}</p>
        <p>
          {t(
            "Без моделей, файлов проектов, ключей API и сред MCP. После импорта настройте пути и ключи, переустановите MCP.",
          )}
        </p>
        <div className="profile-transfer-row">
          <div>
            <h3>{t("Экспорт данных")}</h3>
            <p>{t("Сохранить профиль в файл.")}</p>
          </div>
          <button type="button" disabled={locked || !!preview} onClick={() => void exportData()}>
            {t("Экспортировать")}
          </button>
        </div>
        <div className="profile-transfer-row">
          <div>
            <h3>{t("Импорт данных")}</h3>
            <p>{t("Восстановить профиль из файла.")}</p>
          </div>
          <button type="button" disabled={locked || !!preview} onClick={() => void chooseImport()}>
            {t("Выбрать файл")}
          </button>
        </div>
        <div className="profile-transfer-row">
          <div>
            <h3>{t("Локальная резервная копия")}</h3>
            <p>{t("Сохранить копию на этом компьютере.")}</p>
          </div>
          <button type="button" disabled={locked || !!preview} onClick={() => void localBackup()}>
            {t("Создать резервную копию")}
          </button>
        </div>
        {progress && (
          <div className="profile-transfer-progress" role="status">
            <span>
              {t(labels[progress.phase] ?? "Подготавливаем данные…")}
              {progress.phase !== "snapshot" && ` ${progress.percent}%`}
            </span>
            <progress
              max={100}
              value={progress.phase === "snapshot" ? undefined : progress.percent}
              aria-label={t("Перенос данных")}
            />
          </div>
        )}
        {preview && (
          <div className="profile-import-review" aria-labelledby="profile-import-title">
            <h3 id="profile-import-title">{t("Состав резервной копии")}</h3>
            <p>
              {new Date(preview.createdAt).toLocaleString(i18n.resolvedLanguage)} · CosmoCode{" "}
              {preview.appVersion} · {(preview.bytes / 1048576).toFixed(1)} {t("МБ")}
            </p>
            <dl>
              <dt>{t("Чаты")}</dt>
              <dd>{preview.chats}</dd>
              <dt>{t("Проекты")}</dt>
              <dd>{preview.projects}</dd>
              <dt>{t("Заметки")}</dt>
              <dd>{preview.notes}</dd>
              <dt>MCP</dt>
              <dd>{preview.mcps}</dd>
              <dt>{t("Файлы")}</dt>
              <dd>{preview.files}</dd>
            </dl>
            <p>
              {t(
                "Импорт заменит профиль и перезапустит CosmoCode. Текущие данные сохранятся в отдельной папке.",
              )}
            </p>
            <div className="storage-settings-actions">
              <button type="button" disabled={locked} onClick={() => void cancelImport()}>
                {t("Отмена")}
              </button>
              <button
                type="button"
                className="profile-import-confirm"
                disabled={locked}
                onClick={() => void restore()}
              >
                {t("Восстановить и перезапустить")}
              </button>
            </div>
          </div>
        )}
        {queued && !busy && (
          <button
            type="button"
            onClick={() => void invoke("storage_import_restart").catch((reason) => setError(String(reason)))}
          >
            {t("Перезапустить CosmoCode")}
          </button>
        )}
        {feedback && (
          <p className="storage-settings-feedback" role="status">
            {feedback}
          </p>
        )}
        {error && (
          <p className="storage-settings-feedback" role="alert">
            {error}
          </p>
        )}
      </section>
    </div>
  );
}
