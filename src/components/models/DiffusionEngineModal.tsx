import { t } from "../../i18n";
import "./DiffusionEngineModal.css";

export function DiffusionEngineModal({
  open,
  installing,
  percent,
  error,
  onInstall,
  onClose,
}: {
  open: boolean;
  installing: boolean;
  percent: number | null;
  error: string;
  onInstall: () => void | Promise<unknown>;
  onClose: () => void;
}) {
  if (!open) return null;

  return (
    <div
      className="diffusion-engine-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="diffusion-engine-modal-title"
    >
      <div className="diffusion-engine-dialog">
        <div className="diffusion-engine-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <rect x="3" y="4" width="18" height="16" rx="3" />
            <circle cx="9" cy="10" r="1.6" />
            <path d="m4 17 5-5 4 4 3-3 4 4" />
          </svg>
        </div>
        <h2 id="diffusion-engine-modal-title">
          {t("Установите универсальный диффузионный движок")}
        </h2>
        <p className="diffusion-engine-desc">
          {t(
            "Чтобы использовать локальные модели для создания изображений, нужен универсальный диффузионный движок (stable-diffusion.cpp). CosmoCode автоматически подберёт версию под вашу видеокарту или процессор.",
          )}
        </p>

        {installing && (
          <p className="diffusion-engine-status" role="status">
            {percent !== null
              ? t("Скачивание… {{percent}}%", { percent })
              : t("Скачивание…")}
          </p>
        )}

        {error && (
          <p className="diffusion-engine-error" role="alert">
            {error}
          </p>
        )}

        <div className="diffusion-engine-actions">
          <button type="button" onClick={onClose}>
            {t("Закрыть")}
          </button>
          {!installing && (
            <button type="button" className="primary" onClick={() => void onInstall()}>
              {t("Установить движок")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
