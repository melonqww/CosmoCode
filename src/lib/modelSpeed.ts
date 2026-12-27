import type { LocalModel } from "./localInference";
export type SpeedSettings = {
  threads: number | null;
  gpu: number | null;
  batch: number | null;
  speechThreads: number;
  context: number;
  thinking: boolean | string | null;
  ubatch?:number|null; slots?:number|null; moeCache?:number|null; moeCpuShare?:number|null; mtp?:number|null; mtpDepth?:number|null; kvPrecision?:number|null;
};
export type SpeedSample = {
  model: string;
  digest: string;
  device: string;
  engineVersion: string;
  sizeBytes: number;
  details?: { family?: string; parameter_size?: string };
  settings: SpeedSettings;
  tokens: number;
  generationMs: number;
  updatedAt: number;
  /** Mean occupied KV context during decoding, from actual prompt/output counts. */
  contextTokens?: number;
  allocatedContext?: number;
  effectiveRuntime?: Record<string,unknown>;
};
export type ImageSpeedSample = {model:string;digest:string;width:number;height:number;steps:number;generationMs:number;count:number;updatedAt:number;mode?:"cli"|"resident-series"};
export type AudioSpeedSample={model:string;identity:string;durationMs:number;batchCount:number;format:string;generationMs:number;samples:number;updatedAt:number};
export type SpeedData = {
  device: string;
  deviceInfo?: { ramGB?: number; gpus?: { totalGB?: number }[] };
  engineVersion?: string | null;
  samples: SpeedSample[];
  imageSamples?: ImageSpeedSample[];
  audioSamples?: AudioSpeedSample[];
  profiles?: Record<string, Record<string, number>>;
  speech?: { threads?: number };
  thinking?: Record<string, { enabled: boolean; level?: string }>;
};
export function speedSettings(
  profile: Record<string, number> | null = {},
  speech: { threads?: number } | null = {},
  thinking?: { enabled: boolean; level?: string } | null,
  context = 32000,
): SpeedSettings {
  return {
    threads: profile?.num_thread ?? null,
    gpu: profile?.num_gpu ?? null,
    batch: profile?.num_batch ?? null,
    speechThreads: speech?.threads ?? 2,
    context,
    thinking: thinking ? (thinking.enabled ? (thinking.level ?? true) : false) : null,
    ubatch:profile?.num_ubatch??null,slots:profile?.num_slots??null,moeCache:profile?.moe_cache??null,moeCpuShare:profile?.moe_cpu_share??null,mtp:profile?.speculative_mtp??null,mtpDepth:profile?.speculative_depth??null,kvPrecision:profile?.kv_precision??null,
  };
}
function same(a: SpeedSettings, b: SpeedSettings) {
  return (["threads", "gpu", "batch", "speechThreads", "context", "thinking","ubatch","slots","moeCache","moeCpuShare","mtp","mtpDepth","kvPrecision"] as const).every(
    (key) => (a[key]??null) === (b[key]??null),
  );
}
function sparse(name: string, family = "") {
  return /(?:moe|\d+b[-_ ]?a\d|mixtral|deepseek2|deepseek3|qwen3next|gpt[-_]?oss|dory|recurrent)/i.test(
    name + " " + family,
  );
}
function rate(sample: SpeedSample) {
  return (sample.tokens * 1000) / sample.generationMs;
}
function valid(sample: SpeedSample) {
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
export type ModelSpeed = {
  kind: "measured" | "estimated";
  value: number;
  source: string;
  sources: string[];
  updatedAt: number;
  settingsDiffer: boolean;
  contextStatus?: "unknown" | "measured" | "interpolated" | "extrapolated";
  contextTokens?: number;
  contextRange?: [number, number];
};
const runtimeKeys = ["threads", "gpu", "batch", "speechThreads", "thinking","ubatch","slots","moeCache","moeCpuShare","mtp","mtpDepth","kvPrecision"] as const;
const runtimeDistance = (a: SpeedSettings, b: SpeedSettings) =>
  runtimeKeys.reduce((sum, key) => sum + ((a[key]??null) === (b[key]??null) ? 0 : 1), 0);

/** Fit decoding latency, not TPS. Pool-adjacent-violators removes noisy upward
 * speed bumps without altering stored measurements. No universal slowdown factor. */
function contextProjection(samples: SpeedSample[], target: number) {
  let observed = samples.filter(sample => Number.isFinite(sample.contextTokens) && sample.contextTokens! >= 0 && sample.tokens >= 32);
  // Do not fit one curve across different allocations: they may change GPU
  // offload. Prefer a calibrated, known allocation over legacy mixed profiles.
  const allocations=new Map<string,SpeedSample[]>();
  for(const sample of observed)if(sample.allocatedContext){const key=JSON.stringify([sample.allocatedContext,sample.effectiveRuntime??null]);const group=allocations.get(key)??[];group.push(sample);allocations.set(key,group);}
  const span=(group:SpeedSample[])=>Math.max(...group.map(s=>s.contextTokens!))-Math.min(...group.map(s=>s.contextTokens!));
  const consistent=[...allocations.values()].filter(group=>span(group)>=1024).sort((a,b)=>span(b)-span(a)||Math.max(...b.map(s=>s.updatedAt))-Math.max(...a.map(s=>s.updatedAt)))[0];
  if(consistent)observed=consistent;else if(allocations.size>1) observed=[...allocations.values()].sort((a,b)=>Math.max(...b.map(s=>s.updatedAt))-Math.max(...a.map(s=>s.updatedAt)))[0];
  const blocks: { min: number; max: number; x: number; y: number; weight: number }[] = [];
  for (const sample of [...observed].sort((a,b) => a.contextTokens! - b.contextTokens!)) {
    const weight = Math.min(sample.tokens, 4096);
    blocks.push({min:sample.contextTokens!,max:sample.contextTokens!,x:sample.contextTokens!,y:1/rate(sample),weight});
    while (blocks.length > 1 && (blocks[blocks.length-2].y > blocks[blocks.length-1].y || blocks[blocks.length-2].max === blocks[blocks.length-1].min)) {
      const b=blocks.pop()!,a=blocks.pop()!,w=a.weight+b.weight;
      blocks.push({min:a.min,max:b.max,x:(a.x*a.weight+b.x*b.weight)/w,y:(a.y*a.weight+b.y*b.weight)/w,weight:w});
    }
  }
  if (!observed.length) return null;
  const min=Math.min(...observed.map(s=>s.contextTokens!)),max=Math.max(...observed.map(s=>s.contextTokens!));
  // Tiny changes in a short answer cannot calibrate a large-context slowdown.
  if (max-min < 1024) return null;
  const points=blocks.flatMap(block=>block.min===block.max?[{x:block.min,y:block.y}]:[{x:block.min,y:block.y},{x:block.max,y:block.y}]);
  let latency=points[0].y;
  if (target > points[points.length-1].x) {
    const end=points[points.length-1],first=points[0];
    // Use the whole observed span, not a noisy last pair. A genuinely flat
    // profile remains flat; a recurrent model gets no invented slowdown.
    const slope=(end.y-first.y)/(end.x-first.x);
    latency=end.y+slope*(target-end.x);
  } else if (target >= points[0].x) {
    for (let i=1;i<points.length;i++) if(target<=points[i].x) {
      const a=points[i-1],b=points[i];latency=a.y+(b.y-a.y)*(target-a.x)/(b.x-a.x);break;
    }
  }
  return {value:1/latency,range:[min,max] as [number,number],status:(target<min||target>max?"extrapolated":"interpolated") as "interpolated"|"extrapolated"};
}
export function modelSpeed(
  model: LocalModel,
  data: SpeedData | null,
  settings: SpeedSettings,
): ModelSpeed | null {
  if (!data || /embed|\bbge\b|\bgte\b/i.test(model.name)) return null;
  const usable = data.samples
    .filter(
      (sample) =>
        valid(sample) &&
        sample.device === data.device &&
        (!data.engineVersion || sample.engineVersion === data.engineVersion),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const precisionMatches = (sample: SpeedSample) => {
    const requested = settings.kvPrecision;
    if (!requested) return true;
    const actual = sample.effectiveRuntime;
    return requested === 1 ? actual?.kvKey === "f16" && actual?.kvValue === "f16"
      : requested === 2 ? actual?.kvKey === "q8_0" && actual?.kvValue === "q8_0"
      : requested === 3 && actual?.kvKey === "q8_0" && actual?.kvValue === "q4_0";
  };
  const own=usable.filter(sample=>precisionMatches(sample)&&sample.model===model.name&&!!model.digest&&sample.digest===model.digest&&runtimeDistance(sample.settings,settings)===0);
  // Sparse/recurrent models can use their own measurements, never size-only
  // extrapolation from unrelated dense architectures.
  if ((!model.size || sparse(model.name, model.details?.family))&&!own.length) return null;
  const gpuGB = data.deviceInfo?.gpus?.reduce((sum, gpu) => sum + (gpu.totalGB ?? 0), 0) ?? 0;
  const targetGpu = settings.gpu !== 0;
  const candidates = usable.filter(
    (sample) =>
      (own.includes(sample)||!sparse(sample.model, sample.details?.family)) &&
      !/(?:embed|bge|gte)/i.test(sample.model) &&
      (sample.settings.gpu !== 0) === targetGpu &&
      !(!targetGpu && sample.settings.threads !== settings.threads),
  );
  const byModel = new Map<string, SpeedSample>();
  // Anchor selection/weights must not change as the context slider moves.
  // Previously nearest-context selection caused the U-shaped prediction.
  const distance = (sample: SpeedSample) => runtimeDistance(sample.settings,settings);
  for (const sample of candidates) {
    // Crossing from a model that fits VRAM to CPU offload is not a usable size-only extrapolation.
    if (
      targetGpu &&
      gpuGB > 0 &&
      ((model.size??sample.sizeBytes) > gpuGB * 1024 ** 3 * 0.85) !==
      (sample.sizeBytes > gpuGB * 1024 ** 3 * 0.85)
    )
      continue;
    const previous = byModel.get(sample.model);
    if (!previous || distance(sample) < distance(previous) || distance(sample)===distance(previous)&&sample.settings.context<previous.settings.context) byModel.set(sample.model, sample);
  }
  if(own.length){byModel.clear();byModel.set(model.name,own[0]);}
  const estimates = [...byModel.values()]
    .map((sample) => {
      const group=candidates.filter(item=>(!own.length||precisionMatches(item))&&item.model===sample.model&&item.digest===sample.digest&&runtimeDistance(item.settings,sample.settings)===0);
      const projection=contextProjection(group,settings.context);
      const scale=sample.model===model.name&&sample.digest===model.digest?1:sample.sizeBytes/model.size!;
      return { sample, projection, value:(projection?.value??rate(sample))*scale,base:rate(sample)*scale };
    })
    .filter((result) => Number.isFinite(result.value) && result.value > 0)
    .sort((a, b) => a.value - b.value);
  if (!estimates.length) return null;
  // Keep blending weights and outlier caps independent of requested context.
  const bases=estimates.map(item=>item.base).sort((a,b)=>a-b),center=bases[Math.floor(bases.length/2)];
  let total = 0, weightSum = 0;
  for (const estimate of estimates) {
    const proximity = Math.abs(Math.log2(estimate.sample.sizeBytes / (model.size??estimate.sample.sizeBytes)));
    // Balance models, cap short-run confidence and reduce the influence of outliers.
    const weight = Math.min(1, estimate.sample.tokens / 128) / (1 + proximity + distance(estimate.sample));
    total += estimate.value * (Math.max(center / 3, Math.min(center * 3, estimate.base))/estimate.base) * weight;
    weightSum += weight;
  }
  const sources = estimates.map(item => item.sample.model).sort();
  const known=estimates.every(item=>item.projection!==null);
  const reference=estimates.length===1&&own.length>0;
  return {
    kind: reference&&!known ? "measured" : "estimated",
    value: total / weightSum,
    source: sources.join(", "),
    sources,
    updatedAt: Math.max(...estimates.map(item => item.sample.updatedAt)),
    settingsDiffer: estimates.some(item => !same(item.sample.settings, settings)),
    contextStatus: !known?"unknown":estimates.some(item=>item.projection!.status==="extrapolated")?"extrapolated":"interpolated",
    contextTokens: settings.context,
    contextRange: known?[Math.min(...estimates.map(item=>item.projection!.range[0])),Math.max(...estimates.map(item=>item.projection!.range[1]))]:undefined,
  };
}

/** Historical observations only; never mix model digest, device/runtime or image settings. */
export function measuredImageSpeed(model:LocalModel|undefined,data:SpeedData|null):ImageSpeedSample|null{
 if(!model?.digest)return null;
 const mode=data?.profiles?.[model.name]?.image_reuse===1?"resident-series":"cli";
 return (data?.imageSamples??[]).filter(s=>(s.mode??"cli")===mode&&s.model===model.name&&s.digest===model.digest&&Number.isFinite(s.generationMs)&&s.generationMs>0&&s.count>0&&s.width>0&&s.height>0&&s.steps>0).sort((a,b)=>b.updatedAt-a.updatedAt)[0]??null;
}

export function measuredAudioSpeed(model:string,caps:import("./audio/types").AudioCapabilities,settings:import("./audio/types").AudioSettings,data:SpeedData|null):AudioSpeedSample|null{
 if(!caps.generator||!caps.timingIdentity)return null;const durationMs=caps.duration?Math.round((settings.duration??caps.defaultDuration??0)*1000):0;
 return (data?.audioSamples??[]).find(s=>s.model===model&&s.identity===caps.timingIdentity&&s.durationMs===durationMs&&s.batchCount===(settings.count??1)&&s.format===(settings.outputFormat??caps.formats[0])&&Number.isFinite(s.generationMs)&&s.generationMs>0&&s.samples>0)??null;
}
