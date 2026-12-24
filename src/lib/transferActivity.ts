import { useSyncExternalStore } from "react";
import { readPreference, writePreference } from "./workspaceStorage";
import {t} from "../i18n";
import {invoke} from "@tauri-apps/api/core";

export type TransferRecord = {
  id: string;
  resourceId: string;
  kind: "model" | "library" | "speech" | "mcp" | "skill" | "catalog" | "engine";
  name: string;
  operation: "download" | "install" | "update" | "check";
  status: "running" | "paused" | "completed" | "failed" | "cancelled" | "interrupted";
  startedAt: number;
  completedAt?: number;
  downloadedBytes: number;
  totalBytes: number;
  phase?: string;
  error?: string;
};
const key = "cosmocode.transfer-history.v1";
let records: TransferRecord[] | undefined;
const listeners = new Set<() => void>();
let progressTimer: ReturnType<typeof setTimeout> | undefined;
let releaseBackgroundLock: (()=>void)|undefined;
function keepTransfersAlive() {
  const running=records?.some(record=>record.status==="running")??false;
  if(!running){releaseBackgroundLock?.();releaseBackgroundLock=undefined;return;}
  if(releaseBackgroundLock||typeof navigator==="undefined"||!navigator.locks)return;
  let resolve!:()=>void;
  const pending=new Promise<void>(done=>{resolve=done;});
  releaseBackgroundLock=resolve;
  // WebView2 may suspend a hidden page. A pending Web Lock keeps its async
  // download callbacks alive without polling, audio, or a busy CPU timer.
  void navigator.locks.request("cosmocode-active-transfers",()=>pending).catch(()=>{if(releaseBackgroundLock===resolve)releaseBackgroundLock=undefined;});
}
export function activeTransferCount(){return snapshot().filter(record=>record.status==="running").length;}
function retainHistory(items: TransferRecord[]) {
  let finished = 0;
  return items.filter(record => record.status === "running" || record.status === "paused" || ++finished <= 200);
}
function snapshot(): TransferRecord[] {
  if (!records) {
    const saved = readPreference<TransferRecord[]>(key, []);
    records = retainHistory((Array.isArray(saved) ? saved : []).map((record) =>
      record.status === "running" ? { ...record, status: "interrupted" } : record,
    ));
  }
  return records;
}
function publish(persist: boolean) {
  keepTransfersAlive();
  if (!persist) {
    if (!progressTimer)
      progressTimer = setTimeout(() => {
        progressTimer = undefined;
        listeners.forEach((listener) => listener());
      }, 150);
    return;
  }
  if (progressTimer) {
    clearTimeout(progressTimer);
    progressTimer = undefined;
  }
  listeners.forEach((listener) => listener());
  if (persist && typeof window !== "undefined") {
    try {
      void writePreference(key, snapshot()).catch(() => {
        /* Workspace error banner retains failed writes. */
      });
    } catch {
      /* Non-native fixtures may not have local storage. */
    }
  }
}
export function beginTransfer(
  kind: TransferRecord["kind"],
  resourceId: string,
  name: string,
  operation: TransferRecord["operation"] = "install",
): string {
  const paused = typeof window !== "undefined"
    ? snapshot().find((record) => record.kind === kind && record.resourceId === resourceId && ["paused","failed","interrupted"].includes(record.status))
    : undefined;
  if (paused) {
    records = [
      { ...paused, name: name.slice(0,512), operation, status: "running", phase: "preparing", completedAt: undefined, error: undefined },
      ...snapshot().filter(record => record.id !== paused.id),
    ];
    publish(true);
    return paused.id;
  }
  const id = `${kind}:${crypto.randomUUID()}`;
  if (typeof window === "undefined") return id;
  records = retainHistory([
    {
      id,
      resourceId,
      kind,
      name: name.slice(0, 512),
      operation,
      status: "running" as const,
      startedAt: Date.now(),
      downloadedBytes: 0,
      totalBytes: 0,
    },
    ...snapshot(),
  ]);
  publish(true);
  return id;
}
export function updateTransfer(
  id: string,
  progress: { phase?: string; downloadedBytes: number; totalBytes: number },
) {
  if (typeof window === "undefined") return;
  records = snapshot().map((record) =>
    record.id === id && record.status === "running" ? { ...record, ...progress } : record,
  );
  publish(false);
}
export function finishTransfer(id: string, status: "completed" | "failed" | "cancelled" | "paused", error?: string) {
  if (typeof window === "undefined") return;
  const record = snapshot().find((item) => item.id === id);
  if (!record || (record.status !== "running" && !(record.status === "paused" && ["cancelled","completed","failed"].includes(status)))) return;
  records = retainHistory(snapshot().map((item) =>
    item.id === id ? { ...item, status, completedAt: Date.now(), error: error?.slice(0, 1000) } : item,
  ));
  publish(true);
  if(status==="completed" && record.kind!=="catalog" && record.operation!=="check" && readPreference<boolean>("cosmocode.download-notifications.v1",true)){
    void invoke("show_completion_notification",{title:t("Загрузка завершена"),body:record.name,target:null}).catch(()=>{ /* Transfer history remains the source of truth if Windows blocks toasts. */ });
  }
}
export function useTransferActivity() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot,
    snapshot,
  );
}

export function resumeTransferRecord(id:string) {
  if(!snapshot().some(record=>record.id===id && record.status==="paused"))return;
  records=snapshot().map(record=>record.id===id && record.status==="paused"?{...record,status:"running",phase:"preparing",completedAt:undefined}:record);
  publish(true);
}

export function cancelPausedTransfers(kind: TransferRecord["kind"], resourceId: string) {
  for (const record of snapshot()) {
    if (record.kind === kind && record.resourceId === resourceId && record.status === "paused") {
      finishTransfer(record.id, "cancelled");
    }
  }
}
