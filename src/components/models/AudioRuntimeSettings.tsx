import { useState } from "react";
import { t } from "../../i18n";
import { readableAudioError } from "../../lib/audio/errors";
import {
  audioSize,
  notifyAudioModelsChanged,
  runAudioDownload, cancelAudioDownload,
  useAudioDownloads,
  useGenerativeAudioCatalog,
} from "../../lib/generativeAudioCatalog";
import "./GenerativeAudioCatalog.css";

export function AudioRuntimeSettings() {
  const downloads = useAudioDownloads();
  const download = downloads.runtime;
  const job = download?.state === "running" ? download.requestId : "";
  const progress = download?.progress;
  const audio = useGenerativeAudioCatalog();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function install() {
    if (!audio.catalog || busy || job) return;
    if (!window.confirm(t("Скачать движок аудиогенерации ({{size}})?", {
      size: audioSize(audio.catalog.runtimeBytes),
    }))) return;
    setBusy(true);
    setError("");
    try {
      await runAudioDownload("runtime", "install_generative_audio_runtime");
      await audio.refresh();
      notifyAudioModelsChanged();
    } catch (reason) {
      setError(readableAudioError(reason).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="audio-runtime-settings" aria-label={t("Audio generation engine")}>
      <div className="runtime-connection-top">
        <div className="runtime-identity">
          <span className="runtime-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M3 12h3l2-6 4 13 3-15 3 11 2-3h1" /></svg>
          </span>
          <div>
            <h2>audio.cpp {audio.catalog?.runtimeVersion ?? ""}</h2>
            <p>{t("Audio generation engine")}</p>
          </div>
        </div>
        <span className={"runtime-status " + (audio.catalog?.runtimeReady ? "connected" : "")} role="status">
          <i />{t(job ? "Установка аудиодвижка" : audio.catalog?.runtimeReady ? "Установлен" : !audio.catalog ? audio.error ? "Runtime status unavailable" : "Проверяем…" : "Движок не установлен")}
        </span>
      </div>
      <p className="runtime-connection-hint">
        {t("Audio engine runs on demand on CPU. Download music and sound models separately in the model catalog.")}
      </p>
      <div className="runtime-connection-bottom">
        <span>CPU{audio.catalog ? " · " + audioSize(audio.catalog.runtimeBytes) : ""}</span>
        <div>
          <button type="button" disabled={busy || !!job || !audio.catalog || audio.catalog.runtimeReady} onClick={() => void install()}>
            {t(audio.catalog?.runtimeReady ? "Установлен" : "Установить движок")}
          </button>
          {job && <button className="runtime-launch" type="button" disabled={download?.cancelling} onClick={() => void cancelAudioDownload(job)}>
            {t("Отменить загрузку")}
          </button>}
        </div>
      </div>
      {job && <progress aria-label={t("Установка аудиодвижка")} max={progress?.total ?? 1} value={progress?.received ?? 0} />}
      {(error || audio.error || download?.error) && <p className="catalog-error" role="alert">
        {error || readableAudioError(audio.error || download?.error).message}
      </p>}
    </div>
  );
}
