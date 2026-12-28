import type { LocalModel } from "./localInference";
export type CatalogModel = {
  name: string;
  localModel: string;
  family: string;
  parameters: string;
  billions: number;
  estimatedGB?: number;
  description: string;
  downloadable: boolean;
};
// Initial selection matches the existing native download allowlist.
export const modelCatalog: CatalogModel[] = [
  {
    name: "Qwen3.5 4B",
    localModel: "qwen3.5:4b",
    family: "Qwen3.5",
    parameters: "4B",
    billions: 4,
    estimatedGB: 3.3,
    description: "Компактная модель для повседневных задач.",
    downloadable: true,
  },
  {
    name: "Qwen3.5 9B",
    localModel: "qwen3.5:9b",
    family: "Qwen3.5",
    parameters: "9B",
    billions: 9,
    estimatedGB: 6.6,
    description: "Для более подробных ответов и работы с документами.",
    downloadable: true,
  },
  {
    name: "Qwen3 14B",
    localModel: "qwen3:14b",
    family: "Qwen3",
    parameters: "14B",
    billions: 14,
    estimatedGB: 9.3,
    description: "Модель среднего размера для задач с рассуждением.",
    downloadable: true,
  },
  {
    name: "Qwen3.5 27B",
    localModel: "qwen3.5:27b",
    family: "Qwen3.5",
    parameters: "27B",
    billions: 27,
    estimatedGB: 17,
    description: "Для сложных задач на компьютерах с большим запасом памяти.",
    downloadable: true,
  },
];
const UPPERCASE_MODEL_TOKENS = new Set(["gpt", "o1", "o3", "o4", "tts", "stt", "ai", "xl", "hd", "vl", "it", "moe"]);

export function formatApiModelName(rawId: string): string {
  const withoutProvider = rawId.includes("/") ? rawId.slice(rawId.indexOf("/") + 1) : rawId;
  return withoutProvider
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase();
      if (UPPERCASE_MODEL_TOKENS.has(lower)) return lower.toUpperCase();
      if (/^\d/.test(part)) return part;
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ");
}

const KNOWN_MODEL_FAMILIES = /^(?:qwen\d*(?:\.\d+)?|deepseek|llama\d*(?:\.\d+)?|gemma\d*(?:\.\d+)?|mistral|mixtral|phi\d*(?:\.\d+)?|glm\d*(?:\.\d+)?|kimi|nemotron|gpt|codellama|starcoder|yi|solar|command|granite|olmo|smollm|internlm|minimax|devstral|magistral|cogito|exaone|flux\d*|sdxl|sd3(?:\.\d+)?|chroma|lumina|auraflow|z[-_]?image)/i;

const QUANT_OR_FORMAT_TOKEN = /^(?:gguf|safetensors|ckpt|mlx|awq|gptq|exl2|imatrix|qat|ud|fp\d+|bf\d+|f16|f32|i?q\d(?:_[a-z0-9]+)*|[234568]bit|k_[msl]|k_xl|iq\d|latest|step\d+)$/i;

const BRAND_CASING: Record<string, string> = {
  qwen: "Qwen",
  deepseek: "DeepSeek",
  llama: "Llama",
  gemma: "Gemma",
  mistral: "Mistral",
  mixtral: "Mixtral",
  phi: "Phi",
  glm: "GLM",
  kimi: "Kimi",
  nemotron: "Nemotron",
  gpt: "GPT",
  oss: "OSS",
  vl: "VL",
  r1: "R1",
  v2: "V2",
  v3: "V3",
  v4: "V4",
  it: "IT",
  moe: "MoE",
  smollm: "SmolLM",
  codellama: "CodeLlama",
  starcoder: "StarCoder",
  internlm: "InternLM",
  minimax: "MiniMax",
  devstral: "Devstral",
  magistral: "Magistral",
  olmo: "OLMo",
  flux: "FLUX",
  flux1: "FLUX.1",
  flux2: "FLUX.2",
  sdxl: "SDXL",
  sd: "SD",
  xl: "XL",
  sd3: "SD3",
  chroma: "Chroma",
};

function formatModelToken(part: string): string {
  const lower = part.toLowerCase();
  if (BRAND_CASING[lower]) return BRAND_CASING[lower];
  if (/^\d+(?:\.\d+)?b$/i.test(part)) return part.toUpperCase();
  if (/^a\d+(?:\.\d+)?b$/i.test(part)) return part.toUpperCase();
  if (/^e\d+(?:\.\d+)?b$/i.test(part)) return part.toUpperCase();
  if (/^qwen\d/i.test(part)) return "Qwen" + part.slice(4);
  if (/^llama\d/i.test(part)) return "Llama" + part.slice(5);
  if (/^gemma\d/i.test(part)) return "Gemma" + part.slice(5);
  if (/^phi\d/i.test(part)) return "Phi" + part.slice(3);
  if (/^glm\d/i.test(part)) return "GLM" + part.slice(3);
  return part.charAt(0).toUpperCase() + part.slice(1);
}

const audioNames=new Map<string,string>();
export function registerAudioModelNames(models:{name:string;displayName?:string}[]){for(const model of models)if((model.name.startsWith("audio-gen:")||model.name.startsWith("video-gen:"))&&model.displayName)audioNames.set(model.name,model.displayName);}
export function modelDisplayName(tag: string): string {
  if(tag.startsWith("video-gen:"))return audioNames.get(tag)??tag.slice(10);
  if(tag.startsWith("audio-gen:"))return audioNames.get(tag)??"Audio · "+tag.slice(10,18);
  if(tag.startsWith("piper:"))return audioNames.get(tag)??"Audio · "+tag.slice(6,14);
  if (tag.startsWith("local-image:") || tag.startsWith("local:")) {
    const raw = tag.startsWith("local-image:") ? tag.slice("local-image:".length) : tag.slice("local:".length);
    const leaf = raw.includes("/") ? (raw.split("/").filter(Boolean).pop() ?? raw) : raw;
    const cleaned = leaf
      .replace(/\.(?:gguf|safetensors|ckpt)$/i, "")
      .replace(/[-_.]gguf$/i, "")
      .replace(/[-_.](?:ud[-_.])?(?:i?q\d[\w.-]*|(?:bf|fp|f)(?:16|32|8))$/i, "")
      .replace(/[-_.]step\d+$/i, "");
    const tokens = cleaned
      .split(/[-_]+/)
      .filter(Boolean)
      .filter((part) => !QUANT_OR_FORMAT_TOKEN.test(part));
    if (tokens.length > 0) {
      return tokens.map(formatModelToken).join(" ");
    }
    return leaf;
  }
  if (tag.startsWith("gguf:")) return tag.split("/").pop()!.replace(/\.gguf$/i, "");
  if (tag.startsWith("api:")) {
    const rest = tag.slice(4);
    const colonIdx = rest.indexOf(":");
    const modelId = colonIdx > 0 ? rest.slice(colonIdx + 1) : rest;
    return formatApiModelName(modelId);
  }
  const found = modelCatalog.find((model) => model.localModel === tag.toLowerCase());
  if (found) return found.name;

  const hasSlash = tag.includes("/");
  const colonIdx = tag.lastIndexOf(":");
  const baseRaw = colonIdx > 0 && !tag.slice(colonIdx + 1).includes("/") ? tag.slice(0, colonIdx) : tag;
  const tagSuffix = colonIdx > 0 && !tag.slice(colonIdx + 1).includes("/") ? tag.slice(colonIdx + 1) : "";
  const repoSegment = hasSlash ? (baseRaw.split("/").filter(Boolean).pop() ?? "") : baseRaw;
  const looksStructured =
    hasSlash ||
    /gguf|[-_.]i?q\d|[-_.](?:bf|fp|f)(?:16|32)/i.test(tag) ||
    KNOWN_MODEL_FAMILIES.test(repoSegment);

  if (looksStructured && repoSegment) {
    let cleaned = repoSegment
      .replace(/\.gguf$/i, "")
      .replace(/[-_.]gguf$/i, "")
      .replace(/[-_.](?:ud[-_.])?(?:i?q\d[\w.-]*|(?:bf|fp|f)(?:16|32))$/i, "")
      .replace(/[-_.]gguf$/i, "");

    const tokens = cleaned
      .split(/[-_]+/)
      .filter(Boolean)
      .filter((part) => !QUANT_OR_FORMAT_TOKEN.test(part));

    if (tagSuffix) {
      const suffixSize = tagSuffix.match(/^(\d+(?:\.\d+)?b)(?:$|[-_])/i)?.[1];
      const alreadyHasSize = tokens.some((part) => /^\d+(?:\.\d+)?b$/i.test(part));
      if (suffixSize && !alreadyHasSize) {
        tokens.push(suffixSize);
      }
    }

    const formatted = tokens.map(formatModelToken).join(" ");
    if (formatted) return formatted;
  }

  return tag;
}
export function modelBillions(tag: string): number {
  return Number(tag.match(/(?:^|[:/\s_-])(\d+(?:\.\d+)?)\s*b(?:$|[:/\s_-])/i)?.[1] ?? 0);
}
export function installedModel(models: LocalModel[], tag: string): LocalModel | undefined {
  return (
    models.find((model) => model.name.toLowerCase() === tag.toLowerCase()) ??
    models.find((model) => {
      const name = model.name.toLowerCase();
      return name.startsWith(tag.toLowerCase() + "-") && !name.includes("cloud") && !name.includes("mlx");
    })
  );
}

const STANDARD_CONTEXT_MARKS = [16000, 32000, 64000, 96000, 128000, 192000, 256000];

export function contextChoices(
  model: string,
  allowCompact = false,
  modelContextLimit?: number,
): number[] {
  const minMark = allowCompact ? 16000 : 32000;
  if (typeof modelContextLimit === "number" && Number.isFinite(modelContextLimit) && modelContextLimit > 0) {
    const capped = STANDARD_CONTEXT_MARKS.filter((mark) => mark >= minMark && mark <= modelContextLimit);
    if (capped.length > 0) return capped;
    const rounded = Math.floor(modelContextLimit / 1000) * 1000;
    return [Math.max(1024, rounded || modelContextLimit)];
  }
  const billions = modelBillions(model);
  const base = allowCompact ? [16000] : [];
  if (billions > 0 && billions <= 4) return [...base, 32000, 64000, 96000, 128000];
  return [...base, 32000, 64000, 96000, 128000, 192000, 256000];
}

export function catalogWithInstalled(models: LocalModel[]): CatalogModel[] {
  const entries = modelCatalog.map((model) => ({ ...model }));
  for (const model of models) {
    if (entries.some((entry) => entry.localModel.toLowerCase() === model.name.toLowerCase())) continue;
    const base = modelCatalog.find((entry) => installedModel([model], entry.localModel));
    const billions = modelBillions(model.details?.parameter_size ?? "") || modelBillions(model.name);
    entries.push({
      name: modelDisplayName(model.name),
      localModel: model.name,
      family: base?.family ?? model.name.split(":")[0],
      parameters: model.details?.parameter_size ?? (billions ? `${billions}B` : ""),
      billions,
      description: "GGUF · llama.cpp",
      downloadable: false,
    });
  }
  return entries;
}
