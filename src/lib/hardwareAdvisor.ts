import { t } from "../i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
export type Hardware = {
  cpuName: string;
  cores: number;
  ramGB: number;
  availableRAMGB: number;
  capturedAt: number;
  gpus: { name: string; totalGB: number | null; freeGB: number | null; dedicated: boolean; source: string }[];
};
export type ModelHardware = {
  name: string;
  info: Record<string, unknown> | null;
  details: { quantization_level?: string; parameter_size?: string } | null;
  sizeBytes: number | null;
  residentVRAMBytes: number | null;
  residentSizeBytes: number | null;
};
export type MemoryEstimate = {
  weightsGB: number;
  contextGB: number;
  overheadGB: number;
  gpuTotalGB?: number;
  gpuFreeGB?: number;
  gpuBudgetGB?: number;
  plannedVRAMGB: number;
  plannedRAMGB: number;
  ramFreeGB: number;
  ramBudgetGB: number;
  ramShortfallGB: number;
  gpuReserveShortfallGB: number;
  gpuFreeUnknown: boolean;
};
export type Assessment = {
  status: "optimal" | "caution" | "unknown";
  label: string;
  reason: string;
  recommendedContext: number;
  estimatedGB?: number;
  budgetGB?: number;
  device: string;
  warn: boolean;
  modelContextLimit?: number;
  unsupportedContext?: boolean;
  memory?: MemoryEstimate;
};
const marks = [8192, 16384, 32000, 64000, 96000, 128000, 192000, 256000];
const GiB = 1024 ** 3;
export function hardwareKey(hardware: Hardware | null) {
  return hardware
    ? JSON.stringify([
        hardware.cpuName,
        Math.round(hardware.ramGB),
        hardware.gpus.map((gpu) => [gpu.name, gpu.totalGB]),
      ])
    : "unknown";
}
function numeric(info: Record<string, unknown>, suffix: string) {
  const architecture = String(info["general.architecture"] ?? "");
  const exact = info[architecture + suffix];
  if (typeof exact === "number" && Number.isFinite(exact)) return exact;
  const found = Object.entries(info).find(
    ([key, value]) =>
      key.endsWith(suffix) &&
      !key.includes(".vision.") &&
      !key.includes(".audio.") &&
      typeof value === "number" &&
      Number.isFinite(value),
  );
  return found ? Number(found[1]) : undefined;
}
export function assessHardware(
  hardware: Hardware | null,
  model: ModelHardware | null,
  context: number,
): Assessment {
  const trained = model?.info ? numeric(model.info, ".context_length") : undefined;
  const unsupported = trained !== undefined && context > trained;
  const unsupportedReason = unsupported
    ? t(
        "Установленная модель поддерживает до {{limit}}K. Для {{requested}}K нужны веса с поддержкой большего контекста; текущая модель может обрезать текст или не запуститься.",
        { limit: Math.round(trained! / 1000), requested: Math.round(context / 1000) },
      )
    : "";
  const unknown = (reason: string): Assessment => ({
    status: "unknown",
    label: t("Оценка недоступна"),
    reason: unsupportedReason || reason,
    recommendedContext: 32000,
    device: t("Не определено"),
    warn: context > 32000,
    modelContextLimit: trained,
    unsupportedContext: unsupported,
  });
  if (!hardware) return unknown(t("Пока не удалось определить характеристики компьютера."));
  if (!model?.info || !model.sizeBytes)
    return unknown(t("Пока не удалось оценить расход памяти этой модели."));
  const info = model.info;
  const architecture = String(info["general.architecture"] ?? "");
  const headCounts = info[architecture + ".attention.head_count_kv"];
  const perLayerKV =
    Array.isArray(headCounts) &&
    headCounts.every((count) => typeof count === "number" && Number.isFinite(count) && count >= 0)
      ? (headCounts as number[])
      : null;
  const layers = numeric(info, ".block_count");
  const heads = numeric(info, ".attention.head_count");
  const kvHeads = perLayerKV ? Math.max(...perLayerKV) : numeric(info, ".attention.head_count_kv");
  const embedding = numeric(info, ".embedding_length");
  const key = numeric(info, ".attention.key_length") ?? (embedding && heads ? embedding / heads : undefined);
  const value = numeric(info, ".attention.value_length") ?? key;
  if (
    !layers ||
    !kvHeads ||
    !key ||
    !value ||
    layers < 0 ||
    kvHeads < 0 ||
    key < 0 ||
    value < 0 ||
    (perLayerKV && perLayerKV.length !== layers)
  )
    return unknown(t("Для этой модели пока нет оценки памяти. Начните с небольшого контекста."));

  const hybrid = /qwen35|qwen3_5|qwen3next/.test(architecture);
  const interval = numeric(info, ".full_attention_interval") ?? (hybrid ? 4 : 1);
  const fullLayers = hybrid ? Math.ceil(layers / interval) : layers;
  // Conservative FP16 KV estimate; runtime can use a different cache layout/type.
  const kvSum = perLayerKV ? perLayerKV.reduce((sum, count) => sum + count, 0) : fullLayers * kvHeads;
  const perToken = (kvSum * (key + value) * 2) / GiB;
  const weights = (model.sizeBytes / GiB) * 1.15;
  const overhead = hybrid ? 2 : 1.5;

  if (hardware.gpus.filter((card) => card.dedicated).length > 1)
    return unknown(t("Найдено несколько видеокарт. Пока не можем оценить общий расход памяти."));
  const gpu = [...hardware.gpus]
    .filter((card) => card.dedicated && card.totalGB && card.totalGB > 0)
    .sort((a, b) => (b.totalGB ?? 0) - (a.totalGB ?? 0))[0];
  const unknownGPU = hardware.gpus.some((card) => card.dedicated && !card.totalGB);
  if (!gpu && unknownGPU)
    return unknown(t("Не удалось определить объём видеопамяти. Попробуйте начать с 32K контекста."));
  const gpuResident = (model.residentVRAMBytes ?? 0) / GiB;
  const cpuResident = Math.max(0, (model.residentSizeBytes ?? 0) - (model.residentVRAMBytes ?? 0)) / GiB;
  const total = gpu?.totalGB ?? hardware.ramGB;
  const free = gpu ? (gpu.freeGB ?? gpu.totalGB ?? 0) : hardware.availableRAMGB;
  const budget = Math.max(0, Math.min(total * 0.8, free + (gpu ? gpuResident : cpuResident)));
  const estimate = (limit: number) => weights + overhead + perToken * limit;
  const fits = marks.filter((limit) => limit <= (trained ?? 32000) && estimate(limit) <= budget);
  // Until measured, recommend at most 64K on GPU and 32K on CPU for responsiveness.
  const cap = gpu ? 64000 : 32000;
  const recommended = Math.max(0, ...fits.filter((limit) => limit <= cap));
  const memoryRisk = estimate(context) > budget;
  const longContext = context > recommended;

  const status = memoryRisk || longContext || unsupported || !gpu ? "caution" : "optimal";
  const device = gpu?.name ?? "CPU";
  const required = estimate(context);
  const ramBudget = Math.max(0, Math.min(hardware.ramGB * 0.8, hardware.availableRAMGB + cpuResident));
  const plannedVRAM = gpu ? Math.min(required, budget) : 0;
  const plannedRAM = Math.max(0, required - plannedVRAM);
  const ramShortfall = Math.max(0, plannedRAM - ramBudget);
  const gpuShortfall = gpu ? Math.max(0, required - budget) : 0;
  const memory: MemoryEstimate = {
    weightsGB: weights,
    contextGB: perToken * context,
    overheadGB: overhead,
    gpuTotalGB: gpu?.totalGB ?? undefined,
    gpuFreeGB: gpu?.freeGB ?? undefined,
    gpuBudgetGB: gpu ? budget : undefined,
    plannedVRAMGB: plannedVRAM,
    plannedRAMGB: plannedRAM,
    ramFreeGB: hardware.availableRAMGB,
    ramBudgetGB: ramBudget,
    ramShortfallGB: ramShortfall,
    gpuReserveShortfallGB: gpuShortfall,
    gpuFreeUnknown: !!gpu && gpu.freeGB == null,
  };
  const gb = (value: number) => value.toFixed(1) + t(" ГБ");
  const reason = unsupported
    ? unsupportedReason
    : gpuShortfall > 0
      ? t("С учётом запаса видеопамяти может не хватить примерно ") +
        gb(gpuShortfall) +
        t(". Часть работы может перейти на процессор и занять около ") +
        gb(plannedRAM) +
        t(" оперативной памяти.") +
        (ramShortfall > 0
          ? t(" С учётом запаса оперативной памяти может не хватить ещё ") +
            gb(ramShortfall) +
            t(". Модель может не запуститься.")
          : t(" Ответы могут готовиться заметно дольше."))
      : memoryRisk
        ? t("С учётом запаса оперативной памяти может не хватить примерно ") +
          gb(ramShortfall) +
          t(". Модель может не запуститься или работать медленнее.")
        : longContext
          ? t("Большой контекст требует больше памяти и времени. ") +
            (recommended > 0
              ? t("Начните с ") + recommended / 1000 + "K."
              : t("Выберите модель поменьше или освободите память."))
          : gpu
            ? t("Видеопамяти, вероятно, достаточно. Скорость зависит от компьютера и модели.")
            : t("Оперативной памяти, вероятно, достаточно. Работа на процессоре может быть медленнее.");
  return {
    status,
    label:
      status === "optimal"
        ? gpu
          ? t("Подходит · примерно")
          : t("Для процессора · примерно")
        : t("Повышенная нагрузка"),
    reason,
    recommendedContext: recommended,
    estimatedGB: required,
    budgetGB: budget,
    device,
    warn: status === "caution",
    modelContextLimit: trained,
    unsupportedContext: unsupported,
    memory,
  };
}
let machineRequest: Promise<Hardware> | null = null;
function machineSnapshot() {
  if (!machineRequest)
    machineRequest = invoke<Hardware>("computer_hardware").catch((reason) => {
      machineRequest = null;
      throw reason;
    });
  return machineRequest;
}
export function useHardwareAdvisor(modelName: string, monitor = false) {
  const [hardware, setHardware] = useState<Hardware | null>(null),
    [model, setModel] = useState<ModelHardware | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const cache = useRef(new Map<string, Promise<ModelHardware>>()),
    alive = useRef(false),
    sequence = useRef(0),
    resourceRequest = useRef<Promise<void> | null>(null);
  const hardwareSnapshot = useRef(hardware);
  hardwareSnapshot.current = hardware;
  const retryHardwareAfter = useRef(Date.now() + 60000);
  const getModel = useCallback((name: string) => {
    let known = cache.current.get(name);
    if (!known) {
      known = invoke<ModelHardware>("model_hardware_info", { model: name }).catch((reason) => {
        cache.current.delete(name);
        throw reason;
      });
      cache.current.set(name, known);
    }
    return known;
  }, []);
  const resources = useCallback(() => {
    if (resourceRequest.current) return resourceRequest.current;
    const request = invoke<{ availableRAMGB: number; ramGB: number; capturedAt: number }>(
      "computer_resources",
    )
      .then((value) => {
        if (alive.current)
          setHardware((current) =>
            current
              ? { ...current, ...value, gpus: current.gpus.map((gpu) => ({ ...gpu, freeGB: null })) }
              : current,
          );
      })
      .catch(() => {
        /* Keep the last known resource snapshot on a transient error. */
      })
      .finally(() => {
        resourceRequest.current = null;
      });
    resourceRequest.current = request;
    return request;
  }, []);
  const refresh = useCallback(async () => {
    const seq = ++sequence.current;
    setError("");
    await Promise.allSettled([
      machineSnapshot().then(
        (value) => {
          if (alive.current) {
            setHardware((current) => current ?? value);
            void resources();
          }
        },
        (reason) => {
          if (alive.current) setError(String(reason));
        },
      ),
      getModel(modelName).then(
        (value) => {
          if (alive.current && seq === sequence.current) setModel(value);
        },
        () => {
          if (alive.current && seq === sequence.current) setModel(null);
        },
      ),
    ]);
    if (alive.current && seq === sequence.current) setLoading(false);
  }, [modelName, getModel, resources]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      sequence.current++;
    };
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (!monitor) return;
    let timer = 0,
      stopped = false,
      epoch = 0;
    const poll = async () => {
      const run = ++epoch;
      window.clearTimeout(timer);
      if (!document.hidden) {
        await resources();
        if (!hardwareSnapshot.current && Date.now() >= retryHardwareAfter.current) {
          retryHardwareAfter.current = Date.now() + 60000;
          void refresh();
        }
      }
      if (!stopped && run === epoch) timer = window.setTimeout(poll, document.hidden ? 30000 : 5000);
    };
    const visible = () => {
      if (!document.hidden) void poll();
    };
    void poll();
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", visible);
    return () => {
      stopped = true;
      epoch++;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", visible);
    };
  }, [monitor, resources, refresh]);
  const evaluate = useCallback(
    async (name: string, context: number) => {
      let chosen: ModelHardware | null = null;
      try {
        chosen = await getModel(name);
      } catch {
        /* Unknown model metadata does not invent a memory estimate. */
      }
      return assessHardware(hardware, chosen, context);
    },
    [hardware, getModel],
  );
  return { hardware, model: model?.name === modelName ? model : null, loading, error, refresh, evaluate };
}
