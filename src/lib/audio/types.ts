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
export type AudioSettings = { outputFormat?: string; voice?: string; speed?: number; duration?: number; language?: string; lyrics?: string; count?: number };
export type AudioCapabilities = {
  generator: boolean;
  kind: "music" | "sound" | "none";
  formats: string[];
  duration: boolean;
  minDuration?: number;
  durationStep?: number;
  maxDuration?: number;
  defaultDuration?: number;
  maxCount?: number;
  timingIdentity?: string;
  progressKind?: "stages" | "indeterminate";
  lyrics?: boolean;
  attribution?: string;
  runtimeReady?: boolean;
  source: string;
};

export type AudioProgressEvent={requestId:string;jobToken?:string|null;stage:string;completedStages?:number;totalStages?:number};
export type AudioSlot={index:number;status:"queued"|"generating"|"completed"|"failed";stage?:string;completedStages?:number;totalStages?:number;audio?:AudioRecord;error?:string};
export type AudioGenerationState={active:boolean;model:string;prompt:string;startedAt:number;settings:AudioSettings;slots:AudioSlot[];subagent?:{id:string;name:string;chatId:string}};
