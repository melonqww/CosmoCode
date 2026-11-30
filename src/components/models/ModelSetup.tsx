import { useState } from "react";
import { useTranslation } from "react-i18next";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { ModelSetupState } from "../../lib/modelSetup";
import { t } from "../../i18n";

// Connection settings only. Model management lives in the model catalog.
export function ModelSetup({ setup }: { setup: ModelSetupState }) {
  useTranslation();
  const [error, setError] = useState("");
  async function openWebsite() {
    try {
      setError("");
      await openUrl("https://ollama.com/download/windows");
    } catch {
      setError(t("Не удалось открыть сайт"));
    }
  }
  return (
    <section className="runtime-connection" aria-labelledby="runtime-connection-title">
      <div className="runtime-connection-top">
        <div className="runtime-identity">
          <span className="runtime-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <rect x="4" y="4" width="16" height="16" rx="4" />
              <path d="M8 9h8M8 15h5" />
              <circle cx="16" cy="15" r=".6" />
            </svg>
          </span>
          <div>
            <h2 id="runtime-connection-title">Ollama</h2>
            <p>{t("Локальное выполнение моделей")}</p>
          </div>
        </div>
        <span className={"runtime-status " + (setup.connected ? "connected" : "")} role="status">
          <i />
          {t(setup.loading ? "Проверяем…" : setup.connected ? "Подключено" : "Не подключено")}
        </span>
      </div>
      <div className="runtime-connection-bottom">
        <span>127.0.0.1:11434</span>
        <div>
          {!setup.loading &&
            !setup.connected &&
            (setup.installed ? (
              <button
                type="button"
                className="runtime-launch"
                disabled={setup.launching}
                onClick={() => void setup.launch()}
              >
                {t(setup.launching ? "Запускаем…" : "Запустить Ollama")}
              </button>
            ) : (
              <button type="button" onClick={() => void openWebsite()}>
                {t("Установить Ollama")}
              </button>
            ))}
          <span className="runtime-auto-check">{t("Проверяется автоматически")}</span>
        </div>
      </div>
      {!setup.connected && !setup.loading && (
        <p className="runtime-connection-hint">
          {t("Запустите Ollama. Подключение восстановится автоматически.")}
        </p>
      )}
      {(error || setup.error) && (
        <p role="alert" className="setup-model-error">
          {error || t(setup.error)}
        </p>
      )}
    </section>
  );
}
