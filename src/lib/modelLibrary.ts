import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useSyncExternalStore } from "react";
import { beginTransfer, finishTransfer, updateTransfer, cancelPausedTransfers } from "./transferActivity";

export type RepositoryFile = { path: string; bytes: number; sha256: string | null };
export type RepositoryFiles = {
  repo: string;
  revision: string;
  task: string;
  family?: string;
  billions?: number;
  files: RepositoryFile[];
};
export type LibraryModel = {
  id: string;
  repo: string;
  revision: string;
  task: string;
  family?: string;
  billions?: number;
  bytes: number;
  installedAt: number;
  files: RepositoryFile[];
};
export type PendingLibraryDownload = {
  id: string;
  repo: string;
  revision: string;
  task: string;
  family: string;
  billions: number;
  downloadedBytes: number;
  totalBytes: number;
  startedAt: number;
  files: RepositoryFile[];
};

let models: LibraryModel[] = [],
  loading: Promise<void> | null = null,
  loaded = false;
const listeners = new Set<() => void>();

let pendingDownloads: PendingLibraryDownload[] = [],
  pendingLoading: Promise<void> | null = null,
  pendingLoaded = false;
const pendingListeners = new Set<() => void>();

export function refreshLibraryModels() {
  if (!loading)
    loading = invoke<LibraryModel[]>("library_models")
      .then((value) => {
        models = value;
        loaded = true;
        listeners.forEach((listener) => listener());
      })
      .finally(() => {
        loading = null;
      });
  return loading;
}

export function refreshPendingLibraryDownloads() {
  if (!pendingLoading)
    pendingLoading = invoke<PendingLibraryDownload[]>("pending_library_downloads")
      .then((value) => {
        pendingDownloads = value;
        pendingLoaded = true;
        pendingListeners.forEach((listener) => listener());
      })
      .finally(() => {
        pendingLoading = null;
      });
  return pendingLoading;
}

export function useLibraryModels() {
  useEffect(() => {
    const refresh = () => {
      void refreshLibraryModels().catch(() => {});
    };
    if (!loaded) refresh();
    window.addEventListener("cosmocode-library-changed", refresh);
    return () => window.removeEventListener("cosmocode-library-changed", refresh);
  }, []);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => models,
    () => models,
  );
}

export function usePendingLibraryDownloads() {
  useEffect(() => {
    const refresh = () => {
      void refreshPendingLibraryDownloads().catch(() => {});
    };
    if (!pendingLoaded) refresh();
    window.addEventListener("cosmocode-library-changed", refresh);
    return () => window.removeEventListener("cosmocode-library-changed", refresh);
  }, []);
  return useSyncExternalStore(
    (listener) => {
      pendingListeners.add(listener);
      return () => pendingListeners.delete(listener);
    },
    () => pendingDownloads,
    () => pendingDownloads,
  );
}

const jobs = new Map<
  string,
  { id: string; receipt: string; repo: string; source: RepositoryFiles; cancelled: boolean; paused: boolean; started: boolean }
>();

async function runTrackedDownload(
  id: string,
  source: RepositoryFiles,
  total: number,
  initialBytes: number,
  run: () => Promise<void>,
) {
  const receipt = beginTransfer("library", id, source.repo, "download");
  if (initialBytes > 0) {
    updateTransfer(receipt, {
      phase: "downloading",
      downloadedBytes: initialBytes,
      totalBytes: total,
    });
  }
  const job = { id, receipt, repo: source.repo, source, cancelled: false, paused: false, started: false };
  jobs.set(id, job);
  let stop: (() => void) | undefined;
  try {
    stop = await listen<{ id: string; downloadedBytes: number; totalBytes: number; file: string }>(
      "model-library-progress",
      (event) => {
        if (event.payload.id === id)
          updateTransfer(receipt, {
            phase: "downloading",
            downloadedBytes: event.payload.downloadedBytes,
            totalBytes: event.payload.totalBytes,
          });
      },
    );
    if (job.cancelled) throw "download_cancelled";
    if (job.paused) throw "download_paused";
    job.started = true;
    await run();
    updateTransfer(receipt, { phase: "done", downloadedBytes: total, totalBytes: total });
    finishTransfer(receipt, "completed");
  } catch (reason) {
    const error = String(reason);
    if (error === "download_cancelled" && !job.started) {
      try { await invoke("discard_library_download", { id }); }
      catch (cleanupError) { finishTransfer(receipt,"failed",String(cleanupError)); return; }
    }
    finishTransfer(receipt, error === "download_paused" ? "paused" : error === "download_cancelled" ? "cancelled" : "failed",
      error === "download_paused" ? undefined : error);
  } finally {
    stop?.();
    jobs.delete(id);
    await Promise.allSettled([
      refreshLibraryModels().catch(() => {
        loaded = false;
      }),
      refreshPendingLibraryDownloads().catch(() => {
        pendingLoaded = false;
      }),
    ]);
    window.dispatchEvent(new Event("cosmocode-library-changed"));
  }
}

export async function startLibraryDownload(source: RepositoryFiles, paths: string[]) {
  const id = crypto.randomUUID();
  const total = source.files
    .filter((file) => paths.includes(file.path))
    .reduce((sum, file) => sum + file.bytes, 0);
  await runTrackedDownload(id, source, total, 0, () =>
    invoke("download_model_repository", { id, repo: source.repo, revision: source.revision, paths }),
  );
}

export async function resumeLibraryDownload(pending: PendingLibraryDownload) {
  if (jobs.has(pending.id)) return;
  const source: RepositoryFiles = {
    repo: pending.repo,
    revision: pending.revision,
    task: pending.task,
    family: pending.family,
    billions: pending.billions,
    files: pending.files,
  };
  await runTrackedDownload(pending.id, source, pending.totalBytes, pending.downloadedBytes, () =>
    invoke("resume_model_repository", { id: pending.id }),
  );
}

export async function discardLibraryDownload(id: string) {
  await invoke("discard_library_download", { id });
  cancelPausedTransfers("library", id);
  await refreshPendingLibraryDownloads().catch(() => {
    pendingLoaded = false;
  });
  window.dispatchEvent(new Event("cosmocode-library-changed"));
}

let autoResumed = false;
export async function resumeInterruptedLibraryDownloads() {
  if (autoResumed) return;
  autoResumed = true;
  try {
    await refreshPendingLibraryDownloads();
    // Keep partial downloads visible; only the user may resume them.
  } catch {
    /* Non-native previews may not expose library commands. */
  }
}

export function libraryDownloadActive(receipt: string) {
  return [...jobs.values()].some((job) => job.receipt === receipt);
}

export function libraryDownloadJobActive(id: string) {
  return jobs.has(id);
}

export async function cancelLibraryDownload(receipt: string) {
  const job = [...jobs.values()].find((job) => job.receipt === receipt);
  if (job) {
    job.cancelled = true;
    if (job.started) await invoke("cancel_library_download", { id: job.id });
  }
}

export async function pauseLibraryDownload(receipt: string) {
  const job = [...jobs.values()].find((job) => job.receipt === receipt);
  if (job) {
    job.paused = true;
    if (job.started) await invoke("cancel_library_download", { id: job.id, pause: true });
  }
}

export function activeLibraryModels() {
  return [...jobs.values()].map((job) => ({
    id: "pending:" + job.id,
    repo: job.repo,
    task: job.source.task,
    family: job.source.family,
    billions: job.source.billions,
    bytes: 0,
    installedAt: 0,
    files: job.source.files,
  }));
}
