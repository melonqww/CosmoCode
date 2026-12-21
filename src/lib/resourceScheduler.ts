import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { t } from "../i18n";

export type ResourcePriority = "urgent" | "normal" | "background";

export type ResourceTask = {
  requestId: string;
  model: string;
  status: "waiting" | "running";
  reason: string;
  freeRamGb: number;
  reserveRamGb: number;
  extraRamGb: number;
  freeVramGb?: number | null;
  extraVramGb?: number;
  context: number;
  blockingModels?: string[];
  blockingTasks?: number;
  queuePosition?: number;
  priority?: ResourcePriority | string;
  paused?: boolean;
  source?: string;
  queuedAt?: number;
  sameModelReuse?: boolean;
  hasImages?: boolean;
};

export function useResourceScheduleTasks() {
  const [tasks, setTasks] = useState<ResourceTask[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let eventRevision = 0;
    let active = true;
    let stop: (() => void) | undefined;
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
  return { tasks, error };
}

export function useResourceScheduler(reserveRAMGB: number) {
  const { tasks, error: listenError } = useResourceScheduleTasks();
  const [policyError, setPolicyError] = useState("");
  const [ready, setReady] = useState(false);
  const sequence = useRef(0);
  useEffect(() => {
    let active = true;
    const current = ++sequence.current;
    void invoke("configure_resource_policy", { policy: { reserveRamGb: reserveRAMGB } })
      .then(() => {
        if (active && sequence.current === current) {
          setReady(true);
          setPolicyError("");
        }
      })
      .catch((reason) => {
        if (active && sequence.current === current) {
          setReady(false);
          setPolicyError(String(reason));
        }
      });
    return () => {
      active = false;
    };
  }, [reserveRAMGB]);
  return { tasks, error: policyError || listenError, ready };
}

export function pauseResourceTask(requestId: string, paused: boolean): Promise<boolean> {
  return invoke<boolean>("resource_queue_pause", { requestId, paused });
}

export function promoteResourceTask(requestId: string): Promise<boolean> {
  return invoke<boolean>("resource_queue_promote", { requestId });
}

export function cancelResourceTask(requestId: string): Promise<void> {
  return invoke<void>("resource_queue_cancel", { requestId });
}

export function describeResourceWait(
  task: ResourceTask,
  formatModel: (id: string) => string = (id) => id,
): { headline: string; detail?: string } {
  const blocking = (task.blockingModels ?? []).filter(Boolean);
  const otherModels = blocking.filter((m) => m !== task.model);
  const sameModelBlocking = blocking.filter((m) => m === task.model);
  const formattedOther = otherModels.map(formatModel).join(", ");
  const formattedSame = sameModelBlocking.map(formatModel).join(", ");

  let headline: string;
  if (task.paused || task.reason === "paused") {
    headline = t("Задача на паузе. Нажмите «Продолжить», чтобы вернуть её в очередь.");
  } else if (task.reason === "context") {
    headline = t("Ждём завершения текущей генерации, чтобы изменить размер контекста.");
  } else if (task.reason === "checking") {
    headline = t("Проверяем доступную память и очередь моделей…");
  } else if (task.reason === "model_busy") {
    if (otherModels.length > 0) {
      headline = t("Не хватает ресурсов, так как работает другая модель ({{models}}).", {
        models: formattedOther,
      });
    } else if (sameModelBlocking.length > 0) {
      headline = t("Очередь к занятой модели ({{models}}). Задача начнётся сразу после завершения текущего запроса.", {
        models: formattedSame,
      });
    } else {
      headline = t("Ожидание очереди моделей. Задача начнётся, как только освободится слот.");
    }
  } else if (task.reason === "vram") {
    headline =
      otherModels.length > 0
        ? t("Не хватает видеопамяти (VRAM), так как работает другая модель ({{models}}).", {
            models: formattedOther,
          })
        : t("Не хватает видеопамяти (VRAM). Задача начнётся, когда освободятся ресурсы GPU.");
  } else if (task.reason === "memory") {
    headline =
      otherModels.length > 0
        ? t("Не хватает ресурсов, так как работает другая модель ({{models}}).", {
            models: formattedOther,
          })
        : t("Задача начнётся, когда освободится память.");
  } else {
    headline = t("Ожидание освобождения ресурсов…");
  }

  let detail: string | undefined;
  if (
    (task.reason === "memory" || task.reason === "vram") &&
    Number.isFinite(task.freeRamGb)
  ) {
    const base = t(
      "Свободно {{free}} ГБ RAM · оставить {{reserve}} ГБ · нужно дополнительно ≈ {{needed}} ГБ",
      {
        free: task.freeRamGb.toFixed(1),
        reserve: task.reserveRamGb.toFixed(1),
        needed: task.extraRamGb.toFixed(1),
      },
    );
    if (typeof task.freeVramGb === "number" && Number.isFinite(task.freeVramGb)) {
      detail = `${base} · ${t("VRAM {{freeVram}} ГБ (нужно ≈ {{neededVram}} ГБ)", {
        freeVram: task.freeVramGb.toFixed(1),
        neededVram: (task.extraVramGb ?? 0).toFixed(1),
      })}`;
    } else {
      detail = base;
    }
  }
  return { headline, detail };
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
