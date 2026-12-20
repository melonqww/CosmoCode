import { invoke } from "@tauri-apps/api/core";
import { mapSubagentEffort } from "./models";

// Per-child reasoning is resolved against actual support without changing saved preferences.
export async function resolveSubagentReasoning(args: Record<string, unknown>, targetModel: string, previousEffort: string | undefined, parentEffort: string) {
  // Respect whether the target model supports toggle-only thinking vs discrete effort levels.
  let requestedEffort = typeof args.effort === "string" ? args.effort.trim().toLowerCase() : undefined;
  let requestedThinking = typeof args.thinking === "boolean" ? args.thinking : undefined;
  let thinkingModeLabel: string | undefined;
  if (!targetModel.startsWith("api:")) {
    try {
      const support = await invoke<{ mode?: string; values?: unknown[]; default?: unknown }>(
        "model_thinking_support",
        { model: targetModel },
      );
      const stringLevels = Array.isArray(support?.values)
        ? support.values.filter((v): v is string => typeof v === "string")
        : [];
      if (support?.mode === "always" && requestedThinking === false) requestedThinking = true;
      if (support?.mode === "none") requestedThinking = false;
      if (stringLevels.length === 0) {
        // Toggle-only local model (e.g. Qwen3.5 4B): do not pass discrete effort levels.
        requestedEffort = undefined;
        thinkingModeLabel = requestedThinking === false ? "off" : "on";
      } else if (requestedEffort && !stringLevels.includes(requestedEffort)) {
        requestedEffort =
          typeof support?.default === "string" && stringLevels.includes(support.default)
            ? support.default
            : stringLevels[0];
      }
    } catch {
      /* fallback to default mapping */
    }
  }
  const effort =
    thinkingModeLabel === "off"
      ? "Минимальное"
      : mapSubagentEffort(
          requestedEffort ?? previousEffort,
          parentEffort,
        );
  const thinkingPreference = requestedThinking === false
    ? { enabled: false }
    : requestedEffort
      ? { enabled: true, level: requestedEffort }
      : requestedThinking === true ? { enabled: true } : undefined;

  return { effort, thinkingPreference };
}
