import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { listLocalModels, type LocalModel } from "./localInference";
import { modelDisplayName } from "./modelCatalog";
import { beginTransfer, updateTransfer, finishTransfer } from "./transferActivity";
const launchPendingMessage = "llama-server ещё запускается. Подключение будет проверено автоматически.";
export type ModelDownload = {
  model: string;
  state: "running" | "pausing" | "paused" | "cancelling" | "cancelled" | "completed" | "failed";
  stage: string;
  completed: number;
  total: number;
  error?: string;
};
export type RuntimeState = "ready" | "missing" | "outdated" | "invalid";
export type RuntimeStatusPayload = {
  connected: boolean;
  installed: boolean;
  externalMtp?: boolean;
  externalNextnMtp?: boolean;
  state?: RuntimeState;
  version?: string | null;
  minVersion?: string;
  path?: string | null;
  error?: string | null;
};
export type ModelSetupState = ReturnType<typeof useModelSetup>;
export function useModelSetup() {
  const [models, setModels] = useState<LocalModel[]>([]),
    [connected, setConnected] = useState(false),
    [installed, setInstalled] = useState(false),
    [runtimeState, setRuntimeState] = useState<RuntimeState>("missing"),
    [runtimeVersion, setRuntimeVersion] = useState<string | null>(null),
    [runtimeExternalMtp, setRuntimeExternalMtp] = useState(false),
    [runtimeExternalNextnMtp,setRuntimeExternalNextnMtp]=useState(false),
    [minVersion, setMinVersion] = useState("b4800"),
    [runtimePath, setRuntimePath] = useState<string | null>(null),
    [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [downloads, setDownloads] = useState<ModelDownload[]>([]),
    [busyModels, setBusyModels] = useState<string[]>([]);
  const [deleting, setDeleting] = useState<string | null>(null),
    [starting, setStarting] = useState<string | null>(null);
  const [loading, setLoading] = useState(true),
    [refreshing, setRefreshing] = useState(false),
    [launching, setLaunching] = useState(false),
    [error, setError] = useState("");
  const [requestedModel, setRequestedModel] = useState<string | null>(null);
  const clearRequestedModel = useCallback(() => setRequestedModel(null), []);
  const alive = useRef(false),
    mutation = useRef(false),
    wasConnected = useRef(false),
    lastInventory = useRef(0),
    hasActive = useRef(false);
  const inFlight = useRef<Promise<void> | null>(null),
    transferIds = useRef(new Map<string, string>());
  const fetchOnce = useCallback((forceInventory = false): Promise<void> => {
    if (inFlight.current) return inFlight.current;
    const request = (async () => {
      const result = await Promise.allSettled([
        invoke<RuntimeStatusPayload>("local_runtime_status"),
        invoke<ModelDownload[]>("model_downloads"),
        invoke<string[]>("busy_models"),
      ]);
      if (!alive.current) return;
      const runtime: RuntimeStatusPayload =
        result[0].status === "fulfilled"
          ? result[0].value
          : { connected: false, installed: false, state: "missing" };
      setConnected(runtime.connected);
      setRuntimeExternalMtp(runtime.externalMtp === true);
      setRuntimeExternalNextnMtp(runtime.externalNextnMtp === true);
      if (result[0].status === "fulfilled") {
        setInstalled(runtime.installed);
        setRuntimeState(runtime.state ?? (runtime.connected ? "ready" : "missing"));
        setRuntimeVersion(runtime.version ?? null);
        if (runtime.minVersion) setMinVersion(runtime.minVersion);
        setRuntimePath(runtime.path ?? null);
        setRuntimeError(runtime.error ?? null);
      }
      if (runtime.connected) setError((current) => (current === launchPendingMessage ? "" : current));
      const jobs = result[1].status === "fulfilled" ? result[1].value : [];
      const finished = jobs.some(
        (job) =>
          transferIds.current.has(job.model) && ["completed", "cancelled", "failed", "paused"].includes(job.state),
      );
      hasActive.current = jobs.some((job) => ["running", "pausing", "cancelling"].includes(job.state));
      if (result[1].status === "fulfilled")
        setDownloads((current) => (JSON.stringify(current) === JSON.stringify(jobs) ? current : jobs));
      if (result[2].status === "fulfilled") {
        const busy = result[2].value;
        setBusyModels((current) => (JSON.stringify(current) === JSON.stringify(busy) ? current : busy));
      }
      if (
        forceInventory || runtime.connected !== wasConnected.current || finished || Date.now() - lastInventory.current >= 30000
      ) {
        try {
          const fresh = await listLocalModels();
          if (alive.current) {
            setModels((current) => (JSON.stringify(current) === JSON.stringify(fresh) ? current : fresh));
            lastInventory.current = Date.now();
          }
        } catch {
          /* A transient inventory error does not erase the last installed-model snapshot. */
        }
      }
      wasConnected.current = runtime.connected;
      for (const job of jobs) {
        const id = transferIds.current.get(job.model);
        if (!id) continue;
        updateTransfer(id, { phase: job.stage, downloadedBytes: job.completed, totalBytes: job.total });
        if (job.state === "completed" || job.state === "failed" || job.state === "cancelled" || job.state === "paused") {
          finishTransfer(id, job.state, job.error);
          transferIds.current.delete(job.model);
        }
      }
      if (alive.current) setLoading(false);
    })()
      .catch((reason) => {
        if (alive.current) {
          setLoading(false);
          setError(String(reason));
        }
      })
      .finally(() => {
        inFlight.current = null;
      });
    inFlight.current = request;
    return request;
  }, []);
  const refresh = useCallback(
    async (manual = true) => {
      if (manual && alive.current) {
        setRefreshing(true);
        setError("");
      }
      try {
        if (inFlight.current) await inFlight.current;
        if (alive.current) await fetchOnce(true);
      } finally {
        if (manual && alive.current) setRefreshing(false);
      }
    },
    [fetchOnce],
  );
  useEffect(() => {
    alive.current = true;
    let timer = 0,
      stopped = false,
      epoch = 0;
    const poll = async () => {
      const run = ++epoch;
      window.clearTimeout(timer);
      await fetchOnce();
      if (!stopped && run === epoch)
        timer = window.setTimeout(poll, document.hidden ? 30000 : hasActive.current ? 1000 : 5000);
    };
    const visible = () => {
      if (!document.hidden) {
        window.clearTimeout(timer);
        void poll();
      }
    };
    void poll();
    document.addEventListener("visibilitychange", visible);
    const libraryChanged = () => void refresh(false);
    let unlistenMtp:(()=>void)|undefined;
    void listen("mtp-discovery-changed", libraryChanged).then(stop=>{if(stopped)stop();else unlistenMtp=stop;}).catch(()=>{});
    window.addEventListener("cosmocode-library-changed", libraryChanged);
    window.addEventListener("focus", visible);
    return () => {
      stopped = true;
      unlistenMtp?.();
      epoch++;
      alive.current = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("cosmocode-library-changed", libraryChanged);
      window.removeEventListener("focus", visible);
    };
  }, [fetchOnce, refresh]);
  async function launch() {
    if (launching) return;
    setLaunching(true);
    setError("");
    try {
      await invoke("launch_ollama");
      for (let attempt = 0; attempt < 10 && alive.current; attempt++) {
        await refresh(false);
        if (wasConnected.current) break;
        await new Promise((resolve) => window.setTimeout(resolve, 750));
      }
      if (alive.current && !wasConnected.current) setError(launchPendingMessage);
    } catch (reason) {
      if (alive.current) setError(String(reason));
    } finally {
      if (alive.current) setLaunching(false);
    }
  }
  async function start(model: string): Promise<boolean> {
    if (mutation.current) return false;
    mutation.current = true;
    setStarting(model);
    setError("");
    const id = beginTransfer("model", model, modelDisplayName(model), "download");
    try {
      await invoke("start_model_download", { model });
      transferIds.current.set(model, id);
      setRequestedModel(model);
      await refresh(false);
      return true;
    } catch (reason) {
      finishTransfer(id, "failed", String(reason));
      transferIds.current.delete(model);
      if (alive.current) setError(String(reason));
      return false;
    } finally {
      mutation.current = false;
      if (alive.current) setStarting(null);
    }
  }
  async function pause(model: string) {
    try {
      let id = transferIds.current.get(model);
      const job = downloads.find((item) => item.model === model);
      if (!id && job?.state === "running") {
        id = beginTransfer("model", model, modelDisplayName(model), "download");
        transferIds.current.set(model, id);
      }
      await invoke("cancel_model_download", { model, pause: true });
      if (id && job) updateTransfer(id, { phase: "pausing", downloadedBytes: job.completed, totalBytes: job.total });
      await refresh(false);
    } catch (reason) {
      if (alive.current) setError(String(reason));
    }
  }
  async function cancel(model: string) {
    try {
      await invoke("cancel_model_download", { model });
      await refresh(false);
    } catch (reason) {
      if (alive.current) setError(String(reason));
    }
  }
  async function remove(model: string): Promise<string | null> {
    if (mutation.current) return "download_busy";
    mutation.current = true;
    setDeleting(model);
    try {
      await invoke("delete_local_model", { model });
      setRequestedModel(null);
      await refresh(false);
      return null;
    } catch (reason) {
      return String(reason);
    } finally {
      mutation.current = false;
      if (alive.current) setDeleting(null);
    }
  }
  return {
    models,
    connected,
    installed,
    runtimeState,
    runtimeVersion,
    runtimeExternalMtp,
    runtimeExternalNextnMtp,
    minVersion,
    runtimePath,
    runtimeError,
    downloads,
    busyModels,
    deleting,
    starting,
    loading,
    refreshing,
    launching,
    error,
    requestedModel,
    clearRequestedModel,
    refresh,
    launch,
    start,
    cancel,
    pause,
    remove,
  };
}
