import { useCallback } from "react";
import { readPreference, useWorkspaceValue, writePreference } from "../workspaceStorage";
import {
  normalizeImageSettings,
  type ImageGenerationSettings,
  type ImageModelCapabilities,
} from "./types";

const IMAGE_SETTINGS_KEY = "cosmocode.image-settings.v1";

type ImageSettingsStore = Record<string, ImageGenerationSettings>;

function normalizeStore(raw: unknown): ImageSettingsStore {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw as ImageSettingsStore;
}

export function readImageGenerationSettings(
  model: string,
  caps?: ImageModelCapabilities,
): ImageGenerationSettings {
  const store = normalizeStore(readPreference<ImageSettingsStore>(IMAGE_SETTINGS_KEY, {}));
  const raw = store[model] ?? {};
  return caps ? normalizeImageSettings(raw, caps) : raw;
}

export async function saveImageGenerationSettings(
  model: string,
  settings: ImageGenerationSettings,
): Promise<void> {
  const store = normalizeStore(readPreference<ImageSettingsStore>(IMAGE_SETTINGS_KEY, {}));
  const next = { ...store, [model]: settings };
  await writePreference(IMAGE_SETTINGS_KEY, next);
}

export function useImageGenerationSettings(
  model: string,
  caps: ImageModelCapabilities,
): [ImageGenerationSettings, (patch: Partial<ImageGenerationSettings>) => void] {
  const [store, setStore] = useWorkspaceValue<ImageSettingsStore>(
    IMAGE_SETTINGS_KEY,
    {},
    normalizeStore,
  );
  const current = normalizeImageSettings(store[model], caps);

  const update = useCallback(
    (patch: Partial<ImageGenerationSettings>) => {
      if (!model) return;
      setStore((prev) => {
        const merged = normalizeImageSettings({ ...(prev[model] ?? {}), ...patch }, caps);
        return { ...prev, [model]: merged };
      });
    },
    [model, caps, setStore],
  );

  return [current, update];
}
