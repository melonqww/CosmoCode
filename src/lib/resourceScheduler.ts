import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
export type ResourceTask = {
  requestId: string;
  model: string;
  status: "waiting" | "running";
  reason: string;
  freeRamGb: number;
  reserveRamGb: number;
  extraRamGb: number;
  context: number;
};
export function useResourceScheduler(reserveRAMGB: number) {
  const [tasks, setTasks] = useState<ResourceTask[]>([]),
    [error, setError] = useState(""),
    [ready, setReady] = useState(false);
  const sequence = useRef(0);
  useEffect(() => {
    let eventRevision = 0;
    let active = true,
      stop: (() => void) | undefined;
    // Install the listener first so an admission update cannot be lost between snapshot and subscription.
    void listen<ResourceTask[]>("resource-schedule", (event) => {
      eventRevision++;
      if (active) setTasks(event.payload);
    })
      .then(async (unlisten) => {
        if (!active) {
          unlisten();
          return;
        }
        stop = unlisten;
        const baseline = eventRevision;
        const snapshot = await invoke<ResourceTask[]>("resource_schedule");
        if (active && baseline === eventRevision) setTasks(snapshot);
      })
      .catch((reason) => {
        if (active) setError(String(reason));
      });
    return () => {
      active = false;
      stop?.();
    };
  }, []);
  useEffect(() => {
    let active = true;
    const current = ++sequence.current;
    void invoke("configure_resource_policy", { policy: { reserveRamGb: reserveRAMGB } })
      .then(() => {
        if (active && sequence.current === current) {
          setReady(true);
          setError("");
        }
      })
      .catch((reason) => {
        if (active && sequence.current === current) {
          setReady(false);
          setError(String(reason));
        }
      });
    return () => {
      active = false;
    };
  }, [reserveRAMGB]);
  return { tasks, error, ready };
}

/** UI estimate follows the native scheduler's window steps and reserve. */
export function automaticContextWindow(
  input: number,
  output: number,
  maximum: number,
  modelMaximum?: number,
) {
  const cap = Math.max(1, Math.min(maximum, modelMaximum ?? maximum));
  const required = Math.max(0, input) + output + 2048 + Math.floor(Math.max(0, input) / 10);
  return (
    [8192, 16384, 32000, 64000, 96000, 128000, 192000, 256000].find(
      (value) => value <= cap && value >= required,
    ) ?? cap
  );
}
