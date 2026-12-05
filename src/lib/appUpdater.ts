import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";

export type AppUpdateStatus = "idle" | "available" | "downloading" | "ready" | "installing" | "error";

export type AppUpdateState = {
  available: boolean;
  status: AppUpdateStatus;
  currentVersion: string;
  latestVersion: string;
  releaseName: string;
  releaseUrl: string;
  notes: string;
  assetName: string;
  assetUrl: string;
  assetSize: number;
  expectedSha256: string | null;
  downloaded: number;
  total: number;
  percent: number;
  downloadedPath: string | null;
  error: string;
};

const initialState: AppUpdateState = {
  available: false,
  status: "idle",
  currentVersion: "",
  latestVersion: "",
  releaseName: "",
  releaseUrl: "",
  notes: "",
  assetName: "",
  assetUrl: "",
  assetSize: 0,
  expectedSha256: null,
  downloaded: 0,
  total: 0,
  percent: 0,
  downloadedPath: null,
  error: "",
};

let state: AppUpdateState = { ...initialState };
const listeners = new Set<() => void>();
let initialized = false;

function emit() {
  listeners.forEach((fn) => fn());
}

function patchState(patch: Partial<AppUpdateState>) {
  state = { ...state, ...patch };
  emit();
}

export function getAppUpdateState(): AppUpdateState {
  return state;
}

export async function checkAppUpdate(): Promise<void> {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  if (state.status === "downloading" || state.status === "installing") return;
  try {
    const res = await invoke<{
      available: boolean;
      currentVersion: string;
      latestVersion: string;
      releaseName?: string;
      releaseUrl?: string;
      notes?: string;
      assetName?: string;
      assetUrl?: string;
      assetSize?: number;
      expectedSha256?: string | null;
      downloadedPath?: string | null;
    }>("app_update_check");
    if (!res.available) {
      patchState({
        available: false,
        status: "idle",
        currentVersion: res.currentVersion ?? "",
        latestVersion: res.latestVersion ?? "",
        error: "",
      });
      return;
    }
    const alreadyReady = Boolean(res.downloadedPath);
    patchState({
      available: true,
      status: alreadyReady ? "ready" : "available",
      currentVersion: res.currentVersion ?? "",
      latestVersion: res.latestVersion ?? "",
      releaseName: res.releaseName ?? res.latestVersion ?? "",
      releaseUrl: res.releaseUrl ?? "",
      notes: res.notes ?? "",
      assetName: res.assetName ?? "",
      assetUrl: res.assetUrl ?? "",
      assetSize: res.assetSize ?? 0,
      expectedSha256: res.expectedSha256 ?? null,
      downloaded: alreadyReady ? res.assetSize ?? 0 : 0,
      total: res.assetSize ?? 0,
      percent: alreadyReady ? 100 : 0,
      downloadedPath: res.downloadedPath ?? null,
      error: "",
    });
  } catch {
    /* Silent background check failure when offline or rate-limited. */
  }
}

export async function startAppUpdateDownload(): Promise<void> {
  if (!state.available || !state.assetUrl || state.status === "downloading" || state.status === "installing") {
    return;
  }
  patchState({
    status: "downloading",
    downloaded: 0,
    total: state.assetSize,
    percent: 0,
    error: "",
  });
  try {
    await invoke("app_update_download", {
      url: state.assetUrl,
      version: state.latestVersion,
      expectedSha256: state.expectedSha256,
    });
  } catch (reason) {
    if (getAppUpdateState().status === "downloading") {
      patchState({
        status: "available",
        downloaded: 0,
        percent: 0,
        error: String(reason),
      });
    }
  }
}

export async function cancelAppUpdateDownload(): Promise<void> {
  if (state.status !== "downloading") return;
  try {
    await invoke("app_update_cancel");
  } catch {
    /* Ignore cancel errors */
  }
  patchState({
    status: "available",
    downloaded: 0,
    percent: 0,
    downloadedPath: null,
    error: "",
  });
}

export async function installAppUpdate(): Promise<void> {
  if (state.status !== "ready" || !state.downloadedPath) return;
  patchState({ status: "installing", error: "" });
  try {
    await invoke("app_update_install", { installerPath: state.downloadedPath });
  } catch (reason) {
    patchState({ status: "ready", error: String(reason) });
  }
}

function ensureInitialized() {
  if (initialized || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  initialized = true;
  void listen<{
    status: string;
    version?: string;
    downloaded?: number;
    total?: number;
    percent?: number;
    path?: string;
    error?: string;
  }>("cosmocode-app-update-progress", (event) => {
    const p = event.payload;
    if (!p) return;
    if (p.status === "downloading") {
      patchState({
        status: "downloading",
        downloaded: p.downloaded ?? state.downloaded,
        total: p.total ?? state.total,
        percent: p.percent ?? state.percent,
        error: "",
      });
    } else if (p.status === "ready") {
      patchState({
        status: "ready",
        downloaded: p.downloaded ?? state.total,
        total: p.total ?? state.total,
        percent: 100,
        downloadedPath: p.path ?? state.downloadedPath,
        error: "",
      });
    } else if (p.status === "canceled") {
      patchState({
        status: "available",
        downloaded: 0,
        percent: 0,
        downloadedPath: null,
        error: "",
      });
    } else if (p.status === "error") {
      patchState({
        status: "available",
        downloaded: 0,
        percent: 0,
        error: p.error ?? "",
      });
    }
  });

  window.setTimeout(() => void checkAppUpdate(), 4000);
  window.setInterval(() => void checkAppUpdate(), 6 * 60 * 60_000);
}

export function useAppUpdater(): AppUpdateState {
  const [snapshot, setSnapshot] = useState<AppUpdateState>(state);
  useEffect(() => {
    ensureInitialized();
    const sync = () => setSnapshot(state);
    listeners.add(sync);
    sync();
    return () => {
      listeners.delete(sync);
    };
  }, []);
  return snapshot;
}
