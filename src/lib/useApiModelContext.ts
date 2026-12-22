import {flushPreferences} from "./workspaceStorage";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ApiProviderConfig, ApiPresetKey } from "../types/workspace";
import { getApiModelContextWindow, parseApiModelRef } from "./apiPresets";

export type ApiContextDiscovery = { ok: boolean; models: string[]; modelContexts?: Record<string, number>; thinkingModels?: string[] };
const requests = new Map<string, Promise<ApiContextDiscovery>>();
function discover(baseUrl: string, providerId: string) {
  const key = JSON.stringify([baseUrl, providerId]);
  let request = requests.get(key);
  if (!request) {
    request = flushPreferences().then(()=>invoke<ApiContextDiscovery>("api_test_connection", {baseUrl, providerId})).finally(()=>requests.delete(key));
    requests.set(key, request);
  }
  return request;
}

/** Provider metadata wins; the same models.dev registry supplies the fallback in both chats. */
export function useApiModelContext(model: string, config?: ApiProviderConfig, onDiscovered?: (preset: ApiPresetKey, metadata: ApiContextDiscovery) => void) {
  const [resolved, setResolved] = useState<{key: string; catalog?: number; provider?: number} | null>(null);
  const [revision, setRevision] = useState(0);
  const callback = useRef(onDiscovered);
  callback.current = onDiscovered;
  const parsed = parseApiModelRef(model);
  const preset = parsed?.preset ?? config?.preset;
  const entry = preset ? config?.providers?.[preset] : undefined;
  const baseUrl = entry?.baseUrl?.trim() || (preset===config?.preset?config?.baseUrl?.trim():"") || "";
  const providerId = preset ?? "";
  const credentialRevision = entry?.credentialRevision ?? config?.credentialRevision ?? "";
  const modelId = parsed?.modelId ?? "";
  const providerApiContext = getApiModelContextWindow(config, model);
  const key = JSON.stringify([model, baseUrl, providerId, credentialRevision]);
  useEffect(()=>{
    let disposed = false; let stop: (()=>void) | undefined;
    void listen("cosmocode-thinking-registry-updated",()=>setRevision(value=>value+1)).then(fn=>{if(disposed)fn();else stop=fn;}).catch(()=>{});
    return ()=>{disposed=true;stop?.();};
  },[]);
  useEffect(()=>{
    if (!modelId || !baseUrl) return;
    let alive = true;
    const catalog = invoke<number|null>("models_dev_context", {baseUrl, model:modelId});
    const provider = providerApiContext === undefined ? discover(baseUrl, providerId) : Promise.resolve(null);
    void catalog.then(value=>{
      if (alive && typeof value === "number" && value > 0) setResolved(current=>({...((current?.key===key?current:null) ?? {key}),catalog:value}));
    }).catch(()=>{});
    void provider.then(metadata=>{
      if (!alive || !metadata) return;
      const supplied = metadata.modelContexts?.[modelId];
      if (typeof supplied === "number" && supplied > 0) setResolved(current=>({...((current?.key===key?current:null) ?? {key}),provider:supplied}));
      if (preset) callback.current?.(preset, metadata);
    }).catch(()=>{});
    return ()=>{alive=false;};
  },[key, modelId, baseUrl, providerId, preset, providerApiContext, revision]);
  return {providerApiContext, dynamicApiContext:providerApiContext ?? (resolved?.key===key ? resolved.provider ?? resolved.catalog : undefined)};
}
