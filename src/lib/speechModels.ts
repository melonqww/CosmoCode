import { useEffect, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { beginTransfer, finishTransfer, updateTransfer } from "./transferActivity";
export type SpeechModel = {
  id: string;
  name: string;
  bytes: number;
  ready: boolean;
  repo?: string;
  file?: string;
};
export type SpeechStatus = {
  runtimeReady: boolean;
  modelReady: boolean;
  microphoneAllowed: boolean;
  selectedModel: string;
  models: SpeechModel[];
  busy: boolean;
};
type Download = {
  id: string;
  receipt: string;
  model: string;
  progress: number;
  busy: boolean;
  error: string;
};
let download: Download | null = null;
const listeners = new Set<() => void>();
function publish(next: Download | null) {
  download = next;
  listeners.forEach((listener) => listener());
}
export function useSpeechDownload() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => download,
    () => null,
  );
}
export function useSpeechStatus() {
  const [status, setStatus] = useState<SpeechStatus | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void invoke<SpeechStatus>("speech_status")
        .then((value) => {
          if (alive) {
            setStatus(value);
            setError("");
          }
        })
        .catch((reason) => {
          if (alive) setError(String(reason));
        });
    };
    refresh();
    window.addEventListener("cosmocode-speech-changed", refresh);
    return () => {
      alive = false;
      window.removeEventListener("cosmocode-speech-changed", refresh);
    };
  }, []);
  return { status, error };
}
export async function startSpeechDownload(model: SpeechModel) {
  if (download?.busy) return;
  const id = crypto.randomUUID(),
    receipt = beginTransfer("speech", model.id, model.name, "download");
  publish({ id, receipt, model: model.id, progress: 0, busy: true, error: "" });
  let stop: (() => void) | undefined;
  try {
    stop = await listen<{ id: string; percent: number; downloadedBytes: number; totalBytes: number }>(
      "speech-download-progress",
      (event) => {
        if (event.payload.id !== id || download?.id !== id) return;
        publish({ ...download, progress: event.payload.percent });
        updateTransfer(receipt, {
          phase: "downloading",
          downloadedBytes: event.payload.downloadedBytes,
          totalBytes: event.payload.totalBytes,
        });
      },
    );
    if (model.repo && model.file)
      await invoke("install_catalog_speech_model", { id, repo: model.repo, file: model.file });
    else await invoke("install_speech_model", { id, model: model.id });
    if (model.bytes) updateTransfer(receipt, { downloadedBytes: model.bytes, totalBytes: model.bytes });
    finishTransfer(receipt, "completed");
    publish(null);
  } catch (reason) {
    const error = String(reason);
    finishTransfer(receipt, error === "speech_cancelled" ? "cancelled" : "failed", error);
    publish(
      error === "speech_cancelled" ? null : { id, receipt, model: model.id, progress: 0, busy: false, error },
    );
  } finally {
    stop?.();
    window.dispatchEvent(new Event("cosmocode-speech-changed"));
  }
}
export async function cancelSpeechDownload(receipt?: string) {
  if (download?.busy && (!receipt || download.receipt === receipt))
    await invoke("cancel_speech", { id: download.id });
}

export async function startCatalogSpeechDownload(repo: string, file: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(repo + "/" + file));
  const id = "hf-" + [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
  return startSpeechDownload({ id, name: repo + " · " + file, bytes: 0, ready: false, repo, file });
}
