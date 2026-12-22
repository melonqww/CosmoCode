import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { resolveApiTarget } from "./localInference";
import type { ApiProviderConfig } from "../types/workspace";

export type ThinkingControlsInfo = {
  mode: "none" | "unknown" | "observed" | "always" | "configurable" | "toggle" | "levels";
  values: (boolean | string)[];
  default?: boolean | string;
  reason?: string;
};

/**
 * Shared hook that resolves thinking/reasoning capabilities for both local (llama.cpp)
 * and API models, automatically refreshing whenever local or API capability registries update.
 */
export function useThinkingSupport(
  model: string,
  connected: boolean,
  apiConfig?: ApiProviderConfig,
) {
  const isApi = model.startsWith("api:");
  const [metadata, setMetadata] = useState<{ model: string; controls: ThinkingControlsInfo } | null>(null);
  const [probing, setProbing] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let alive = true;
    const stops: (() => void)[] = [];
    const events = isApi
      ? ["cosmocode-thinking-registry-updated"]
      : ["cosmocode-thinking-registry-updated", "cosmocode-local-thinking-updated"];
    for (const eventName of events) {
      void listen(eventName, () => setVersion((v) => v + 1))
        .then((fn) => {
          if (alive) stops.push(fn);
          else fn();
        })
        .catch(() => {});
    }
    return () => {
      alive = false;
      for (const stop of stops) stop();
    };
  }, [isApi]);

  useEffect(() => {
    let alive = true;
    if (!model) {
      setMetadata(null);
      setProbing(false);
      return;
    }
    if (isApi) {
      const target = resolveApiTarget(model);
      if (!target || !target.modelId) {
        setMetadata({ model, controls: { mode: "none", values: [] } });
        setProbing(false);
        return;
      }
      setProbing(true);
      void invoke<ThinkingControlsInfo>("api_model_thinking_support", {
        baseUrl: target.baseUrl,
        providerId: target.providerId,
        model: target.modelId,
      })
        .then((controls) => {
          if (!alive) return;
          setMetadata({ model, controls });
          setProbing(false);
        })
        .catch(() => {
          if (!alive) return;
          setMetadata({ model, controls: { mode: "unknown", values: [] } });
          setProbing(false);
        });
      return () => {
        alive = false;
      };
    }

    setProbing(false);
    if (!connected) return;
    void invoke<ThinkingControlsInfo>("model_thinking_support", { model })
      .then((controls) => {
        if (alive) setMetadata({ model, controls });
      })
      .catch(() => {
        if (alive) setMetadata({ model, controls: { mode: "unknown", values: [] } });
      });
    return () => {
      alive = false;
    };
  }, [model, connected, isApi, apiConfig, version]);

  return {
    metadata: metadata?.model === model ? metadata : null,
    controls: metadata?.model === model ? metadata.controls : null,
    probing,
  };
}
