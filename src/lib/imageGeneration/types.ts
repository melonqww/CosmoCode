// Pure image-generation types and geometry/validation helpers (zero native IO).

export type ImageApiProtocol = "images" | "generate-content" | "chat-completions" | "local-sd" | "unknown";

export type ImageModelCapabilities = {
  isImageGenerator: boolean;
  isPureImageModel: boolean;
  supportsContext: boolean;
  contextWindow?: number | null;
  supportsReasoning: boolean;
  reasoningMode?: "levels" | "toggle" | "always" | "none";
  reasoningLevels?: string[];
  supportsImageInput: boolean;
  apiProtocol: ImageApiProtocol;
  imageBaseUrl?: string | null;
  aspectRatios: string[];
  resolutions: string[];
  sizes: string[];
  qualities: string[];
  outputFormats: string[];
  maxCount?: number | null;
  supportsStreamingProgress: boolean;
  sources: string[];
};

export const EMPTY_IMAGE_CAPABILITIES: ImageModelCapabilities = {
  isImageGenerator: false,
  isPureImageModel: false,
  supportsContext: true,
  supportsReasoning: false,
  supportsImageInput: false,
  apiProtocol: "unknown",
  aspectRatios: [],
  resolutions: [],
  sizes: [],
  qualities: [],
  outputFormats: [],
  supportsStreamingProgress: false,
  sources: [],
};

export type ImageGenerationSettings = {
  aspectRatio?: string;
  resolution?: string;
  size?: string;
  quality?: string;
  outputFormat?: string;
  count?: number;
};

export type GeneratedImageSubagentSource = {
  id: string;
  chatId: string;
  name: string;
};

export type GeneratedImageRecord = {
  userProvided?: boolean;
  originalPath?: string;
  parentPath?: string;
  editedByUser?: boolean;
  bytes?: number;
  id: string;
  path: string;
  mimeType: string;
  format: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  quality?: string;
  resolution?: string;
  size?: string;
  model: string;
  prompt: string;
  createdAt: number;
  subagent?: GeneratedImageSubagentSource;
};

export type ImageSlotProgress = {
  index: number;
  status: "queued" | "generating" | "completed" | "failed";
  percent?: number | null;
  previewDataUrl?: string | null;
  image?: GeneratedImageRecord | null;
  error?: string | null;
};

export type ImageGenerationState = {
  active: boolean;
  model: string;
  prompt: string;
  aspectRatio?: string;
  size?: string;
  count: number;
  startedAt: number;
  settings?: ImageGenerationSettings;
  slots: ImageSlotProgress[];
  subagent?: GeneratedImageSubagentSource;
};

export type ImageGenerationResult = {
  images: GeneratedImageRecord[];
  text: string;
  promptTokens?: number;
  outputTokens?: number;
};

export type AspectGeometry = {
  ratio: number;
  cssRatio: string;
  orientation: "landscape" | "portrait" | "square";
};

export function parseAspectGeometry(aspectRatio?: string, size?: string): AspectGeometry {
  if (aspectRatio) {
    const match = aspectRatio.trim().match(/^(\d+(?:\.\d+)?)\s*[:/xX]\s*(\d+(?:\.\d+)?)$/);
    if (match) {
      const w = Number(match[1]);
      const h = Number(match[2]);
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
        const ratio = w / h;
        return {
          ratio,
          cssRatio: `${w} / ${h}`,
          orientation: ratio > 1.08 ? "landscape" : ratio < 0.92 ? "portrait" : "square",
        };
      }
    }
  }
  if (size) {
    const match = size.trim().match(/^(\d+)\s*[xX×]\s*(\d+)$/);
    if (match) {
      const w = Number(match[1]);
      const h = Number(match[2]);
      if (w > 0 && h > 0) {
        const ratio = w / h;
        return {
          ratio,
          cssRatio: `${w} / ${h}`,
          orientation: ratio > 1.08 ? "landscape" : ratio < 0.92 ? "portrait" : "square",
        };
      }
    }
  }
  return { ratio: 1, cssRatio: "1 / 1", orientation: "square" };
}

/**
 * Keep ONLY settings verified by the model's real capabilities.
 * Unsupported or unverified options are stripped rather than fabricated.
 */
export function normalizeImageSettings(
  raw: ImageGenerationSettings | undefined,
  caps: ImageModelCapabilities,
): ImageGenerationSettings {
  const next: ImageGenerationSettings = {};
  if (!raw || !caps.isImageGenerator) return next;

  if (raw.aspectRatio && caps.aspectRatios.includes(raw.aspectRatio)) {
    next.aspectRatio = raw.aspectRatio;
  }
  if (raw.resolution && caps.resolutions.includes(raw.resolution)) {
    next.resolution = raw.resolution;
  }
  if (raw.size && caps.sizes.includes(raw.size)) {
    next.size = raw.size;
  }
  if (raw.quality && caps.qualities.includes(raw.quality)) {
    next.quality = raw.quality;
  }
  if (raw.outputFormat && caps.outputFormats.includes(raw.outputFormat)) {
    next.outputFormat = raw.outputFormat;
  }
  const max = caps.maxCount && caps.maxCount > 1 ? caps.maxCount : 1;
  if (typeof raw.count === "number" && Number.isFinite(raw.count)) {
    const clamped = Math.max(1, Math.min(max, Math.round(raw.count)));
    if (clamped > 1) next.count = clamped;
  }
  return next;
}

export function formatImageSettingsBadge(
  settings: ImageGenerationSettings,
  caps: ImageModelCapabilities,
): string | null {
  if (!caps.isImageGenerator) return null;
  const parts: string[] = [];
  if (settings.aspectRatio) parts.push(settings.aspectRatio);
  else if (settings.size) parts.push(settings.size);
  if (settings.resolution) parts.push(settings.resolution);
  if (settings.quality) parts.push(settings.quality);
  if (settings.count && settings.count > 1) parts.push(`×${settings.count}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}
