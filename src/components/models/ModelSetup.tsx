import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { ModelSetupState } from "../../lib/modelSetup";
import { t } from "../../i18n";

type InstallProgress = {
  stage: "checking" | "downloading" | "extracting" | "verifying" | "completed";
  version: string;
  backend: string;
  downloadedBytes: number;
  totalBytes: number;
};

// Connection settings only. Model management lives in the model catalog.
export function ModelSetup({ setup }: { setup: ModelSetupState }) {
  useTranslation();
  const [error, setError] = useState("");
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<InstallProgress | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<InstallProgress>("llama-install-progress", (event) => {
      if (!disposed) setProgress(event.payload);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  async function openWebsite() {
    try {
      setError("");
      await openUrl("https://github.com/ggml-org/llama.cpp/releases");
    } catch {
      setError(t("Не удалось открыть сайт"));
    }
  }

  async function installEngine() {
    if (installing) return;
    setError("");
    setInstalling(true);
    setProgress({ stage: "checking", version: "", backend: "auto", downloadedBytes: 0, totalBytes: 0 });
    try {
      await invoke("install_llama_server", { backend: null });
      await setup.refresh(true);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setInstalling(false);
      setProgress(null);
    }
  }

  async function cancelInstall() {
    try {
      await invoke("cancel_llama_install");
    } catch {
      /* ignore cancel race */
    }
  }

  const installPct =
    progress && progress.totalBytes > 0
      ? Math.min(100, Math.round((progress.downloadedBytes / progress.totalBytes) * 100))
      : null;
  const installStageLabel = !progress
    ? ""
    : progress.stage === "checking"
      ? t("Поиск последнего релиза llama.cpp…")
      : progress.stage === "downloading"
        ? t("Скачивание llama-server ({{backend}}{{ver}})…", {
            backend: progress.backend.toUpperCase(),
            ver: progress.version ? ` ${progress.version}` : "",
          })
        : progress.stage === "extracting"
          ? t("Распаковка архива llama-server…")
          : progress.stage === "verifying"
            ? t("Проверка и запуск llama-server…")
            : t("Готово");

  const statusLabel = installing
    ? t("Установка…")
    : setup.loading
      ? t("Проверяем…")
      : setup.connected
        ? t("Подключено")
        : setup.runtimeState === "outdated"
          ? t("Требуется обновление")
          : setup.runtimeState === "invalid"
            ? t("Ошибка запуска")
            : t("Не найден");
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
            <h2 id="runtime-connection-title">llama-server</h2>
            <p>{t("Локальный движок CosmoCode (llama.cpp)")}</p>
          </div>
        </div>
        <span className={"runtime-status " + (setup.connected ? "connected" : "")} role="status">
          <i />
          {statusLabel}
        </span>
      </div>
      <div className="runtime-connection-bottom">
        <span title={setup.runtimePath ?? undefined}>
          {setup.connected && setup.runtimeVersion
            ? t("llama.cpp · {{version}} (мин. {{min}})", {
                version: setup.runtimeVersion,
                min: setup.minVersion,
              })
            : t("llama.cpp (требуется {{min}} или новее)", { min: setup.minVersion })}
        </span>
        <div>
          {!setup.loading && (
            <>
              {installing ? (
                <button type="button" onClick={() => void cancelInstall()}>
                  {t("Отменить")}
                </button>
              ) : (
                <>
                  {(!setup.connected || setup.runtimeState === "outdated" || setup.runtimeState === "invalid") && (
                    <>
                      <button type="button" onClick={() => void installEngine()}>
                        {t(setup.runtimeState === "outdated" ? "Обновить llama-server" : "Установить llama-server")}
                      </button>
                      <button type="button" className="runtime-launch" onClick={() => void openWebsite()}>
                        {t("Скачать вручную")}
                      </button>
                    </>
                  )}
                  {(setup.installed || setup.connected) && (
                    <button
                      type="button"
                      className="runtime-launch"
                      disabled={setup.launching}
                      onClick={() => void setup.launch()}
                    >
                      {t(setup.launching ? "Запускаем…" : "Перезапустить llama-server")}
                    </button>
                  )}
                </>
              )}
            </>
          )}
          <span className="runtime-auto-check">{t("Проверяется автоматически")}</span>
        </div>
      </div>
      {installing && progress && (
        <div className="catalog-download" role="status" style={{ marginTop: 10 }}>
          <div>
            <span>{installStageLabel}</span>
            <span>{installPct !== null ? `${installPct}%` : ""}</span>
          </div>
          <progress
            max={progress.totalBytes || undefined}
            value={progress.totalBytes ? progress.downloadedBytes : undefined}
            aria-label={t("Установка llama-server")}
          />
        </div>
      )}
      {!installing && !setup.connected && !setup.loading && (
        <p className="runtime-connection-hint">
          {setup.runtimeState === "outdated"
            ? t(
                "Найден устаревший llama-server{{found}}. Требуется версия {{min}} или новее — нажмите «Обновить llama-server» или распакуйте свежий релиз в runtime/llama.",
                {
                  found: setup.runtimeVersion ? ` (${setup.runtimeVersion})` : "",
                  min: setup.minVersion,
                },
              )
            : setup.runtimeState === "invalid"
              ? t(
                  "Найден llama-server, но не удалось его запустить. Проверьте файлы или скачайте версию {{min}} или новее.",
                  { min: setup.minVersion },
                )
              : t(
                  "llama-server не найден. Нажмите «Установить llama-server» (подберёт CUDA/Vulkan/CPU автоматически) или распакуйте версию {{min}}+ в runtime/llama или PATH.",
                  { min: setup.minVersion },
                )}
        </p>
      )}
      {(error || setup.error || (!setup.connected && setup.runtimeState === "invalid" && setup.runtimeError)) && (
        <p role="alert" className="setup-model-error">
          {error || (setup.error ? t(setup.error) : setup.runtimeError)}
        </p>
      )}
    </section>
  );
}
