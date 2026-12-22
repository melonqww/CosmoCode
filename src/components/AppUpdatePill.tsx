import { useTranslation } from "react-i18next";
import { t } from "../i18n";
import {
  checkAppUpdate,
  appUpdateErrorMessage,
  installAppUpdate,
  startAppUpdateDownload,
  useAppUpdater,
} from "../lib/appUpdater";
import "./AppUpdatePill.css";

export function AppUpdatePill() {
  useTranslation();
  const update = useAppUpdater();
  if (update.error) {
    const retry = update.errorStage === "install" ? installAppUpdate
      : update.errorStage === "download" ? startAppUpdateDownload : checkAppUpdate;
    const explanation = t(appUpdateErrorMessage(update));
    return <button type="button" className="app-update-pill error"
      aria-label={`${t("Ошибка обновления")}: ${explanation}`}
      data-tooltip={`${explanation} ${t("Нажмите, чтобы повторить.")}`}
      data-tooltip-side="below" onClick={() => void retry()}>{t("Ошибка обновления")}</button>;
  }
  if (!update.available || update.status === "idle") return null;

  if (update.status === "ready" || update.status === "installing") {
    return (
      <button
        type="button"
        className={`app-update-pill ${update.status}`}
        disabled={update.status === "installing"}
        data-tooltip={t("Установить CosmoCode {{version}} и перезапустить", {
          version: update.latestVersion,
        })}
        data-tooltip-side="below"
        onClick={() => void installAppUpdate()}
      >
        <span className="app-update-pill-label">
          {update.status === "installing" ? t("Установка…") : t("Установить")}
        </span>
      </button>
    );
  }

  if (update.status === "downloading") {
    return (
      <button
        type="button"
        className="app-update-pill downloading"
        data-tooltip={t("Скачивание обновления {{version}} ({{percent}}%) — можно отменить в «Загрузках»", {
          version: update.latestVersion,
          percent: update.percent,
        })}
        data-tooltip-side="below"
        aria-label={t("Скачивание обновления {{version}}", { version: update.latestVersion })}
      >
        <span className="app-update-pill-fill" style={{ width: `${update.percent}%` }} />
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 4v11m-4-4 4 4 4-4M5 19h14" />
        </svg>
        <span className="app-update-pill-label">{update.percent}%</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      className="app-update-pill available"
      data-tooltip={t("Доступно обновление {{version}} — нажмите, чтобы скачать", {
        version: update.latestVersion,
      })}
      data-tooltip-side="below"
      aria-label={t("Доступно обновление {{version}}", { version: update.latestVersion })}
      onClick={() => void startAppUpdateDownload()}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 4v11m-4-4 4 4 4-4M5 19h14" />
      </svg>
    </button>
  );
}
