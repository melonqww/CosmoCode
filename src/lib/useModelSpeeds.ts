import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { SpeedData } from "./modelSpeed";
export function useModelSpeeds(refreshKey: boolean) {
  const [data, setData] = useState<SpeedData | null>(null),
    [error, setError] = useState("");
  const alive = useRef(true),
    pending = useRef(false),
    refreshAgain = useRef(false);
  const refresh = useCallback(async () => {
    if (pending.current) {
      refreshAgain.current = true;
      return;
    }
    pending.current = true;
    try {
      const next = await invoke<SpeedData>("model_speed_history");
      if (!next || !Array.isArray(next.samples)) throw Error("Invalid speed cache");
      if (alive.current) {
        setData(next);
        setError("");
      }
    } catch (reason) {
      if (alive.current) setError(String(reason));
    } finally {
      pending.current = false;
      if (refreshAgain.current && alive.current) {
        refreshAgain.current = false;
        void refresh();
      }
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen("cosmocode-model-speed-updated", () => void refresh())
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      .catch(() => {});
    void refresh();
    return () => {
      disposed = true;
      alive.current = false;
      stop?.();
    };
  }, [refresh]);
  useEffect(() => {
    if (refreshKey) void refresh();
  }, [refreshKey, refresh]);
  return { data, error };
}
