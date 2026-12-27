import { t } from "../i18n";
import {nativeErrorMessage} from "./nativeError";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { beginTransfer, finishTransfer, updateTransfer, useTransferActivity } from "./transferActivity";
import { modelDisplayName } from "./modelCatalog";

export type SdRuntimeStatus = {
  installed: boolean;
  path?: string | null;
  backend?: string | null;
  source?: string | null;
};

export type SdInstallProgress = {
  stage: "checking" | "downloading" | "extracting" | "verifying" | "completed";
  version: string;
  backend: string;
  downloadedBytes: number;
  totalBytes: number;
};

export type ComponentInstallProgress = {
  model: string;
  filename: string;
  fileIndex: number;
  totalFiles: number;
  downloadedBytes: number;
  totalBytes: number;
  stage: "downloading" | "completed";
};

export function openModelsFolder(): Promise<void> {
  return invoke<void>("open_models_folder");
}

export function getModelsFolderPath(): Promise<string> {
  return invoke<string>("models_folder_path");
}

export function formatBytesShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const gib = 1024 ** 3;
  const mib = 1024 ** 2;
  if (bytes >= gib) return `${(bytes / gib).toFixed(2)} GB`;
  if (bytes >= mib) return `${Math.round(bytes / mib)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// ── Module-level singleton download state routed through transferActivity (DownloadsCenter) ──

type SdDownloadState = {
  receipt: string;
  busy: boolean;
  stage: SdInstallProgress["stage"];
  error: string;
};

type ComponentDownloadState = {
  receipt: string;
  model: string;
  componentRole?: "mtp_head";
  busy: boolean;
  error: string;
};

let sdDownload: SdDownloadState | null = null;
const sdListeners = new Set<() => void>();
function publishSdDownload(next: SdDownloadState | null) {
  sdDownload = next;
  sdListeners.forEach((fn) => fn());
}

let componentDownload: ComponentDownloadState | null = null;
const componentListeners = new Set<() => void>();
function publishComponentDownload(next: ComponentDownloadState | null) {
  componentDownload = next;
  componentListeners.forEach((fn) => fn());
}

export function useSdEngineDownload() {
  return useSyncExternalStore(
    (listener) => {
      sdListeners.add(listener);
      return () => sdListeners.delete(listener);
    },
    () => sdDownload,
    () => null,
  );
}

export function useComponentDownload() {
  return useSyncExternalStore(
    (listener) => {
      componentListeners.add(listener);
      return () => componentListeners.delete(listener);
    },
    () => componentDownload,
    () => null,
  );
}

export function isSdEngineTransfer(receipt: string): boolean {
  return Boolean(sdDownload?.busy && sdDownload.receipt === receipt);
}

export function isModelComponentsTransfer(receipt: string): boolean {
  return Boolean(componentDownload?.busy && componentDownload.receipt === receipt);
}

export async function startSdEngineInstall(): Promise<boolean> {
  if (sdDownload?.busy) return false;
  const receipt = beginTransfer(
    "engine",
    "sd-engine",
    "Диффузионный движок (stable-diffusion.cpp)",
    "install",
  );
  publishSdDownload({ receipt, busy: true, stage: "checking", error: "" });
  let stop: (() => void) | undefined;
  try {
    stop = await listen<SdInstallProgress>("sd-install-progress", (ev) => {
      if (sdDownload?.receipt !== receipt) return;
      const p = ev.payload;
      publishSdDownload({ ...sdDownload, stage: p.stage });
      const phase =
        p.stage === "checking"
          ? "preparing"
          : p.stage === "extracting"
            ? "installing"
            : p.stage;
      updateTransfer(receipt, {
        phase,
        downloadedBytes: p.downloadedBytes,
        totalBytes: p.totalBytes,
      });
    });
    await invoke("install_sd_engine", { backend: null });
    finishTransfer(receipt, "completed");
    publishSdDownload(null);
    window.dispatchEvent(new Event("cosmocode-sd-engine-changed"));
    return true;
  } catch (reason) {
    const error = nativeErrorMessage(reason);
    const cancelled = /отмен|cancel/i.test(error);
    finishTransfer(receipt, cancelled ? "cancelled" : "failed", cancelled ? undefined : error);
    publishSdDownload(cancelled ? null : { receipt, busy: false, stage: "checking", error });
    return false;
  } finally {
    stop?.();
  }
}

export async function cancelSdEngineInstall(receipt?: string): Promise<void> {
  if (sdDownload?.busy && (!receipt || sdDownload.receipt === receipt)) {
    try {
      await invoke("cancel_sd_install");
    } catch {
      /* ignore cancel race */
    }
  }
}

export function modelComponentError(reason: unknown): string {
  const raw = String(reason);
  if (raw === "MTP_RUNTIME_UNSUPPORTED") return t("A compatible llama.cpp runtime is required for this MTP companion.");
  if (raw === "MTP_TARGET_UNVERIFIED" || raw === "MTP_COMPANION_UNVERIFIED" || raw === "MTP_HEAD_INCOMPATIBLE") return t("The MTP file or its exact target model could not be verified. Normal chat remains available.");
  if (raw === "MTP_CACHE_PATH_INVALID") return t("The MTP download location did not pass safety checks.");
  if(raw === "IMAGE_COMPONENT_UNVERIFIED") return t("Дополнительный файл не прошёл проверку совместимости или расположения.");
  if(raw === "IMAGE_MODEL_PATH_INVALID") return t("Папка или файл модели не прошли проверку безопасности. Выберите безопасное расположение модели.");
  const download = /^Failed to download (.+?): ([\s\S]*)$/.exec(raw);
  if (download) return t("Не удалось загрузить {{filename}}: {{error}}", { filename: download[1], error: download[2].startsWith("DOWNLOAD_NETWORK:")?t("Соединение прервано. Скачанная часть сохранена; повторите загрузку для продолжения."):download[2] });
  const inspect = /^Failed to inspect (.+?): ([\s\S]*)$/.exec(raw);
  if (inspect) return t("Не удалось проверить {{filename}}: {{error}}", { filename: inspect[1], error: inspect[2] });
  return t(raw);
}

export async function startModelComponentsInstall(model: string, componentRole?: "mtp_head"): Promise<boolean> {
  if (componentDownload?.busy) return false;
  const label = t("{{model}} — файлы модели", { model: modelDisplayName(model) });
  const receipt = beginTransfer("engine", componentRole ? `components:mtp-head:${model}` : `components:${model}`, componentRole ? `${modelDisplayName(model)} - MTP` : label, "download");
  publishComponentDownload({ receipt, model, componentRole, busy: true, error: "" });
  let stop: (() => void) | undefined;
  try {
    stop = await listen<ComponentInstallProgress>("model-components-progress", (ev) => {
      if (componentDownload?.receipt !== receipt) return;
      const p = ev.payload;
      updateTransfer(receipt, {
        phase: "downloading",
        downloadedBytes: p.downloadedBytes,
        totalBytes: p.totalBytes,
      });
    });
    await invoke<string[]>("install_model_components", componentRole ? { model, componentRole } : { model });
    finishTransfer(receipt, "completed");
    publishComponentDownload(null);
    window.dispatchEvent(new Event("cosmocode-models-changed"));
    return true;
  } catch (reason) {
    const error = modelComponentError(reason);
    const cancelled = /отмен|cancel/i.test(error);
    finishTransfer(receipt, cancelled ? "cancelled" : "failed", cancelled ? undefined : error);
    publishComponentDownload(cancelled ? null : { receipt, model, componentRole, busy: false, error });
    return false;
  } finally {
    stop?.();
  }
}

export function retryModelComponentsTransfer(resourceId: string): Promise<boolean> {
  if (resourceId.startsWith("components:mtp-head:")) return startModelComponentsInstall(resourceId.slice("components:mtp-head:".length), "mtp_head");
  if (resourceId.startsWith("components:")) return startModelComponentsInstall(resourceId.slice("components:".length));
  return Promise.resolve(false);
}
export async function cancelModelComponentsInstall(receipt?: string): Promise<void> {
  if (componentDownload?.busy && (!receipt || componentDownload.receipt === receipt)) {
    try {
      await invoke("cancel_model_components");
    } catch {
      /* ignore */
    }
  }
}

function transferPercentFor(
  records: ReturnType<typeof useTransferActivity>,
  receipt?: string,
): number | null {
  if (!receipt) return null;
  const rec = records.find((item) => item.id === receipt && item.status === "running");
  if (!rec || rec.totalBytes <= 0) return null;
  return Math.min(100, Math.round((rec.downloadedBytes / rec.totalBytes) * 100));
}

export function useSdRuntimeStatus() {
  const [status, setStatus] = useState<SdRuntimeStatus>({ installed: false });
  const [loading, setLoading] = useState(true);
  const [checkError, setCheckError] = useState("");
  const generation = useRef(0), lastStarted = useRef(0);
  const download = useSdEngineDownload();
  const transfers = useTransferActivity();

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    lastStarted.current = Date.now();
    setLoading(true);
    try {
      const next = await invoke<SdRuntimeStatus>("sd_runtime_status");
      if (current !== generation.current) return;
      if (!next || typeof next.installed !== "boolean") throw Error("SD_RUNTIME_STATUS_INVALID");
      setStatus(next);
      setCheckError("");
    } catch (reason) {
      if (current !== generation.current) return;
      // A failed read is not evidence that a verified runtime disappeared.
      setCheckError(nativeErrorMessage(reason));
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onChanged = () => void refresh();
    const onFocus = () => { if (Date.now()-lastStarted.current > 30_000) void refresh(); };
    const visible = () => {if (!document.hidden) onFocus();};
    window.addEventListener("cosmocode-sd-engine-changed", onChanged);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", visible);
    return () => {
      generation.current++;
      window.removeEventListener("cosmocode-sd-engine-changed", onChanged);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh]);
  const installing = Boolean(download?.busy);
  const percent = installing ? transferPercentFor(transfers, download?.receipt) : null;
  const error = download?.error ?? checkError;

  return {
    status,
    checkError,
    loading,
    installing,
    percent,
    error,
    refresh,
    install: startSdEngineInstall,
    cancel: () => cancelSdEngineInstall(),
  };
}

export function useModelComponentInstaller(onInstalled?: () => void) {
  const download = useComponentDownload();
  const transfers = useTransferActivity();

  useEffect(() => {
    if (!onInstalled) return;
    const onChanged = () => onInstalled();
    window.addEventListener("cosmocode-models-changed", onChanged);
    return () => window.removeEventListener("cosmocode-models-changed", onChanged);
  }, [onInstalled]);

  const installingModel = download?.busy ? download.model : null;
  const percent = download?.busy ? transferPercentFor(transfers, download.receipt) : null;
  const error = download?.error ?? "";

  return {
    installingModel,
    componentRole: download?.componentRole,
    errorModel: download?.model,
    percent,
    error,
    install: startModelComponentsInstall,
    cancel: () => cancelModelComponentsInstall(),
  };
}
