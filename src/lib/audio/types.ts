export type AudioRecord = {
  id: string;
  path: string;
  mimeType: string;
  format: string;
  bytes: number;
  duration?: number;
  model: string;
  prompt: string;
  createdAt: number;
  attribution?: string;
};
export type AudioSettings = { outputFormat?: string; voice?: string; speed?: number; duration?: number; language?: string; lyrics?: string };
export type AudioCapabilities = {
  generator: boolean;
  kind: "music" | "sound" | "none";
  formats: string[];
  duration: boolean;
  maxDuration?: number;
  defaultDuration?: number;
  lyrics?: boolean;
  attribution?: string;
  runtimeReady?: boolean;
  source: string;
};
