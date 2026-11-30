import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  autoUpdates,
  setAutoUpdates,
  refreshCatalogs,
  updateStatus,
  updateInstalledCatalogs,
} from "../lib/catalogUpdates";
import { useCatalogNotices } from "../lib/catalogNotices";
export function DownloadProgress({
  phase,
  downloadedBytes,
  totalBytes,
  file,
}: {
  phase: string;
  downloadedBytes: number;
  totalBytes: number;
  file?: string;
}) {
  const { t } = useTranslation();
  const percent = totalBytes ? Math.min(100, Math.floor((downloadedBytes / totalBytes) * 100)) : null;
  const labels: Record<string, string> = {
    downloading: "Скачиваем…",
    installing: "Устанавливаем…",
    resolving: "Закрепляем зависимости…",
    preparing: "Подготавливаем среду…",
    verifying: "Проверяем подключение…",
    done: "Готово",
  };
  return (
    <div className="skill-install-progress" role="status">
      <span>
        {t(labels[phase] ?? phase)} {percent !== null ? `${percent}%` : ""}
      </span>
      <progress max={100} value={percent ?? undefined} aria-label={t("Прогресс загрузки")} />
      {totalBytes > 1 && (
        <small>
          {(downloadedBytes / 1048576).toFixed(1)} / {(totalBytes / 1048576).toFixed(1)} {t("МБ")}
        </small>
      )}
      {file && <small style={{ overflowWrap: "anywhere" }}>{file}</small>}
    </div>
  );
}
export function CatalogUpdateSettings() {
  const mcps = useCatalogNotices("mcp"),
    skills = useCatalogNotices("skill");
  const updateCount = mcps.updates.length + skills.updates.length;
  const { t, i18n } = useTranslation();
  const [state, setState] = useState(updateStatus),
    [enabled, setEnabled] = useState(autoUpdates),
    [error, setError] = useState("");
  useEffect(() => {
    const changed = () => {
      setState(updateStatus);
      setEnabled(autoUpdates());
    };
    window.addEventListener("cosmocode-catalog-updates", changed);
    return () => window.removeEventListener("cosmocode-catalog-updates", changed);
  }, []);
  async function toggle() {
    setError("");
    try {
      await setAutoUpdates(!enabled);
    } catch (reason) {
      setError(String(reason));
    }
  }
  return (
    <section className="setting-prompt catalog-update-settings" aria-labelledby="catalog-updates-title">
      <div className="catalog-update-heading">
        <div>
          <h2 id="catalog-updates-title">{t("Обновления скиллов, MCP и моделей")}</h2>
          <p>
            {t(
              "Автоматически проверять скиллы, MCP и возможности моделей. Установка скиллов и MCP — только по вашему нажатию.",
            )}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-label={t("Автоматическая проверка обновлений")}
          aria-checked={enabled}
          disabled={state.busy}
          className={"toggle " + (enabled ? "on" : "")}
          onClick={() => void toggle()}
        >
          <span />
        </button>
      </div>
      <div className="catalog-update-actions">
        <button type="button" disabled={state.busy} onClick={() => void refreshCatalogs(true)}>
          {t(state.busy ? "Проверяем обновления…" : "Проверить обновления")}
        </button>
        {state.checkedAt > 0 && (
          <small>
            {t("Последняя проверка")}: {new Date(state.checkedAt).toLocaleString(i18n.resolvedLanguage)}
          </small>
        )}
      {updateCount > 0 && (
        <button type="button" disabled={state.busy} onClick={() => void updateInstalledCatalogs()}>
          {t("Обновить всё ({{count}})", { count: updateCount })}
        </button>
      )}
      </div>
      {state.name && (
        <p className="catalog-update-status" role="status">
          {state.name}
        </p>
      )}
      {state.progress && <DownloadProgress {...state.progress} />}
      {error && (
        <p className="catalog-update-error" role="alert">
          {error}
        </p>
      )}
      {state.errors.length > 0 && (
        <details>
          <summary>
            {t("Не удалось проверить или обновить")}: {state.errors.length}
          </summary>
          {state.errors.map((item, index) => (
            <p className="catalog-update-error" key={item.id + index}>
              {item.id}:{" "}
              {/Source HTTP (403|429)/.test(item.error)
                ? t("Сервис ограничил проверку. Повторим позже; установленная версия сохранена.")
                : item.error}
            </p>
          ))}
        </details>
      )}
    </section>
  );
}
