import type { HfModel, HfVariant } from "./huggingFace";
import type { LocalModel } from "./localInference";
import { modelSpeed, speedSettings, type ModelSpeed, type SpeedData, type SpeedSample } from "./modelSpeed";

export type CatalogSpeedEstimate = ModelSpeed & {
  basis: "measured" | "samples" | "hardware";
};

function bytesPerParam(quant: string): number {
  const upper = quant.toUpperCase();
  if (/I?Q2/.test(upper)) return 0.38;
  if (/I?Q3/.test(upper)) return 0.48;
  if (/I?Q4|MXFP4|FP4/.test(upper)) return 0.6;
  if (/I?Q5/.test(upper)) return 0.72;
  if (/I?Q6/.test(upper)) return 0.84;
  if (/I?Q8|FP8/.test(upper)) return 1.08;
  if (/BF16|F16/.test(upper)) return 2.02;
  if (/F32/.test(upper)) return 4.04;
  return 0.6;
}

export function estimateQuantBytes(model: HfModel, quant: string, knownBytes: number | null): number | null {
  if (knownBytes && knownBytes > 0) return knownBytes;
  if (model.billions > 0) {
    return Math.round(model.billions * 1e9 * bytesPerParam(quant));
  }
  return null;
}

export function variantBillions(model: HfModel, variant?: HfVariant | null): number {
  if (model.task === "text-to-image") return Math.max(0,model.billions);
  if (variant?.files?.length) {
    for (const file of variant.files) {
      const base = file.split("/").pop() ?? file;
      const match = base.match(/(?:^|[-_. ])(\d+(?:\.\d+)?)b(?=[-_. ]|$)/i);
      if (match) {
        const parsed = Number(match[1]);
        if (Number.isFinite(parsed) && parsed > 0 && parsed <= 2000) {
          return parsed;
        }
      }
    }
  }
  if (model.billions > 0) return model.billions;
  if (variant?.bytes && variant.bytes > 0) {
    const estimated = variant.bytes / (bytesPerParam(variant.quant) * 1e9);
    if (Number.isFinite(estimated) && estimated >= 0.1) return estimated;
  }
  return 0;
}

export function quantPrecisionBits(quant: string): number | null {
  const upper = quant.toUpperCase();
  if (/F32/.test(upper)) return 32;
  if (/BF16|F16|FP16/.test(upper)) return 16;
  if (/Q8|FP8/.test(upper)) return 8;
  if (/Q6/.test(upper)) return 6;
  if (/Q5/.test(upper)) return 5;
  if (/I?Q4|MXFP4|FP4/.test(upper)) return 4;
  if (/I?Q3/.test(upper)) return 3;
  if (/I?Q2|TQ2/.test(upper)) return 2;
  if (/I?Q1|TQ1/.test(upper)) return 1;
  return null;
}

export function isModelInstallable(model: HfModel): boolean {
  return model.variants.length > 0 && (["", "text-generation", "image-text-to-text"].includes(model.task) || (model.task === "text-to-image" && (model.imageRecipeVerified === true || !!model.localTag)));
}

export function isModelCompatible(model: HfModel): boolean {
  const installable = isModelInstallable(model);
  const speechCompatible = (model.speechFiles?.length ?? 0) > 0;
  return !model.gated && (installable || speechCompatible || !!model.localTag || !!model.libraryId);
}

export function filterModelVariants(
  model: HfModel,
  quants: string[],
  diskLimit: string,
  compatibleOnly: boolean,
): HfVariant[] {
  if (model.libraryId) return [];
  return model.variants.filter(
    (variant) =>
      (!compatibleOnly || variant.complete) &&
      (!quants.length || quants.includes(variant.quant)) &&
      (diskLimit === "all" || (variant.bytes !== null && variant.bytes + (model.imageCompanionBytes ?? 0) <= Number(diskLimit) * 1024 ** 3)),
  );
}

export function hasCompatibleDownload(
  model: HfModel,
  quants: string[],
  diskLimit: string,
): boolean {
  if (model.gated) return false;
  if (model.localTag || model.libraryId) return true;
  if ((model.speechFiles?.length ?? 0) > 0) return true;
  if (!isModelInstallable(model)) return false;
  return filterModelVariants(model, quants, diskLimit, true).length > 0;
}

function quantPreferenceRank(quant: string): number {
  const upper = quant.toUpperCase();
  if (upper === "Q4_K_M") return 0;
  if (upper === "Q4_K_S") return 1;
  if (upper === "Q4_0" || upper === "Q4_1") return 2;
  if (upper === "IQ4_NL" || upper === "IQ4_XS") return 3;
  if (/^(?:I?Q4|MXFP4|FP4)/.test(upper)) return 4;
  if (upper === "Q5_K_M") return 5;
  if (/^Q5/.test(upper)) return 6;
  if (upper === "Q3_K_M") return 7;
  if (upper === "Q6_K") return 8;
  if (upper === "Q8_0") return 9;
  return 100;
}

export function pickDefaultVariant(variants: HfVariant[]): HfVariant | undefined {
  if (!variants.length) return undefined;
  if (variants.some(v=>v.quant==="CHECKPOINT")) {const half=variants.find(v=>v.quant==="F16"&&v.complete);if(half)return half;}
  const compatible = variants.filter((variant) => variant.complete);
  const pool = compatible.length > 0 ? compatible : variants;
  const ranked = [...pool].sort((a, b) => {
    const rankDiff = quantPreferenceRank(a.quant) - quantPreferenceRank(b.quant);
    if (rankDiff !== 0) return rankDiff;
    return (a.bytes ?? Number.MAX_SAFE_INTEGER) - (b.bytes ?? Number.MAX_SAFE_INTEGER);
  });
  if (quantPreferenceRank(ranked[0].quant) < 100) return ranked[0];
  const bySize = [...pool].sort((a, b) => (a.bytes ?? 0) - (b.bytes ?? 0));
  return bySize[Math.floor(bySize.length / 2)];
}

function isSparseModel(name: string, family = ""): boolean {
  return /(?:moe|\d+b[-_ ]?a\d|mixtral|deepseek2|deepseek3|qwen3next|gpt[-_]?oss|dory|recurrent)/i.test(
    `${name} ${family}`,
  );
}

function activeParameterRatio(model: HfModel): number {
  if (!isSparseModel(`${model.id} ${model.name}`, model.family)) return 1;
  const text = `${model.id} ${model.name}`;
  const match = text.match(/(?:[-_ ]|\b)a(\d+(?:\.\d+)?)b?\b/i);
  if (match && model.billions > 0) {
    const activeB = Number(match[1]);
    if (Number.isFinite(activeB) && activeB > 0 && activeB <= model.billions) {
      return Math.min(1, Math.max(0.08, activeB / model.billions));
    }
  }
  return 0.28;
}

function validSample(sample: SpeedSample): boolean {
  return (
    !!sample.settings &&
    typeof sample.settings === "object" &&
    Number.isFinite(sample.tokens) &&
    sample.tokens > 0 &&
    Number.isFinite(sample.generationMs) &&
    sample.generationMs > 0 &&
    Number.isFinite(sample.sizeBytes) &&
    sample.sizeBytes > 0
  );
}

function measuredBandwidth(samples: SpeedSample[], targetBytes: number): number | null {
  if (!samples.length) return null;
  const values = samples.map(sample => sample.tokens * 1000 / sample.generationMs * sample.sizeBytes);
  const center = [...values].sort((a,b) => a-b)[Math.floor(values.length / 2)];
  let total = 0, weights = 0;
  samples.forEach((sample, index) => {
    const weight = Math.min(1, sample.tokens / 128) / (1 + Math.abs(Math.log2(sample.sizeBytes / targetBytes)));
    total += Math.max(center / 3, Math.min(center * 3, values[index])) * weight;
    weights += weight;
  });
  return total / weights;
}

export function estimateCatalogSpeed(
  model: HfModel,
  quantName: string,
  quantBytes: number | null,
  speedData: SpeedData | null,
  localModels: LocalModel[],
): CatalogSpeedEstimate | null {
  if (["text-to-image","text-to-audio","automatic-speech-recognition"].includes(model.task) || (!isModelInstallable(model) && !model.localTag)) return null;
  if (/embed|\bbge\b|\bgte\b/i.test(`${model.id} ${model.name}`)) return null;

  const candidateTag = model.localTag ?? `hf.co/${model.id}:${quantName}`;
  const localMatch = localModels.find((local) => local.name.toLowerCase() === candidateTag.toLowerCase());
  const effectiveBytes = estimateQuantBytes(model, quantName, localMatch?.size ?? quantBytes);
  if (!effectiveBytes || effectiveBytes <= 0) return null;

  if (speedData) {
    const config = speedSettings(
      speedData.profiles?.[localMatch?.name ?? candidateTag],
      speedData.speech,
      speedData.thinking?.[localMatch?.name ?? candidateTag],
    );
    const direct = modelSpeed(
      {
        name: localMatch?.name ?? candidateTag,
        size: effectiveBytes,
        digest: localMatch?.digest,
        details: { family: model.family, quantization_level: quantName },
      },
      speedData,
      config,
    );
    if (direct) {
      return {
        ...direct,
        basis: direct.kind === "measured" ? "measured" : "samples",
      };
    }
  }

  const ramGB = speedData?.deviceInfo?.ramGB ?? 0;
  const vramGB = speedData?.deviceInfo?.gpus?.reduce((sum, gpu) => sum + (gpu.totalGB ?? 0), 0) ?? 0;
  const vramUsableBytes = vramGB * 1024 ** 3 * 0.85;

  const validSamples = (speedData?.samples ?? []).filter(
    (sample) =>
      validSample(sample) &&
      (!speedData?.device || sample.device === speedData.device) &&
      (!speedData?.engineVersion || sample.engineVersion === speedData.engineVersion) &&
      !isSparseModel(sample.model, sample.details?.family) &&
      !/(?:embed|bge|gte)/i.test(sample.model),
  );
  // Several contexts or settings for one model must not outweigh several other models.
  const byModel = new Map<string, SpeedSample>();
  for (const sample of [...validSamples].sort((a,b) => b.updatedAt-a.updatedAt)) {
    const key = `${sample.model}:${sample.settings.gpu === 0 ? "cpu" : "gpu"}`;
    if (!byModel.has(key)) byModel.set(key, sample);
  }
  const usableSamples = [...byModel.values()];

  const gpuSamples = usableSamples.filter(
    (sample) =>
      sample.settings.gpu !== 0 && (vramUsableBytes <= 0 || sample.sizeBytes <= vramUsableBytes),
  );
  const cpuSamples = usableSamples.filter((sample) => sample.settings.gpu === 0);

  const bwGpuMeasured = measuredBandwidth(gpuSamples, effectiveBytes);
  const bwCpuMeasured = measuredBandwidth(cpuSamples, effectiveBytes);

  const bwGpu =
    bwGpuMeasured ??
    (vramGB >= 20 ? 450e9 : vramGB >= 12 ? 260e9 : vramGB >= 8 ? 190e9 : vramGB > 0 ? 120e9 : 0);
  const bwCpu =
    bwCpuMeasured ?? (bwGpu > 0 ? Math.min(Math.max(bwGpu * 0.14, 16e9), 34e9) : 24e9);

  const activeBytes = effectiveBytes * activeParameterRatio(model);
  let secPerToken: number;
  if (vramUsableBytes > 0 && bwGpu > 0) {
    const gpuFraction =
      effectiveBytes <= vramUsableBytes ? 1 : Math.max(0, Math.min(1, vramUsableBytes / effectiveBytes));
    const cpuFraction = 1 - gpuFraction;
    secPerToken = (activeBytes * gpuFraction) / bwGpu + (activeBytes * cpuFraction) / bwCpu;
  } else {
    secPerToken = activeBytes / bwCpu;
  }

  if (ramGB > 0 && effectiveBytes > ramGB * 1024 ** 3 * 0.92) {
    secPerToken *= 3.5;
  }

  const value = Math.max(0.1, 1 / secPerToken);
  const usedSamples = vramUsableBytes > 0 && bwGpu > 0
    ? [...gpuSamples, ...(effectiveBytes > vramUsableBytes ? cpuSamples : [])]
    : cpuSamples;
  const sources = [...new Set(usedSamples.map(sample => sample.model))].sort();
  return {
    kind: "estimated",
    value,
    source: sources.join(", "),
    sources,
    updatedAt: Math.max(0, ...usedSamples.map(sample => sample.updatedAt)),
    settingsDiffer: false,
    basis: sources.length ? "samples" : "hardware",
  };
}

export function formatSpeedValue(speed: CatalogSpeedEstimate, loc: string): string {
  const digits = speed.kind === "measured" || speed.value < 10 ? 1 : 0;
  return `${speed.kind === "estimated" ? "≈ " : ""}${speed.value.toLocaleString(loc, {
    maximumFractionDigits: digits,
  })}`;
}
